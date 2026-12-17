#![cfg(any(target_os = "macos", windows))]
use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
    Router,
};
use kubecmdr_core::{
    AccountId, AccountRef, Command, Frame, Payload, ProviderKind, Reply, Selection,
};
use kubecmdr_local::{GoogleReference, Profile, References};
use kubecmdr_server::local::{Local, LocalOptions};
use serde_json::{json, Value};
use std::{fs, time::Duration};
use tower::ServiceExt;

#[allow(dead_code)]
#[path = "../../../fixtures/cluster/shell_tty.rs"]
mod shell_tty;

const ORIGIN: &str = "http://127.0.0.1:23456";
async fn post(app: &Router, auth: &Value, body: Value) -> (StatusCode, Value) {
    let path = if auth.is_null() {
        "/api/v1/launch"
    } else {
        "/api/v1/call"
    };
    post_to(app, auth, path, body).await
}

async fn post_to(app: &Router, auth: &Value, path: &str, body: Value) -> (StatusCode, Value) {
    post_at(app, ORIGIN, path, auth, body).await
}
async fn post_at(
    app: &Router,
    origin: &str,
    path: &str,
    auth: &Value,
    body: Value,
) -> (StatusCode, Value) {
    let res = send_at(app, origin, path, auth, body).await;
    (
        res.status(),
        serde_json::from_slice(&to_bytes(res.into_body(), 65536).await.unwrap())
            .unwrap_or_default(),
    )
}
async fn send(app: &Router, path: &str, auth: &Value, body: Value) -> axum::response::Response {
    send_at(app, ORIGIN, path, auth, body).await
}
async fn send_at(
    app: &Router,
    origin: &str,
    path: &str,
    auth: &Value,
    body: Value,
) -> axum::response::Response {
    let mut req = Request::post(path)
        .header("host", origin.strip_prefix("http://").unwrap())
        .header("origin", origin)
        .header("content-type", "application/json");
    if let Some(token) = auth["token"].as_str() {
        req = req
            .header("authorization", format!("Bearer {token}"))
            .header("x-kubecmdr-csrf", auth["csrf"].as_str().unwrap());
    }
    app.clone()
        .oneshot(req.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap()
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

#[tokio::test]
async fn local_yaml_review_uses_launch_authentication() {
    let home = tempfile::tempdir().unwrap();
    let local = Local::new(home.path(), ORIGIN, LocalOptions::default()).unwrap();
    let app = local.router();
    let (status, auth) = post(&app, &Value::Null, json!({"link":local.issue().unwrap()})).await;
    assert_eq!(status, 200);
    let (status, capabilities) = post(&app, &auth, json!({"type":"capabilities"})).await;
    assert_eq!(status, 200);
    assert_eq!(capabilities["yamlEdits"], true);

    let review =
        json!({"type":"reviewYaml","edit":kubecmdr_core::EditId::new(),"yaml":"synthetic"});
    let path = "/api/v1/yaml/review";
    let (status, error) = post_to(&app, &auth, path, review.clone()).await;
    assert_eq!(status, 403);
    assert_eq!(error["code"], "invalidConnection");
    assert_eq!(post(&app, &auth, review.clone()).await.0, 400);

    local.shutdown();
    assert_eq!(post_to(&app, &auth, path, review).await.0, 401);
}

#[path = "support/yaml.rs"]
mod yaml;

async fn call_yaml(
    app: &Router,
    auth: &Value,
    command: Command,
) -> Result<Reply, (StatusCode, Value)> {
    let path = if matches!(command, Command::ReviewYaml { .. }) {
        "/api/v1/yaml/review"
    } else {
        "/api/v1/call"
    };
    let (status, body) = post_to(app, auth, path, serde_json::to_value(command).unwrap()).await;
    if status.is_success() {
        Ok(serde_json::from_value(body).unwrap())
    } else {
        Err((status, body))
    }
}

async fn local_yaml_edit(cluster: &yaml::Server) -> Result<Reply, (StatusCode, Value)> {
    let home = tempfile::tempdir().unwrap();
    yaml::kubeconfig(home.path(), cluster);
    let local = Local::new(home.path(), ORIGIN, LocalOptions::default()).unwrap();
    let app = local.router();
    let (status, auth) = post(&app, &Value::Null, json!({"link":local.issue().unwrap()})).await;
    assert_eq!(status, 200);
    let Reply::Sources { sources, .. } = call_yaml(&app, &auth, Command::Sources).await.unwrap()
    else {
        panic!("Expected kubeconfig sources");
    };
    let selection = Selection::Local {
        source: sources[0].id,
        context: "synthetic".into(),
    };
    let result = yaml::round_trip(
        |command| call_yaml(&app, &auth, command),
        selection,
        cluster,
    )
    .await;
    local.shutdown();
    result
}

#[tokio::test]
async fn local_yaml_round_trip() {
    let cluster = yaml::deployment(false).await;
    yaml::assert_applied(local_yaml_edit(&cluster).await.unwrap(), &cluster);
}

#[tokio::test]
async fn local_yaml_round_trip_rejects_replaced_uid() {
    let cluster = yaml::deployment(true).await;
    let (status, error) = local_yaml_edit(&cluster).await.unwrap_err();
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(error["code"], "notFound");
    let trace = cluster.trace.lock().unwrap();
    let patches: Vec<_> = trace
        .iter()
        .filter(|request| request.method == "PATCH")
        .collect();
    assert_eq!(patches.len(), 1);
    assert!(patches[0]
        .path
        .ends_with("?dryRun=All&fieldValidation=Strict"));
}

#[path = "../../engine/tests/support/files.rs"]
mod files;

#[tokio::test]
async fn files_web_gate() {
    let cluster = files::start().await;
    let dir = tempfile::tempdir().unwrap();
    cluster.kubeconfig(dir.path());
    let local = Local::new(dir.path(), ORIGIN, LocalOptions::default()).unwrap();
    let app = local.router();
    let auth = post(&app, &Value::Null, json!({"link":local.issue().unwrap()}))
        .await
        .1;
    let call = |cmd| post(&app, &auth, cmd);
    let list = call(json!({"type":"sources"})).await.1;
    let connection = call(json!({"type":"connect","selection":{"type":"local","source":list["sources"][0]["id"],"context":"demo"}})).await.1["connection"].clone();
    let kinds = call(json!({"type":"kinds","connection":connection}))
        .await
        .1;
    let subscribe = || {
        send(
            &app,
            "/api/v1/subscribe",
            &auth,
            json!({
                "type":"podFiles","action":"preview","container":"worker","path":"/private",
                "object":{"view":{"connection":connection,"resource":kinds["kinds"][0]["id"],"generation":1},"name":"api","uid":"old","namespace":"prod"}
            }),
        )
    };
    let denied = subscribe().await;
    assert_eq!(denied.status(), 403);
    let body = to_bytes(denied.into_body(), 1024).await.unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&body).unwrap()["code"],
        "filesDisabled"
    );
    let exec_before_enable = cluster.exec_count();
    assert_eq!(exec_before_enable, 0);
    assert_eq!(
        call(json!({"type":"fileAccess","connection":connection,"enable":true}))
            .await
            .1["enabled"],
        true
    );
    let stream = subscribe().await;
    assert_eq!(stream.status(), 200);
    let body = to_bytes(stream.into_body(), 1024).await.unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&body).unwrap()["error"]["code"],
        "filesExecDenied"
    );
    assert!(!String::from_utf8_lossy(&body).contains("private"));
    let pending = subscribe().await;
    assert_eq!(pending.status(), 200);
    files::wait_for_marker(&cluster.trace, "pending").await;
    assert_eq!(cluster.exec_count(), 2);
    assert_eq!(
        call(json!({"type":"disconnect","connection":connection}))
            .await
            .0,
        200
    );
    assert_eq!(
        to_bytes(pending.into_body(), 1024).await.unwrap(),
        "{\"resync\":true}\n"
    );
    files::wait_for_marker(&cluster.trace, "closed").await;
    assert_eq!(subscribe().await.status(), 403);
}

#[test]
fn volume_window_invalid_local_image_blocks_startup() {
    let dir = tempfile::tempdir().unwrap();
    Profile::LocalServer
        .save(
            dir.path(),
            &References {
                volume_helper_image: Some("busybox:latest".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(Local::new(dir.path(), ORIGIN, LocalOptions::default()).is_err());
    let image = format!("mirror.test/helper@sha256:{}", "a".repeat(64));
    let path = Profile::LocalServer.path(dir.path());
    fs::write(path, json!({"volumeHelperImage": image}).to_string()).unwrap();
    assert!(Local::new(dir.path(), ORIGIN, LocalOptions::default()).is_ok());
}

#[path = "../../cluster/tests/support/forward.rs"]
mod forward_api;

#[tokio::test]
async fn local_forwarding_requires_csrf_and_stops_on_shutdown() {
    use base64::Engine;
    use forward_api::Reply::*;
    let (target,trace)=forward_api::server(|path|match path{
        "/api/v1"=>Http(200,r#"{"resources":[{"name":"pods","kind":"Pod","namespaced":true,"verbs":["list"]}]}"#.into()),
        "/apis"=>Http(200,r#"{"groups":[]}"#.into()),
        "/api/v1/namespaces/app/pods/api"=>Http(200,r#"{"apiVersion":"v1","kind":"Pod","metadata":{"name":"api","namespace":"app","uid":"uid"},"spec":{"containers":[{"ports":[{"containerPort":80}]}]},"status":{"phase":"Running"}}"#.into()),
        _=>Echo
    }).await;
    let kubecmdr_core::Trust::CaPem(ca) = &target.trust else {
        panic!()
    };
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join(".kube")).unwrap();
    let config = json!({"contexts":[{"name":"demo","context":{"cluster":"c","user":"u"}}],"users":[{"name":"u","user":{"token":"synthetic"}}],"clusters":[{"name":"c","cluster":{"server":target.endpoint().as_str(),"certificate-authority-data":base64::engine::general_purpose::STANDARD.encode(ca)}}]});
    fs::write(dir.path().join(".kube/config"), config.to_string()).unwrap();
    let local = Local::new(dir.path(), ORIGIN, LocalOptions::default()).unwrap();
    let app = local.router();
    let auth = post(&app, &Value::Null, json!({"link":local.issue().unwrap()}))
        .await
        .1;
    let call = |cmd| post(&app, &auth, cmd);
    assert_eq!(
        call(json!({"type":"capabilities"})).await.1["portForwarding"],
        true
    );
    let source = call(json!({"type":"sources"})).await.1["sources"][0]["id"].clone();
    let connection = call(
        json!({"type":"connect","selection":{"type":"local","source":source,"context":"demo"}}),
    )
    .await
    .1["connection"]
        .clone();
    let resource = call(json!({"type":"kinds","connection":connection}))
        .await
        .1["kinds"][0]["id"]
        .clone();
    let start = json!({"type":"startForward","object":{"view":{"connection":connection,"resource":resource,"namespace":null,"generation":1},"namespace":"app","uid":"uid","name":"api"},"remote":80,"local":null,"scheme":"http"});
    let before = trace.paths();
    let mut bad = auth.clone();
    bad["csrf"] = json!("bad");
    assert_eq!(post(&app, &bad, start.clone()).await.0, 403);
    assert_eq!(trace.paths(), before);
    let (status, res) = call(start.clone()).await;
    assert_eq!(status, 200, "{res}");
    let list = call(json!({"type":"listForwards","connection":connection}))
        .await
        .1;
    assert_eq!(list["items"][0], res["forward"]);
    let stopped =
        call(json!({"type":"stopForward","connection":connection,"id":res["forward"]["id"]}))
            .await
            .1;
    assert_eq!(stopped["items"], json!([]));
    let port = call(start).await.1["forward"]["local"].as_u64().unwrap() as u16;
    local.shutdown();
    tokio::time::timeout(Duration::from_secs(2), async {
        while tokio::net::TcpListener::bind(("127.0.0.1", port))
            .await
            .is_err()
        {
            tokio::task::yield_now().await
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn layout_survives_port_changes_and_requires_a_valid_tab() {
    let dir = tempfile::tempdir().unwrap();
    let start = |origin: &str| Local::new(dir.path(), origin, LocalOptions::default()).unwrap();
    let local = start(ORIGIN);
    let app = local.router();
    let (_, auth) = post(&app, &Value::Null, json!({"link":local.issue().unwrap()})).await;
    let path = "/api/v1/layout";
    let change = json!({"open":false});
    assert_eq!(
        post_at(&app, ORIGIN, path, &Value::Null, change.clone())
            .await
            .0,
        401
    );
    let mut wrong = auth.clone();
    wrong["csrf"] = json!("invalid");
    assert_eq!(
        post_at(&app, ORIGIN, path, &wrong, change.clone()).await.0,
        403
    );
    for update in [
        change,
        json!({"sidebar":310}),
        json!({"overlay":240}),
        json!({"details":720}),
    ] {
        assert_eq!(post_at(&app, ORIGIN, path, &auth, update).await.0, 204);
    }
    for bad in [
        json!({"sidebar":999}),
        json!({"token":"invalid"}),
        json!({"open":1}),
    ] {
        assert!(post_at(&app, ORIGIN, path, &auth, bad)
            .await
            .0
            .is_client_error());
    }
    local.shutdown();
    let origin = "http://127.0.0.1:34567";
    let next = start(origin);
    let app = next.router();
    let launch = || json!({"link":next.issue().unwrap()});
    let (_, tab) = post_at(&app, origin, "/api/v1/launch", &Value::Null, launch()).await;
    assert_eq!(
        tab["layout"],
        json!({"open":false,"sidebar":310,"overlay":240,"details":720})
    );
    assert_eq!(
        post_at(&app, origin, path, &tab, json!({"details":null}))
            .await
            .0,
        204
    );
    let (_, tab) = post_at(&app, origin, "/api/v1/launch", &Value::Null, launch()).await;
    assert!(tab["layout"]["details"].is_null());
    assert_eq!(tab["layout"]["sidebar"], 310);
    assert!(!Profile::Desktop.path(dir.path()).exists());
}

#[tokio::test]
async fn shell_authenticated_post() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use futures_util::StreamExt;
    use tokio::time::timeout;

    let mut api = shell_tty::start(vec![shell_tty::Tty::Echo; 2]).await;
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config");
    fs::write(
        &config,
        format!(
            "contexts: [{{name: demo, context: {{cluster: c, user: u}}}}]\nusers: [{{name: u, user: {{token: synthetic}}}}]\nclusters: [{{name: c, cluster: {{server: '{}', certificate-authority-data: '{}'}}}}]",
            api.endpoint, STANDARD.encode(&api.cert),
        ),
    )
    .unwrap();
    let local = Local::new(
        dir.path(),
        ORIGIN,
        LocalOptions {
            kubeconfig: Some(config),
            ..Default::default()
        },
    )
    .unwrap();
    let app = local.router();
    let (_, auth) = post(&app, &Value::Null, json!({"link":local.issue().unwrap()})).await;
    let (_, foreign) = post(&app, &Value::Null, json!({"link":local.issue().unwrap()})).await;
    let (_, sources) = post(&app, &auth, json!({"type":"sources"})).await;
    let (status, connected) = post(
        &app, &auth, json!({"type":"connect","selection":{"type":"local","source":sources["sources"][0]["id"],"context":"demo"}}),
    ).await;
    assert_eq!(status, 200, "{connected}");
    let connection = &connected["connection"];
    let (_, kinds) = post(&app, &auth, json!({"type":"kinds","connection":connection})).await;
    let shell_request = json!({"type":"podShell","container":"worker","object":{
        "view":{"connection":connection,"resource":kinds["kinds"][0]["id"],"namespace":"prod","generation":7},
        "namespace":"prod","name":"api","uid":"old"
    }});
    let subscribe = |auth| {
        send_at(
            &app,
            ORIGIN,
            "/api/v1/subscribe",
            auth,
            shell_request.clone(),
        )
    };
    assert_eq!(subscribe(&Value::Null).await.status(), 401);
    let mut bad = auth.clone();
    bad["csrf"] = json!("wrong");
    assert_eq!(subscribe(&bad).await.status(), 403);

    for id in 0..2 {
        let response = subscribe(&auth).await;
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["content-type"], "application/x-ndjson");
        let mut body = response.into_body().into_data_stream();
        let data = timeout(Duration::from_secs(2), body.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let ready: Frame = serde_json::from_slice(&data).unwrap();
        assert_eq!((ready.generation, ready.sequence), (7, 1));
        assert!(matches!(ready.payload, Payload::ShellReady));
        let shell = ready.subscription;
        let resize = json!({"type":"shellResize","connection":connection,"shell":shell,"cols":100,"rows":25});
        let close = json!({"type":"shellClose","connection":connection,"shell":shell});
        let input = |bytes: &[u8]| json!({"type":"shellInput","connection":connection,"shell":shell,"data":STANDARD.encode(bytes)});
        assert_eq!(post(&app, &foreign, input(b"x")).await.0, 403);
        assert_eq!(
            post(&app, &auth, resize).await,
            (StatusCode::OK, json!({"type":"shellAck"}))
        );
        let (observed, size) = timeout(Duration::from_secs(2), api.received.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(observed, id);
        assert!(size.starts_with(b"\x04"));
        if id == 0 {
            assert_eq!(
                post(&app, &auth, input(b"ok")).await,
                (StatusCode::OK, json!({"type":"shellAck"}))
            );
            let data = timeout(Duration::from_secs(2), body.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            let frame: Frame = serde_json::from_slice(&data).unwrap();
            assert_eq!((frame.sequence, frame.subscription), (2, shell));
            assert!(
                matches!(frame.payload, Payload::ShellOutput { data } if STANDARD.decode(&data).unwrap() == b"ok")
            );
            assert_eq!(post(&app, &auth, input(b"exit")).await.0, 200);
            let mut next = 3;
            let mut exited = false;
            loop {
                let data = timeout(Duration::from_secs(2), body.next())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                let frame: Frame = serde_json::from_slice(&data).unwrap();
                assert_eq!(
                    (frame.sequence, frame.subscription, frame.generation),
                    (next, shell, 7)
                );
                next += 1;
                match frame.payload {
                    Payload::ShellOutput { .. } => assert!(!exited),
                    Payload::ShellExit { code } => {
                        assert!(!exited);
                        assert_eq!(code, Some(0));
                        exited = true;
                    }
                    Payload::End => {
                        assert!(exited);
                        break;
                    }
                    other => panic!("unexpected shell frame {other:?}"),
                }
            }
            assert!(exited);
            assert_eq!(api.received.recv().await.unwrap(), (id, b"\x00ok".to_vec()));
            assert_eq!(
                api.received.recv().await.unwrap(),
                (id, b"\x00exit".to_vec())
            );
        } else {
            assert_eq!(
                post(&app, &auth, close.clone()).await,
                (StatusCode::OK, json!({"type":"shellAck"}))
            );
        }
        assert_eq!(
            timeout(Duration::from_secs(2), api.closed.recv())
                .await
                .unwrap(),
            Some(id)
        );
        assert_eq!(post(&app, &auth, close).await.0, 403);
    }
}

#[path = "../../local/tests/support/oidc.rs"]
mod oidc;

#[tokio::test]
async fn oidc_hosts_two_tabs() {
    let f = oidc::Fixture::new().await;
    let local = std::sync::Arc::new(Local::from_host(
        ORIGIN,
        f.host(Profile::LocalServer),
        Default::default(),
        kubecmdr_local::LocalLayout::load(f.home.path()),
    ));
    let app = local.router();
    let launch = || post(&app, &Value::Null, json!({"link":local.issue().unwrap()}));
    let a = launch().await.1;
    let b = launch().await.1;
    let call = async |other: bool, cmd| {
        let (status, reply) = post(&app, if other { &b } else { &a }, cmd).await;
        assert_eq!(
            status,
            if reply.get("code").is_some() {
                403
            } else {
                200
            }
        );
        reply
    };
    f.exercise(Profile::LocalServer, call, true).await;
    local.shutdown();
}

#[tokio::test]
async fn oidc_hosts_revocation_closes_live_and_verifying_shells() {
    use futures_util::StreamExt;
    use tokio::time::timeout;

    let mut api = shell_tty::start(vec![
        shell_tty::Tty::Echo,
        shell_tty::Tty::BlockVerification,
    ])
    .await;
    let f = oidc::Fixture::new().await;
    let file = f.home.path().join(".kube/config");
    fs::write(f.home.path().join(".kube/cluster.crt"), api.cert).unwrap();
    let source_file = fs::read_to_string(&file).unwrap();
    let original = source_file
        .split_once("server: ")
        .unwrap()
        .1
        .split_once(',')
        .unwrap()
        .0;
    let config = source_file.replace(original, &api.endpoint);
    fs::write(&file, &config).unwrap();
    let local = std::sync::Arc::new(Local::from_host(
        ORIGIN,
        f.host(Profile::LocalServer),
        Default::default(),
        kubecmdr_local::LocalLayout::load(f.home.path()),
    ));
    let app = local.router();
    let auth = post(&app, &Value::Null, json!({"link":local.issue().unwrap()}))
        .await
        .1;
    let call = |cmd| post(&app, &auth, cmd);
    let list = call(json!({"type":"sources"})).await.1;
    let source = &list["sources"][0]["id"];
    let (_, connected) = call(
        json!({"type":"connect","selection":{"type":"local","source":source,"context":"team"}}),
    )
    .await;
    let connection = &connected["connection"];
    let kinds = call(json!({"type":"kinds","connection":connection}))
        .await
        .1;
    let object = json!({"view":{"connection":connection,"resource":kinds["kinds"][0]["id"],"namespace":"prod","generation":1},"namespace":"prod","name":"api","uid":"old"});
    let shell = || {
        send(
            &app,
            "/api/v1/subscribe",
            &auth,
            json!({"type":"podShell","container":"worker","object":object}),
        )
    };
    let limit = Duration::from_secs(3);
    let mut live = shell().await.into_body().into_data_stream();
    let frame = timeout(limit, live.next()).await.unwrap().unwrap().unwrap();
    let ready: Frame = serde_json::from_slice(&frame).unwrap();
    assert!(matches!(ready.payload, Payload::ShellReady));
    let verifying = shell().await;
    assert_eq!(verifying.status(), 200);
    timeout(limit, api.verifying.notified()).await.unwrap();

    // Keep both HTTP bodies open. Only the identity change should stop the sockets.
    fs::write(&file, config.replace("expired-marker", "external-marker")).unwrap();
    let status = call(json!({"type":"oidcInfo","source":source,"context":"team"}))
        .await
        .1;
    assert_eq!(status["state"], "reconnect");
    let mut closed = vec![];
    for _ in 0..2 {
        closed.push(timeout(limit, api.closed.recv()).await.unwrap().unwrap());
    }
    closed.sort();
    assert_eq!(closed, vec![0, 1]);
    let input = json!({"type":"shellInput","connection":connection,"shell":ready.subscription,"data":"eA=="});
    assert_eq!(call(input).await.0, 403);
    assert!(api.received.try_recv().is_err());
    assert_eq!(f.grants(), 1);
    local.shutdown();
}
