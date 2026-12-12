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
            ..
        }
    ));
    assert!(
        matches!(app.call(Command::Sources).await.unwrap(),Reply::Sources{accounts,sources} if accounts.is_empty() && sources.is_empty())
    );
    assert!(app.call(Command::SignInStart).await.is_err());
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
