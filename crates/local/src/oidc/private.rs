use crate::{Keychain, Profile};
use kubecmdr_core::{AccountId, KResult};
use std::{path::Path, sync::Arc};

#[cfg(target_os = "macos")]
#[derive(Clone)]
pub(super) struct PrivateRecords(Arc<dyn Keychain>);

#[cfg(target_os = "macos")]
impl PrivateRecords {
    pub(super) fn new(_: Profile, _: &Path, keys: Arc<dyn Keychain>) -> Self {
        Self(keys)
    }
    pub(super) fn get(&self, id: AccountId) -> KResult<Vec<u8>> {
        self.0.get(id)
    }
    pub(super) fn put(&self, id: AccountId, bytes: &[u8]) -> KResult<()> {
        self.0.put(id, bytes)
    }
}

#[cfg(windows)]
pub(super) use encrypted::Encrypted as PrivateRecords;

#[cfg(any(test, windows))]
mod encrypted {
    use super::super::store::failure;
    use super::*;
    use ring::{
        aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM},
        rand::{SecureRandom, SystemRandom},
    };
    use std::{
        fs::File,
        io::{Read, Write},
        path::PathBuf,
    };

    #[derive(Clone)]
    pub(in crate::oidc) struct Encrypted {
        keys: Arc<dyn Keychain>,
        profile: Profile,
        home: PathBuf,
        #[cfg(test)]
        pub(super) mark: fn(&File) -> std::io::Result<()>,
    }

    struct Locked {
        _dirs: Vec<File>,
        lock: File,
        key: LessSafeKey,
        aad: String,
        previous: Option<Vec<u8>>,
    }

    fn write_marker(mut lock: &File) -> std::io::Result<()> {
        lock.write_all(&[1])?;
        lock.sync_all()
    }

    const VERSION: u8 = 1;
    impl Encrypted {
        pub(in crate::oidc) fn new(profile: Profile, home: &Path, keys: Arc<dyn Keychain>) -> Self {
            Self {
                keys,
                profile,
                home: home.into(),
                #[cfg(test)]
                mark: write_marker,
            }
        }

        pub(super) fn path(&self, id: AccountId) -> PathBuf {
            self.profile
                .path(&self.home)
                .with_file_name("oidc")
                .join(id.to_string())
        }

        // Publication is the commit point. A failed marker cannot undo it
        // or put the grant back into the pending-save queue. Retry missing
        // markers only after authenticating the published envelope.
        fn mark_committed(&self, lock: &File) {
            #[cfg(test)]
            let write_marker = self.mark;
            let _ = write_marker(lock);
        }

        // Lock the stable sibling, never the inode that gets replaced. A byte
        // in the lock distinguishes an interrupted first save (key only) from
        // a deleted envelope after a successful commit.
        fn open(&self, id: AccountId, create: bool) -> KResult<Locked> {
            let path = self.path(id);
            let dir = path.parent().unwrap();
            #[cfg(windows)]
            let dirs = super::super::windows::protected_dir(&self.home, dir)?;
            #[cfg(not(windows))]
            let dirs = {
                std::fs::create_dir_all(dir).map_err(|_| failure())?;
                vec![]
            };
            let mut opts = File::options();
            opts.read(true).write(true).truncate(false).create(true);
            #[cfg(windows)]
            super::super::windows::no_follow(&mut opts);
            let lock = opts
                .open(path.with_extension("lock"))
                .map_err(|_| failure())?;
            #[cfg(windows)]
            super::super::windows::check_private(&lock, false)?;
            lock.lock().map_err(|_| failure())?;
            let committed = lock.metadata().map_err(|_| failure())?.len() != 0;
            let mut opts = File::options();
            opts.read(true);
            #[cfg(windows)]
            super::super::windows::no_follow(&mut opts);
            let bytes = match opts.open(&path) {
                Ok(mut file) => {
                    #[cfg(windows)]
                    super::super::windows::check_private(&file, false)?;
                    let mut data = Vec::new();
                    file.read_to_end(&mut data).map_err(|_| failure())?;
                    Some(data)
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound && !committed => None,
                Err(_) => return Err(failure()),
            };
            let raw = match self.keys.record_key(id) {
                Ok(key) => key,
                Err(e) if e.code == "keychainMissing" && bytes.is_none() => {
                    if !create {
                        return Err(e);
                    }
                    let mut key = vec![0; 32];
                    SystemRandom::new().fill(&mut key).map_err(|_| failure())?;
                    self.keys.put(id, &key)?;
                    key
                }
                // A missing key with an existing envelope is corruption.
                // Preserve genuine credential access errors for host recovery.
                Err(e) if e.code == "keychain" => return Err(e),
                Err(_) => return Err(failure()),
            };
            let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &raw).map_err(|_| failure())?);
            let aad = format!("oidc/{VERSION}/{}/{id}", self.profile.service());
            let previous = if let Some(mut bytes) = bytes {
                if bytes.first() != Some(&VERSION) || bytes.len() < 13 {
                    return Err(failure());
                }
                let nonce =
                    Nonce::try_assume_unique_for_key(&bytes[1..13]).map_err(|_| failure())?;
                Some(
                    key.open_in_place(nonce, Aad::from(aad.as_bytes()), &mut bytes[13..])
                        .map_err(|_| failure())?
                        .to_vec(),
                )
            } else {
                None
            };
            if !committed && previous.is_some() {
                self.mark_committed(&lock);
            }
            Ok(Locked {
                _dirs: dirs,
                lock,
                key,
                aad,
                previous,
            })
        }

        pub(in crate::oidc) fn get(&self, id: AccountId) -> KResult<Vec<u8>> {
            self.open(id, false)?
                .previous
                .ok_or_else(crate::keychain::missing)
        }

        pub(in crate::oidc) fn put(&self, id: AccountId, data: &[u8]) -> KResult<()> {
            let current = self.open(id, true)?;
            let mut nonce = [0; 12];
            SystemRandom::new()
                .fill(&mut nonce)
                .map_err(|_| failure())?;
            let mut ciphertext = data.to_vec();
            current
                .key
                .seal_in_place_append_tag(
                    Nonce::assume_unique_for_key(nonce),
                    Aad::from(current.aad.as_bytes()),
                    &mut ciphertext,
                )
                .map_err(|_| failure())?;
            let path = self.path(id);
            let mut temp =
                tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(|_| failure())?;
            #[cfg(windows)]
            super::super::windows::check_private(temp.as_file(), false)?;
            temp.write_all(&[VERSION])
                .and_then(|_| temp.write_all(&nonce))
                .and_then(|_| temp.write_all(&ciphertext))
                .and_then(|_| temp.as_file().sync_all())
                .map_err(|_| failure())?;
            #[cfg(test)]
            self.keys.before_record_commit()?;
            temp.persist(path).map_err(|_| failure())?;
            if current.previous.is_none() {
                self.mark_committed(&current.lock);
            }
            Ok(())
        }
    }
}

#[cfg(test)]
use encrypted::Encrypted;
#[cfg(test)]
mod tests {
    use super::super::store::tests::Fake;
    use super::*;

    #[test]
    fn private_restart_tamper_and_interruption() -> KResult<()> {
        let home = tempfile::tempdir().unwrap();
        let keys = Arc::new(Fake {
            limit: Some(32),
            ..Fake::default()
        });
        let open = |profile| Encrypted::new(profile, home.path(), keys.clone());
        let id = AccountId::new();
        let other = AccountId::new();
        open(Profile::Desktop).put(id, &[42; 16384])?;
        let reopened = open(Profile::Desktop);
        assert_eq!(reopened.get(id)?, vec![42; 16384]);
        let path = reopened.path(id);
        let before = std::fs::read(&path).unwrap();
        assert!(!before.windows(32).any(|s| s == [42; 32]));
        *keys.fail_after.lock().unwrap() = Some(0);
        assert!(reopened.put(id, b"new").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        *keys.fail_after.lock().unwrap() = None;
        reopened.put(id, &[42; 16384])?;
        assert_ne!(std::fs::read(&path).unwrap(), before);

        let swapped = open(Profile::LocalServer);
        swapped.put(id, b"other profile")?;
        std::fs::write(swapped.path(id), &before).unwrap();
        assert!(swapped.get(id).is_err());
        keys.put(other, &keys.get(id)?)?;
        std::fs::write(reopened.path(other), &before).unwrap();
        assert!(reopened.get(other).is_err());
        assert!(reopened.put(other, b"replacement").is_err());
        std::fs::write(&path, &before[..before.len() - 1]).unwrap();
        assert!(reopened.get(id).is_err());
        assert!(reopened.put(id, b"replacement").is_err());
        std::fs::write(&path, &before).unwrap();
        keys.delete(id)?;
        assert!(reopened.get(id).is_err());
        assert!(reopened.put(id, b"replacement").is_err());
        assert!(keys.get(id).is_err());
        Ok(())
    }

    #[test]
    fn private_retry_first_commit_without_replacing_key() -> KResult<()> {
        let home = tempfile::tempdir().unwrap();
        let keys = Arc::new(Fake {
            limit: Some(32),
            ..Fake::default()
        });
        let id = AccountId::new();
        let records = Encrypted::new(Profile::Desktop, home.path(), keys.clone());
        *keys.fail_after.lock().unwrap() = Some(0);
        assert!(records.put(id, b"first").is_err());
        assert!(!records.path(id).exists());
        *keys.fail_after.lock().unwrap() = None;
        records.put(id, b"retry")?;
        assert_eq!(records.get(id)?, b"retry");
        assert_eq!(*keys.writes.lock().unwrap(), 1);
        std::fs::remove_file(records.path(id)).unwrap();
        assert!(records.get(id).is_err());
        assert!(records.put(id, b"replacement").is_err());
        Ok(())
    }

    #[test]
    fn private_marker_failure_after_publication() -> KResult<()> {
        let home = tempfile::tempdir().unwrap();
        let keys = Arc::new(Fake {
            limit: Some(32),
            ..Fake::default()
        });
        let id = AccountId::new();
        let open = || Encrypted::new(Profile::Desktop, home.path(), keys.clone());
        let mut interrupted = open();
        interrupted.mark = |_| Err(std::io::Error::other("marker unavailable"));
        let lock = interrupted.path(id).with_extension("lock");
        *keys.fail_after.lock().unwrap() = Some(0);
        assert!(interrupted.put(id, b"rotation").is_err());
        *keys.fail_after.lock().unwrap() = None;
        // A retry that publishes the rotation must report success even
        // when the marker cannot be written.
        interrupted.put(id, b"rotation")?;
        assert_eq!(std::fs::metadata(&lock).unwrap().len(), 0);
        drop(interrupted);
        assert_eq!(open().get(id)?, b"rotation");
        assert_eq!(std::fs::metadata(&lock).unwrap().len(), 1);
        assert_eq!(*keys.writes.lock().unwrap(), 1);
        std::fs::remove_file(open().path(id)).unwrap();
        assert!(open().put(id, b"replacement").is_err());
        Ok(())
    }

    #[test]
    fn private_concurrent_first_use() -> KResult<()> {
        let home = tempfile::tempdir().unwrap();
        let keys = Arc::new(Fake::default());
        let id = AccountId::new();
        let records = Encrypted::new(Profile::Desktop, home.path(), keys.clone());
        std::thread::scope(|s| {
            let workers: Vec<_> = (0..8)
                .map(|_| s.spawn(|| records.put(id, b"test")))
                .collect();
            for worker in workers {
                worker.join().unwrap().unwrap();
            }
        });
        assert_eq!(records.get(id)?, b"test");
        assert_eq!(*keys.writes.lock().unwrap(), 1);
        Ok(())
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires an unlocked disposable OS credential store"]
fn private_native_round_trip() -> KResult<()> {
    let home = tempfile::tempdir().unwrap();
    let profile = Profile::Desktop;
    #[cfg(target_os = "macos")]
    let keys = Arc::new(crate::MacKeychain(profile));
    #[cfg(windows)]
    let keys = Arc::new(crate::WindowsKeychain(profile));
    let id = AccountId::new();
    let open = || PrivateRecords::new(profile, home.path(), keys.clone());
    let data = vec![42; 16384];
    let result = open().put(id, &data).and_then(|_| open().get(id));
    keys.delete(id)?;
    assert_eq!(result?, data);
    Ok(())
}
