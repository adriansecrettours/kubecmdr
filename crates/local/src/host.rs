use crate::google::resolve_client;
#[cfg(target_os = "macos")]
use crate::oidc::{credential::Renewals, session::LocalOidc, store::Store};
use crate::*;
use async_trait::async_trait;
use kubecmdr_core::*;
use kubecmdr_google::*;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::sync::Mutex as AsyncMutex;

fn unavailable() -> AppError {
    AppError::new(
        "source_unavailable",
        "settings",
        "Check the selected source or sign in again.",
        false,
    )
}

#[derive(Clone)]
pub struct LocalHost {
    profile: Profile,
    home: PathBuf,
    sources: Arc<LocalSources>,
    keychain: Arc<dyn Keychain>,
    #[cfg(target_os = "macos")]
    browser: Arc<dyn OidcBrowser>,
    api: Arc<dyn GoogleApi>,
    bundle: Option<&'static str>,
    cloud: Option<Arc<dyn CloudApi>>,
}
impl LocalHost {
    #[cfg(any(target_os = "macos", windows))]
    pub fn new(profile: Profile, home: &Path) -> KResult<Self> {
        #[cfg(windows)]
        return Ok(Self {
            profile,
            home: home.into(),
            sources: Arc::new(LocalSources::for_home(home)),
            keychain: Arc::new(WindowsKeychain(profile)),
            api: Arc::new(GoogleHttps::new()?),
            bundle: None,
            cloud: None,
        });
        #[cfg(target_os = "macos")]
        Self::with_services(
            profile,
            home,
            Arc::new(MacKeychain(profile)),
            Arc::new(oidc::login::SystemBrowser),
        )
    }
    #[cfg(target_os = "macos")]
    pub fn with_services(
        profile: Profile,
        home: &Path,
        keychain: Arc<dyn Keychain>,
        browser: Arc<dyn OidcBrowser>,
    ) -> KResult<Self> {
        Ok(Self {
            profile,
            home: home.into(),
            sources: Arc::new(LocalSources::with_renewals(
                home,
                Renewals::new(Store::new(profile, home, keychain.clone())),
            )),
            keychain,
            browser,
            api: Arc::new(GoogleHttps::new()?),
            bundle: None,
            cloud: None,
        })
    }
    pub fn with_api(
        profile: Profile,
        home: &Path,
        keychain: Arc<dyn Keychain>,
        api: Arc<dyn GoogleApi>,
        cloud: Arc<dyn CloudApi>,
    ) -> Self {
        Self {
            profile,
            home: home.into(),
            #[cfg(target_os = "macos")]
            sources: Arc::new(LocalSources::with_renewals(
                home,
                Renewals::new(Store::new(profile, home, keychain.clone())),
            )),
            keychain,
            #[cfg(not(target_os = "macos"))]
            sources: Arc::new(LocalSources::for_home(home)),
            api,
            bundle: None,
            #[cfg(target_os = "macos")]
            browser: Arc::new(oidc::login::SystemBrowser),
            cloud: Some(cloud),
        }
    }
    fn load(&self) -> KResult<References> {
        self.profile.load(&self.home)
    }
    fn update<T>(&self, f: impl FnOnce(&mut References) -> KResult<T>) -> KResult<T> {
        self.profile.update(&self.home, f)
    }
    pub fn add_kubeconfig(&self, path: impl AsRef<Path>) -> KResult<SourceId> {
        let path = std::path::absolute(path).map_err(|_| unavailable())?;
        self.update(|refs| {
            if !refs.kubeconfigs.contains(&path) {
                refs.kubeconfigs.push(path.clone())
            }
            Ok(())
        })?;
        Ok(self.sources.add(path))
    }
    pub fn set_adc(&self, path: impl AsRef<Path>) -> KResult<()> {
        self.update(|refs| {
            refs.adc = Some(std::path::absolute(path).map_err(|_| unavailable())?);
            Ok(())
        })
    }
    pub fn with_desktop_client(mut self, json: &'static str) -> Self {
        if matches!(self.profile, Profile::Desktop) {
            self.bundle = Some(json);
        }
        self
    }
    pub fn oauth_status(&self) -> KResult<(bool, bool, bool)> {
        let path = self.load()?.oauth_client;
        let bundled = resolve_client(None, self.bundle).is_ok();
        let valid = path
            .as_deref()
            .map_or(bundled, |file| resolve_client(Some(file), None).is_ok());
        Ok((path.is_some(), valid, bundled))
    }
    pub fn reset_oauth_client(&self) -> KResult<()> {
        self.update(|refs| {
            refs.oauth_client = None;
            Ok(())
        })
    }
    pub fn set_oauth_client(&self, path: impl AsRef<Path>) -> KResult<()> {
        if matches!(self.profile, Profile::Desktop) {
            resolve_client(Some(path.as_ref()), None)?;
        }
        self.update(|refs| {
            refs.oauth_client = Some(std::path::absolute(path).map_err(|_| unavailable())?);
            Ok(())
        })
    }
    pub fn registry(&self) -> KResult<Registry> {
        for path in self.load()?.kubeconfigs {
            self.sources.add(path);
        }
        let mut registry = Registry::new(match self.profile {
            Profile::Desktop => Mode::Desktop,
            Profile::LocalServer => Mode::LocalWeb,
        });
        let mut login = GoogleLogin::new(
            self.profile,
            &self.home,
            self.keychain.clone(),
            self.api.clone(),
        );
        if let Some(json) = self.bundle {
            login = login.with_desktop_client(json);
        }
        let session = Arc::new(LocalSession {
            host: self.clone(),
            login,
            displayed: Mutex::default(),
            cache: Mutex::default(),
        });
        #[cfg(target_os = "macos")]
        registry.register(
            ProviderKind::Kubeconfig,
            Arc::new(LocalOidc::new(self.sources.clone(), self.browser.clone())),
        )?;
        #[cfg(not(target_os = "macos"))]
        registry.register(ProviderKind::Kubeconfig, self.sources.clone())?;
        registry.register(ProviderKind::Adc, session.clone())?;
        registry.register(ProviderKind::Google, session)?;
        Ok(registry)
    }
    fn provider(&self, binding: GoogleBinding) -> KResult<GoogleProvider> {
        match &self.cloud {
            Some(cloud) => GoogleProvider::with_api(
                binding,
                GooglePolicy::Local,
                self.api.clone(),
                cloud.clone(),
            ),
            None => GoogleProvider::new(binding, GooglePolicy::Local),
        }
    }
    async fn restore(&self, id: AccountId) -> KResult<Cached> {
        let r = self
            .load()?
            .accounts
            .into_iter()
            .find(|r| r.account.id == id)
            .ok_or_else(unavailable)?;
        let mut source = None;
        let binding = match r.account.provider {
            ProviderKind::Adc => {
                let path = r.path.ok_or_else(unavailable)?;
                let mut adc = AdcSource::new(&self.home, Some(path), self.api.clone())
                    .verified(Some(r.subject))
                    .await?;
                source = Some((adc.path.clone(), adc.fingerprint));
                adc.account = r.account;
                adc.into()
            }
            ProviderKind::Google => {
                let client =
                    resolve_client(r.path.as_deref(), self.bundle).map_err(|_| unavailable())?;
                if r.client_id.as_ref() != Some(&client.client_id) {
                    return Err(unavailable());
                }
                let grant = String::from_utf8(self.keychain.get(id)?).map_err(|_| unavailable())?;
                let mut tokens = client.refresh(self.api.as_ref(), &grant).await?;
                self.api
                    .userinfo(&tokens.access_token)
                    .await?
                    .verify(Some(&r.subject))?;
                tokens.refresh_token.get_or_insert(grant);
                GoogleBinding {
                    account: r.account,
                    subject: r.subject,
                    client,
                    tokens,
                    quota_project: None,
                }
            }
            _ => return Err(unavailable()),
        };
        Ok(Cached {
            provider: Arc::new(self.provider(binding)?),
            source,
        })
    }
}

impl From<VerifiedAdc> for GoogleBinding {
    fn from(mut adc: VerifiedAdc) -> Self {
        adc.tokens.refresh_token.get_or_insert(adc.refresh_token);
        Self {
            account: adc.account,
            subject: adc.subject,
            client: adc.client,
            tokens: adc.tokens,
            quota_project: adc.quota_project,
        }
    }
}
struct Cached {
    provider: Arc<GoogleProvider>,
    // Fingerprint the exact bytes used for identity verification, including
    // grant and quota settings. File timestamps can survive a replacement.
    source: Option<(PathBuf, ring::digest::Digest)>,
}
impl Cached {
    fn current(&self) -> bool {
        self.source.as_ref().is_none_or(|(path, digest)| {
            std::fs::read(path)
                .is_ok_and(|bytes| adc::fingerprint(&bytes).as_ref() == digest.as_ref())
        })
    }
}
type Slot = Arc<AsyncMutex<Option<Cached>>>;
struct LocalSession {
    host: LocalHost,
    login: GoogleLogin,
    displayed: Mutex<Option<(SourceId, PathBuf)>>,
    cache: Mutex<HashMap<AccountId, Slot>>,
}
fn display_name(label: Option<String>) -> KResult<Option<String>> {
    let label = label.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    if label
        .as_ref()
        .is_some_and(|s| s.len() > 256 || s.chars().any(char::is_control))
    {
        return Err(AppError::new(
            "invalid_label",
            "settings",
            "Use a display name up to 256 bytes without control characters.",
            false,
        ));
    }
    Ok(label)
}

impl LocalSession {
    fn saved_target(&self, refs: &References, selection: &Selection) -> KResult<SavedTarget> {
        match selection {
            Selection::Local { source, context } => Ok(SavedTarget::Local {
                path: self.host.sources.path(*source)?,
                context: context.clone(),
            }),
            Selection::Google {
                account,
                project,
                location,
                cluster,
                endpoint,
            } => {
                if !refs.accounts.iter().any(|r| r.account.id == *account) {
                    return Err(unavailable());
                }
                Ok(SavedTarget::Google {
                    account: *account,
                    project: project.clone(),
                    location: location.clone(),
                    cluster: cluster.clone(),
                    endpoint: *endpoint,
                })
            }
        }
    }
    fn saved_index(&self, refs: &References, selection: &Selection) -> KResult<usize> {
        let target = self.saved_target(refs, selection)?;
        refs.saved
            .iter()
            .position(|r| r.target == target)
            .ok_or_else(unavailable)
    }
    async fn google(&self, id: AccountId) -> KResult<Arc<GoogleProvider>> {
        let slot = self.cache.lock().unwrap().entry(id).or_default().clone();
        let mut cached = slot.lock().await;
        if let Some(binding) = cached.as_ref().filter(|b| b.current()) {
            return Ok(binding.provider.clone());
        }
        *cached = None;
        let binding = self.host.restore(id).await?;
        // Do not use a grant replaced while UserInfo was in flight.
        if !binding.current() {
            return Err(unavailable());
        }
        let provider = binding.provider.clone();
        *cached = Some(binding);
        Ok(provider)
    }
}
#[async_trait]
impl Provider for LocalSession {
    fn local_choices(&self) -> KResult<(AdcChoice, Vec<SavedConnection>)> {
        let refs = self.host.load()?;
        let source = AdcSource::new(&self.host.home, refs.adc, self.host.api.clone());
        let path = std::path::absolute(source.path()).map_err(|_| unavailable())?;
        let mut displayed = self.displayed.lock().unwrap();
        if displayed.as_ref().is_none_or(|(_, p)| p != &path) {
            *displayed = Some((SourceId::new(), path.clone()))
        }
        let adc = AdcChoice {
            id: displayed.as_ref().unwrap().0,
            label: path.display().to_string(),
        };
        let saved = refs
            .saved
            .into_iter()
            .map(|r| SavedConnection {
                label: r.label,
                selection: match r.target {
                    SavedTarget::Local { path, context } => Selection::Local {
                        source: self.host.sources.add(path),
                        context,
                    },
                    SavedTarget::Google {
                        account,
                        project,
                        location,
                        cluster,
                        endpoint,
                    } => Selection::Google {
                        account,
                        project,
                        location,
                        cluster,
                        endpoint,
                    },
                },
            })
            .collect();
        Ok((adc, saved))
    }
    fn save_connection(&self, selection: &Selection, label: Option<String>) -> KResult<()> {
        let label = display_name(label)?;
        self.host.update(|refs| {
            let target = self.saved_target(refs, selection)?;
            let default = match selection {
                Selection::Local { context, .. } => context,
                Selection::Google { cluster, .. } => cluster,
            };
            if let Some(r) = refs.saved.iter_mut().find(|r| r.target == target) {
                if let Some(label) = label {
                    r.label = label
                }
            } else {
                refs.saved.push(ConnectionReference {
                    label: label.unwrap_or_else(|| default.clone()),
                    target,
                });
            }
            Ok(())
        })
    }
    fn edit_connection(
        &self,
        selection: &Selection,
        label: String,
        context: Option<String>,
    ) -> KResult<()> {
        let label = display_name(Some(label))?.ok_or_else(unavailable)?;
        self.host.update(|refs| {
            let index = self.saved_index(refs, selection)?;
            if let Some(context) = context {
                let Selection::Local { source, .. } = selection else {
                    return Err(unavailable());
                };
                let contexts = self.host.sources.contexts(*source)?;
                if contexts.iter().filter(|c| c.name == context).count() != 1 {
                    return Err(unavailable());
                }
                let target = SavedTarget::Local {
                    path: self.host.sources.path(*source)?,
                    context,
                };
                if refs
                    .saved
                    .iter()
                    .enumerate()
                    .any(|(i, r)| i != index && r.target == target)
                {
                    return Err(AppError::new(
                        "duplicate",
                        "settings",
                        "This context is already saved.",
                        false,
                    ));
                }
                refs.saved[index].target = target;
            }
            refs.saved[index].label = label;
            Ok(())
        })
    }
    fn remove_connection(&self, selection: &Selection) -> KResult<()> {
        self.host.update(|refs| {
            let index = self.saved_index(refs, selection)?;
            refs.saved.remove(index);
            Ok(())
        })
    }
    async fn activate_adc(&self, source: SourceId) -> KResult<AccountRef> {
        let path = self
            .displayed
            .lock()
            .unwrap()
            .as_ref()
            .filter(|(id, _)| *id == source)
            .map(|(_, p)| p.clone())
            .ok_or_else(unavailable)?;
        let mut adc = AdcSource::new(&self.host.home, Some(path), self.host.api.clone())
            .verified(None)
            .await?;
        let source = Some((adc.path.clone(), adc.fingerprint));
        let (account, provider) = self.host.update(|refs| {
            if let Some(existing) = refs.accounts.iter().find(|r| {
                r.account.provider == ProviderKind::Adc
                    && r.subject == adc.subject
                    && r.path.as_ref() == Some(&adc.path)
            }) {
                adc.account.id = existing.account.id;
            } else {
                refs.accounts.push(GoogleReference {
                    account: adc.account.clone(),
                    subject: adc.subject.clone(),
                    path: Some(adc.path.clone()),
                    client_id: None,
                });
            }
            Ok((adc.account.clone(), self.host.provider(adc.into())?))
        })?;
        self.cache.lock().unwrap().insert(
            account.id,
            Arc::new(AsyncMutex::new(Some(Cached {
                provider: Arc::new(provider),
                source,
            }))),
        );
        Ok(account)
    }
    async fn accounts(&self) -> KResult<Vec<AccountRef>> {
        Ok(self
            .host
            .load()?
            .accounts
            .into_iter()
            .map(|r| r.account)
            .collect())
    }
    async fn begin(&self) -> KResult<LoginAttempt> {
        self.login.begin().await
    }
    async fn status(&self, attempt: AttemptId) -> KResult<Option<AccountRef>> {
        let account = self.login.status(attempt).await?;
        if let Some(a) = &account {
            self.evict(a.id)
        }
        Ok(account)
    }
    async fn cancel(&self, attempt: AttemptId) -> KResult<()> {
        self.login.cancel(attempt).await;
        Ok(())
    }
    async fn projects(&self, id: AccountId) -> KResult<Vec<Project>> {
        self.google(id).await?.projects().await
    }
    async fn clusters(&self, id: AccountId, project: &str) -> KResult<ClusterPage> {
        self.google(id).await?.clusters(project).await
    }
    async fn resolve(&self, selection: &Selection) -> KResult<Target> {
        let Selection::Google { account, .. } = selection else {
            return Err(unavailable());
        };
        self.google(*account).await?.resolve(selection).await
    }
    fn evict(&self, id: AccountId) {
        self.cache.lock().unwrap().remove(&id);
    }
    async fn forget(&self, id: AccountId) -> KResult<()> {
        let result = self.host.update(|refs| {
            let index = refs
                .accounts
                .iter()
                .position(|r| r.account.id == id)
                .ok_or_else(unavailable)?;
            if refs.accounts.remove(index).account.provider == ProviderKind::Google {
                self.host.keychain.delete(id)?;
            }
            refs.saved
                .retain(|r| !matches!(r.target,SavedTarget::Google{account,..} if account==id));
            Ok(())
        });
        // The Keychain deletion may have succeeded even if the profile save failed.
        self.evict(id);
        result
    }
}
