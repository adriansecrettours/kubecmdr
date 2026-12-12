mod assets;
mod routes;
mod stream;

pub use routes::{protect, router, Access, WebMode};

#[cfg(target_os = "macos")]
mod launch;
#[cfg(target_os = "macos")]
pub mod local;
