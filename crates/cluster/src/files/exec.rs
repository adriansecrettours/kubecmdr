use super::{error, invalid, listing, preview, usage, LIST_BYTES, MAX_ENTRIES, PREVIEW_BYTES};
use crate::{
    volume::{
        job::HelperTarget,
        read::{physical, ReadOp},
    },
    Cluster,
};
use futures_util::StreamExt;
use http::{header, Request};
use kube_client::client::Body;
use kubecmdr_core::{AppError, FileAction, FileResult, KResult};
use serde_json::Value;
use tokio_tungstenite::{
    tungstenite::{
        handshake::{client::generate_key, derive_accept_key},
        protocol::{Role, WebSocketConfig},
        Message,
    },
    WebSocketStream,
};
use url::form_urlencoded::Serializer;

const DIAGNOSTIC_LIMIT: usize = 8192;
const LIST_SCRIPT: &str = r#"
[ -r "$1" ] && [ -x "$1" ] || exit 77
base=${1%/}
for item in "$base"/* "$base"/.[!.]* "$base"/..?*; do
    [ -L "$item" ] || [ -e "$item" ] || continue
    mode=$(stat -c %f "$item") || exit $?
    size=$(stat -c %s "$item") || exit $?
    time=$(stat -c %Y "$item") || exit $?
    printf '%s\000%s\000%s\000%s\000' "$mode" "$size" "$time" "$item" || exit 1
done
"#;
#[derive(Clone, Copy)]
enum Op {
    Stat,
    List,
    VolumeList,
    Preview,
    Usage,
}

fn missing_executable(message: &str, executable: &str) -> bool {
    let detail = message
        .rsplit_once(&format!("exec: \"{executable}\": "))
        .map_or(message, |(_, detail)| detail);
    matches!(
        detail,
        "executable file not found"
            | "executable file not found in $PATH"
            | "executable file not found in $PATH: unknown"
    ) || detail == format!("stat {executable}: no such file or directory")
}

impl Op {
    fn utility(self) -> &'static str {
        match self {
            Self::List | Self::VolumeList => "find",
            Self::Stat => "stat",
            Self::Preview => "head",
            Self::Usage => "du",
        }
    }

    fn unsupported(self, stderr: &str) -> bool {
        let Some((utility, detail)) = stderr.split_once(": ") else {
            return false;
        };
        if utility != self.utility() && !(matches!(self, Self::List) && utility == "stat") {
            return false;
        }
        if utility == "find"
            && matches!(
                detail.trim_end(),
                "‘stat’: No such file or directory"
                    | "'stat': No such file or directory"
                    | "stat: No such file or directory"
            )
        {
            return true;
        }
        [
            "unrecognized option ",
            "unrecognized option: ",
            "invalid option ",
            "unknown option ",
            "unrecognized: ",
            "unsupported option ",
            "unrecognized argument ",
            "invalid argument '-exec'",
        ]
        .iter()
        .any(|prefix| detail.starts_with(prefix))
    }

    fn argv(self, path: &str, fallback: bool) -> Vec<&str> {
        if fallback {
            let script = match self {
                Self::Stat => {
                    r#"if [ -L "$1" ]; then echo a000; elif [ -d "$1" ]; then echo 4000; elif [ -f "$1" ]; then echo 8000; elif [ -e "$1" ]; then echo 1000; elif [ ! -x "${1%/*}/" ]; then exit 77; else exit 66; fi"#
                }
                Self::List => LIST_SCRIPT,
                Self::VolumeList => return HelperOp::List(path).argv(),
                Self::Preview => r#"exec dd bs=1 count=1048577 status=none < "$1""#,
                Self::Usage => r#"exec du -s -k "$1""#,
            };
            return vec!["sh", "-c", script, "files", path];
        }
        match self {
            Self::Stat => vec!["stat", "-c", "%f", path],
            Self::VolumeList => HelperOp::List(path).argv(),
            Self::List => vec![
                "find",
                path,
                "-mindepth",
                "1",
                "-maxdepth",
                "1",
                "-exec",
                "stat",
                "--printf",
                r"%f\0%s\0%Y\0%n\0",
                "{}",
                "+",
            ],
            Self::Preview => vec!["head", "-c", "1048577", path],
            Self::Usage => vec!["du", "-sk", path],
        }
    }

    fn limit(self) -> usize {
        match self {
            Self::Stat => 32,
            Self::List | Self::VolumeList => LIST_BYTES,
            Self::Preview => PREVIEW_BYTES + 1,
            Self::Usage => DIAGNOSTIC_LIMIT,
        }
    }
}

fn transport() -> AppError {
    error("filesTransport", "Kubernetes exec transport unavailable.")
}
fn tools() -> AppError {
    error(
        "filesNoTools",
        "The container lacks compatible file utilities.",
    )
}
fn failed() -> AppError {
    error(
        "filesFailed",
        "The container could not complete the file operation.",
    )
}

pub(crate) struct ExecRequest {
    uri: String,
    key: String,
}

impl ExecRequest {
    pub(crate) fn request(&self) -> KResult<Request<Body>> {
        Request::get(&self.uri)
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_VERSION, "13")
            .header(header::SEC_WEBSOCKET_KEY, &self.key)
            .header(
                header::SEC_WEBSOCKET_PROTOCOL,
                "v5.channel.k8s.io, v4.channel.k8s.io",
            )
            .body(Body::empty())
            .map_err(|_| transport())
    }
}

struct Remote<'a> {
    cluster: &'a Cluster,
    namespace: &'a str,
    pod: &'a str,
    container: &'a str,
}

impl Remote<'_> {
    async fn execute(&self, op: Op, argv: Vec<&str>, fallback: bool) -> KResult<Output> {
        let exec = {
            let mut query = Serializer::new(String::new());
            query
                .append_pair("container", self.container)
                .append_pair("stdin", "false")
                .append_pair("tty", "false")
                .append_pair("stdout", "true")
                .append_pair("stderr", "true");
            for arg in argv {
                query.append_pair("command", arg);
            }
            ExecRequest {
                uri: format!(
                    "/api/v1/namespaces/{}/pods/{}/exec?{}",
                    self.namespace,
                    self.pod,
                    query.finish()
                ),
                key: generate_key(),
            }
        };
        // Client::connect fixes WebSocketConfig to the library defaults. Upgrade
        // through the same authenticated client with explicit allocation limits.
        let response = self.cluster.upgrade_files(&exec).await.map_err(|e| {
            if e.code == "network" {
                transport()
            } else {
                e
            }
        })?;
        match response.status().as_u16() {
            101 => (),
            401 | 403 => return Err(error("filesExecDenied", "Access to Pod exec denied.")),
            408 | 504 => return Err(error("filesTimeout", "File operation timed out.")),
            _ => return Err(transport()),
        }
        let headers = response.headers();
        let value = |name| {
            headers
                .get(name)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
        };
        let protocol = value(header::SEC_WEBSOCKET_PROTOCOL);
        if [
            header::SEC_WEBSOCKET_ACCEPT,
            header::SEC_WEBSOCKET_PROTOCOL,
            header::UPGRADE,
        ]
        .iter()
        .any(|name| headers.get_all(name).iter().count() != 1)
            || !value(header::UPGRADE).eq_ignore_ascii_case("websocket")
            || !value(header::CONNECTION)
                .split(',')
                .any(|s| s.trim().eq_ignore_ascii_case("upgrade"))
            || value(header::SEC_WEBSOCKET_ACCEPT) != derive_accept_key(exec.key.as_bytes())
            || !matches!(protocol, "v5.channel.k8s.io" | "v4.channel.k8s.io")
            || headers.contains_key(header::SEC_WEBSOCKET_EXTENSIONS)
        {
            return Err(transport());
        }
        let v5 = protocol.starts_with("v5");
        let io = hyper::upgrade::on(response)
            .await
            .map_err(|_| transport())?;
        let limit = op.limit().max(DIAGNOSTIC_LIMIT) + 1;
        let config = WebSocketConfig::default()
            .max_frame_size(Some(limit))
            .max_message_size(Some(limit));
        let ws = WebSocketStream::from_raw_socket(
            hyper_util::rt::TokioIo::new(io),
            Role::Client,
            Some(config),
        )
        .await;
        receive(ws, op, v5, fallback).await
    }

    async fn read(&self, op: Op, path: &str) -> KResult<Output> {
        attempt(|fallback| self.execute(op, op.argv(path, fallback), fallback)).await
    }
}

async fn receive<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(
    mut ws: WebSocketStream<S>,
    op: Op,
    v5: bool,
    fallback: bool,
) -> KResult<Output> {
    let mut frames = Frames::default();
    let mut closed = [false; 4];
    while let Some(message) = ws.next().await {
        match message.map_err(|_| transport())? {
            Message::Binary(data) => {
                let (&channel, payload) = data.split_first().ok_or_else(invalid)?;
                if channel == 255 && v5 {
                    let &[id @ 1..=3] = payload else {
                        return Err(invalid());
                    };
                    closed[id as usize] = true;
                    if closed[1..].iter().all(|c| *c) {
                        break;
                    }
                    continue;
                }
                if closed.get(channel as usize) == Some(&true) {
                    return Err(invalid());
                }
                if frames.push(op, channel, payload)? {
                    return Ok(Output {
                        bytes: frames.stdout,
                        capped: true,
                    });
                }
                // Kubernetes sends the terminal status after stdout and stderr.
                // A completed command need not have a WebSocket close handshake.
                if channel == 3 && payload.contains(&b'}') {
                    match serde_json::from_slice::<Value>(&frames.status) {
                        Ok(status) => return frames.finish(op, fallback, status),
                        Err(err) if err.is_eof() => (),
                        Err(_) => return Err(invalid()),
                    }
                }
            }
            Message::Close(_) => break,
            Message::Ping(_) | Message::Pong(_) => (),
            _ => return Err(invalid()),
        }
    }
    Err(invalid())
}

#[derive(Debug)]
struct Output {
    bytes: Vec<u8>,
    capped: bool,
}

#[derive(Default)]
struct Frames {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    status: Vec<u8>,
    fields: usize,
}

impl Frames {
    fn push(&mut self, op: Op, channel: u8, payload: &[u8]) -> KResult<bool> {
        match channel {
            1 => {
                let room = op.limit() - self.stdout.len();
                if matches!(op, Op::List | Op::VolumeList | Op::Preview) {
                    for &byte in payload {
                        // BusyBox stat -c writes "mode size mtime\n" and find -print0
                        // writes the path. Normalize only the three numeric separators,
                        // even across WebSocket frames. Preserve every byte of the name.
                        let byte = if matches!(op, Op::VolumeList) {
                            match (self.fields % 4, byte) {
                                (0 | 1, b' ') | (2, b'\n') => 0,
                                (0..=2, 0) => return Err(invalid()),
                                _ => byte,
                            }
                        } else {
                            byte
                        };
                        self.stdout.push(byte);
                        if matches!(op, Op::List | Op::VolumeList) && byte == 0 {
                            self.fields += 1;
                        }
                        if self.stdout.len() == op.limit() || self.fields == MAX_ENTRIES * 4 {
                            if !self.stderr.is_empty() || !self.status.is_empty() {
                                return Err(failed());
                            }
                            return Ok(true);
                        }
                    }
                } else if payload.len() > room {
                    return Err(invalid());
                } else {
                    self.stdout.extend_from_slice(payload);
                }
            }
            2 | 3 => {
                let buf = if channel == 2 {
                    &mut self.stderr
                } else {
                    &mut self.status
                };
                if buf.len() + payload.len() > DIAGNOSTIC_LIMIT {
                    return Err(invalid());
                }
                buf.extend_from_slice(payload);
            }
            _ => return Err(invalid()),
        }
        Ok(false)
    }

    fn finish(self, op: Op, fallback: bool, status: Value) -> KResult<Output> {
        let mut causes = status["details"]["causes"].as_array().into_iter().flatten();
        if status["status"] == "Success"
            && (status["reason"] == "NonZeroExitCode"
                || causes
                    .clone()
                    .any(|cause| cause["reason"] == "ExitCode" && cause["message"] != "0"))
        {
            return Err(invalid());
        }
        match status["status"].as_str() {
            Some("Success") if self.stderr.is_empty() => Ok(Output {
                bytes: self.stdout,
                capped: false,
            }),
            Some("Success") => Err(failed()),
            Some("Failure") => {
                let stderr = String::from_utf8_lossy(&self.stderr);
                let message = status["message"].as_str().unwrap_or("");
                let code = causes
                    .find(|c| c["reason"] == "ExitCode")
                    .and_then(|c| c["message"].as_str());
                if stderr.contains("Permission denied")
                    || message.contains("permission denied")
                    || code == Some("77")
                {
                    return Err(error(
                        "filesPathDenied",
                        "Access to the container path denied.",
                    ));
                }
                if self.stdout.is_empty() {
                    let executable = if fallback { "sh" } else { op.utility() };
                    if stderr.is_empty()
                        && code.is_none()
                        && missing_executable(message, executable)
                    {
                        return Err(error(
                            "filesMissingExecutable",
                            "Container executable unavailable.",
                        ));
                    }
                    if op.unsupported(&stderr)
                        || (fallback
                            && (code == Some("127")
                                || matches!(
                                    stderr.trim_end(),
                                    "sh: du: not found"
                                        | "sh: stat: not found"
                                        | "sh: dd: not found"
                                )))
                    {
                        return Err(tools());
                    }
                }
                if stderr.contains("No such file or directory") || code == Some("66") {
                    return Err(error("filesNotFound", "Container path not found."));
                }
                Err(failed())
            }
            _ => Err(invalid()),
        }
    }
}

// Only retry positively identified utility incompatibility, never a broken
// stream, a denied request, or an operation that produced partial output.
async fn attempt<F: std::future::Future<Output = KResult<Output>>>(
    mut execute: impl FnMut(bool) -> F,
) -> KResult<Output> {
    match execute(false).await {
        Err(e) if matches!(e.code.as_str(), "filesNoTools" | "filesMissingExecutable") => {
            execute(true).await.map_err(|e| {
                if e.code == "filesMissingExecutable" {
                    error(
                        "filesNoShell",
                        "The container lacks a shell for the compatibility fallback.",
                    )
                } else {
                    e
                }
            })
        }
        result => result,
    }
}

fn check_type(bytes: &[u8], required: u16) -> KResult<()> {
    let mode = std::str::from_utf8(bytes)
        .map_err(|_| invalid())?
        .strip_suffix('\n')
        .ok_or_else(invalid)?;
    if !mode.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    let mode = u16::from_str_radix(mode, 16).map_err(|_| invalid())?;
    if mode & 0xf000 != required {
        return Err(error(
            "filesType",
            "Cannot open links, special files or paths of the wrong type.",
        ));
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum HelperOp<'a> {
    Stat(&'a str),
    List(&'a str),
    Preview(&'a str),
    Pulse,
}

impl<'a> HelperOp<'a> {
    fn argv(self) -> Vec<&'a str> {
        const BB: &str = "/bin/busybox";
        match self {
            Self::Stat(path) => vec![BB, "stat", "-c", "%f", path],
            Self::List(path) => vec![
                BB,
                "find",
                path,
                "-mindepth",
                "1",
                "-maxdepth",
                "1",
                "-exec",
                BB,
                "stat",
                "-c",
                "%f %s %Y",
                "{}",
                ";",
                "-print0",
            ],
            Self::Preview(path) => vec![BB, "head", "-c", "1048577", path],
            Self::Pulse => vec![BB, "touch", "/run/browser/alive"],
        }
    }

    async fn execute(self, cluster: &Cluster, target: &HelperTarget) -> KResult<Output> {
        let op = match self {
            Self::Stat(_) | Self::Pulse => Op::Stat,
            Self::List(_) => Op::VolumeList,
            Self::Preview(_) => Op::Preview,
        };
        let (namespace, pod, container) = target.checked_destination(cluster).await?;
        // Never use Remote::read, which may fall back to a shell for Pod Files.
        Remote {
            cluster,
            namespace,
            pod,
            container,
        }
        .execute(op, self.argv(), false)
        .await
    }
}

pub(crate) async fn helper_pulse(cluster: &Cluster, target: &HelperTarget) -> KResult<()> {
    let output = HelperOp::Pulse.execute(cluster, target).await?;
    if !output.bytes.is_empty() {
        return Err(invalid());
    }
    Ok(())
}

fn component_checks(path: &str, op: ReadOp) -> impl Iterator<Item = (&str, u16)> {
    let ancestors = path
        .match_indices('/')
        .skip(1)
        .map(|(i, _)| (&path[..i], 0x4000));
    let leaf = if op == ReadOp::Preview {
        0x8000
    } else {
        0x4000
    };
    ancestors.chain(std::iter::once((path, leaf)))
}

pub(crate) async fn helper_read(
    cluster: &Cluster,
    target: &HelperTarget,
    op: ReadOp,
    logical: &str,
) -> KResult<FileResult> {
    let path = physical(logical)?;
    if logical == "/" && op == ReadOp::Preview {
        return Err(error("filesType", "Cannot preview a directory."));
    }
    for (part, required) in component_checks(&path, op) {
        let stat = HelperOp::Stat(part).execute(cluster, target).await?;
        check_type(&stat.bytes, required)?;
    }
    match op {
        ReadOp::List => {
            let out = HelperOp::List(&path).execute(cluster, target).await?;
            // listing validates physical parents but returns only child basenames.
            listing(&path, &out.bytes, out.capped)
        }
        ReadOp::Preview => Ok(preview(
            &HelperOp::Preview(&path)
                .execute(cluster, target)
                .await?
                .bytes,
        )),
    }
}

pub(super) async fn run(
    cluster: &Cluster,
    namespace: &str,
    pod: &str,
    container: &str,
    path: &str,
    action: FileAction,
) -> KResult<FileResult> {
    let remote = Remote {
        cluster,
        namespace,
        pod,
        container,
    };
    let prefixes = path
        .match_indices('/')
        .filter_map(|(i, _)| (i > 0).then_some(&path[..i]))
        .chain(std::iter::once(path));
    for part in std::iter::once("/").filter(|_| path != "/").chain(prefixes) {
        let stat = remote.read(Op::Stat, part).await?;
        let required = if part == path && action == FileAction::Preview {
            0x8000
        } else {
            0x4000
        };
        check_type(&stat.bytes, required)?;
    }
    match action {
        FileAction::List => {
            let out = remote.read(Op::List, path).await?;
            listing(path, &out.bytes, out.capped)
        }
        FileAction::Preview => Ok(preview(&remote.read(Op::Preview, path).await?.bytes)),
        FileAction::Usage => {
            let out = remote.read(Op::Usage, path).await?;
            let result = usage(&out.bytes)?;
            let line = &out.bytes[..out.bytes.len() - 1];
            let end = line.iter().position(|b| *b == b'/').ok_or_else(invalid)?;
            if &line[end..] != path.as_bytes() {
                return Err(invalid());
            }
            Ok(result)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frames(stdout: &[u8], stderr: &[u8], status: &str) -> KResult<Output> {
        usage_frames(stdout, stderr, status, false)
    }

    fn usage_frames(stdout: &[u8], stderr: &[u8], status: &str, fallback: bool) -> KResult<Output> {
        let mut frames = Frames::default();
        for (channel, bytes) in [(1, stdout), (2, stderr), (3, status.as_bytes())] {
            for part in bytes.chunks(7) {
                frames.push(Op::Usage, channel, part)?;
            }
        }
        let status = serde_json::from_slice(&frames.status).map_err(|_| invalid())?;
        frames.finish(Op::Usage, fallback, status)
    }

    const OK: &str = r#"{"status":"Success"}"#;
    const FAILED: &str = r#"{"status":"Failure","message":"private-marker"}"#;

    #[test]
    fn files_argv() {
        for op in [Op::Stat, Op::List, Op::Preview, Op::Usage] {
            let argv = op.argv("/tmp/-a\nb", true);
            let script = argv[2];
            assert_eq!(argv.last().unwrap(), &"/tmp/-a\nb");
            assert!(!script.contains("/tmp/"));
            assert!(script.contains("\"$1\""));
        }
    }

    #[tokio::test]
    async fn files_busybox_listing_fallback() {
        let diagnostic = b"stat: unrecognized option: printf\n\
            BusyBox v1.37.0 (2025-11-21 22:40:56 UTC) multi-call binary.\n\n\
            Usage: stat [-ltf] [-c FMT] FILE...\n";
        let entry = b"81a4\x001\x001700000000\x00/a\x00";
        let output = attempt(|fallback| async move {
            let mut frames = Frames::default();
            let status = if fallback {
                frames.push(Op::List, 1, entry)?;
                serde_json::json!({"status":"Success"})
            } else {
                frames.push(Op::List, 2, diagnostic)?;
                serde_json::json!({"status":"Failure","reason":"NonZeroExitCode",
                    "details":{"causes":[{"reason":"ExitCode","message":"1"}]}})
            };
            frames.finish(Op::List, fallback, status)
        })
        .await
        .unwrap();
        assert_eq!(output.bytes, entry);
    }

    #[tokio::test]
    async fn files_fallback() {
        assert!(Op::List.unsupported("stat: unrecognized option '--printf'\nBusyBox"));
        let mut denied_attempts = 0;
        let error = attempt(|_| {
            denied_attempts += 1;
            std::future::ready(frames(
                b"",
                b"du: private-marker: Permission denied",
                FAILED,
            ))
        })
        .await
        .unwrap_err();
        assert_eq!(error.code, "filesPathDenied");
        assert_eq!(denied_attempts, 1);
        let missing = r#"{"status":"Failure","message":"executable file not found in $PATH"}"#;
        let missing_shell = attempt(|_| std::future::ready(frames(b"", b"", missing)))
            .await
            .unwrap_err();
        assert_eq!(missing_shell.code, "filesNoShell");
        let missing_tool = attempt(|fallback| {
            std::future::ready(if fallback {
                usage_frames(b"", b"sh: du: not found", FAILED, true)
            } else {
                frames(b"", b"", missing)
            })
        })
        .await
        .unwrap_err();
        assert_eq!(missing_tool.code, "filesNoTools");
        let out = attempt(|fallback| {
            std::future::ready(if fallback {
                frames(b"1\t/a\n", b"", OK)
            } else {
                frames(b"", b"", missing)
            })
        })
        .await
        .unwrap();
        assert_eq!(out.bytes, b"1\t/a\n");
    }

    #[test]
    fn files_status() {
        assert!(frames(
            b"9\t/a\n",
            b"",
            r#"{"status":"Success","details":{"causes":[{"reason":"ExitCode","message":"1"}]}}"#
        )
        .is_err());
        let partial_du = frames(b"9\t/a\n", b"private-marker", FAILED);
        assert!(partial_du.is_err());
        let error = partial_du.unwrap_err();
        assert!(!error.message.contains("private-marker"));
        let bad_frame = Frames::default().push(Op::Usage, 9, b"");
        assert!(bad_frame.is_err());
        assert!(frames(b"", b"", "").is_err());
        assert!(frames(b"9\t/a\n", b"warning", OK).is_err());
        assert!(frames(b"", &[1; 8193], OK).is_err());
    }

    #[test]
    fn files_limits() {
        let mut frames = Frames::default();
        assert!(frames.push(Op::List, 1, &[0; 4 * MAX_ENTRIES + 1]).unwrap());
        assert_eq!(frames.stdout.len(), 4 * MAX_ENTRIES);
        let mut frames = Frames::default();
        assert!(frames
            .push(Op::Preview, 1, &vec![1; PREVIEW_BYTES + 10])
            .unwrap());
        assert_eq!(frames.stdout.len(), PREVIEW_BYTES + 1);
        assert!(frames.push(Op::Usage, 3, &[1; 8193]).is_err());
    }

    #[tokio::test]
    async fn files_ambiguous_status() {
        for failure in [
            transport(),
            frames(
                b"",
                b"du: cannot access '/invalid option': Input/output error",
                FAILED,
            )
            .unwrap_err(),
            frames(b"", b"stat: unrecognized option '--printf'", FAILED).unwrap_err(),
            frames(b"1 /a\n", b"invalid option", FAILED).unwrap_err(),
            frames(b"", b"", FAILED).unwrap_err(),
        ] {
            let mut attempts = 0;
            assert!(attempt(|_| {
                attempts += 1;
                std::future::ready(Err(failure.clone()))
            })
            .await
            .is_err());
            assert_eq!(attempts, 1);
        }
    }

    #[test]
    fn files_container_identity() {
        for (spec, status) in [
            ("containers", "containerStatuses"),
            ("initContainers", "initContainerStatuses"),
            ("ephemeralContainers", "ephemeralContainerStatuses"),
        ] {
            let mut pod = serde_json::json!({"kind":"Pod","spec":{(spec):[{"name":"app"}]},"status":{(status):[{"name":"app","state":{"running":{}},"containerID":"id","restartCount":0}]}});
            assert_eq!(super::super::running(&pod, "app").unwrap(), ("id", 0));
            pod["status"][status][0]["restartCount"] = 1.into();
            assert_eq!(super::super::running(&pod, "app").unwrap(), ("id", 1));
            pod["status"][status][0]["state"]["running"] = Value::Null;
            assert_eq!(
                super::super::running(&pod, "app").unwrap_err().code,
                "filesStopped"
            );
            pod["spec"]["os"]["name"] = "windows".into();
            assert_eq!(
                super::super::running(&pod, "app").unwrap_err().code,
                "filesUnsupportedOS"
            );
        }
    }

    #[tokio::test]
    async fn files_terminal_status() {
        use tokio::io::AsyncWriteExt;
        struct Capture(std::sync::atomic::AtomicBool);
        impl log::Log for Capture {
            fn enabled(&self, _: &log::Metadata) -> bool {
                true
            }
            fn log(&self, record: &log::Record) {
                if record.args().to_string().contains("private-ws-marker") {
                    self.0.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            }
            fn flush(&self) {}
        }
        static CAPTURE: Capture = Capture(std::sync::atomic::AtomicBool::new(false));
        log::set_logger(&CAPTURE).unwrap();
        log::set_max_level(log::LevelFilter::Trace);
        for drop_peer in [false, true] {
            let (mut peer, client) = tokio::io::duplex(1024);
            let ws = WebSocketStream::from_raw_socket(client, Role::Client, None).await;
            for bytes in [
                &b"\x01private-ws-marker"[..],
                b"\x03{\"status\":",
                b"\x03\"Success\"}",
            ] {
                peer.write_all(&[0x82, bytes.len() as u8]).await.unwrap();
                peer.write_all(bytes).await.unwrap();
            }
            if drop_peer {
                drop(peer);
            }
            let output = tokio::time::timeout(
                std::time::Duration::from_secs(1),
                receive(ws, Op::Preview, false, false),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(output.bytes, b"private-ws-marker");
        }
        assert!(!CAPTURE.0.load(std::sync::atomic::Ordering::Relaxed));
    }
}

#[cfg(test)]
mod volume_read {
    use super::*;
    use kubecmdr_core::FileKind;

    #[test]
    fn no_shell_or_user_supplied_commands() {
        let path = "/volume/-a\n; $(exit) &command=sh";
        for fallback in [false, true] {
            assert_eq!(
                Op::VolumeList.argv(path, fallback),
                HelperOp::List(path).argv()
            );
        }
        assert_eq!(
            HelperOp::Stat(path).argv(),
            ["/bin/busybox", "stat", "-c", "%f", path]
        );
        assert_eq!(
            HelperOp::Preview(path).argv(),
            ["/bin/busybox", "head", "-c", "1048577", path]
        );
        assert_eq!(
            HelperOp::List(path).argv(),
            [
                "/bin/busybox",
                "find",
                path,
                "-mindepth",
                "1",
                "-maxdepth",
                "1",
                "-exec",
                "/bin/busybox",
                "stat",
                "-c",
                "%f %s %Y",
                "{}",
                ";",
                "-print0"
            ]
        );
        assert_eq!(
            HelperOp::Pulse.argv(),
            ["/bin/busybox", "touch", "/run/browser/alive"]
        );
    }

    #[test]
    fn checks_root_and_every_ancestor_before_leaf() {
        let path = "/volume/a/link/file";
        let checks = component_checks(path, ReadOp::Preview).collect::<Vec<_>>();
        assert_eq!(
            checks,
            [
                ("/volume", 0x4000),
                ("/volume/a", 0x4000),
                ("/volume/a/link", 0x4000),
                (path, 0x8000)
            ]
        );
        assert_eq!(
            check_type(b"a1ff\n", checks[2].1).unwrap_err().code,
            "filesType"
        );
        assert_eq!(
            component_checks(path, ReadOp::List).last(),
            Some((path, 0x4000))
        );
    }

    #[test]
    fn links_fifo_and_devices_are_metadata_only() {
        for mode in [b"a1ff\n", b"11ff\n", b"21ff\n", b"61ff\n", b"c1ff\n"] {
            for required in [0x4000, 0x8000] {
                assert_eq!(check_type(mode, required).unwrap_err().code, "filesType");
            }
        }
        let mut frames = Frames::default();
        for b in b"a1ff 5 1\n/volume/-a\n; $(x)\0" {
            assert!(!frames.push(Op::VolumeList, 1, &[*b]).unwrap());
        }
        let FileResult::Listing { entries, partial } =
            listing("/volume", &frames.stdout, false).unwrap()
        else {
            panic!()
        };
        assert!(!partial);
        assert_eq!(entries[0].kind, FileKind::Link);
        assert_eq!(entries[0].name, "-a\n; $(x)");
    }

    #[test]
    fn entry_byte_and_preview_caps() {
        for len in [1, 500] {
            let data = (0..5001)
                .map(|i| format!("81a4 1 1\n/volume/{}{i}\0", "x".repeat(len)))
                .collect::<String>();
            let mut frames = Frames::default();
            assert!(frames.push(Op::VolumeList, 1, data.as_bytes()).unwrap());
            let FileResult::Listing { entries, partial } =
                listing("/volume", &frames.stdout, true).unwrap()
            else {
                panic!()
            };
            assert!(partial);
            if len == 1 {
                assert_eq!(entries.len(), 5000)
            } else {
                assert_eq!(frames.stdout.len(), 2_097_152);
                assert!(entries.len() < 5000);
            }
        }
        let FileResult::Text { text, truncated } = preview(&vec![b'a'; 1_048_577]) else {
            panic!()
        };
        assert!(truncated);
        assert_eq!(text.len(), 1_048_576);
    }

    #[test]
    fn permission_denial_is_redacted() {
        let mut frames = Frames::default();
        frames
            .push(
                Op::Stat,
                2,
                b"stat: /volume/private-marker: Permission denied",
            )
            .unwrap();
        let e = frames
            .finish(Op::Stat, false, serde_json::json!({"status":"Failure"}))
            .unwrap_err();
        assert_eq!(e.code, "filesPathDenied");
        assert!(!e.message.contains("private-marker"));
    }
}
