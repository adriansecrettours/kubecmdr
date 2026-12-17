use crate::*;
use async_trait::async_trait;
use std::{collections::HashMap, sync::Arc};
use tokio_util::sync::CancellationToken;
use url::Url;

#[derive(Clone)]
pub struct AccessToken(String);
impl AccessToken {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }
    pub fn expose(&self) -> &str {
        &self.0
    }
}

#[async_trait]
pub trait Credential: Send + Sync {
    async fn token(&self) -> KResult<AccessToken>;
    async fn invalidate(&self, _rejected: &AccessToken) {}
}
#[async_trait]
impl Credential for AccessToken {
    async fn token(&self) -> KResult<AccessToken> {
        Ok(self.clone())
    }
}

pub enum Trust {
    System,
    CaPem(Vec<u8>),
}
pub enum Auth {
    Credential(Arc<dyn Credential>),
    ClientIdentity {
        certificate_pem: Vec<u8>,
        key_pem: Vec<u8>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryPod {
    pub namespace: String,
    pub name: String,
    pub created_ms: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MetricHistory {
    /// End of the requested window in UTC milliseconds, even if the last bucket is missing.
    pub end: i64,
    pub points: Vec<HistoryPoint>,
    pub partial: bool,
}

/// One hour of minute buckets for the cluster bound at connection time.
#[async_trait]
pub trait HistorySource: Send + Sync {
    async fn history(&self, pod: Option<HistoryPod>) -> KResult<MetricHistory>;
}

pub type BindingGeneration = CancellationToken;

pub struct Target {
    endpoint: Url,
    pub trust: Trust,
    pub auth: Auth,
    /// Captured at resolution, before a kubeconfig edit can change the binding.
    pub oidc: bool,
    pub namespace: String,
    pub history: Option<Arc<dyn HistorySource>>,
    pub(crate) cancel: CancellationToken,
}
impl Target {
    pub fn new(endpoint: &str, trust: Trust, auth: Auth) -> KResult<Self> {
        let invalid = || {
            AppError::new(
                "invalidEndpoint",
                "connect",
                "Expected a secure cluster HTTPS endpoint.",
                false,
            )
        };
        let url = Url::parse(endpoint).map_err(|_| invalid())?;
        if !endpoint
            .get(..8)
            .is_some_and(|s| s.eq_ignore_ascii_case("https://"))
            || endpoint[8..].starts_with('/')
            || url.scheme() != "https"
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.port() == Some(0)
            || endpoint.contains('\\')
            || endpoint.chars().any(char::is_whitespace)
        {
            return Err(invalid());
        }
        Ok(Self {
            endpoint: url,
            trust,
            auth,
            oidc: false,
            namespace: "default".into(),
            history: None,
            cancel: CancellationToken::new(),
        })
    }
    pub fn bind_generation(&mut self, generation: &BindingGeneration) {
        self.cancel = generation.child_token();
    }
    pub fn endpoint(&self) -> &Url {
        &self.endpoint
    }
    pub fn child_token(&self) -> CancellationToken {
        self.cancel.child_token()
    }
}

fn unavailable() -> AppError {
    AppError::new(
        "unavailable",
        "provider",
        "Provider operation unavailable.",
        false,
    )
}

/// Providers with user state are instantiated per owner.
#[async_trait]
pub trait Provider: Send + Sync {
    async fn resolve(&self, selection: &Selection) -> KResult<Target>;
    async fn oidc_info(&self, _source: SourceId, _context: &str) -> KResult<Reply> {
        Err(unavailable())
    }
    async fn oidc_set(&self, _source: SourceId, _expected: u64, _share: bool) -> KResult<()> {
        Err(unavailable())
    }
    async fn oidc_begin(
        &self,
        _source: SourceId,
        _context: &str,
        _snapshot: &str,
    ) -> KResult<AttemptId> {
        Err(unavailable())
    }
    async fn oidc_status(&self, _attempt: AttemptId) -> KResult<bool> {
        Err(unavailable())
    }
    async fn oidc_cancel(&self, _attempt: AttemptId) -> KResult<()> {
        Err(unavailable())
    }
    async fn oidc_retry_save(&self, _source: SourceId, _context: &str) -> KResult<()> {
        Err(unavailable())
    }
    async fn oidc_reset(&self) {}
    fn oidc_expire(&self) {}
    async fn sources(&self) -> KResult<Vec<Source>> {
        Ok(vec![])
    }
    async fn accounts(&self) -> KResult<Vec<AccountRef>> {
        Ok(vec![])
    }
    fn local_choices(&self) -> KResult<(AdcChoice, Vec<SavedConnection>)> {
        Err(unavailable())
    }
    fn save_connection(&self, _selection: &Selection, _label: Option<String>) -> KResult<()> {
        Err(unavailable())
    }
    fn edit_connection(
        &self,
        _selection: &Selection,
        _label: String,
        _context: Option<String>,
    ) -> KResult<()> {
        Err(unavailable())
    }
    fn remove_connection(&self, _selection: &Selection) -> KResult<()> {
        Err(unavailable())
    }
    async fn activate_adc(&self, _source: SourceId) -> KResult<AccountRef> {
        Err(unavailable())
    }
    async fn cancel(&self, _attempt: AttemptId) -> KResult<()> {
        Err(unavailable())
    }
    fn evict(&self, _account: AccountId) {}
    async fn begin(&self) -> KResult<LoginAttempt> {
        Err(unavailable())
    }
    async fn status(&self, _attempt: AttemptId) -> KResult<Option<AccountRef>> {
        Err(unavailable())
    }
    async fn projects(&self, _account: AccountId) -> KResult<Vec<Project>> {
        Err(unavailable())
    }
    async fn clusters(&self, _account: AccountId, _project: &str) -> KResult<ClusterPage> {
        Err(unavailable())
    }
    async fn forget(&self, _account: AccountId) -> KResult<()> {
        Err(unavailable())
    }
}

pub struct Registry {
    mode: Mode,
    providers: HashMap<ProviderKind, Arc<dyn Provider>>,
    views: HashMap<(String, String), String>,
}
impl Registry {
    pub fn new(mode: Mode) -> Self {
        let mut registry = Self {
            mode,
            providers: HashMap::new(),
            views: HashMap::new(),
        };
        let admission = "admissionregistration.k8s.io";
        for (group, kind, section) in [
            ("", "Pod", "Workloads"),
            ("apps", "Deployment", "Workloads"),
            ("apps", "StatefulSet", "Workloads"),
            ("apps", "DaemonSet", "Workloads"),
            ("batch", "Job", "Workloads"),
            ("batch", "CronJob", "Workloads"),
            ("", "Service", "Network"),
            ("networking.k8s.io", "Ingress", "Network"),
            ("networking.k8s.io", "IngressClass", "Network"),
            ("", "ConfigMap", "Configuration"),
            ("", "Secret", "Configuration"),
            ("", "ResourceQuota", "Configuration"),
            ("", "LimitRange", "Configuration"),
            ("autoscaling", "HorizontalPodAutoscaler", "Configuration"),
            (
                "autoscaling.k8s.io",
                "VerticalPodAutoscaler",
                "Configuration",
            ),
            ("policy", "PodDisruptionBudget", "Configuration"),
            ("scheduling.k8s.io", "PriorityClass", "Configuration"),
            ("node.k8s.io", "RuntimeClass", "Configuration"),
            ("coordination.k8s.io", "Lease", "Configuration"),
            (admission, "MutatingWebhookConfiguration", "Configuration"),
            (admission, "ValidatingWebhookConfiguration", "Configuration"),
            (admission, "MutatingAdmissionPolicy", "Configuration"),
            (admission, "ValidatingAdmissionPolicy", "Configuration"),
            (admission, "MutatingAdmissionPolicyBinding", "Configuration"),
            (
                admission,
                "ValidatingAdmissionPolicyBinding",
                "Configuration",
            ),
            ("storage.k8s.io", "StorageClass", "Storage"),
            ("", "PersistentVolume", "Storage"),
            ("", "PersistentVolumeClaim", "Storage"),
            ("", "Node", "Cluster"),
            ("", "Namespace", "Cluster"),
            ("", "Event", "Cluster"),
            ("events.k8s.io", "Event", "Cluster"),
        ] {
            registry.register_view(group, kind, section);
        }
        registry
    }
    pub fn register(&mut self, kind: ProviderKind, provider: Arc<dyn Provider>) -> KResult<()> {
        if self.mode == Mode::Hosted && kind != ProviderKind::Google {
            return Err(unavailable());
        }
        self.providers.insert(kind, provider);
        Ok(())
    }
    pub fn provider(&self, kind: ProviderKind) -> KResult<&dyn Provider> {
        self.providers
            .get(&kind)
            .map(Arc::as_ref)
            .ok_or_else(unavailable)
    }
    pub fn mode(&self) -> Mode {
        self.mode
    }
    pub fn providers(&self) -> Vec<ProviderKind> {
        [
            ProviderKind::Kubeconfig,
            ProviderKind::Google,
            ProviderKind::Adc,
        ]
        .into_iter()
        .filter(|k| self.providers.contains_key(k))
        .collect()
    }
    pub async fn account(&self, account: AccountId) -> KResult<&dyn Provider> {
        for kind in [ProviderKind::Google, ProviderKind::Adc] {
            if let Ok(provider) = self.provider(kind) {
                if provider
                    .accounts()
                    .await?
                    .iter()
                    .any(|a| a.id == account && a.provider == kind)
                {
                    return Ok(provider);
                }
            }
        }
        Err(unavailable())
    }
    pub async fn resolve(&self, selection: &Selection) -> KResult<Target> {
        let provider = match selection {
            Selection::Local { .. } => self.provider(ProviderKind::Kubeconfig)?,
            Selection::Google { account, .. } => self.account(*account).await?,
        };
        let mut target = provider.resolve(selection).await?;
        if matches!(selection, Selection::Local { .. }) {
            target.history = None;
        }
        Ok(target)
    }
    pub fn register_view(&mut self, group: &str, kind: &str, view: &str) {
        self.views.insert((group.into(), kind.into()), view.into());
    }
    pub fn view(&self, group: &str, kind: &str) -> &str {
        self.views
            .get(&(group.into(), kind.into()))
            .map(String::as_str)
            .unwrap_or("generic")
    }
}
