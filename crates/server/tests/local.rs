#![cfg(target_os = "macos")]
use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
    Router,
};
use kubecmdr_core::{AccountId, AccountRef, ProviderKind};
use kubecmdr_local::{GoogleReference, Profile, References};
use kubecmdr_server::local::{Local, LocalOptions};
use serde_json::{json, Value};
use std::{fs, time::Duration};
use tower::ServiceExt;

const ORIGIN: &str = "http://127.0.0.1:23456";
async fn post(app: &Router, auth: &Value, body: Value) -> (StatusCode, Value) {
    let mut req = Request::post(if auth.is_null() {
        "/api/v1/launch"
    } else {
        "/api/v1/call"
    })
    .header("host", "127.0.0.1:23456")
    .header("origin", ORIGIN)
    .header("content-type", "application/json");
    if let Some(token) = auth["token"].as_str() {
        req = req
            .header("authorization", format!("Bearer {token}"))
            .header("x-kubecmdr-csrf", auth["csrf"].as_str().unwrap());
    }
    let res = app
        .clone()
        .oneshot(req.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    (
        res.status(),
        serde_json::from_slice(&to_bytes(res.into_body(), 65536).await.unwrap())
            .unwrap_or_default(),
    )
}
#[tokio::test(start_paused = true)]
async fn link_is_single_use_and_forget_clears_all_tabs() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".kube")).unwrap();
    let file = home.join("extra");
    let config="contexts: [{name: demo, context: {cluster: c, user: u}}]\nusers: [{name: u, user: {token: synthetic}}]\nclusters: [{name: c, cluster: {server: 'https://example.invalid'}}]";
    fs::write(&file, config).unwrap();
    fs::write(home.join(".kube/config"), config).unwrap();
    let id = AccountId::new();
    Profile::LocalServer
        .save(
            home,
            &References {
                accounts: vec![GoogleReference {
                    account: AccountRef {
                        id,
                        label: "demo".into(),
                        provider: ProviderKind::Adc,
                    },
                    subject: "fake".into(),
                    path: None,
                    client_id: None,
                }],
                ..Default::default()
            },
        )
        .unwrap();
    assert!(Local::new(
        home,
        ORIGIN,
        LocalOptions {
            kubeconfig: Some(home.join("missing")),
            ..Default::default()
        }
    )
    .is_err());
    let local = Local::new(
        home,
        ORIGIN,
        LocalOptions {
            kubeconfig: Some(file),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(!Profile::Desktop.path(home).exists());
    let app = local.router();
    let stale = json!({"link":local.issue().unwrap()});
    tokio::time::advance(Duration::from_secs(60)).await;
    assert_eq!(post(&app, &Value::Null, stale).await.0, 401);
    let link = json!({"link":local.issue().unwrap()});
    let (status, a) = post(&app, &Value::Null, link.clone()).await;
    assert_eq!(status, 200);
    assert_eq!(post(&app, &Value::Null, link).await.0, 401);
    let (_, b) = post(&app, &Value::Null, json!({"link":local.issue().unwrap()})).await;
    assert_ne!(a["token"], b["token"]);
    let sources = json!({"type":"sources"});
    assert_eq!(post(&app, &json!({}), sources.clone()).await.0, 401);
    let list = post(&app, &a, sources.clone()).await.1;
    assert_eq!(list["sources"].as_array().unwrap().len(), 2);
    assert_ne!(list["sources"][0]["id"], list["sources"][1]["id"]);
    let mut connections = vec![];
    for (i, tab) in [&a, &b].iter().enumerate() {
        let (status,r)=post(&app,tab,json!({"type":"connect","selection":{"type":"local","source":list["sources"][i]["id"],"context":"demo"}})).await;
        assert_eq!(status, 200, "{r}");
        connections.push(json!({"type":"disconnect","connection":r["connection"]}));
    }
    assert_eq!(post(&app, &a, connections[0].clone()).await.0, 200);
    assert_eq!(post(&app, &b, connections[1].clone()).await.0, 200);
    assert_eq!(
        post(&app, &a, json!({"type":"forget","account":id}))
            .await
            .0,
        200
    );
    for tab in [&a, &b] {
        assert_eq!(
            post(&app, tab, sources.clone()).await.1["accounts"],
            json!([])
        );
    }
    local.shutdown();
    assert_eq!(post(&app, &b, sources).await.0, 401);
}
