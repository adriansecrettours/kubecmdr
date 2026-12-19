#[allow(dead_code)]
#[path = "../../../cluster/tests/support/yaml.rs"]
mod tls;

use kubecmdr_core::*;
use serde_json::json;
use std::future::Future;
pub use tls::Server;

const DEPLOYMENT: &str = "/apis/apps/v1/namespaces/dev/deployments/api";

pub async fn deployment(stale_on_apply: bool) -> Server {
    let mut live = json!({
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": {"name": "api", "namespace": "dev", "uid": "original", "resourceVersion": "1"},
        "spec": {
            "replicas": 2, "selector": {"matchLabels": {"app": "api"}},
            "template": {"metadata": {"labels": {"app": "api"}},
                "spec": {"containers": [{"name": "api", "image": "example.invalid/api:v1"}]}}
        }
    });
    let mut reads = 0;
    Server::start(move |request| {
        let response = match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/api/v1") => json!({"resources": []}),
            ("GET", "/apis") => {
                json!({"groups": [{"name": "apps", "preferredVersion": {"version": "v1"}}]})
            }
            ("GET", "/apis/apps/v1") => json!({"resources": [{
                "name": "deployments", "kind": "Deployment", "namespaced": true,
                "verbs": ["get", "list", "patch"]
            }]}),
            ("GET", DEPLOYMENT) => {
                reads += 1;
                if stale_on_apply && reads == 3 {
                    live["metadata"]["uid"] = json!("replacement");
                }
                live.clone()
            }
            ("PATCH", path) if path.starts_with(DEPLOYMENT) => {
                let annotations = json!({"kubecmdr.io/last-edited-at":"2026-12-19T14:32:08Z"});
                assert_eq!(request.content_type, "application/json-patch+json");
                assert_eq!(
                    request.body,
                    json!([
                        {"op": "test", "path": "/metadata/uid", "value": "original"},
                        {"op": "test", "path": "/metadata/resourceVersion", "value": "1"},
                        {"op": "replace", "path": "/spec/replicas", "value": 3},
                        {"op":"add","path":"/metadata/annotations","value":annotations}
                    ])
                );
                let mut changed = live.clone();
                changed["spec"]["replicas"] = json!(3);
                changed["metadata"]["annotations"] = annotations;
                match path.strip_prefix(DEPLOYMENT).unwrap() {
                    "?dryRun=All&fieldValidation=Strict" => {}
                    "?fieldValidation=Strict" => {
                        changed["metadata"]["resourceVersion"] = json!("2");
                        live = changed.clone();
                    }
                    query => panic!("Unexpected patch query {query}"),
                }
                changed
            }
            (method, path) => panic!("Unexpected upstream request {method} {path}"),
        };
        Some((200, response.to_string()))
    })
    .await
}

#[allow(dead_code)]
pub fn kubeconfig(home: &std::path::Path, cluster: &Server) {
    let kube = home.join(".kube");
    std::fs::create_dir(&kube).unwrap();
    let ca = kube.join("synthetic-ca.pem");
    std::fs::write(&ca, &cluster.ca).unwrap();
    std::fs::write(
        kube.join("config"),
        format!(
            "contexts: [{{name: synthetic, context: {{cluster: c, user: u, namespace: dev}}}}]\n\
             users: [{{name: u, user: {{token: synthetic}}}}]\n\
             clusters: [{{name: c, cluster: {{server: '{}', certificate-authority: '{}'}}}}]\n",
            cluster.endpoint,
            ca.display()
        ),
    )
    .unwrap();
}

pub async fn round_trip<F, E>(
    mut call: impl FnMut(Command) -> F,
    selection: Selection,
    server: &Server,
) -> Result<Reply, E>
where
    F: Future<Output = Result<Reply, E>>,
{
    let Reply::Connected { connection, .. } = call(Command::Connect { selection }).await? else {
        panic!("Expected a connection");
    };
    let Reply::Kinds { kinds, .. } = call(Command::Kinds { connection }).await? else {
        panic!("Expected the resource catalog");
    };
    let resource = kinds
        .into_iter()
        .find(|k| k.kind == "Deployment")
        .unwrap()
        .id;
    let object = ObjectRef {
        view: View {
            connection,
            resource,
            namespace: Some("dev".into()),
            generation: 1,
        },
        name: "api".into(),
        namespace: Some("dev".into()),
        uid: "original".into(),
    };
    let Reply::YamlDraft { edit, yaml, .. } = call(Command::BeginYaml { object }).await? else {
        panic!("Expected an editable draft");
    };
    let changed = yaml.as_str().replace("replicas: 2", "replicas: 3");
    assert_ne!(changed, yaml.as_str());
    let Reply::YamlReview {
        review,
        rows,
        local_only: false,
    } = call(Command::ReviewYaml {
        edit,
        yaml: changed.into(),
    })
    .await?
    else {
        panic!("Expected a dry-run review");
    };
    assert_eq!(rows.len(), 1);
    {
        let trace = server.trace.lock().unwrap();
        let patches: Vec<_> = trace
            .iter()
            .filter(|request| request.method == "PATCH")
            .collect();
        assert_eq!(patches.len(), 1);
        assert!(patches[0]
            .path
            .ends_with("?dryRun=All&fieldValidation=Strict"));
    }
    call(Command::ApplyYaml {
        confirm_local: false,
        review,
    })
    .await
}

pub fn assert_applied(reply: Reply, server: &Server) {
    assert!(matches!(
        reply,
        Reply::YamlResult {
            written: true,
            adjusted: false,
            ..
        }
    ));
    let trace = server.trace.lock().unwrap();
    let persistent_patches: Vec<_> = trace
        .iter()
        .filter(|request| request.method == "PATCH" && !request.path.contains("dryRun="))
        .collect();
    assert_eq!(persistent_patches.len(), 1);
    assert_eq!(persistent_patches[0].body[2]["path"], "/spec/replicas");
}
