// agent-nexus tray/menubar shell. The window hosts the React UI, which drives
// the `agent-nexus` CLI through the allowlisted calls in cli.rs; this Rust side only owns the
// tray icon, the window, the Dock presence, and launch-at-login. No profile
// logic lives here.
#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

mod ac;
mod browsers;
mod cli;
mod crowd_confirm;
mod env_share_confirm;
mod exchange_file;
mod image_file;
mod image_save;
mod nav;
mod pet;
mod pty;
mod signin;
mod tray;
mod voice;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};

// Whether the yellow "minimize" button minimizes the window into the Dock
// (macOS standard) or drops the app out of the Dock entirely — same as close.
// Pushed from the UI (Settings → General) via `set_minimize_to_dock`. Default
// on: minimizing only minimizes, until the UI says otherwise.
struct DockPrefs {
    minimize_to_dock: AtomicBool,
}

impl Default for DockPrefs {
    fn default() -> Self {
        Self { minimize_to_dock: AtomicBool::new(true) }
    }
}

// Show the main window and give the app a Dock presence. On macOS the Regular
// activation policy is what puts the icon in the Dock; the app starts as an
// Accessory (menu-bar only) and becomes Regular the moment its window is shown.
fn show_main(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// Hide the window and remove the app from the Dock (macOS Accessory policy).
// The tray icon keeps the app alive, so it is re-shown from there (or, when a
// Dock icon is still present, from the Dock via the Reopen event).
//
// Do NOT unminimize here: on the minimize path the window is mid-miniaturize,
// and un-minimizing would visually restore it (the window "maximizes" right
// back) instead of disappearing. Hiding a miniaturized window removes its Dock
// tile; show_main() unminimizes when the window is next shown.
fn hide_from_dock(window: &tauri::Window) {
    let _ = window.hide();
    #[cfg(target_os = "macos")]
    let _ = window
        .app_handle()
        .set_activation_policy(tauri::ActivationPolicy::Accessory);
}

// The UI's "Quit" button calls this to actually terminate the app. Closing the
// window (X) only hides it (see the window-event handler), so quitting is an
// explicit action from the UI button or the tray menu — never a side effect of
// closing the panel.
#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

// Restart: hand over to `agent-nexus gui --after-pid`, which waits for this
// process to exit and launches the version the CLI is on — after an update the
// new one. Restarting this binary in place would bring back the old version.
#[tauri::command]
fn restart_app(app: tauri::AppHandle) -> Result<(), String> {
    let pid = std::process::id().to_string();
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "agent-nexus", "gui", "--after-pid", &pid])
            .creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = std::process::Command::new("agent-nexus");
        c.args(["gui", "--after-pid", &pid]);
        c
    };
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("couldn't start `agent-nexus gui`: {e}"))?;
    app.exit(0);
    Ok(())
}

// Show the window + Dock icon. The frontend calls this (rather than the JS
// window API) so every show path goes through the one place that flips the
// macOS activation policy back to Regular.
#[tauri::command]
fn show_window(app: tauri::AppHandle) {
    show_main(&app);
}

// The UI pushes the "minimize into Dock" preference here (on startup and on
// every toggle) so the window-event handler can read it without touching the
// frontend's localStorage.
#[tauri::command]
fn set_minimize_to_dock(state: tauri::State<DockPrefs>, enabled: bool) {
    state.minimize_to_dock.store(enabled, Ordering::Relaxed);
}

// The React UI computes the active profile's worst live-session context fill
// (one number, own account only — never a per-profile list) and pushes it here
// so the menu-bar icon's tooltip reflects it. Best-effort: a missing tray icon
// is a silent no-op, never an error to the UI.
#[tauri::command]
fn set_tray_tooltip(app: tauri::AppHandle, text: String) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(text));
    }
}

// A GUI launched from Finder / the menu bar inherits a minimal PATH
// (`/usr/bin:/bin:/usr/sbin:/sbin`) — not the user's shell PATH — so the
// `agent-nexus` binary (npm-linked or Homebrew-installed) is unreachable and
// every CLI call fails. Recover the real PATH once at startup, before any tray
// command runs. No-op on Windows, where GUI apps already inherit the full PATH.
//
// An INTERACTIVE login shell (`-ilc`) is required: many setups (Homebrew,
// version managers) export PATH from `.zshrc`/`.bashrc`, not the login-only
// profile, so a non-interactive `-lc` misses them. Without a TTY the shell
// skips prompt rendering, so stdout stays clean. A curated fallback is appended
// unconditionally in case the shell recovery yields nothing usable.
//
// The INHERITED PATH stays in front: `task gui:dev` shadows `agent-nexus`
// with the repo's dev build via a PATH shim (scripts/dev-link.sh run-shim),
// and replacing PATH outright would silently discard that shim and drive a
// stale global install instead. From Finder the inherited PATH is the minimal
// system set, which holds no agent-nexus — keeping it in front is harmless.
#[cfg(unix)]
fn recover_user_path() {
    let inherited = std::env::var("PATH").unwrap_or_default();
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
    let recovered = std::process::Command::new(&shell)
        .args(["-ilc", "printf %s \"$PATH\""])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .unwrap_or_default();

    let home = std::env::var("HOME").unwrap_or_default();
    let fallbacks = [
        "/opt/homebrew/bin".to_string(),
        "/usr/local/bin".to_string(),
        format!("{home}/.npm-global/bin"),
        format!("{home}/.local/bin"),
    ];
    // Duplicates in PATH are harmless; the fallback only matters when the shell
    // recovery came up short.
    let path = std::iter::once(inherited)
        .chain(std::iter::once(recovered))
        .chain(fallbacks)
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join(":");
    std::env::set_var("PATH", path);
}

fn main() {
    #[cfg(unix)]
    recover_user_path();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(nav::init())
        // Desktop notifications (usage-fetch failures, successful auto-switches).
        // The GUI falls back to its in-window bell/flyout when permission is denied.
        .plugin(tauri_plugin_notification::init())
        // Native message dialogs, used from Rust only (crowd_confirm.rs, env_share_confirm.rs): no
        // capability grants `dialog:*`, so no page script reaches the plugin.
        .plugin(tauri_plugin_dialog::init())
        // Launch-at-login toggle (Settings → General). LaunchAgent on macOS.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None::<Vec<&str>>,
        ))
        .manage(pty::PtyState::default())
        .manage(cli::CliState::default())
        .manage(DockPrefs::default())
        .manage(ac::AcState::default())
        .manage(tray::TrayState::default())
        .manage(voice::VoiceState::default())
        .invoke_handler(tauri::generate_handler![
            quit,
            restart_app,
            show_window,
            set_minimize_to_dock,
            set_tray_tooltip,
            pet::pet_show,
            pet::pet_hide,
            pet::pet_reset_position,
            tray::set_tray_popover,
            tray::tray_hide,
            tray::tray_resize,
            pty::term_open,
            pty::term_write,
            pty::term_resize,
            pty::term_close,
            ac::ac_discover,
            ac::ac_ensure,
            ac::ac_force_restart,
            ac::ac_api,
            ac::ac_release,
            ac::ac_open_settings_window,
            ac::ac_open_in_browser,
            browsers::browsers_list,
            browsers::browser_open,
            signin::signin_window,
            signin::signin_window_place,
            image_file::image_read,
            image_save::image_save,
            image_save::image_export,
            cli::cli_execute,
            cli::cli_spawn,
            cli::cli_write,
            cli::cli_kill,
            cli::cli_end_input,
            voice::voice_start,
            voice::voice_command,
            voice::voice_mute,
            voice::voice_stop,
            voice::voice_tone,
            voice::voice_state,
            crowd_confirm::crowd_start,
            env_share_confirm::environment_share,
            env_share_confirm::environment_keep_forever,
            exchange_file::read_exchange_file
        ])
        .on_window_event(|window, event| {
            // The tray popover closes as soon as it loses focus.
            if window.label() == tray::TRAY_WINDOW_LABEL {
                if let WindowEvent::Focused(false) = event {
                    tray::on_blur(window);
                }
                return;
            }
            if window.label() != "main" {
                return;
            }
            match event {
                // Closing (red X) never quits — it hides the window and drops
                // the Dock icon. The tray keeps the app alive; quitting is
                // explicit (UI button / tray menu).
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    // The embedded agent-config settings window never outlives
                    // the main surface that opened it.
                    ac::close_settings_window(window.app_handle());
                    hide_from_dock(window);
                }
                // Minimizing (yellow) with "minimize into Dock" OFF (default)
                // behaves like closing: the app leaves the Dock. With it ON, do
                // nothing and let macOS minimize into the Dock natively. macOS
                // emits no minimize event, so detect it on focus-loss via
                // is_minimized() (a plain focus loss — clicking another app —
                // is not minimized, so it is ignored). macOS only: the Dock
                // model does not apply to the Windows/Linux taskbar.
                #[cfg(target_os = "macos")]
                WindowEvent::Focused(false) => {
                    let minimize_to_dock = window
                        .state::<DockPrefs>()
                        .minimize_to_dock
                        .load(Ordering::Relaxed);
                    if !minimize_to_dock && window.is_minimized().unwrap_or(false) {
                        hide_from_dock(window);
                    }
                }
                _ => {}
            }
        })
        .setup(|app| {
            // Start with no Dock icon (menu-bar only); a Dock presence appears
            // the moment the window is shown (show_main → Regular). An
            // autostart/login launch that never opens a window stays Dock-less.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let show = MenuItem::with_id(app, "show", "Show Agent Nexus", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;

            // Menu-bar icon: a monochrome template image (opaque strokes on
            // transparent). `icon_as_template(true)` lets macOS tint it black/white
            // to match the other menu-bar icons. The colored bundle icon stays
            // for the Dock / installer.
            let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;

            TrayIconBuilder::with_id("main-tray")
                .icon(tray_icon)
                .icon_as_template(true)
                .tooltip("Agent Nexus")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    // Ask first: the main window shows the quit confirmation
                    // (same event the tray popover forwards overlays on).
                    "quit" => {
                        show_main(app);
                        let _ = app.emit_to("main", "tray:open", serde_json::json!({ "kind": "quit" }));
                    }
                    "show" => show_main(app),
                    _ => {}
                })
                // Left click: the tray popover once the main window enabled it
                // (on mount), else the main window. Right click keeps the native menu.
                .on_tray_icon_event(|tray_icon, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        let app = tray_icon.app_handle();
                        if tray::enabled(app) {
                            tray::toggle(app, &rect);
                        } else {
                            show_main(app);
                        }
                    }
                })
                .build(app)?;
            // The pet window is settings-gated: the main webview shows it on
            // mount when the persisted "Desktop pet" toggle is on (App.tsx) —
            // Rust cannot read the GUI's localStorage, so no auto-open here.
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running agent-nexus GUI");

    app.run(|_app_handle, _event| {
        match _event {
            // macOS: clicking the Dock icon when no window is visible re-shows it.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show_main(_app_handle),
            // Exit path: shut down an agent-config server AS spawned (never one
            // it merely found), so a spawn-and-quit cycle leaves no orphan.
            tauri::RunEvent::Exit => {
                ac::release(&_app_handle.state::<ac::AcState>());
                // The ear never outlives the app that started it.
                voice::shutdown(&_app_handle.state::<voice::VoiceState>());
            }
            _ => {}
        }
    });
}
