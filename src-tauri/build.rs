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
            "open_volume",
            "control_volume",
            "deliver_volume",
            "receive_volume",
            "volume_call",
            "volume_subscribe",
            "volume_advance",
            "volume_cancel",
        ]),
    ))
    .expect("build Tauri application");
}
