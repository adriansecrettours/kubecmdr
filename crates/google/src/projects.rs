use crate::{
    policy::{denied, label},
    refresh::{reauth, Renewable},
    GoogleApi, GoogleBinding, GoogleHttps, GooglePolicy,
};
use async_trait::async_trait;
use kubecmdr_core::*;
use serde_json::Value;
use std::{collections::HashSet, net::Ipv4Addr, sync::Arc, time::Duration};
use url::Url;

#[async_trait]
pub trait CloudApi: Send + Sync {
    async fn get(
        &self,
        url: Url,
        token: &AccessToken,
        quota: Option<&str>,
    ) -> KResult<(u16, Value)>;
    async fn private_route(&self, ip: Ipv4Addr) -> bool;
}
struct CloudHttps(reqwest::Client);
fn unavailable(op: &str) -> AppError {
    AppError::new(
        "google_unavailable",
        op,
        "Google Cloud request failed. Check connectivity and permissions.",
        true,
    )
}
#[async_trait]
impl CloudApi for CloudHttps {
    async fn get(
        &self,
        url: Url,
        token: &AccessToken,
        quota: Option<&str>,
    ) -> KResult<(u16, Value)> {
        let mut req = self.0.get(url).bearer_auth(token.expose());
        if let Some(q) = quota {
            req = req.header("x-goog-user-project", q);
        }
        let res = req.send().await.map_err(|_| unavailable("google"))?;
        let code = res.status().as_u16();
        let scope = res
            .headers()
            .get("www-authenticate")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| s.contains("insufficient_scope"));
        if scope {
            return Err(scope_error("google"));
        }
        Ok((code, res.json().await.unwrap_or_default()))
    }
    async fn private_route(&self, ip: Ipv4Addr) -> bool {
        matches!(
            tokio::time::timeout(
                Duration::from_secs(5),
                tokio::net::TcpStream::connect((ip, 443))
            )
            .await,
            Ok(Ok(_))
        )
    }
}
#[derive(Clone)]
pub struct GoogleProvider {
    pub(crate) account: AccountRef,
    pub(crate) policy: GooglePolicy,
    pub(crate) credential: Arc<Renewable>,
    pub(crate) cloud: Arc<dyn CloudApi>,
    quota: Option<String>,
}
impl GoogleProvider {
    /// Hosts with multiple bindings can index providers by this session-local ID.
    pub fn account(&self) -> &AccountRef {
        &self.account
    }
    pub fn new(binding: GoogleBinding, policy: GooglePolicy) -> KResult<Self> {
        let client = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|_| unavailable("google"))?;
        Self::with_api(
            binding,
            policy,
            Arc::new(GoogleHttps::new()?),
            Arc::new(CloudHttps(client)),
        )
    }
    pub fn with_api(
        mut binding: GoogleBinding,
        policy: GooglePolicy,
        api: Arc<dyn GoogleApi>,
        cloud: Arc<dyn CloudApi>,
    ) -> KResult<Self> {
        let quota = binding.quota_project.take();
        if binding.subject.trim().is_empty()
            || binding.tokens.access_token.trim().is_empty()
            || match binding.account.provider {
                ProviderKind::Kubeconfig => true,
                ProviderKind::Adc => {
                    matches!(policy, GooglePolicy::Hosted { .. })
                        || quota.as_ref().is_some_and(|s| !label(s))
                }
                ProviderKind::Google => quota.is_some(),
            }
        {
            return Err(denied());
        }
        Ok(Self {
            account: binding.account.clone(),
            policy,
            credential: Arc::new(Renewable::new(binding, api)),
            cloud,
            quota,
        })
    }
    pub(crate) async fn request(&self, url: Url, op: &str) -> KResult<Value> {
        for attempt in 0..2 {
            let token = self.credential.token().await?;
            let (status, body) = self
                .cloud
                .get(url.clone(), &token, self.quota.as_deref())
                .await
                .map_err(|mut e| {
                    if e.code == "insufficient_scope" {
                        return scope_error(op);
                    }
                    e.operation = op.into();
                    e
                })?;
            let has_reason = |reason: &str| {
                body["error"]["details"]
                    .as_array()
                    .is_some_and(|details| details.iter().any(|e| e["reason"] == reason))
            };
            match status {
                200 if body.is_object() => return Ok(body),
                401 if attempt == 0 => self.credential.invalidate(&token).await,
                401 => return Err(reauth(op)),
                403 if has_reason("ACCESS_TOKEN_SCOPE_INSUFFICIENT") => return Err(scope_error(op)),
                403 if has_reason("SERVICE_DISABLED") => {
                    let message = match op {
                        "projects" => "Enable the Cloud Resource Manager API in the consuming project, or enter the project ID manually.",
                        "monitoring" => "Enable the Cloud Monitoring API in the consuming project.",
                        _ => "Enable the Kubernetes Engine API in the consuming project.",
                    };
                    return Err(AppError::new("api_disabled", op, message, false));
                }
                403 if op == "monitoring" => return Err(AppError::new(
                    "forbidden", op, "Google denied access to Cloud Monitoring. Check the Monitoring Viewer role for this project.", false,
                )),
                403 => return Err(AppError::new(
                    "forbidden", op,
                    "Google denied access. Check IAM permissions or enter the project or cluster manually.",
                    false,
                )),
                300..=399 => return Err(AppError::new(
                    "redirect", op, "Google Cloud redirect refused.", false,
                )),
                _ => return Err(unavailable(op)),
            }
        }
        unreachable!()
    }
    pub async fn projects(&self) -> KResult<Vec<Project>> {
        let mut out = vec![];
        let mut seen = HashSet::new();
        let mut next = String::new();
        loop {
            let mut url =
                Url::parse("https://cloudresourcemanager.googleapis.com/v3/projects:search")
                    .unwrap();
            url.query_pairs_mut().append_pair("query", "state:ACTIVE");
            if !next.is_empty() {
                url.query_pairs_mut().append_pair("pageToken", &next);
            }
            let page = self.request(url, "projects").await?;
            for p in page["projects"].as_array().into_iter().flatten() {
                if let Some(id) = p["projectId"]
                    .as_str()
                    .filter(|id| p["state"] == "ACTIVE" && self.policy.project(id))
                {
                    out.push(Project {
                        id: id.into(),
                        name: p["displayName"].as_str().unwrap_or(id).into(),
                    });
                }
            }
            next = page["nextPageToken"].as_str().unwrap_or_default().into();
            if next.is_empty() {
                return Ok(out);
            }
            if !seen.insert(next.clone()) {
                return Err(unavailable("projects"));
            }
        }
    }
}
fn scope_error(op: &str) -> AppError {
    AppError::new(
        "insufficient_scope",
        op,
        if op == "monitoring" {
            "Cloud Monitoring requires read access. Sign in again with the monitoring.read scope or use another authorized account."
        } else {
            "Google OAuth scopes are insufficient. Check consent or use another authorized account."
        },
        false,
    )
}
