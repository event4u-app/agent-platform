//! Where the app's own windows (main, tray, pet) may navigate: their own
//! pages only, and the dev server in a dev build. A link opens in the browser
//! through the shell plugin instead. The sign-in and settings windows show
//! other sites and keep their own rules.

use tauri::{Runtime, Url};

const APP_WINDOWS: [&str; 3] = ["main", "tray", "pet"];

/// Whether the window labelled `label` may load `url`. `dev` is the dev
/// server's address in a dev build, else None.
pub fn allowed(label: &str, url: &Url, dev: Option<&Url>) -> bool {
    if !APP_WINDOWS.contains(&label) {
        return true;
    }
    // The app's pages: tauri://localhost (macOS, Linux), http(s)://tauri.localhost (Windows).
    let own = match url.scheme() {
        "tauri" => url.host_str() == Some("localhost") && url.port().is_none(),
        "http" | "https" => url.host_str() == Some("tauri.localhost") && url.port().is_none(),
        _ => false,
    };
    own || dev.is_some_and(|d| d.origin() == url.origin())
}

pub fn init<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("app-navigation")
        .on_navigation(|webview, url| {
            #[cfg(dev)]
            let dev = tauri::Manager::config(webview).build.dev_url.clone();
            #[cfg(not(dev))]
            let dev: Option<Url> = None;
            allowed(webview.label(), url, dev.as_ref())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn the_app_windows_stay_on_the_apps_own_pages() {
        for label in APP_WINDOWS {
            assert!(allowed(label, &u("tauri://localhost/index.html"), None), "{label}");
            assert!(allowed(label, &u("tauri://localhost/tray.html?x=1"), None), "{label}");
            assert!(allowed(label, &u("http://tauri.localhost/pet.html"), None), "{label}");
            assert!(allowed(label, &u("https://tauri.localhost/index.html"), None), "{label}");
            for bad in [
                "https://attacker.example/?d=x",
                "http://localhost:1420/",
                "tauri://evil/index.html",
                "http://tauri.localhost.attacker.example/",
                "file:///etc/passwd",
                "data:text/html,<b>x</b>",
                "javascript:alert(1)",
                "about:blank",
            ] {
                assert!(!allowed(label, &u(bad), None), "{label} {bad}");
            }
        }
    }

    #[test]
    fn a_dev_build_also_reaches_the_dev_server_and_nothing_else() {
        let dev = u("http://localhost:1420");
        assert!(allowed("main", &u("http://localhost:1420/index.html"), Some(&dev)));
        assert!(allowed("tray", &u("http://localhost:1420/tray.html"), Some(&dev)));
        assert!(!allowed("main", &u("http://localhost:1421/"), Some(&dev)));
        assert!(!allowed("main", &u("https://localhost:1420/"), Some(&dev)));
        assert!(!allowed("main", &u("https://attacker.example/"), Some(&dev)));
    }

    #[test]
    fn the_sign_in_and_settings_windows_are_left_to_their_own_rules() {
        for label in ["sign-in", "ac-settings"] {
            assert!(allowed(label, &u("https://claude.ai/login"), None), "{label}");
            assert!(allowed(label, &u("http://127.0.0.1:4321/#/settings"), None), "{label}");
        }
    }
}
