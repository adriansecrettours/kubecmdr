fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "call",
            "evaluate",
            "subscribe",
            "advance",
            "cancel",
            "open_sign_in",
            "oauth_status",
            "reset_oauth_client",
            "pick_file",
        ]),
    ))
    .expect("build Tauri application");
}
