use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD, Engine};
use kubecmdr_core::*;
use kubecmdr_google::*;
use serde_json::{json, Value};
use std::{
    net::Ipv4Addr,
    sync::{
        atomic::{AtomicUsize, Ordering::SeqCst},
        Arc, Mutex,
    },
    time::Duration,
};
use url::Url;

#[derive(Default)]
struct Fake {
    refresh: AtomicUsize,
    calls: Mutex<Vec<String>>,
    responses: Mutex<Vec<(u16, Value)>>,
    monitoring_delay: Duration,
    blocked: bool,
    hosted: bool,
}
fn list() -> Value {
    serde_json::from_str(include_str!("../../../fixtures/google/clusters.json")).unwrap()
}
fn cluster() -> Value {
    let mut c = list()["clusters"][0].clone();
    let ca = rcgen::generate_simple_self_signed(vec!["demo.test".into()])
        .unwrap()
        .cert
        .pem();
    c["masterAuth"] = json!({"clusterCaCertificate":STANDARD.encode(ca)});
    c
}
#[async_trait]
impl GoogleApi for Fake {
    async fn token(&self, form: &[(&str, &str)]) -> KResult<Tokens> {
        assert!(form.contains(&("refresh_token", "grant")));
        self.refresh.fetch_add(1, SeqCst);
        tokio::task::yield_now().await;
        Ok(Tokens {
            access_token: "fresh".into(),
            refresh_token: None,
            expires_in: 3600,
        })
    }
    async fn userinfo(&self, access: &str) -> KResult<Identity> {
        assert_eq!(access, "fresh");
        Ok(Identity {
            sub: "subject".into(),
            email: None,
        })
    }
}
#[async_trait]
impl CloudApi for Fake {
    async fn get(
        &self,
        url: Url,
        token: &AccessToken,
        quota: Option<&str>,
    ) -> KResult<(u16, Value)> {
        assert!(matches!(token.expose(), "fresh" | "initial"));
        assert_eq!(quota, (!self.hosted).then_some("billing"));
        let monitoring = url.host_str() == Some("monitoring.googleapis.com");
        self.calls.lock().unwrap().push(url.into());
        if monitoring && !self.monitoring_delay.is_zero() {
            tokio::time::sleep(self.monitoring_delay).await;
        }
        Ok(self.responses.lock().unwrap().remove(0))
    }
    async fn private_route(&self, _: Ipv4Addr) -> bool {
        !self.blocked
    }
}
fn binding() -> GoogleBinding {
    GoogleBinding {
        account: AccountRef {
            id: AccountId::new(),
            label: "Example".into(),
            provider: ProviderKind::Adc,
        },
        subject: "subject".into(),
        client: OAuthClient {
            client_id: "client".into(),
            client_secret: "secret".into(),
        },
        tokens: Tokens {
            access_token: "initial".into(),
            refresh_token: Some("grant".into()),
            expires_in: 3600,
        },
        quota_project: Some("billing".into()),
    }
}
fn provider(f: &Arc<Fake>) -> GoogleProvider {
    GoogleProvider::with_api(binding(), GooglePolicy::Local, f.clone(), f.clone()).unwrap()
}
async fn selection(p: &GoogleProvider, endpoint: Endpoint) -> Selection {
    Selection::Google {
        account: p.accounts().await.unwrap()[0].id,
        project: "sample".into(),
        location: "us-central1".into(),
        cluster: "demo".into(),
        endpoint,
    }
}
#[tokio::test(start_paused = true)]
async fn concurrent_refresh_and_scoped_discovery() {
    let f = Arc::new(Fake::default());
    let p = provider(&f);
    tokio::time::advance(Duration::from_secs(3599)).await;
    f.responses.lock().unwrap().extend(vec![(200, list()); 16]);
    let p = Arc::new(p);
    let mut jobs = vec![];
    for _ in 0..16 {
        let p = p.clone();
        jobs.push(tokio::spawn(
            async move { p.clusters("sample").await.unwrap() },
        ));
    }
    for j in jobs {
        let page = j.await.unwrap();
        assert_eq!(page.clusters[0].status, "RUNNING");
        assert_eq!(page.unreachable, ["europe-west1"]);
        assert_eq!(page.clusters[0].name, page.clusters[1].name);
        assert_ne!(page.clusters[0].location, page.clusters[1].location);
        assert_eq!(page.clusters[0].endpoints, [Endpoint::Dns, Endpoint::Ip]);
    }
    assert_eq!(f.refresh.load(SeqCst), 1);
    f.responses.lock().unwrap().extend([(200,json!({"projects":[{"projectId":"alpha","state":"ACTIVE"},{"projectId":"gone","state":"DELETE_REQUESTED"}],"nextPageToken":"a&b"})),(200,json!({"projects":[{"projectId":"bravo","state":"ACTIVE"}]}))]);
    assert_eq!(p.projects().await.unwrap().len(), 2);
    let calls = f.calls.lock().unwrap();
    assert_eq!(
        calls[0],
        "https://container.googleapis.com/v1/projects/sample/locations/-/clusters"
    );
    assert!(calls[17].ends_with("pageToken=a%26b"));
}
#[tokio::test]
async fn retries_and_denials() {
    for (codes, expected, refresh) in [
        (vec![401, 200], "", 1),
        (vec![401, 401], "reauthenticate", 1),
        (vec![403], "forbidden", 0),
        (vec![302], "redirect", 0),
        (vec![403], "insufficient_scope", 0),
    ] {
        let f = Arc::new(Fake::default());
        let p = provider(&f);
        for code in codes {
            f.responses.lock().unwrap().push((code,json!({"error":{"details":[{"reason":if expected=="insufficient_scope"{"ACCESS_TOKEN_SCOPE_INSUFFICIENT"}else{""}}]}})));
        }
        assert_eq!(
            p.projects().await.err().map(|e| e.code).unwrap_or_default(),
            expected
        );
        assert_eq!(f.refresh.load(SeqCst), refresh);
    }
    let mut b = binding();
    b.tokens.refresh_token = None;
    let f = Arc::new(Fake::default());
    let p = GoogleProvider::with_api(b, GooglePolicy::Local, f.clone(), f.clone()).unwrap();
    f.responses.lock().unwrap().push((401, json!({})));
    assert_eq!(p.projects().await.unwrap_err().code, "reauthenticate");
}
#[tokio::test]
async fn manual_selection_and_policy() {
    let f = Arc::new(Fake::default());
    let p = provider(&f);
    let c = cluster();
    f.responses
        .lock()
        .unwrap()
        .extend(vec![(200, c.clone()); 2]);
    let dns = selection(&p, Endpoint::Dns).await;
    let ip = selection(&p, Endpoint::Ip).await;
    let target = p.resolve(&dns).await.unwrap();
    assert!(matches!(target.trust, Trust::System));
    assert_eq!(
        target.endpoint().as_str(),
        "https://abc.us-central1.gke.goog/"
    );
    assert!(matches!(
        p.resolve(&ip).await.unwrap().trust,
        Trust::CaPem(_)
    ));
    assert_eq!(
        f.calls.lock().unwrap()[0],
        "https://container.googleapis.com/v1/projects/sample/locations/us-central1/clusters/demo"
    );
    assert!(p.clusters("../other").await.is_err());
    for host in ["evil.example", "evil@abc.gke.goog", "evil/abc.gke.goog"] {
        let mut bad = c.clone();
        bad["controlPlaneEndpointsConfig"]["dnsEndpointConfig"]["endpoint"] = json!(host);
        f.responses.lock().unwrap().push((200, bad));
        assert!(p.resolve(&dns).await.is_err());
    }
    let mut bad = c.clone();
    bad["masterAuth"]["clusterCaCertificate"] = json!("YWJj");
    f.responses.lock().unwrap().push((200, bad));
    assert!(p.resolve(&ip).await.is_err());
    let f = Arc::new(Fake {
        blocked: true,
        ..Fake::default()
    });
    let p = provider(&f);
    f.responses.lock().unwrap().push((200, c.clone()));
    assert_eq!(
        p.resolve(&selection(&p, Endpoint::Ip).await)
            .await
            .err()
            .unwrap()
            .code,
        "private_route"
    );
    let mut b = binding();
    b.account.provider = ProviderKind::Google;
    b.quota_project = None;
    let p = GoogleProvider::with_api(
        b,
        GooglePolicy::Hosted {
            projects: vec!["sample".into()],
            endpoints: vec![],
        },
        f.clone(),
        f.clone(),
    )
    .unwrap();
    assert!(p.clusters("denied").await.is_err());
}

#[tokio::test]
async fn hosted_and_disabled_destinations_fail_closed() {
    let f = Arc::new(Fake {
        hosted: true,
        ..Fake::default()
    });
    let policy = || GooglePolicy::Hosted {
        projects: vec!["sample".into()],
        endpoints: vec!["abc.us-central1.gke.goog".into()],
    };
    assert!(GoogleProvider::with_api(binding(), policy(), f.clone(), f.clone()).is_err());
    let mut b = binding();
    b.account.provider = ProviderKind::Google;
    b.quota_project = None;
    let p = GoogleProvider::with_api(b, policy(), f.clone(), f.clone()).unwrap();
    let mut c = cluster();
    c["controlPlaneEndpointsConfig"]["dnsEndpointConfig"]["allowExternalTraffic"] = json!(false);
    f.responses
        .lock()
        .unwrap()
        .extend([(200, list()), (200, cluster()), (200, c)]);
    assert_eq!(
        p.clusters("sample").await.unwrap().clusters[0].endpoints,
        [Endpoint::Dns]
    );
    for e in [Endpoint::Ip, Endpoint::Dns] {
        assert!(p.resolve(&selection(&p, e).await).await.is_err());
    }
    let f = Arc::new(Fake::default());
    let p = provider(&f);
    let mut c = cluster();
    c["controlPlaneEndpointsConfig"]["ipEndpointsConfig"]["enabled"] = json!(false);
    let mut bad = cluster();
    bad["endpoint"] = json!("169.254.169.254");
    f.responses.lock().unwrap().extend([(200, c), (200, bad)]);
    let ip = selection(&p, Endpoint::Ip).await;
    for _ in 0..2 {
        assert!(p.resolve(&ip).await.is_err())
    }
}

#[tokio::test(start_paused = true)]
async fn credentials_are_shared_with_targets_but_isolated_between_bindings() {
    let f = Arc::new(Fake::default());
    let first = provider(&f);
    let other = provider(&f);
    let dns = selection(&first, Endpoint::Dns).await;
    assert!(other.resolve(&dns).await.is_err());
    f.responses
        .lock()
        .unwrap()
        .extend([(200, cluster()), (200, list()), (200, list())]);
    let Auth::Credential(auth) = first.resolve(&dns).await.unwrap().auth else {
        panic!()
    };
    let initial = auth.token().await.unwrap();
    tokio::time::advance(Duration::from_secs(3601)).await;
    assert_eq!(auth.token().await.unwrap().expose(), "fresh");
    auth.invalidate(&initial).await;
    first.clusters("sample").await.unwrap();
    assert_eq!(f.refresh.load(SeqCst), 1);
    other.clusters("sample").await.unwrap();
    assert_eq!(f.refresh.load(SeqCst), 2);
    let mut changed = binding();
    changed.subject = "different".into();
    changed.tokens.expires_in = 0;
    let p = GoogleProvider::with_api(changed, GooglePolicy::Local, f.clone(), f.clone()).unwrap();
    assert_eq!(p.projects().await.unwrap_err().code, "identity_changed");
}

#[tokio::test(start_paused = true)]
async fn unrefreshable_grant_remains_usable_until_expiry() {
    let mut b = binding();
    b.tokens.refresh_token = None;
    let f = Arc::new(Fake::default());
    let p = GoogleProvider::with_api(b, GooglePolicy::Local, f.clone(), f.clone()).unwrap();
    f.responses.lock().unwrap().push((200, json!({})));
    tokio::time::advance(Duration::from_secs(3599)).await;
    p.projects().await.unwrap();
    tokio::time::advance(Duration::from_secs(1)).await;
    assert_eq!(p.projects().await.unwrap_err().code, "reauthenticate");
    assert_eq!(f.refresh.load(SeqCst), 0);
}

#[tokio::test]
async fn disabled_api_guidance_is_operation_specific() {
    let f = Arc::new(Fake::default());
    let p = provider(&f);
    f.responses.lock().unwrap().extend(vec![
        (
            403,
            json!({"error":{"details":[{"reason":"SERVICE_DISABLED"}]}})
        );
        2
    ]);
    for (error, api) in [
        (p.projects().await.unwrap_err(), "Cloud Resource Manager"),
        (p.clusters("sample").await.unwrap_err(), "Kubernetes Engine"),
    ] {
        assert_eq!(error.code, "api_disabled");
        assert!(error.message.contains(api));
        assert!(!error.retryable);
    }
}

#[path = "discovery/history.rs"]
mod history;
