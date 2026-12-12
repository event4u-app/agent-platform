// The app's own commands are listed, so a window may call one only when its
// capability grants it (capabilities/*.json).
fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
        "environment_cli",
        "open_address",
        "show_window",
        "tray_hide",
        "quit",
    ])))
    .expect("failed to run tauri-build");
}
