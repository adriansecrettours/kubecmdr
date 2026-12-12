use kubecmdr_core::{AppError, KResult};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Identity {
    pub sub: String,
    pub email: Option<String>,
}
impl Identity {
    pub fn verify(&self, expected: Option<&str>) -> KResult<()> {
        if self.sub.trim().is_empty()
            || self.sub.len() > 255
            || !self.sub.is_ascii()
            || self.sub.bytes().any(|b| b.is_ascii_control())
        {
            return Err(unverified());
        }
        if expected.is_some_and(|s| s != self.sub) {
            return Err(AppError::new(
                "identity_changed",
                "identity",
                "This credential belongs to another account. Add it separately.",
                false,
            ));
        }
        Ok(())
    }
}
pub(crate) fn unverified() -> AppError {
    AppError::new(
        "identity_unverified",
        "identity",
        "Could not verify the account. Retry or use Google Sign-In.",
        true,
    )
}
