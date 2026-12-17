pub(crate) mod client;
pub(crate) mod credential;
pub(crate) mod file;
pub(crate) mod login;
mod private;
pub(crate) mod store;
#[cfg(windows)]
mod windows;

use crate::config::{self, invalid, unsupported};
use kubecmdr_core::KResult;
use kubecmdr_core::{AccessToken, Auth, Credential, Target, Trust};
use serde::Deserialize;
use serde_yaml_ng::Value;
use std::path::Path;
use std::{collections::BTreeSet, path::PathBuf, sync::Arc};

#[derive(Clone, PartialEq, Eq, Hash)]
pub(crate) struct BindingKey {
    pub path: PathBuf,
    pub user: String,
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct ClusterBinding {
    pub server: String,
    pub ca: Option<Vec<u8>>,
}

impl From<Target> for ClusterBinding {
    fn from(target: Target) -> Self {
        Self {
            server: target.endpoint().to_string(),
            ca: match target.trust {
                Trust::System => None,
                Trust::CaPem(pem) => Some(pem),
            },
        }
    }
}

// Use core's endpoint validation without attaching any usable credential.
struct Unbound;
#[async_trait::async_trait]
impl Credential for Unbound {
    async fn token(&self) -> KResult<AccessToken> {
        Err(unsupported())
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct OidcBinding {
    pub registered_path: PathBuf,
    pub key: BindingKey,
    pub context: String,
    pub namespace: String,
    pub issuer: String,
    pub client_id: String,
    pub client_secret: Option<String>,
    pub id_token: Option<String>,
    pub refresh_token: Option<String>,
    pub issuer_ca: Option<Vec<u8>>,
    pub scopes: Vec<String>,
    pub target: ClusterBinding,
    pub allowed: BTreeSet<ClusterBinding>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProviderUser {
    #[serde(rename = "auth-provider")]
    provider: Provider,
    #[serde(rename = "extensions")]
    _extensions: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Provider {
    name: String,
    config: Settings,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
struct Settings {
    idp_issuer_url: String,
    client_id: String,
    client_secret: Option<String>,
    id_token: Option<String>,
    refresh_token: Option<String>,
    idp_certificate_authority: Option<String>,
    idp_certificate_authority_data: Option<String>,
    extra_scopes: Option<String>,
}

impl OidcBinding {
    pub(crate) fn read(path: &Path, context: &str) -> KResult<Option<Self>> {
        let canonical = path.canonicalize().map_err(|_| invalid())?;
        let cfg = config::read(&canonical)?;
        let (ctx, user) = cfg.selected(context)?;
        if user.get("auth-provider").is_none() {
            return Ok(None);
        }
        let ProviderUser { provider, .. } =
            serde_yaml_ng::from_value(user.clone()).map_err(|_| unsupported())?;
        if provider.name != "oidc" {
            return Err(unsupported());
        }
        let settings = provider.config;
        let issuer = settings.idp_issuer_url;
        let unbound = || Ok(Auth::Credential(Arc::new(Unbound)));
        if issuer.chars().any(char::is_control)
            || settings.client_id.trim().is_empty()
            || ctx.user.trim().is_empty()
        {
            return Err(invalid());
        }
        // Issuers share the HTTPS URL restrictions of cluster endpoints.
        // Preserve the supplied string for exact discovery issuer comparison.
        Target::new(&issuer, Trust::System, unbound()?).map_err(|_| invalid())?;
        let dir = path.parent().ok_or_else(invalid)?;
        let issuer_ca = config::roots(
            dir,
            settings.idp_certificate_authority_data,
            settings.idp_certificate_authority,
        )?;
        let selected = cfg.target(ctx, dir, unbound)?;
        let namespace = selected.namespace.clone();
        let target = ClusterBinding::from(selected);
        let mut allowed = BTreeSet::from([target.clone()]);
        for binding in cfg.other_clusters(ctx) {
            allowed.insert(cfg.target(binding, dir, unbound)?.into());
        }
        Ok(Some(Self {
            registered_path: path.to_owned(),
            key: BindingKey {
                path: canonical,
                user: ctx.user.clone(),
            },
            context: context.into(),
            namespace,
            issuer,
            client_id: settings.client_id,
            client_secret: settings.client_secret,
            id_token: settings.id_token,
            refresh_token: settings.refresh_token,
            issuer_ca,
            scopes: settings
                .extra_scopes
                .as_deref()
                .unwrap_or_default()
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect(),
            target,
            allowed,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::{fs, process::Command};

    const SOURCE: &str = "contexts:
- {name: team, context: {cluster: a, user: u, namespace: app}}
- {name: backup, context: {cluster: b, user: u}}
clusters:
- {name: a, cluster: {server: https://a.invalid}}
- {name: b, cluster: {server: https://b.invalid}}
users:
- name: u
  user:
    auth-provider:
      name: oidc
      config:
        idp-issuer-url: https://issuer.invalid/tenant
        client-id: test";

    fn read(yaml: &str) -> KResult<Option<OidcBinding>> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        fs::write(&path, yaml).unwrap();
        OidcBinding::read(&path, "team")
    }

    fn root() -> String {
        rcgen::generate_simple_self_signed(vec!["fixture.invalid".into()])
            .unwrap()
            .cert
            .pem()
    }

    #[test]
    fn oidc_binding_relative_roots() {
        const CHILD: &str = "KUBECRAFT_TEST_OIDC_TEMP_DIR";
        if let Some(dir) = std::env::var_os(CHILD) {
            let dir = Path::new(&dir);
            let path = dir.join("config");
            let b = OidcBinding::read(&path, "team").unwrap().unwrap();
            assert_eq!(b.key.path, path.canonicalize().unwrap());
            assert_eq!(b.issuer_ca.unwrap(), fs::read(dir.join("issuer")).unwrap());
            assert_eq!(b.target.ca.unwrap(), fs::read(dir.join("cluster")).unwrap());
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let cwd = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("issuer"), root()).unwrap();
        fs::write(dir.path().join("cluster"), root()).unwrap();
        fs::write(
            dir.path().join("config"),
            format!(
                "{}\n        idp-certificate-authority: issuer",
                SOURCE.replace(
                    "https://a.invalid",
                    "https://a.invalid, certificate-authority: cluster"
                )
            ),
        )
        .unwrap();
        assert!(Command::new(std::env::current_exe().unwrap())
            .arg("oidc_binding_relative_roots")
            .current_dir(cwd.path())
            .env(CHILD, dir.path())
            .status()
            .unwrap()
            .success());
    }

    #[test]
    fn oidc_binding_tokens_optional_and_inline_ca() {
        let b = read(SOURCE).unwrap().unwrap();
        assert!(b.id_token.is_none() && b.refresh_token.is_none() && b.client_secret.is_none());
        assert_eq!(b.context, "team");
        assert_eq!(b.issuer, "https://issuer.invalid/tenant");
        assert_eq!(b.client_id, "test");
        assert_eq!(b.namespace, "app");
        assert_eq!(b.allowed.len(), 2);
        assert!(b.allowed.contains(&b.target));
        let pem = root();
        let b = read(&format!(
            "{SOURCE}
        idp-certificate-authority-data: {}
        extra-scopes: 'email, groups'
        client-secret: synthetic-secret
        id-token: synthetic-id
        refresh-token: synthetic-refresh",
            STANDARD.encode(&pem)
        ))
        .unwrap()
        .unwrap();
        assert_eq!(b.issuer_ca.unwrap(), pem.as_bytes());
        assert_eq!(b.scopes, ["email", "groups"]);
        assert_eq!(b.client_secret.as_deref(), Some("synthetic-secret"));
        assert_eq!(b.id_token.as_deref(), Some("synthetic-id"));
        assert_eq!(b.refresh_token.as_deref(), Some("synthetic-refresh"));
        assert!(read(&format!(
            "{}\n    token: synthetic",
            SOURCE.split("    auth-provider").next().unwrap()
        ))
        .unwrap()
        .is_none());
    }

    #[test]
    fn oidc_binding_rejects_ambiguous_or_insecure_sources() {
        for extra in [
            "exec: {command: never-run}",
            "token: synthetic",
            "client-certificate: missing",
            "client-key-data: null",
        ] {
            assert!(read(&format!("{SOURCE}\n    {extra}")).is_err());
        }
        for bad in [
            SOURCE.replace("name: oidc", "name: gcp"),
            SOURCE.replace("https://issuer", "http://issuer"),
            SOURCE.replace("client-id: test", "client-id: ' '"),
            SOURCE.replace("https://a.invalid", "https://a.invalid, insecure-skip-tls-verify: true"),
            SOURCE.replace("https://b.invalid", "http://b.invalid"),
            format!("{SOURCE}\n        client-id: duplicate"),
            format!("{SOURCE}\n        unknown: value"),
            format!("{SOURCE}\n        idp-certificate-authority-data: YmFk"),
            format!("{SOURCE}\n        idp-certificate-authority-data: {}\n        idp-certificate-authority: missing", STANDARD.encode(root())),
        ] {
            assert!(read(&bad).is_err(), "{bad}");
        }
    }
}
pub(crate) mod session;
