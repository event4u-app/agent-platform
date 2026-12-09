// Declaring the commands puts every one of them behind the ACL: a window
// reaches a command only through an `allow-<command>` in its capability.
const COMMANDS: &[&str] = &[
    "quit",
    "restart_app",
    "show_window",
    "set_minimize_to_dock",
    "set_tray_tooltip",
    "pet_show",
    "pet_hide",
    "pet_reset_position",
    "set_tray_popover",
    "tray_hide",
    "tray_resize",
    "term_open",
    "term_write",
    "term_resize",
    "term_close",
    "ac_discover",
    "ac_ensure",
    "ac_force_restart",
    "ac_api",
    "ac_release",
    "ac_open_settings_window",
    "ac_open_in_browser",
    "browsers_list",
    "browser_open",
    "signin_window",
    "signin_window_place",
    "image_read",
    "image_save",
    "image_export",
    "cli_execute",
    "cli_spawn",
    "cli_write",
    "cli_kill",
    "voice_start",
    "voice_command",
    "voice_mute",
    "voice_stop",
    "voice_tone",
    "voice_state",
    "crowd_start",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("tauri build");
}
