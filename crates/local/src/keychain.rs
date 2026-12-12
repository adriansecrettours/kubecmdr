use kubecmdr_core::{AccountId, KResult};

pub trait Keychain: Send + Sync {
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
            get_generic_password(self.0.service(), &id.to_string()).map_err(|_| failure())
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
