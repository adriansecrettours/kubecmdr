use kubecmdr_core::{AccountId, KResult};

#[cfg(any(target_os = "macos", windows))]
pub(crate) fn missing() -> kubecmdr_core::AppError {
    kubecmdr_core::AppError::new(
        "keychainMissing",
        "credentials",
        "The saved credential was not found.",
        false,
    )
}

pub trait Keychain: Send + Sync {
    #[cfg(any(windows, test))]
    fn record_key(&self, id: AccountId) -> KResult<Vec<u8>> {
        self.get(id)
    }

    #[cfg(test)]
    fn before_record_commit(&self) -> KResult<()> {
        Ok(())
    }
    fn put(&self, id: AccountId, token: &[u8]) -> KResult<()>;
    fn get(&self, id: AccountId) -> KResult<Vec<u8>>;
    fn delete(&self, id: AccountId) -> KResult<()>;
}

#[cfg(target_os = "macos")]
pub struct MacKeychain(pub crate::Profile);

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use kubecmdr_core::AppError;
    use security_framework::passwords::*;
    fn failure() -> AppError {
        AppError::new(
            "keychain",
            "credentials",
            "Could not access the macOS Keychain.",
            false,
        )
    }
    impl Keychain for MacKeychain {
        fn put(&self, id: AccountId, token: &[u8]) -> KResult<()> {
            set_generic_password(self.0.service(), &id.to_string(), token).map_err(|_| failure())
        }
        fn get(&self, id: AccountId) -> KResult<Vec<u8>> {
            get_generic_password(self.0.service(), &id.to_string()).map_err(|e| {
                if e.code() == -25300 {
                    missing()
                } else {
                    failure()
                }
            })
        }
        fn delete(&self, id: AccountId) -> KResult<()> {
            match delete_generic_password(self.0.service(), &id.to_string()) {
                Ok(()) => Ok(()),
                Err(e) if e.code() == -25300 => Ok(()), // errSecItemNotFound
                Err(_) => Err(failure()),
            }
        }
    }
}

#[cfg(windows)]
pub struct WindowsKeychain(pub crate::Profile);

#[cfg(windows)]
mod windows {
    use super::*;
    use kubecmdr_core::AppError;
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::*,
    };

    fn failure() -> AppError {
        AppError::new(
            "keychain",
            "credentials",
            "Could not access Windows Credential Manager.",
            false,
        )
    }

    impl WindowsKeychain {
        fn target(&self, id: AccountId) -> Vec<u16> {
            format!("{}/{}", self.0.service(), id)
                .encode_utf16()
                .chain([0])
                .collect()
        }
    }

    impl Keychain for WindowsKeychain {
        fn put(&self, id: AccountId, token: &[u8]) -> KResult<()> {
            if token.is_empty() || token.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
                return Err(failure());
            }
            let mut target = self.target(id);
            let credential = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: target.as_mut_ptr(),
                CredentialBlobSize: token.len() as u32,
                CredentialBlob: token.as_ptr().cast_mut(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                ..Default::default()
            };
            // SAFETY: CredWriteW copies the input buffers, which live through the call.
            if unsafe { CredWriteW(&credential, 0) } == 0 {
                return Err(failure());
            }
            Ok(())
        }

        fn get(&self, id: AccountId) -> KResult<Vec<u8>> {
            // Preserve the existing generic error for Google credentials.
            self.record_key(id).map_err(|_| failure())
        }

        fn record_key(&self, id: AccountId) -> KResult<Vec<u8>> {
            let target = self.target(id);
            let mut entry = std::ptr::null_mut();
            // SAFETY: CredReadW initializes entry on success. Its blob belongs to
            // that allocation, so copy the bytes before freeing it exactly once.
            unsafe {
                if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut entry) == 0 {
                    return Err(if GetLastError() == ERROR_NOT_FOUND {
                        missing()
                    } else {
                        failure()
                    });
                }
                let blob = (*entry).CredentialBlob;
                let len = (*entry).CredentialBlobSize as usize;
                let token = (!blob.is_null() && len > 0)
                    .then(|| std::slice::from_raw_parts(blob, len).to_vec());
                CredFree(entry.cast());
                token.ok_or_else(failure)
            }
        }

        fn delete(&self, id: AccountId) -> KResult<()> {
            let target = self.target(id);
            // SAFETY: target is NUL-terminated and lives through the call.
            unsafe {
                if CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) == 0
                    && GetLastError() != ERROR_NOT_FOUND
                {
                    return Err(failure());
                }
            }
            Ok(())
        }
    }
}
