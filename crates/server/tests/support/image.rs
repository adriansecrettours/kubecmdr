//! Loopback-only test server driven by scripts/check-image.mjs.
use crate::hosted::{Exchange, Hosted, HostedOptions};
use kubecmdr_core::*;
use std::{future::IntoFuture, net::SocketAddr, sync::Arc, time::Duration};

mod identity;

pub(crate) type ClusterFactory = Box<dyn Fn(Arc<dyn Provider>) -> Arc<dyn Provider> + Send + Sync>;

struct Cluster {
    port: u16,
    cert: Vec<u8>,
    identity: Arc<dyn Provider>,
}

#[async_trait::async_trait]
impl Provider for Cluster {
    async fn accounts(&self) -> KResult<Vec<AccountRef>> {
        self.identity.accounts().await
    }
    async fn resolve(&self, selection: &Selection) -> KResult<Target> {
        assert!(
            matches!(selection, Selection::Google { project, cluster, .. } if project == "allowed" && cluster == "demo")
        );
        Target::new(
            &format!("https://127.0.0.1:{}", self.port),
            Trust::CaPem(self.cert.clone()),
            Auth::Credential(Arc::new(AccessToken::new("synthetic"))),
        )
    }
}

#[tokio::test]
#[ignore = "requires scripts/check-image.mjs to supply the synthetic HTTPS cluster"]
async fn hosted_stream() {
    let dir = tempfile::tempdir().unwrap();
    let secret = dir.path().join("secret");
    std::fs::write(&secret, "synthetic").unwrap();
    let config = dir.path().join("hosted.toml");
    std::fs::write(
        &config,
        format!(
            r#"
listen="127.0.0.1:0"
origin="https://kubecmdr.example.org"
trusted_proxy="127.0.0.1"
client_id="example.apps.googleusercontent.com"
secret_file="{}"
emails=["alice@example.org","bob@example.org"]
projects=["allowed"]
endpoints=["example.gke.goog"]
"#,
            secret.display()
        ),
    )
    .unwrap();
    let mut host = Hosted::with_exchange(
        HostedOptions::load(&config).unwrap(),
        Arc::new(identity::TestGoogle),
    );
    let port = std::env::var("TEST_CLUSTER_PORT").unwrap().parse().unwrap();
    let cert = std::env::var("TEST_CLUSTER_CERT").unwrap().into_bytes();
    Arc::get_mut(&mut host).unwrap().test_cluster = Some(Box::new(move |identity| {
        Arc::new(Cluster {
            port,
            cert: cert.clone(),
            identity,
        })
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    println!("HOSTED_PORT={}", listener.local_addr().unwrap().port());
    let server = axum::serve(
        listener,
        host.router()
            .into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        tokio::task::spawn_blocking(|| std::io::stdin().read_line(&mut String::new()).unwrap())
            .await
            .unwrap();
    });
    tokio::time::timeout(Duration::from_secs(60), server.into_future())
        .await
        .unwrap()
        .unwrap();
}
