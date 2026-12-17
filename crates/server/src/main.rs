use kubecmdr_core::{AppError, KResult};

#[cfg_attr(any(target_os = "macos", windows), tokio::main)]
#[cfg_attr(
    not(any(target_os = "macos", windows)),
    tokio::main(flavor = "current_thread")
)]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

async fn run() -> KResult<()> {
    let mut args = std::env::args_os().skip(1).peekable();
    if args.peek().is_some_and(|s| s == "hosted") {
        use kubecmdr_server::hosted::{run_hosted, HostedOptions};
        args.next();
        let args: Vec<_> = args.collect();
        if args.len() != 2 || args[0] != "--config" {
            return Err(AppError::new(
                "config",
                "startup",
                "Use hosted --config FILE.",
                false,
            ));
        }
        return run_hosted(HostedOptions::load(args[1].as_ref())?).await;
    }
    if args.peek().is_some_and(|s| s == "local") {
        args.next();
    }
    #[cfg(any(target_os = "macos", windows))]
    {
        use kubecmdr_server::local::{run_local, LocalOptions};
        if args
            .peek()
            .is_some_and(|s| !s.to_string_lossy().starts_with("--"))
        {
            return Err(AppError::new(
                "mode",
                "startup",
                "Unknown mode. Use local or hosted.",
                false,
            ));
        }
        run_local(LocalOptions::parse(args)?).await
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    Err(AppError::new(
        "mode",
        "startup",
        "Local mode requires macOS or Windows.",
        false,
    ))
}
