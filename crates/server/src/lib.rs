mod assets;
mod routes;
mod stream;

pub use routes::{protect, router, Access, WebMode};

pub mod hosted;
#[cfg(any(target_os = "macos", windows))]
mod launch;
#[cfg(any(target_os = "macos", windows))]
pub mod local;
mod oauth;
mod sessions;

#[cfg(test)]
#[path = "../tests/support/image.rs"]
mod image;
