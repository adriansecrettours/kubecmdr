// One scenario for the Tauri command handler and authenticated local web calls.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use http_body_util::{BodyExt, Full};
use hyper::{body::Bytes, server::conn::http1, service::service_fn, Response};
use hyper_util::rt::TokioIo;
use kubecmdr_core::{AccountId, AppError, KResult};
use kubecmdr_local::{Keychain, LocalHost, OidcBrowser, Profile};
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};
use tokio_rustls::{rustls, TlsAcceptor};
use url::Url;

#[derive(Default)]
struct Services {
    keys: Mutex<HashMap<AccountId, Vec<u8>>>,
    denied: AtomicBool,
    fail_save: AtomicBool,
    browser: Mutex<Option<Url>>,
}
impl Keychain for Services {
    fn get(&self, id: AccountId) -> KResult<Vec<u8>> {
        if self.denied.load(SeqCst) {
            return Err(AppError::new("keychain", "credentials", "Denied", false));
        }
        self.keys
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or_else(|| AppError::new("keychainMissing", "credentials", "Missing", false))
    }
    fn put(&self, id: AccountId, data: &[u8]) -> KResult<()> {
        if self.fail_save.load(SeqCst) {
            return Err(AppError::new("keychain", "credentials", "Denied", false));
        }
        self.keys.lock().unwrap().insert(id, data.to_vec());
        Ok(())
    }
    fn delete(&self, id: AccountId) -> KResult<()> {
        self.keys.lock().unwrap().remove(&id);
        Ok(())
    }
}
impl OidcBrowser for Services {
    fn open(&self, url: &Url) -> KResult<()> {
        *self.browser.lock().unwrap() = Some(url.clone());
        Ok(())
    }
}

struct Endpoint {
    requests: Vec<String>,
    routes: HashMap<String, Value>,
    bearer: String,
    pause: Option<Arc<tokio::sync::Barrier>>,
}
type Server = Arc<Mutex<Endpoint>>;

async fn serve(ca: &Path) -> (String, Server) {
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("https://{}", socket.local_addr().unwrap());
    let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    fs::write(ca, cert.cert.pem()).unwrap();
    #[allow(deprecated)] // Match the workspace ring TLS backend in the test server.
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_no_client_auth()
    .with_single_cert(
        vec![cert.cert.der().clone()],
        rustls::pki_types::PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der()).into(),
    )
    .unwrap();
    let tls = TlsAcceptor::from(Arc::new(config));
    let state = Arc::new(Mutex::new(Endpoint {
        requests: vec![],
        routes: HashMap::new(),
        bearer: String::new(),
        pause: None,
    }));
    let shared = state.clone();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = socket.accept().await {
            let tls = tls.clone();
            let state = shared.clone();
            tokio::spawn(async move {
                let Ok(stream) = tls.accept(tcp).await else {
                    return;
                };
                let service = service_fn(move |request: hyper::Request<hyper::body::Incoming>| {
                    let state = state.clone();
                    async move {
                        let (parts, body) = request.into_parts();
                        let form = body.collect().await?.to_bytes();
                        let (status, data, pause) = {
                            let mut endpoint = state.lock().unwrap();
                            let path = parts.uri.path();
                            endpoint
                                .requests
                                .push(format!("{path} {}", String::from_utf8_lossy(&form)));
                            let allowed = endpoint.bearer.is_empty()
                                || parts
                                    .headers
                                    .get("authorization")
                                    .is_some_and(|v| v == endpoint.bearer.as_str());
                            let data = endpoint.routes.get(path);
                            let status = if !allowed {
                                401
                            } else if data.is_none() {
                                404
                            } else {
                                200
                            };
                            (
                                status,
                                data.unwrap_or(&Value::Null).to_string(),
                                endpoint.pause.take(),
                            )
                        };
                        if let Some(pause) = pause {
                            pause.wait().await;
                            pause.wait().await;
                        }
                        Ok::<_, hyper::Error>(
                            Response::builder()
                                .status(status)
                                .header("content-type", "application/json")
                                .body(Full::new(Bytes::from(data)))
                                .unwrap(),
                        )
                    }
                });
                let _ = http1::Builder::new()
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            });
        }
    });
    (url, state)
}

pub struct Fixture {
    pub home: tempfile::TempDir,
    services: Arc<Services>,
    issuer: Server,
    cluster: Server,
    key: Ed25519KeyPair,
    url: String,
    original: String,
    rotated: String,
}

impl Fixture {
    pub async fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".kube");
        fs::create_dir(&dir).unwrap();
        let (api, cluster) = serve(&dir.join("cluster.crt")).await;
        let (url, issuer) = serve(&dir.join("issuer.crt")).await;
        let key = Ed25519KeyPair::from_pkcs8(
            Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new())
                .unwrap()
                .as_ref(),
        )
        .unwrap();
        issuer.lock().unwrap().routes.extend([
            ("/.well-known/openid-configuration".into(),json!({
                "issuer":url,
                "authorization_endpoint":format!("{url}/authorize"),
                "token_endpoint":format!("{url}/token"),
                "jwks_uri":format!("{url}/keys"),
                "id_token_signing_alg_values_supported":["EdDSA"],
                "token_endpoint_auth_methods_supported":["none"]
            })),
            ("/keys".into(),json!({"keys":[{"kty":"OKP","crv":"Ed25519","kid":"test","x":B64.encode(key.public_key().as_ref())}]})),
        ]);
        cluster.lock().unwrap().routes.extend([
            (
                "/api/v1".into(),
                serde_json::from_str(include_str!("../../../../fixtures/cluster/core.json"))
                    .unwrap(),
            ),
            ("/apis".into(), json!({"groups":[]})),
            ("/api/v1/namespaces/prod/pods/api".into(),
             json!({"kind":"Pod","apiVersion":"v1","metadata":{"uid":"old","name":"api","namespace":"prod","annotations":{"note":"stale-marker"}}})) ,
        ]);
        let original = format!(
            r#"apiVersion: v1
kind: Config
current-context: team
contexts:
- {{name: team, context: {{cluster: a, user: u}}}}
- {{name: alternate, context: {{cluster: a, user: u}}}}
clusters:
- {{name: a, cluster: {{server: {api}, certificate-authority: cluster.crt}}}}
users:
- name: u
  user:
    auth-provider:
      name: oidc
      config:
        idp-issuer-url: {url}
        client-id: test
        idp-certificate-authority: issuer.crt
        id-token: "expired-marker" # preserve
        refresh-token: "imported-marker"
"#
        );
        for file in ["config", "secondary"] {
            fs::write(dir.join(file), &original).unwrap();
        }
        let mut f = Self {
            home,
            services: Arc::default(),
            issuer,
            cluster,
            key,
            url,
            original,
            rotated: String::new(),
        };
        f.rotated = f.issue("alice", None);
        f
    }
    fn issue(&self, sub: &str, nonce: Option<&str>) -> String {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let claims =
            json!({"iss":self.url,"sub":sub,"aud":"test","iat":now,"exp":now+3600,"nonce":nonce});
        let data = format!(
            "{}.{}",
            B64.encode(br#"{"alg":"EdDSA","kid":"test"}"#),
            B64.encode(claims.to_string())
        );
        let id = format!("{data}.{}", B64.encode(self.key.sign(data.as_bytes())));
        self.issuer.lock().unwrap().routes.insert(
            "/token".into(),
            json!({"id_token":id,"refresh_token":"rotated-marker","access_token":"unused-marker"}),
        );
        self.cluster.lock().unwrap().bearer = format!("Bearer {id}");
        id
    }
    pub fn host(&self, profile: Profile) -> LocalHost {
        let host = LocalHost::with_services(
            profile,
            self.home.path(),
            self.services.clone(),
            self.services.clone(),
        )
        .unwrap();
        host.add_kubeconfig(self.home.path().join(".kube/secondary"))
            .unwrap();
        host
    }
    pub fn grants(&self) -> usize {
        self.issuer
            .lock()
            .unwrap()
            .requests
            .iter()
            .filter(|r| r.starts_with("/token "))
            .count()
    }
    pub fn check_private(&self) {
        assert!(
            fs::read_to_string(self.home.path().join(".kube/config")).unwrap() == self.original
        );
    }
    #[allow(dead_code)] // Only the two host crates have a command dispatcher.
    pub async fn exercise(
        &self,
        profile: Profile,
        dispatch: impl AsyncFn(bool, Value) -> Value,
        two_tabs: bool,
    ) {
        let safe = |s: &str| {
            assert!(
                !s.contains("-marker")
                    && !s.contains(&B64.encode(br#"{"alg":"EdDSA","kid":"test"}"#))
                    && !s.contains("code_challenge")
                    && !s.contains("redirect_uri")
            )
        };
        let call = async |other, cmd| {
            let reply = dispatch(other, cmd).await;
            safe(&reply.to_string());
            reply
        };
        let sources = call(false, json!({"type":"sources"})).await;
        let source = &sources["sources"][0]["id"];
        let secondary = &sources["sources"][1]["id"];
        assert_eq!(sources["sources"][0]["label"], "config");
        assert_eq!(sources["sources"][1]["label"], "secondary");
        let selection = |source: &Value| json!({"type":"local","source":source,"context":"team"});
        let connect = |source: &Value| json!({"type":"connect","selection":selection(source)});
        let info = |source: &Value| json!({"type":"oidcInfo","source":source,"context":"team"});
        let kinds = async |connection: Value| {
            let reply = call(false, json!({"type":"kinds","connection":connection})).await;
            assert_eq!(reply["type"], "kinds", "{reply}");
            reply["kinds"]
                .as_array()
                .unwrap()
                .iter()
                .find(|k| k["kind"] == "Pod")
                .unwrap()["id"]
                .clone()
        };
        let status = call(false, info(source)).await;
        assert_eq!(
            status["share"], false,
            "OIDC info error: {}",
            status["code"]
        );
        assert!(self.issuer.lock().unwrap().requests.is_empty());
        let reply = if two_tabs {
            let (a, b) = tokio::join!(call(false, connect(source)), call(true, connect(source)));
            assert_eq!(b["oidc"], true, "{b}");
            assert_ne!(a["connection"], b["connection"]);
            a
        } else {
            self.services.fail_save.store(true, SeqCst);
            assert_eq!(call(false, connect(source)).await["code"], "oidcUnsaved");
            assert_eq!(self.grants(), 1);
            self.services.fail_save.store(false, SeqCst);
            let retry = json!({"type":"oidcRetrySave","source":source,"context":"team"});
            assert_eq!(call(false, retry).await["type"], "oidcDone");
            assert_eq!(self.grants(), 1);
            assert!(self.cluster.lock().unwrap().requests.is_empty());
            call(false, connect(source)).await
        };
        assert_eq!(reply["oidc"], true, "{reply}");
        kinds(reply["connection"].clone()).await;
        assert_eq!(self.grants(), 1);
        assert!(self
            .issuer
            .lock()
            .unwrap()
            .requests
            .iter()
            .any(|r| r.contains("refresh_token=imported-marker")));
        self.check_private();
        assert_eq!(
            call(
                false,
                json!({"type":"saveConnection","selection":selection(source),"label":"Team"})
            )
            .await["type"],
            "saved"
        );
        let saved = call(false, json!({"type":"localChoices"})).await;
        let reconnect = json!({"type":"connect","selection":saved["saved"][0]["selection"]});
        assert_eq!(call(false, reconnect.clone()).await["oidc"], true);
        self.services.denied.store(true, SeqCst);
        assert_eq!(call(false, reconnect).await["code"], "keychain");
        self.services.denied.store(false, SeqCst);
        assert_eq!(self.grants(), 1);
        self.check_private();

        let status = call(false, info(secondary)).await;
        assert_eq!(status["eligible"], true, "{status}");
        let consent =
            json!({"type":"oidcSet","source":secondary,"expected":status["revision"],"share":true});
        assert_eq!(call(false, consent).await["type"], "oidcDone");
        assert_eq!(call(two_tabs, info(secondary)).await["share"], true);
        assert_eq!(call(false, info(source)).await["share"], false);
        assert_eq!(call(false, connect(secondary)).await["oidc"], true);
        assert_eq!(self.grants(), 2);
        let path = self.home.path().join(".kube/secondary");
        let expected = self
            .original
            .replace("expired-marker", &self.rotated)
            .replace("imported-marker", "rotated-marker");
        assert!(fs::read_to_string(&path).unwrap() == expected);
        self.check_private();

        fs::write(
            &path,
            self.original.replace(
                "    auth-provider:",
                "    exec: {command: never-run-marker}\n    auth-provider:",
            ),
        )
        .unwrap();
        assert_eq!(
            call(false, connect(secondary)).await["code"],
            "unsupported_auth"
        );
        fs::write(
            &path,
            self.original
                .replace("        refresh-token: \"imported-marker\"\n", ""),
        )
        .unwrap();
        assert_eq!(call(false, connect(secondary)).await["code"], "oidcLogin");
        assert!(self.services.browser.lock().unwrap().is_none());
        let snapshot = call(false, info(secondary)).await["snapshot"].clone();
        let begin =
            json!({"type":"oidcBegin","source":secondary,"context":"team","snapshot":snapshot});
        let ca = self.home.path().join(".kube/issuer.crt");
        let trusted = fs::read(&ca).unwrap();
        fs::copy(self.home.path().join(".kube/cluster.crt"), &ca).unwrap();
        assert_eq!(call(false, begin.clone()).await["code"], "oidcFileChanged");
        assert!(self.services.browser.lock().unwrap().is_none());
        fs::write(ca, trusted).unwrap();
        let launch = async || {
            let started = call(false, begin.clone()).await;
            assert_eq!(started["type"], "oidcStarted", "{started}");
            let url = tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if let Some(url) = self.services.browser.lock().unwrap().take() {
                        break url;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            let params: HashMap<_, _> = url.query_pairs().into_owned().collect();
            assert_eq!(params["code_challenge_method"], "S256");
            let redirect = Url::parse(&params["redirect_uri"]).unwrap();
            (started, params, redirect)
        };
        let (started, _, _) = launch().await;
        let cancel = json!({"type":"oidcCancel","attempt":started["attempt"]});
        if two_tabs {
            assert!(call(true, cancel.clone()).await["code"].is_string());
        }
        assert_eq!(call(false, cancel).await["type"], "oidcDone");
        let (late, params, redirect) = launch().await;
        let before = fs::read(&path).unwrap();
        let mut switch = connect(source);
        switch["selection"]["context"] = json!("alternate");
        let switched = call(false, switch).await;
        assert_eq!(switched["oidc"], true, "{switched}");
        // Cancellation can close the listener before connect, during the
        // write, or while the browser waits for the response.
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            callback(&redirect, &params["state"]),
        )
        .await
        .unwrap();
        assert!(!matches!(result, Ok(true)));
        let stale = call(
            false,
            json!({"type":"oidcStatus","attempt":late["attempt"]}),
        )
        .await;
        assert_eq!(stale["code"], "oidcLogin");
        assert!(stale.get("connection").is_none());
        assert_eq!(self.grants(), 2);
        assert!(fs::read(&path).unwrap() == before);
        kinds(switched["connection"].clone()).await;

        let (started, params, redirect) = launch().await;
        self.issue("bob", Some(&params["nonce"]));
        assert!(callback(&redirect, &params["state"]).await.unwrap());
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let progress = call(
                    false,
                    json!({"type":"oidcStatus","attempt":started["attempt"]}),
                )
                .await;
                assert_eq!(progress["type"], "oidcProgress", "{progress}");
                if progress["complete"] == true {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let logged = call(false, connect(secondary)).await;
        let resource = kinds(logged["connection"].clone()).await;
        // Hold a successful Pod response until a status check observes a new identity.
        let pause = Arc::new(tokio::sync::Barrier::new(2));
        self.cluster.lock().unwrap().pause = Some(pause.clone());
        let details = json!({"type":"details","object":{
            "view":{"connection":logged["connection"],"resource":resource,"namespace":"prod","generation":1},
            "namespace":"prod","name":"api","uid":"old"
        }});
        let replace = async {
            pause.wait().await;
            let external = self.issue("carol", None);
            fs::write(&path, self.original.replace("expired-marker", &external)).unwrap();
            assert_eq!(call(false, info(secondary)).await["state"], "reconnect");
            pause.wait().await;
        };
        let (late, ()) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(call(false, details), replace)
        })
        .await
        .unwrap();
        // The cluster layer maps a cancelled HTTP request to network. A
        // reply already assembled by the engine instead fails its handle check.
        assert!(matches!(
            late["code"].as_str(),
            Some("network" | "invalidConnection")
        ));
        assert!(late.get("object").is_none());
        let revoked = call(
            false,
            json!({"type":"kinds","connection":logged["connection"]}),
        )
        .await;
        assert!(revoked["code"].is_string());
        let reload = call(false, connect(secondary)).await;
        kinds(reload["connection"].clone()).await;
        assert_eq!(self.grants(), 3);
        safe(&fs::read_to_string(profile.path(self.home.path())).unwrap());
        self.check_private();
    }
}

async fn callback(redirect: &Url, state: &str) -> std::io::Result<bool> {
    let host = &redirect[url::Position::BeforeHost..url::Position::AfterPort];
    assert_eq!(redirect.path(), "/callback");
    assert_eq!(redirect.host_str(), Some("127.0.0.1"));
    let mut tcp = TcpStream::connect(host).await?;
    let get =
        format!("GET /callback?code=login-marker&state={state} HTTP/1.1\r\nHost: {host}\r\n\r\n");
    tcp.write_all(get.as_bytes()).await?;
    let mut reply = String::new();
    tcp.read_to_string(&mut reply).await?;
    Ok(reply.starts_with("HTTP/1.1 200"))
}
