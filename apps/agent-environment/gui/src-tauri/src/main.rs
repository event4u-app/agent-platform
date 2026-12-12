// agent-environment window and tray. The React side drives the
// `agent-environment` CLI through `environment_cli` (src/cli.rs); this side owns
// the window, the tray icon and the popover, and nothing of the product.
#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

mod cli;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, PhysicalPosition, Rect, WindowEvent,
};

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn show_window(app: AppHandle) {
    if let Some(t) = app.get_webview_window("tray") {
        let _ = t.hide();
    }
    show_main(&app);
}

#[tauri::command]
fn tray_hide(app: AppHandle) {
    if let Some(t) = app.get_webview_window("tray") {
        let _ = t.hide();
    }
}

#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

/// The popover under the icon (a top menu bar) or above it (a bottom taskbar).
fn toggle_tray(app: &AppHandle, rect: &Rect) {
    let Some(win) = app.get_webview_window("tray") else {
        show_main(app);
        return;
    };
    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
        return;
    }
    let scale = win.scale_factor().unwrap_or(1.0);
    let pos = rect.position.to_physical::<f64>(scale);
    let size = rect.size.to_physical::<f64>(scale);
    if let Ok(w) = win.outer_size() {
        let top = win.current_monitor().ok().flatten().map(|m| pos.y < m.position().y as f64 + m.size().height as f64 / 2.0).unwrap_or(true);
        let x = (pos.x + size.width / 2.0 - w.width as f64 / 2.0).max(0.0);
        let y = if top { pos.y + size.height + 6.0 * scale } else { pos.y - w.height as f64 - 6.0 * scale };
        let _ = win.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    }
    let _ = win.show();
    let _ = win.set_focus();
}

// A GUI started from Finder gets a minimal PATH without the folder npm or
// Homebrew installed agent-environment into: take the login shell's PATH once,
// keeping the inherited one in front (Agent Switch does the same).
#[cfg(unix)]
fn recover_user_path() {
    let inherited = std::env::var("PATH").unwrap_or_default();
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
    let recovered = std::process::Command::new(&shell)
        .args(["-ilc", "printf %s \"$PATH\""])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|p| p.trim().to_string())
        .unwrap_or_default();
    let home = std::env::var("HOME").unwrap_or_default();
    let fallbacks = ["/opt/homebrew/bin".to_string(), "/usr/local/bin".to_string(), format!("{home}/.npm-global/bin"), format!("{home}/.local/bin")];
    let path = std::iter::once(inherited).chain(std::iter::once(recovered)).chain(fallbacks).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(":");
    std::env::set_var("PATH", path);
}

fn main() {
    #[cfg(unix)]
    recover_user_path();

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![cli::environment_cli, cli::open_address, show_window, tray_hide, quit])
        .on_window_event(|window, event| match (window.label(), event) {
            // Closing the window hides it; the tray keeps the app, Quit ends it.
            ("main", WindowEvent::CloseRequested { api, .. }) => {
                api.prevent_close();
                let _ = window.hide();
            }
            ("tray", WindowEvent::Focused(false)) => {
                let _ = window.hide();
            }
            _ => {}
        })
        .setup(|app| {
            let show = MenuItem::with_id(app, "show", "Show agent-environment", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
            TrayIconBuilder::with_id("main-tray")
                .icon(icon)
                .icon_as_template(true)
                .tooltip("agent-environment")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = event {
                        toggle_tray(tray.app_handle(), &rect);
                    }
                })
                .build(app)?;
            show_main(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the agent-environment window");
}
