use super::file::{conflict, SharedFile};
use super::{BindingKey, ClusterBinding, OidcBinding};
use crate::{Keychain, Profile};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use kubecmdr_core::{AccountId, AppError, KResult};
use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct Grant {
    pub id: Option<String>,
    pub refresh: Option<String>,
    pub subject: Option<String>,
    /// Unix seconds. Imported credentials have no known acquisition time.
    pub acquired: Option<u64>,
    pub recovery: bool,
}

impl Grant {
    fn imported(b: &OidcBinding) -> Self {
        Self {
            id: b.id_token.clone(),
            refresh: b.refresh_token.clone(),
            ..Self::default()
        }
    }
}

pub(super) fn failure() -> AppError {
    AppError::new(
        "oidcStorage",
        "credentials",
        "Could not read or save OIDC credentials. Check secure storage and file access.",
        false,
    )
}

fn changed() -> AppError {
    AppError::new(
        "oidcBindingChanged",
        "credentials",
        "Connection settings changed. Sign in again or renew credentials externally.",
        false,
    )
}

// JSON tuples frame variable-length fields and distinguish absent from empty.
fn fingerprint(fields: impl Serialize) -> KResult<String> {
    let bytes = serde_json::to_vec(&fields).map_err(|_| failure())?;
    Ok(URL_SAFE_NO_PAD.encode(digest(&SHA256, &bytes)))
}

fn path_key(path: &Path) -> String {
    URL_SAFE_NO_PAD.encode(digest(&SHA256, path.as_os_str().as_encoded_bytes()))
}

fn account_key(key: &BindingKey) -> KResult<String> {
    fingerprint((path_key(&key.path), &key.user))
}

fn provider(b: &OidcBinding) -> KResult<String> {
    fingerprint((&b.issuer, &b.client_id, &b.client_secret, &b.issuer_ca))
}

fn cluster(c: &ClusterBinding) -> KResult<String> {
    fingerprint((&c.server, &c.ca))
}

#[derive(Serialize, Deserialize)]
struct Record {
    account: String,
    provider: String,
    allowed: BTreeSet<String>,
    source_id: String,
    source_refresh: String,
    // External replacements leave only fingerprints until our next rotation.
    grant: Option<Grant>,
    #[serde(default)]
    recovery: bool,
    #[serde(default)]
    acquired: Option<u64>,
    // Stage only fingerprints and recovery state before a shared rename.
    // The disk generation determines which record survived an interruption.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending: Option<Box<Record>>,
}

impl Record {
    fn enroll(b: &OidcBinding, grant: Option<Grant>) -> KResult<Self> {
        Ok(Self {
            account: account_key(&b.key)?,
            provider: provider(b)?,
            allowed: b.allowed.iter().map(cluster).collect::<KResult<_>>()?,
            source_id: fingerprint(&b.id_token)?,
            source_refresh: fingerprint(&b.refresh_token)?,
            grant,
            recovery: false,
            pending: None,
            acquired: None,
        })
    }

    fn accepts(&self, b: &OidcBinding) -> KResult<bool> {
        Ok(self.provider == provider(b)? && self.allowed.contains(&cluster(&b.target)?))
    }
}

// Authenticate the exact selection shown to this owner without returning
// credentials or keeping a second copy of each file in memory.
pub(super) fn snapshot(
    key: &ring::hmac::Key,
    source: kubecmdr_core::SourceId,
    b: &OidcBinding,
) -> KResult<String> {
    let settings = fingerprint((
        source,
        path_key(&b.registered_path),
        &b.context,
        &b.namespace,
        &b.scopes,
        cluster(&b.target)?,
        Record::enroll(b, None)?,
    ))?;
    Ok(URL_SAFE_NO_PAD.encode(ring::hmac::sign(key, settings.as_bytes())))
}

#[derive(Clone)]
pub(crate) struct Store {
    pub(super) profile: Profile,
    pub(super) home: PathBuf,
    records: super::private::PrivateRecords,
}

impl Store {
    pub(crate) fn new(profile: Profile, home: &Path, keychain: Arc<dyn Keychain>) -> Self {
        Self {
            profile,
            home: home.into(),
            records: super::private::PrivateRecords::new(profile, home, keychain),
        }
    }

    pub(crate) fn preference(&self, path: &Path) -> KResult<(bool, u64)> {
        let refs = self.profile.load(&self.home)?;
        Ok(refs
            .oidc_consent
            .get(&path_key(path))
            .copied()
            .unwrap_or_default())
    }

    pub(crate) fn set(&self, path: &Path, expected: u64, share: bool) -> KResult<u64> {
        self.profile.update(&self.home, |refs| {
            let current = refs.oidc_consent.entry(path_key(path)).or_default();
            if current.1 != expected {
                return Err(AppError::new(
                    "oidcConsentChanged",
                    "settings",
                    "Storage settings changed. Reload and try again.",
                    true,
                ));
            }
            let revision = expected.checked_add(1).ok_or_else(failure)?;
            if share {
                let f = SharedFile::inspect(&self.home, path)?;
                refs.oidc_directories
                    .insert(path_key(path), fingerprint(f.directories())?);
            } else {
                refs.oidc_directories.remove(&path_key(path));
            }
            *current = (share, revision);
            Ok(revision)
        })
    }

    // A login snapshots the private generation without locking the file while
    // the browser is open. Recheck under the file lock after the callback.
    pub(super) fn generation(&self, key: &BindingKey) -> KResult<String> {
        fingerprint(self.record(key)?.and_then(|(_, record)| record.grant))
    }

    fn record(&self, key: &BindingKey) -> KResult<Option<(AccountId, Record)>> {
        let refs = self.profile.load(&self.home)?;
        let account = account_key(key)?;
        let Some(&id) = refs.oidc_accounts.get(&account) else {
            return Ok(None);
        };
        let bytes = match self.records.get(id) {
            Ok(bytes) => bytes,
            Err(e) if e.code == "keychainMissing" => return Ok(None),
            Err(e) => return Err(e),
        };
        let record: Record = serde_json::from_slice(&bytes).map_err(|_| failure())?;
        if record.account != account {
            return Err(failure());
        }
        Ok(Some((id, record)))
    }

    #[cfg(test)]
    pub(crate) fn load(&self, b: &OidcBinding) -> KResult<Grant> {
        self.lock(&b.key.path)?.load(b)
    }

    fn load_locked(&self, b: &OidcBinding) -> KResult<Grant> {
        let Some((id, mut record)) = self.record(&b.key)? else {
            return Ok(Grant::imported(b));
        };
        if let Some(pending) = record.pending.take() {
            if pending.source_id == fingerprint(&b.id_token)?
                && pending.source_refresh == fingerprint(&b.refresh_token)?
            {
                record = *pending;
            }
            self.write(id, &record)?;
        }
        let new_id = fingerprint(&b.id_token)? != record.source_id;
        let new_refresh = fingerprint(&b.refresh_token)? != record.source_refresh;
        if !new_id && !new_refresh {
            return if record.accepts(b)? {
                Ok(record.grant.unwrap_or_else(|| Grant {
                    recovery: record.recovery,
                    acquired: record.acquired,
                    ..Grant::imported(b)
                }))
            } else {
                Err(changed())
            };
        }

        // A deletion or partial edit must not carry an unchanged token to a new target.
        let mut replacement = Record::enroll(b, None)?;
        let fresh = (new_id || b.id_token.is_none())
            && (new_refresh || b.refresh_token.is_none())
            && [&b.id_token, &b.refresh_token]
                .into_iter()
                .flatten()
                .any(|token| !token.trim().is_empty());
        if !fresh {
            if !record.accepts(b)? {
                return Err(changed());
            }
            replacement.allowed = record.allowed;
        }
        // Supersede the old rotation durably, even if the file is later reverted.
        self.write(id, &replacement)?;
        Ok(Grant::imported(b))
    }

    fn write(&self, id: AccountId, record: &Record) -> KResult<()> {
        self.records
            .put(id, &serde_json::to_vec(record).map_err(|_| failure())?)
    }

    pub(crate) fn save_private(&self, b: &OidcBinding, grant: &Grant) -> KResult<()> {
        if let Some((id, mut record)) = self.record(&b.key)? {
            if !record.accepts(b)?
                || record.source_id != fingerprint(&b.id_token)?
                || record.source_refresh != fingerprint(&b.refresh_token)?
            {
                return Err(changed());
            }
            record.grant = Some(grant.clone());
            return self.write(id, &record);
        }
        self.save_login(b, grant)
    }

    /// Explicit login can enroll a new set of clusters. Refresh cannot.
    pub(crate) fn save_login(&self, b: &OidcBinding, grant: &Grant) -> KResult<()> {
        let record = Record::enroll(b, Some(grant.clone()))?;
        self.write(self.account(&record)?, &record)
    }

    fn account(&self, record: &Record) -> KResult<AccountId> {
        self.profile.update(&self.home, |refs| {
            Ok(*refs
                .oidc_accounts
                .entry(record.account.clone())
                .or_insert_with(AccountId::new))
        })
    }
}

/// A process-wide advisory lock for one canonical path. Both profiles
/// use the same lock directory, independent of the replaced file inode.
pub(crate) struct LockedStore {
    store: Store,
    path: PathBuf,
    _lock: std::fs::File,
}

impl Drop for LockedStore {
    fn drop(&mut self) {
        // A concurrent fork may briefly retain the same open file description
        // until exec. Release at the end of the critical section explicitly.
        let _ = self._lock.unlock();
    }
}

pub(crate) struct SavePlan {
    pub(super) generation: String,
    revision: u64,
    file: Option<SharedFile>,
}

impl Store {
    #[cfg(windows)]
    fn open_lock(&self, path: &Path) -> KResult<std::fs::File> {
        use super::windows::{check_private, lock_key, no_follow, protected_dir};
        let dir = self.home.join("AppData/Local/kubecmdr/oidc-locks");
        let _pins = protected_dir(&self.home, &dir)?;
        let mut options = std::fs::File::options();
        no_follow(&mut options);
        let file = options
            .read(true)
            .write(true)
            .truncate(false)
            .create(true)
            .open(dir.join(lock_key(path)?))
            .map_err(|_| failure())?;
        check_private(&file, false)?;
        Ok(file)
    }

    #[cfg(target_os = "macos")]
    fn open_lock(&self, path: &Path) -> KResult<std::fs::File> {
        use std::os::unix::fs::OpenOptionsExt;
        let dir = self
            .home
            .join("Library/Application Support/kubecmdr/oidc-locks");
        std::fs::create_dir_all(&dir).map_err(|_| failure())?;
        std::fs::File::options()
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as _)
            .open(dir.join(path_key(path)))
            .map_err(|_| failure())
    }

    pub(crate) fn lock(&self, path: &Path) -> KResult<LockedStore> {
        let file = self.open_lock(path)?;
        file.lock().map_err(|_| failure())?;
        Ok(LockedStore {
            store: self.clone(),
            path: path.into(),
            _lock: file,
        })
    }

    pub(crate) fn try_lock(&self, path: &Path) -> KResult<Option<LockedStore>> {
        let file = self.open_lock(path)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(LockedStore {
                store: self.clone(),
                path: path.into(),
                _lock: file,
            })),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(_) => Err(failure()),
        }
    }

    #[cfg(test)]
    pub(crate) fn persist(&self, b: &OidcBinding, grant: &Grant) -> KResult<()> {
        let locked = self.lock(&b.key.path)?;
        let plan = locked.preflight(b)?;
        locked.persist(b, grant, &plan)
    }
}

impl LockedStore {
    #[cfg(all(test, target_os = "macos"))]
    pub(super) fn duplicate_lock_for_test(&self) -> std::fs::File {
        self._lock.try_clone().unwrap()
    }

    fn current(&self, b: &OidcBinding) -> KResult<()> {
        if self.path != b.key.path
            || OidcBinding::read(&b.registered_path, &b.context)?.as_ref() != Some(b)
        {
            return Err(conflict());
        }
        Ok(())
    }

    pub(crate) fn load(&self, b: &OidcBinding) -> KResult<Grant> {
        self.current(b)?;
        self.store.load_locked(b)
    }

    // Ignore staged shared writes. The binding itself identifies the disk
    // generation and a staged record has not replaced the private grant.
    pub(crate) fn generation(&self, key: &BindingKey) -> KResult<String> {
        if self.path != key.path {
            return Err(conflict());
        }
        self.store.generation(key)
    }

    pub(crate) fn preflight(&self, b: &OidcBinding) -> KResult<SavePlan> {
        self.current(b)?;
        let refs = self.store.profile.load(&self.store.home)?;
        let key = path_key(&self.path);
        let (shared, revision) = refs.oidc_consent.get(&key).copied().unwrap_or_default();
        let file = if shared {
            let f = SharedFile::inspect(&self.store.home, &b.registered_path)?;
            if refs.oidc_directories.get(&key) != Some(&fingerprint(f.directories())?) {
                return Err(conflict());
            }
            f.preflight(b)?;
            Some(f)
        } else {
            None
        };
        Ok(SavePlan {
            generation: self.generation(&b.key)?,
            revision,
            file,
        })
    }

    pub(crate) fn persist(&self, b: &OidcBinding, grant: &Grant, plan: &SavePlan) -> KResult<()> {
        self.commit(b, grant, plan, false)
    }

    pub(crate) fn persist_login(
        &self,
        b: &OidcBinding,
        grant: &Grant,
        plan: &SavePlan,
    ) -> KResult<()> {
        self.commit(b, grant, plan, true)
    }

    fn commit(&self, b: &OidcBinding, grant: &Grant, plan: &SavePlan, login: bool) -> KResult<()> {
        self.current(b)?;
        let store = &self.store;
        let Some(file) = &plan.file else {
            if store.preference(&self.path)? != (false, plan.revision) {
                return Err(conflict());
            }
            return if login {
                store.save_login(b, grant)
            } else {
                store.save_private(b, grant)
            };
        };
        let mut next = b.clone();
        next.id_token = grant.id.clone();
        next.refresh_token = grant.refresh.clone();
        let mut record = Record::enroll(&next, None)?;
        record.acquired = grant.acquired;
        record.recovery = grant.recovery || grant.id.is_none();
        let mut prior = match store.record(&b.key)? {
            Some((_, prior)) => prior,
            None => Record::enroll(b, None)?,
        };
        if !login {
            if !prior.accepts(b)?
                || prior.source_id != fingerprint(&b.id_token)?
                || prior.source_refresh != fingerprint(&b.refresh_token)?
            {
                return Err(changed());
            }
            record.allowed = prior.allowed.clone();
        }
        let id = store.account(&record)?;
        // Let opt-out proceed during network I/O. Serialize only the final
        // consent check and rename with Profile::update.
        let _settings = store.profile.lock(&store.home)?;
        if store.preference(&self.path)? != (true, plan.revision) {
            return Err(conflict());
        }
        prior.pending = Some(Box::new(record));
        store.write(id, &prior)?;
        file.replace(b, grant)?;
        store.write(id, prior.pending.as_ref().unwrap())
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::{ConnectionReference, SavedTarget};
    use std::{collections::HashMap, fs, sync::Mutex};

    #[derive(Default)]
    pub(crate) struct Fake {
        pub(crate) items: Mutex<HashMap<AccountId, Vec<u8>>>,
        pub(crate) limit: Option<usize>,
        pub(crate) writes: Mutex<usize>,
        pub(crate) denied: Mutex<bool>,
        pub(crate) fail_after: Mutex<Option<usize>>,
    }

    impl Keychain for Fake {
        fn get(&self, id: AccountId) -> KResult<Vec<u8>> {
            if *self.denied.lock().unwrap() {
                return Err(AppError::new("keychain", "credentials", "Denied", false));
            }
            self.items
                .lock()
                .unwrap()
                .get(&id)
                .cloned()
                .ok_or_else(crate::keychain::missing)
        }
        fn before_record_commit(&self) -> KResult<()> {
            if let Some(left) = self.fail_after.lock().unwrap().as_mut() {
                if *left == 0 {
                    return Err(failure());
                }
                *left -= 1;
            }
            Ok(())
        }
        fn put(&self, id: AccountId, value: &[u8]) -> KResult<()> {
            if self.limit.is_some_and(|max| value.len() > max) {
                return Err(failure());
            }
            #[cfg(target_os = "macos")]
            if self.limit.is_none() {
                self.before_record_commit()?;
            }
            *self.writes.lock().unwrap() += 1;
            self.items.lock().unwrap().insert(id, value.to_vec());
            Ok(())
        }
        fn delete(&self, id: AccountId) -> KResult<()> {
            self.items.lock().unwrap().remove(&id);
            Ok(())
        }
    }

    fn source(path: &Path, refresh: &str, comment: &str) -> OidcBinding {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            path,
            format!(
                "contexts:
- {{name: ctx, context: {{cluster: a, user: synthetic-user}}}}
clusters:
- {{name: a, cluster: {{server: https://a.invalid}}}}
users:
- name: synthetic-user
  user:
    auth-provider:
      name: oidc
      config:
        idp-issuer-url: https://issuer.invalid
        client-id: synthetic-client
        client-secret: synthetic-secret
        refresh-token: {refresh} # {comment}"
            ),
        )
        .unwrap();
        OidcBinding::read(path, "ctx").unwrap().unwrap()
    }

    fn rotated() -> Grant {
        Grant {
            id: None,
            refresh: Some("synthetic-rotation".into()),
            subject: Some("synthetic-subject".into()),
            acquired: Some(123),
            recovery: true,
        }
    }

    #[test]
    fn oidc_store_restart_comment_external_and_shortcut() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join(".kube/config");
        let b = source(&path, "synthetic-old", "");
        let keys = Arc::new(Fake::default());
        let open = || Store::new(Profile::Desktop, home.path(), keys.clone());
        Profile::Desktop
            .update(home.path(), |refs| {
                refs.saved.push(ConnectionReference {
                    label: "example".into(),
                    target: SavedTarget::Local {
                        path: path.clone(),
                        context: "ctx".into(),
                    },
                });
                Ok(())
            })
            .unwrap();
        open().save_private(&b, &rotated()).unwrap();
        Profile::Desktop
            .update(home.path(), |refs| {
                refs.saved.clear();
                Ok(())
            })
            .unwrap();
        open().set(&b.key.path, 0, true).unwrap();
        let edited = source(&path, "synthetic-old", "new comment");
        let after_comment = open().load(&edited).unwrap();
        assert_eq!(after_comment.refresh, rotated().refresh);
        assert!(after_comment.recovery);
        assert_eq!(after_comment.acquired, Some(123));
        open().set(&b.key.path, 1, false).unwrap();
        assert_eq!(open().load(&b).unwrap().subject, rotated().subject);
        let json = fs::read_to_string(Profile::Desktop.path(home.path())).unwrap();
        assert!(!json.contains("synthetic") && !json.contains("invalid"));
        let external = source(&path, "synthetic-external", "");
        let imported = open().load(&external).unwrap();
        assert_eq!(imported.refresh, external.refresh_token);
        assert!(!imported.recovery);
        assert!(open().load(&b).is_err());
        let reverted = source(&path, "synthetic-old", "");
        assert_eq!(open().load(&reverted).unwrap().refresh, b.refresh_token);
    }

    #[test]
    fn oidc_store_legacy_consent_and_isolation() {
        let home = tempfile::tempdir().unwrap();
        let path = Profile::Desktop.path(home.path());
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, r#"{"saved":[]}"#).unwrap();
        let b = source(&home.path().join(".kube/config"), "old", "");
        let other = source(&home.path().join(".kube/second"), "old", "");
        let keys = Arc::new(Fake::default());
        let desk = Store::new(Profile::Desktop, home.path(), keys.clone());
        let web = Store::new(Profile::LocalServer, home.path(), keys.clone());
        assert_eq!(desk.preference(&b.key.path).unwrap(), (false, 0));
        assert_eq!(desk.set(&b.key.path, 0, true).unwrap(), 1);
        assert!(desk.set(&b.key.path, 0, false).is_err());
        assert_eq!(desk.preference(&b.key.path).unwrap(), (true, 1));
        assert_eq!(web.preference(&b.key.path).unwrap(), (false, 0));
        assert_eq!(desk.preference(&other.key.path).unwrap(), (false, 0));
        desk.save_private(&b, &rotated()).unwrap();
        assert_eq!(web.load(&b).unwrap().refresh, b.refresh_token);
        assert_eq!(desk.load(&other).unwrap().refresh, other.refresh_token);
        web.save_private(&b, &rotated()).unwrap();
        desk.save_private(&other, &rotated()).unwrap();
        assert_eq!(keys.items.lock().unwrap().len(), 3);
    }

    #[test]
    fn oidc_store_denied_vs_missing() {
        let home = tempfile::tempdir().unwrap();
        let b = source(&home.path().join(".kube/config"), "old", "");
        let keys = Arc::new(Fake::default());
        let store = Store::new(Profile::Desktop, home.path(), keys.clone());
        store.save_private(&b, &rotated()).unwrap();
        *keys.denied.lock().unwrap() = true;
        assert!(store.load(&b).is_err());
        *keys.denied.lock().unwrap() = false;
        keys.items.lock().unwrap().clear();
        // An encrypted record whose key disappeared is damaged, not absent.
        #[cfg(windows)]
        assert!(store.load(&b).is_err());
        #[cfg(target_os = "macos")]
        assert_eq!(store.load(&b).unwrap().refresh, b.refresh_token);
    }

    #[test]
    fn oidc_store_no_silent_expansion_or_substitution() {
        let home = tempfile::tempdir().unwrap();
        let mut b = source(&home.path().join(".kube/config"), "old", "");
        let store = Store::new(Profile::Desktop, home.path(), Arc::new(Fake::default()));
        store.save_private(&b, &rotated()).unwrap();
        for change in 0..4 {
            let mut changed = b.clone();
            match change {
                0 => changed.client_id.push('x'),
                1 => changed.issuer.push('x'),
                2 => changed.issuer_ca = Some(vec![1]),
                _ => changed.client_secret = None,
            }
            assert!(store.load_locked(&changed).is_err());
        }
        let mut added = b.target.clone();
        added.ca = Some(vec![1]);
        b.allowed.insert(added.clone());
        store.save_private(&b, &rotated()).unwrap();
        let mut partial = b.clone();
        partial.id_token = Some("partial-id".into());
        assert_eq!(store.load_locked(&partial).unwrap().id, partial.id_token);
        partial.target = added.clone();
        assert!(store.load_locked(&partial).is_err());
        b.target = added;
        assert!(store.load_locked(&b).is_err());
        b.target.server = "https://new.invalid".into();
        b.allowed.insert(b.target.clone());
        assert!(store.load_locked(&b).is_err());
        let mut partial = b.clone();
        partial.id_token = Some("new-id".into());
        assert!(store.load_locked(&partial).is_err());
        assert!(store.save_private(&b, &rotated()).is_err());
        b.refresh_token = Some("new".into());
        assert_eq!(store.load_locked(&b).unwrap().refresh, b.refresh_token);
        b.issuer.push_str("/changed");
        assert!(store.load_locked(&b).is_err());
        store.save_login(&b, &rotated()).unwrap();
        assert_eq!(store.load_locked(&b).unwrap().refresh, rotated().refresh);
    }
}
