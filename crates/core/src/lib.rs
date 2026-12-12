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
