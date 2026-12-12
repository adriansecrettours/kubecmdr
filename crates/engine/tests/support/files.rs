//! Shared authenticated exec fixture for the HTTP and desktop adapters.
#[path = "cluster.rs"]
mod cluster;
pub use cluster::{wait_for_marker, Cluster};

pub async fn start() -> Cluster {
    cluster::server(vec![
        (200, cluster::CORE),
        (200, "{}"),
        (200, cluster::RUNNING),
        (403, "private diagnostic"),
        (200, cluster::RUNNING),
        (101, "pending"),
    ])
    .await
}

impl Cluster {
    pub fn exec_count(&self) -> usize {
        self.trace
            .lock()
            .unwrap()
            .iter()
            .filter(|line| line.contains("/pods/api/exec?"))
            .count()
    }
    #[allow(dead_code)] // Only desktop and local web read kubeconfig.
    pub fn kubeconfig(&self, home: &std::path::Path) {
        let dir = home.join(".kube");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("ca.pem"), &self.ca).unwrap();
        let config = format!(
            r#"
contexts: [{{name: demo, context: {{cluster: c, user: u}}}}]
users: [{{name: u, user: {{token: fake}}}}]
clusters: [{{name: c, cluster: {{server: '{}', certificate-authority: ca.pem}}}}]
"#,
            self.endpoint
        );
        std::fs::write(dir.join("config"), config).unwrap();
    }
}
