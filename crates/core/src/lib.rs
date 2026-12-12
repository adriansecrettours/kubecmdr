mod protocol;
mod registry;
mod sessions;

pub use protocol::*;
pub use registry::*;
pub use sessions::*;

pub type KResult<T> = Result<T, AppError>;

/// Only public, user-safe descriptions belong in this error.
#[derive(Debug, Clone, serde::Serialize)]
pub struct AppError {
    pub code: String,
    pub operation: String,
    pub message: String,
    pub retryable: bool,
}
impl AppError {
    pub fn new(code: &str, operation: &str, message: &str, retryable: bool) -> Self {
        Self {
            code: code.into(),
            operation: operation.into(),
            message: message.into(),
            retryable,
        }
    }
}
impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for AppError {}

/// Kubernetes resource names accepted in request paths and Monitoring filters.
pub fn valid_resource_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 253
        && value.split('.').all(|label| {
            let bytes = label.as_bytes();
            !bytes.is_empty()
                && bytes[0] != b'-'
                && !label.ends_with('-')
                && bytes
                    .iter()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
        })
}
