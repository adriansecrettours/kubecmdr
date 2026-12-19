use kubecmdr_core::*;
use kubecmdr_desktop::Desktop;
#[tokio::test]
async fn desktop_launch_is_offline() {
    let home = tempfile::tempdir().unwrap();
    let app = Desktop::new(home.path()).unwrap();
    assert!(matches!(
        app.call(Command::Capabilities).await.unwrap(),
        Reply::Capabilities {
            mode: Mode::Desktop,
            yaml_edits: true,
            port_forwarding,
            ..
        } if port_forwarding == cfg!(target_os = "macos")
    ));
    assert!(
        matches!(app.call(Command::Sources).await.unwrap(),Reply::Sources{accounts,sources} if accounts.is_empty() && sources.is_empty())
    );
    let start = app.call(Command::SignInStart).await;
    if option_env!("KUBECMDR_DESKTOP_OAUTH_JSON").is_some() {
        let Reply::SignInStart { attempt } = start.unwrap() else {
            panic!("expected desktop sign-in");
        };
        assert!(attempt.url.is_empty());
        app.call(Command::SignInCancel {
            attempt: attempt.id,
        })
        .await
        .unwrap();
    } else {
        assert!(start.is_err());
    }
    app.close();
    assert!(app.call(Command::Capabilities).await.is_err());
}

#[tokio::test]
async fn listing_credentials_is_local_and_redacted() {
    let home = tempfile::tempdir().unwrap();
    let endpoint = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    endpoint.set_nonblocking(true).unwrap();
    let config = home.path().join(".kube");
    std::fs::create_dir(&config).unwrap();
    std::fs::write(
        config.join("config"),
        format!(
            r#"
contexts:
- name: synthetic
  context: {{cluster: test, user: test}}
users:
- name: test
  user: {{token: "private-token", refresh_token: "private-refresh"}}
clusters:
- name: test
  cluster: {{server: "https://{}"}}
"#,
            endpoint.local_addr().unwrap()
        ),
    )
    .unwrap();
    let app = Desktop::new(home.path()).unwrap();
    for command in [
        Command::Capabilities,
        Command::Sources,
        Command::LocalChoices,
    ] {
        let listing = matches!(command, Command::Sources);
        let result = app.call(command).await.unwrap();
        if listing {
            let Reply::Sources { sources, .. } = &result else {
                panic!("Expected source list");
            };
            assert_eq!(sources[0].contexts[0].name, "synthetic");
        }
        let reply = serde_json::to_string(&result).unwrap();
        assert!(!reply.contains("refresh_token"));
        assert!(!reply.contains("private-"));
    }
    assert_eq!(
        endpoint.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[tokio::test]
async fn yaml_commands_use_the_native_owner() {
    let home = tempfile::tempdir().unwrap();
    let app = Desktop::new(home.path()).unwrap();
    for wire in [
        serde_json::json!({"type":"reviewYaml","edit":EditId::new(),"yaml":"synthetic"}),
        serde_json::json!({"type":"applyYaml","review":ReviewId::new()}),
    ] {
        let command = serde_json::from_value(wire).unwrap();
        let error = app.call(command).await.unwrap_err();
        assert_eq!(error.code, "invalidConnection");
    }
    app.close();
    let error = app
        .call(Command::ApplyYaml {
            confirm_local: false,
            review: ReviewId::new(),
        })
        .await
        .unwrap_err();
    assert_eq!(error.code, "invalidSession");
}

#[path = "../../crates/server/tests/support/yaml.rs"]
mod yaml;

#[tokio::test]
async fn desktop_yaml_round_trip() {
    let cluster = yaml::deployment(false).await;
    let home = tempfile::tempdir().unwrap();
    yaml::kubeconfig(home.path(), &cluster);
    let app = Desktop::new(home.path()).unwrap();
    let Reply::Sources { sources, .. } = app.call(Command::Sources).await.unwrap() else {
        panic!("Expected kubeconfig sources");
    };
    let reply = yaml::round_trip(
        |command| app.call(command),
        Selection::Local {
            source: sources[0].id,
            context: "synthetic".into(),
        },
        &cluster,
    )
    .await
    .unwrap();
    yaml::assert_applied(reply, &cluster);
    app.close();
}
