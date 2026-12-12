use kubecmdr_core::*;
use std::net::Ipv4Addr;

#[derive(Clone)]
pub enum GooglePolicy {
    Local,
    /// Exact GCP project IDs and host names or IP literals, without scheme or port.
    Hosted {
        projects: Vec<String>,
        endpoints: Vec<String>,
    },
}
pub(crate) fn denied() -> AppError {
    AppError::new(
        "denied",
        "google",
        "Check account, project and permitted cluster endpoints.",
        false,
    )
}
pub(crate) fn label(s: &str) -> bool {
    (1..=63).contains(&s.len())
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
impl GooglePolicy {
    pub(crate) fn project(&self, id: &str) -> bool {
        label(id)
            && match self {
                Self::Local => true,
                Self::Hosted { projects, .. } => projects.iter().any(|p| p == id),
            }
    }
    fn allowed(&self, host: &str) -> bool {
        match self {
            Self::Local => true,
            Self::Hosted { endpoints, .. } => endpoints.iter().any(|s| s == host),
        }
    }
    pub(crate) fn dns(&self, host: &str) -> bool {
        host.len() <= 253
            && host.ends_with(".gke.goog")
            && host.split('.').all(label)
            && self.allowed(host)
    }
    pub(crate) fn ip(&self, host: &str) -> Option<Ipv4Addr> {
        let ip = host.parse::<Ipv4Addr>().ok()?;
        (self.allowed(host)
            && !ip.is_loopback()
            && !ip.is_link_local()
            && (1..224).contains(&ip.octets()[0]))
        .then_some(ip)
    }
}
