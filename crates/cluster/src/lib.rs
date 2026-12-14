mod allocation;
mod client;
mod discovery;
mod files;
mod flux;
mod history;
mod info;
mod pod_metrics;
mod pod_usage;
mod policy;
mod routes;
mod secrets;
mod watch;
mod workloads;

pub use client::{Cluster, ForwardChannel, ForwardTarget};
mod details;
pub mod edit;
mod logs;
pub mod volume;

pub use client::shell::{ShellIo, TerminalSize};
