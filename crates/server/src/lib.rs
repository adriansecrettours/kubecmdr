mod assets;
mod routes;
mod stream;

pub use routes::{protect, router, Access, WebMode};

pub mod hosted;
#[cfg(target_os = "macos")]
mod launch;
#[cfg(target_os = "macos")]
pub mod local;
mod oauth;
mod sessions;

#[cfg(test)]
#[path = "../tests/support/image.rs"]
mod image;
