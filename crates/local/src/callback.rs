use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinSet,
};

pub(crate) async fn callback(listener: TcpListener, host: &str, state: &str) -> Result<String, ()> {
    // Browsers can open idle sockets before sending the actual redirect.
    // Only the first completed request can consume this attempt.
    let mut pending = JoinSet::new();
    let (mut socket, code) = loop {
        tokio::select! {
            accepted = listener.accept(), if pending.len() < 8 => {
                let (mut socket, _) = accepted.map_err(|_| ())?;
                let host = host.to_owned();
                let state = state.to_owned();
                pending.spawn(async move {
                    tokio::time::timeout(Duration::from_secs(10), async move {
                        if socket.peek(&mut [0]).await.ok()? == 0 {
                            return None;
                        }
                        let code = read_code(&mut socket, &host, &state).await;
                        Some((socket, code))
                    }).await.ok().flatten()
                });
            }
            result = pending.join_next(), if !pending.is_empty() => {
                if let Some(Ok(Some(request))) = result {
                    break request;
                }
            }
        }
    };
    drop(listener);
    drop(pending);
    let status = if code.is_ok() {
        "200 OK"
    } else {
        "400 Bad Request"
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         Content-Type: text/plain\r\nConnection: close\r\n\r\nReturn to kubecmdr to check sign-in."
    );
    let _ = socket.write_all(response.as_bytes()).await;
    code
}
async fn read_code(socket: &mut TcpStream, host: &str, state: &str) -> Result<String, ()> {
    let mut buf = [0; 16384];
    let mut size = 0;
    loop {
        let n = socket.read(&mut buf[size..]).await.map_err(|_| ())?;
        if n == 0 {
            return Err(());
        }
        size += n;
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut request = httparse::Request::new(&mut headers);
        if request.parse(&buf[..size]).map_err(|_| ())?.is_partial() {
            continue;
        }
        let mut hosts = request
            .headers
            .iter()
            .filter(|h| h.name.eq_ignore_ascii_case("host"));
        if request.method != Some("GET")
            || hosts.next().map(|h| h.value) != Some(host.as_bytes())
            || hosts.next().is_some()
        {
            return Err(());
        }
        let query = request
            .path
            .and_then(|s| s.strip_prefix("/callback?"))
            .ok_or(())?;
        let mut seen = false;
        let mut code = None;
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            match k.as_ref() {
                "state" if !seen && v == state => seen = true,
                "code" if code.is_none() && !v.trim().is_empty() => code = Some(v.into_owned()),
                "state" | "code" | "error" => return Err(()),
                _ => {}
            }
        }
        return code.filter(|_| seen).ok_or(());
    }
}
