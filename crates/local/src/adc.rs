use kubecmdr_core::{AccountId, AccountRef, AppError, KResult, ProviderKind};
use kubecmdr_google::{GoogleApi, OAuthClient, Tokens};
use ring::digest::{self, Digest};
use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

pub struct AdcSource {
    path: PathBuf,
    api: Arc<dyn GoogleApi>,
}

/// Host-only snapshot. Keep the verified refresh grant in memory for renewal.
pub struct VerifiedAdc {
    pub(crate) fingerprint: Digest,
    pub account: AccountRef,
    pub subject: String,
    pub path: PathBuf,
    pub client: OAuthClient,
    pub refresh_token: String,
    pub tokens: Tokens,
    /// For Google Cloud API requests only.
    pub quota_project: Option<String>,
}

#[derive(Deserialize)]
struct File {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    client_secret: String,
    #[serde(default)]
    refresh_token: String,
    quota_project_id: Option<String>,
}

fn invalid() -> AppError {
    AppError::new(
        "invalid_adc",
        "adc",
        "Choose a valid user ADC file or use Google Sign-In.",
        false,
    )
}

pub(crate) fn fingerprint(bytes: &[u8]) -> Digest {
    digest::digest(&digest::SHA256, bytes)
}

impl AdcSource {
    pub fn new(home: &Path, selected: Option<PathBuf>, api: Arc<dyn GoogleApi>) -> Self {
        Self::resolve(
            home,
            selected,
            std::env::var_os("GOOGLE_APPLICATION_CREDENTIALS").map(PathBuf::from),
            api,
        )
    }
    pub fn resolve(
        home: &Path,
        selected: Option<PathBuf>,
        environment: Option<PathBuf>,
        api: Arc<dyn GoogleApi>,
    ) -> Self {
        Self {
            path: selected.or(environment).unwrap_or_else(|| {
                home.join(".config/gcloud/application_default_credentials.json")
            }),
            api,
        }
    }
    /// Display this path before loading. Reuse the selected path on reopen.
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub async fn load(&self, expected: Option<String>) -> KResult<AccountRef> {
        Ok(self.verified(expected).await?.account)
    }

    pub async fn verified(&self, expected: Option<String>) -> KResult<VerifiedAdc> {
        let bytes = std::fs::read(&self.path).map_err(|_| invalid())?;
        let file: File = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        if file.kind != "authorized_user" {
            return Err(AppError::new(
                "unsupported_adc",
                "adc",
                "Only authorized_user ADC is supported. Use Google Sign-In.",
                false,
            ));
        }
        if [&file.client_id, &file.client_secret, &file.refresh_token]
            .iter()
            .any(|v| v.trim().is_empty())
            || file.quota_project_id.as_ref().is_some_and(|p| {
                p.is_empty() || !p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
        {
            return Err(invalid());
        }
        let client = OAuthClient {
            client_id: file.client_id,
            client_secret: file.client_secret,
        };
        let tokens = client
            .refresh(self.api.as_ref(), &file.refresh_token)
            .await?;
        let identity = self.api.userinfo(&tokens.access_token).await.map_err(|_| {
            AppError::new(
                "identity_unverified",
                "identity",
                "Could not verify ADC. Retry or use Google Sign-In.",
                true,
            )
        })?;
        identity.verify(expected.as_deref())?;
        Ok(VerifiedAdc {
            fingerprint: fingerprint(&bytes),
            account: AccountRef {
                id: AccountId::new(),
                label: identity.email.unwrap_or_else(|| "Local ADC".into()),
                provider: ProviderKind::Adc,
            },
            subject: identity.sub,
            path: self.path.clone(),
            client,
            refresh_token: file.refresh_token,
            tokens,
            quota_project: file.quota_project_id,
        })
    }
}
