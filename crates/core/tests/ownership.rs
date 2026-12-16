use kubecmdr_core::*;
use std::sync::Arc;

fn target() -> Target {
    Target::new(
        "https://cluster.example",
        Trust::System,
        Auth::Credential(Arc::new(AccessToken::new("synthetic"))),
    )
    .unwrap()
}

#[test]
fn foreign_and_closed_handles_are_denied() {
    let sessions = Sessions::default();
    let (alice, bob) = (SessionId::new(), SessionId::new());
    let id = sessions.open(alice, target());
    let cancel = sessions.get(alice, id).unwrap().child_token();
    assert!(sessions.get(bob, id).is_err());
    assert!(sessions.close(bob, id).is_err());
    assert!(!cancel.is_cancelled());
    sessions.close(alice, id).unwrap();
    assert!(cancel.is_cancelled());
    assert!(sessions.get(alice, id).is_err());
}

#[test]
fn targets_and_credentials_are_host_only() {
    static_assertions::assert_not_impl_any!(Target: serde::Serialize, std::fmt::Debug);
    static_assertions::assert_not_impl_any!(AccessToken: serde::Serialize, std::fmt::Debug);
    static_assertions::assert_not_impl_any!(Auth: serde::Serialize, std::fmt::Debug);
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/protocol.json")).unwrap();
    fn roundtrip<T: serde::de::DeserializeOwned + serde::Serialize>(value: &serde_json::Value) {
        let dto: T = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(dto).unwrap(), *value);
    }
    roundtrip::<Command>(&fixture["command"]);
    roundtrip::<Reply>(&fixture["reply"]);
    roundtrip::<Subscription>(&fixture["subscription"]);
    roundtrip::<Frame>(&fixture["frame"]);
    let mut cmd = fixture["command"].clone();
    cmd["owner"] = "foreign".into();
    assert!(serde_json::from_value::<Command>(cmd).is_err());
}

#[tokio::test]
async fn replacement_cancels_only_its_owner() {
    let sessions = Sessions::default();
    let owner = SessionId::new();
    let old = sessions.open(owner, target());
    let first = sessions.get(owner, old).unwrap();
    let (sender, mut feed) = Feed::channel(first.child_token());
    let current = sessions.open(owner, target());
    assert!(sessions.close(owner, old).is_err());
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(1), feed.recv())
            .await
            .unwrap()
            .is_none()
    );
    assert!(sender.is_closed());
    let active = sessions.get(owner, current).unwrap();
    let token = active.child_token();
    drop(Feed::channel(token.clone()));
    assert!(token.is_cancelled());
    assert!(!active.child_token().is_cancelled());
    sessions.close_owner(owner);
    assert!(active.child_token().is_cancelled());
}

#[test]
fn rejects_unsafe_endpoints() {
    for url in [
        "http://example.org",
        "https://user:pass@example.org",
        "https://example.org?token=test",
        "https://example.org#fragment",
        "file:///tmp",
    ] {
        assert!(Target::new(url, Trust::System, target().auth).is_err());
    }
}

struct Fake;
#[async_trait::async_trait]
impl Provider for Fake {
    async fn resolve(&self, _: &Selection) -> KResult<Target> {
        Ok(target())
    }
}
#[tokio::test]
async fn hosted_blocks_local_providers_and_views_match_group() {
    let mut registry = Registry::new(Mode::Hosted);
    for kind in [ProviderKind::Kubeconfig, ProviderKind::Adc] {
        assert!(registry.register(kind, Arc::new(Fake)).is_err());
    }
    registry
        .register(ProviderKind::Google, Arc::new(Fake))
        .unwrap();
    assert!(registry
        .resolve(&Selection::Local {
            source: SourceId::new(),
            context: "dev".into()
        })
        .await
        .is_err());
    assert_eq!(registry.view("", "Pod"), "Workloads");
    assert_eq!(registry.view("apps", "Deployment"), "Workloads");
    assert_eq!(registry.view("", "Node"), "Cluster");
    registry.register_view("", "Pod", "pods");
    assert_eq!(registry.view("", "Pod"), "pods");
    assert_eq!(registry.view("example.org", "Pod"), "generic");
}

#[test]
fn adapter_applies_snapshot_before_projection() {
    let input:ModelInput=serde_json::from_value(serde_json::json!({
 "state":{}, "query":{}, "change":{"type":"snapshot","generation":1,"resourceVersion":"rv","objects":[{"metadata":{"name":"pod","uid":"uid"}}]}
 })).unwrap();
    let output = serde_json::to_value(project(input)).unwrap();
    assert_eq!(output["state"]["resourceVersion"], "rv");
    assert_eq!(output["rows"][0]["name"], "pod");
}

#[test]
fn pod_metrics_contract_is_closed_and_nullable() {
    use serde_json::{from_value, json, to_value};
    let mut request = json!({"type":"podMetrics","object":{
        "view":{"connection":ConnectionId::new(),"resource":ResourceId::new(),"namespace":null,"generation":7},
        "namespace":"prod","name":"api","uid":"old"
    }});
    let subscription: Subscription = from_value(request.clone()).unwrap();
    assert_eq!(to_value(subscription).unwrap(), request);
    request["url"] = "/pods".into();
    assert!(from_value::<Subscription>(request).is_err());
    let mut response = json!({"type":"podMetrics","timestamp":null,"partial":false,
        "containers":[{"name":"worker","cpu":0.125,"memory":null}]});
    let payload: Payload = from_value(response.clone()).unwrap();
    assert_eq!(to_value(payload).unwrap(), response);
    response["containers"][0]["raw"] = "private".into();
    assert!(from_value::<Payload>(response).is_err());
}

#[test]
fn history_uses_connection_scoped_requests_and_nullable_samples() {
    use serde_json::json;
    let view = json!({"connection": ConnectionId::new(), "generation": 7});
    let request = json!({"type":"clusterHistory", "view":view});
    let decoded: Subscription = serde_json::from_value(request.clone()).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), request);
    assert!(serde_json::from_value::<Subscription>(json!({
        "type":"clusterHistory","view":view,"project":"untrusted"
    }))
    .is_err());
    let mut pod = json!({"type":"podHistory","object":{
        "view":{"connection":ConnectionId::new(),"resource":ResourceId::new(),"namespace":null,"generation":7},
        "namespace":"prod","name":"api","uid":"old"
    }});
    let decoded: Subscription = serde_json::from_value(pod.clone()).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), pod);
    pod["object"]["createdMs"] = 0.into();
    assert!(serde_json::from_value::<Subscription>(pod).is_err());
    let payload = json!({"type":"metricHistory","end":120000,"points":[
        {"timestamp":60000,"cpu":0.0,"memory":null,"ready":null}
    ],"partial":true});
    let decoded: Payload = serde_json::from_value(payload.clone()).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), payload);
}

#[test]
fn legacy_log_request_defaults_to_current_instance() {
    let request = serde_json::json!({
        "type":"podLogs", "container":"worker", "follow":true,
        "object":{"name":"api","namespace":"prod","uid":"old","view":{
            "connection":ConnectionId::new(),"resource":ResourceId::new(),
            "namespace":"prod","generation":9
        }}
    });
    assert!(matches!(
        serde_json::from_value::<Subscription>(request).unwrap(),
        Subscription::PodLogs {
            previous: false,
            ..
        }
    ));
}

#[test]
fn forwarding_has_no_bind_address_or_url() {
    use serde_json::json;
    let cmd = json!({"type":"startForward","object":{"view":{"connection":ConnectionId::new(),"resource":ResourceId::new(),"namespace":null,"generation":1},"namespace":"app","uid":"uid","name":"api"},"remote":80,"local":null,"scheme":"http"});
    assert!(serde_json::from_value::<Command>(cmd.clone()).is_ok());
    for (field, value) in [
        ("bind", json!("0.0.0.0")),
        ("url", json!("http://example.test")),
        ("local", json!(65536)),
        ("local", json!(1.5)),
        ("scheme", json!("file")),
    ] {
        let mut bad = cmd.clone();
        bad[field] = value;
        assert!(serde_json::from_value::<Command>(bad).is_err());
    }
}

#[tokio::test]
async fn oidc_owner_generation_revokes_handles_and_queued_frames() {
    let sessions = Sessions::default();
    let owner = SessionId::new();
    let mut first = target();
    let generation = tokio_util::sync::CancellationToken::new();
    first.bind_generation(&generation);
    let id = sessions.open(owner, first);
    let signal = sessions.get(owner, id).unwrap().child_token();
    let (tx, mut feed) = Feed::channel(signal.clone());
    tx.send(Err(AppError::new("late", "test", "late", false)))
        .await
        .unwrap();
    generation.cancel();
    assert!(signal.is_cancelled());
    assert!(sessions.get(owner, id).is_err());
    assert!(feed.recv().await.is_none());
}

#[test]
fn oidc_owner_commands_deny_arbitrary_input() {
    let source = SourceId::new();
    let mut value = serde_json::to_value(Command::OidcBegin {
        snapshot: "displayed".into(),
        source,
        context: "one".into(),
    })
    .unwrap();
    assert_eq!(value["type"], "oidcBegin");
    value["issuer"] = "https://other.invalid".into();
    assert!(serde_json::from_value::<Command>(value).is_err());
    assert_eq!(
        serde_json::to_value(OidcState::NoRefresh).unwrap(),
        "noRefresh"
    );
}
