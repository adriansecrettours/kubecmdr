pub use crate::launch::Local;
use crate::{launch::launch, protect, router, Access};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use kubecmdr_core::{AppError, KResult};
use kubecmdr_local::{LayoutChange, LocalHost, LocalLayout, Profile};
use std::{
    ffi::OsString,
    io::{self, IsTerminal},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpListener, sync::mpsc};

#[derive(Default)]
pub struct LocalOptions {
    pub kubeconfig: Option<PathBuf>,
    pub adc: Option<PathBuf>,
    pub oauth_client: Option<PathBuf>,
}
fn problem(msg: &str) -> AppError {
    AppError::new("localServer", "startup", msg, false)
}
impl LocalOptions {
    pub fn parse(mut args: impl Iterator<Item = OsString>) -> KResult<Self> {
        let mut opts = Self::default();
        let usage = || {
            problem("Usage: kubecmdr-server local [--adc FILE] [--kubeconfig FILE] [--oauth-client FILE]")
        };
        while let Some(flag) = args.next() {
            let slot = match flag.to_str() {
                Some("--adc") => &mut opts.adc,
                Some("--kubeconfig") => &mut opts.kubeconfig,
                Some("--oauth-client") => &mut opts.oauth_client,
                _ => return Err(usage()),
            };
            if slot.is_some() {
                return Err(usage());
            }
            *slot = Some(args.next().ok_or_else(usage)?.into());
        }
        Ok(opts)
    }
}

impl Local {
    pub fn new(home: &Path, origin: &str, options: LocalOptions) -> KResult<Arc<Self>> {
        for path in [&options.kubeconfig, &options.adc, &options.oauth_client]
            .into_iter()
            .flatten()
        {
            if !path.is_file() || std::fs::File::open(path).is_err() {
                return Err(problem("Startup files must be readable regular files."));
            }
        }
        let profile = Profile::LocalServer.load(home)?;
        let image = profile
            .volume_helper_image
            .as_deref()
            .map(kubecmdr_engine::HelperImage::parse)
            .transpose()?;
        let image = crate::hosted::setting("KUBECMDR_VOLUME_IMAGE")?
            .as_deref()
            .map(kubecmdr_engine::HelperImage::parse)
            .transpose()?
            .or(image)
            .unwrap_or_default();
        let host = LocalHost::new(Profile::LocalServer, home)?;
        if let Some(path) = options.kubeconfig {
            host.add_kubeconfig(path)?;
        }
        if let Some(path) = options.adc {
            host.set_adc(path)?;
        }
        if let Some(path) = options.oauth_client {
            host.set_oauth_client(path)?;
        }
        Ok(Arc::new(Self::from_host(
            origin,
            host,
            image,
            LocalLayout::load(home),
        )))
    }
    pub fn router(self: &Arc<Self>) -> Router {
        let routes = Router::new()
            .route("/api/v1/launch", post(launch))
            .route("/api/v1/layout", post(save_layout))
            .layer(DefaultBodyLimit::max(1024))
            .with_state(self.clone());
        router(self.engine.clone(), self.clone()).merge(protect(routes, self.origin()))
    }
}

async fn save_layout(
    State(local): State<Arc<Local>>,
    headers: HeaderMap,
    Json(change): Json<LayoutChange>,
) -> Result<StatusCode, StatusCode> {
    crate::routes::check(local.as_ref(), &headers).map_err(|(status, _)| status)?;
    tokio::task::spawn_blocking(move || local.layout.update(change))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .map_err(|e| {
            if e.code == "invalidLayout" {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            }
        })?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn run_local(options: LocalOptions) -> KResult<()> {
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        return Err(problem("Open kubecmdr-server in an interactive terminal."));
    }
    let failed = |_: io::Error| problem("Could not run the loopback server.");
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(failed)?;
    let origin = format!("http://{}", listener.local_addr().map_err(failed)?);
    let home = std::env::home_dir().ok_or_else(|| problem("Missing home directory."))?;
    let local = Local::new(&home, &origin, options)?;
    let (tx, mut rx) = mpsc::channel(1);
    // A detached reader avoids holding runtime shutdown open on blocking stdin.
    std::thread::spawn(move || {
        for line in io::stdin().lines() {
            if line.is_err() || tx.blocking_send(()).is_err() {
                break;
            }
        }
    });
    println!("Keep links private. Each grants access to your entire local server profile.\nOpen within 60 seconds. Press Enter for another link or Ctrl-C to stop.");
    let mut sweep = tokio::time::interval(Duration::from_secs(60));
    let input = async {
        println!("{origin}/#{}", local.issue()?);
        loop {
            tokio::select! {
                _ = sweep.tick() => local.reap(),
                event = rx.recv() => match event {
                    Some(()) => println!("{origin}/#{}", local.issue()?),
                    None => return Ok(()),
                }
            }
        }
    };
    let result = tokio::select! {
        r = axum::serve(listener, local.router()) => r.map_err(failed),
        r = tokio::signal::ctrl_c() => r.map_err(failed),
        r = input => r,
    };
    local.shutdown();
    result
}
