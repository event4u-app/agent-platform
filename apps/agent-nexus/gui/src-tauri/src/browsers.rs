//! The browsers installed on this machine, for a chat link's "Open link with ▸"
//! (v3/markdown/link-menu.tsx), and opening a link with one of them.
//!
//! - macOS: the applications Launch Services lists as handlers of `http`
//!   (`LSCopyAllHandlersForURLScheme`), opened with `open -b <bundle id> <url>`.
//! - Linux: the `.desktop` entries in the XDG data dirs whose `MimeType` names
//!   `x-scheme-handler/http`, opened with `gtk-launch <desktop id> <url>`.
//! - Windows: the `StartMenuInternet` clients in the registry (HKCU, HKLM, and
//!   HKLM's 32-bit view), opened by running their `shell\open\command` program.
//! - Anything else: no browsers; the menu says so.
//!
//! The webview names a browser by the `id` this module returned, never by a
//! program or path: `browser_open` detects again and only starts one it found.
//! The link is checked again here and always passed as its own argument — no
//! shell, no command string.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Browser {
    pub id: String,
    pub name: String,
}

/// A browser as detected: what the webview sees, and what starts it (a bundle
/// id, a desktop id, or a program path), which stays on this side.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(
    not(any(target_os = "macos", target_os = "linux", windows)),
    allow(dead_code)
)]
struct Found {
    browser: Browser,
    launch: String,
}

/// An absolute http(s) URL with a host and nothing a command line or a
/// browser could read as more than one argument. The webview checks the same
/// (links.ts `safeHref`); this is the native side's own check.
pub(crate) fn valid_url(url: &str) -> bool {
    if url.is_empty()
        || url.len() > 8192
        || url
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '"')
    {
        return false;
    }
    let lower = url.to_ascii_lowercase();
    let rest = match lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
    {
        Some(r) => r,
        None => return false,
    };
    matches!(rest.chars().next(), Some(c) if c != '/' && c != '?' && c != '#' && c != '@' && c != ':')
}

/// One entry per id (the first wins: the list is in precedence order), sorted
/// by name for the menu.
#[cfg_attr(
    not(any(target_os = "macos", target_os = "linux", windows)),
    allow(dead_code)
)]
fn normalize(found: Vec<Found>) -> Vec<Found> {
    let mut seen = std::collections::HashSet::new();
    let mut out: Vec<Found> = found
        .into_iter()
        .filter(|f| {
            !f.browser.name.trim().is_empty() && seen.insert(f.browser.id.to_ascii_lowercase())
        })
        .collect();
    out.sort_by_key(|f| f.browser.name.to_lowercase());
    out
}

// ---- macOS ----

/// "Google Chrome" for ".../Google Chrome.app" (a trailing slash allowed).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn app_name(path: &str) -> Option<String> {
    let last = path.trim_end_matches('/').rsplit('/').next()?;
    let name = last.strip_suffix(".app").unwrap_or(last).trim();
    (!name.is_empty()).then(|| name.to_string())
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{app_name, Browser, Found};
    use std::ffi::{c_char, c_void, CStr};

    type CfRef = *const c_void;
    const UTF8: u32 = 0x0800_0100;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithBytes(
            alloc: CfRef,
            bytes: *const u8,
            len: isize,
            encoding: u32,
            external: u8,
        ) -> CfRef;
        fn CFStringGetLength(s: CfRef) -> isize;
        fn CFStringGetMaximumSizeForEncoding(len: isize, encoding: u32) -> isize;
        fn CFStringGetCString(s: CfRef, buf: *mut c_char, size: isize, encoding: u32) -> u8;
        fn CFArrayGetCount(a: CfRef) -> isize;
        fn CFArrayGetValueAtIndex(a: CfRef, i: isize) -> CfRef;
        fn CFURLGetFileSystemRepresentation(
            url: CfRef,
            resolve: u8,
            buf: *mut u8,
            max: isize,
        ) -> u8;
        fn CFRelease(cf: CfRef);
    }

    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        fn LSCopyAllHandlersForURLScheme(scheme: CfRef) -> CfRef;
        fn LSCopyApplicationURLsForBundleIdentifier(bundle: CfRef, error: *mut CfRef) -> CfRef;
    }

    /// A Core Foundation object this code created (a Create/Copy result), released once.
    struct Owned(CfRef);
    impl Drop for Owned {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) }
            }
        }
    }

    fn cf_string(s: &str) -> Owned {
        Owned(unsafe {
            CFStringCreateWithBytes(std::ptr::null(), s.as_ptr(), s.len() as isize, UTF8, 0)
        })
    }

    /// A CFString (borrowed) as a Rust string.
    unsafe fn rust_string(s: CfRef) -> Option<String> {
        if s.is_null() {
            return None;
        }
        let size = CFStringGetMaximumSizeForEncoding(CFStringGetLength(s), UTF8) + 1;
        let mut buf = vec![0 as c_char; usize::try_from(size).ok()?];
        if CFStringGetCString(s, buf.as_mut_ptr(), size, UTF8) == 0 {
            return None;
        }
        CStr::from_ptr(buf.as_ptr())
            .to_str()
            .ok()
            .map(str::to_string)
    }

    /// A file CFURL (borrowed) as its path.
    unsafe fn url_path(url: CfRef) -> Option<String> {
        if url.is_null() {
            return None;
        }
        let mut buf = vec![0u8; 4096];
        if CFURLGetFileSystemRepresentation(url, 1, buf.as_mut_ptr(), buf.len() as isize) == 0 {
            return None;
        }
        CStr::from_bytes_until_nul(&buf)
            .ok()?
            .to_str()
            .ok()
            .map(str::to_string)
    }

    pub(super) fn detect() -> Vec<Found> {
        let mut out = Vec::new();
        unsafe {
            let scheme = cf_string("http");
            let ids = Owned(LSCopyAllHandlersForURLScheme(scheme.0));
            if ids.0.is_null() {
                return out;
            }
            for i in 0..CFArrayGetCount(ids.0) {
                let Some(id) = rust_string(CFArrayGetValueAtIndex(ids.0, i)) else {
                    continue;
                };
                let bundle = cf_string(&id);
                // Only an application that is still on disk: a handler Launch Services remembers
                // after its app was deleted has no URL.
                let urls = Owned(LSCopyApplicationURLsForBundleIdentifier(
                    bundle.0,
                    std::ptr::null_mut(),
                ));
                if urls.0.is_null() || CFArrayGetCount(urls.0) == 0 {
                    continue;
                }
                let Some(name) =
                    url_path(CFArrayGetValueAtIndex(urls.0, 0)).and_then(|p| app_name(&p))
                else {
                    continue;
                };
                out.push(Found {
                    browser: Browser {
                        id: id.clone(),
                        name,
                    },
                    launch: id,
                });
            }
        }
        out
    }

    pub(super) fn open(f: &Found, url: &str) -> Result<(), String> {
        let status = std::process::Command::new("/usr/bin/open")
            .arg("-b")
            .arg(&f.launch)
            .arg(url)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("open exited with {status}"))
        }
    }
}

// ---- Linux ----

/// The name of a `.desktop` file's application when it is a visible
/// application that handles `http` links; None otherwise. Only the
/// `[Desktop Entry]` group counts, and only the unlocalised `Name`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn desktop_browser_name(text: &str) -> Option<String> {
    let mut in_entry = false;
    let (mut name, mut app, mut http, mut hidden) = (None, false, false, false);
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            in_entry = line == "[Desktop Entry]";
            continue;
        }
        if !in_entry || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let (key, value) = (key.trim(), value.trim());
        match key {
            "Name" => name = Some(value.to_string()),
            "Type" => app = value == "Application",
            "MimeType" => {
                http = value
                    .split(';')
                    .any(|m| m.trim() == "x-scheme-handler/http")
            }
            "NoDisplay" | "Hidden" => hidden |= value.eq_ignore_ascii_case("true"),
            _ => {}
        }
    }
    name.filter(|n| app && http && !hidden && !n.is_empty())
}

/// The XDG `applications` dirs, most important first.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn xdg_application_dirs(
    data_home: Option<&str>,
    home: Option<&str>,
    data_dirs: Option<&str>,
) -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();
    match (
        data_home.filter(|s| !s.is_empty()),
        home.filter(|s| !s.is_empty()),
    ) {
        (Some(d), _) => dirs.push(std::path::PathBuf::from(d)),
        (None, Some(h)) => dirs.push(std::path::Path::new(h).join(".local/share")),
        _ => {}
    }
    let system = data_dirs
        .filter(|s| !s.is_empty())
        .unwrap_or("/usr/local/share:/usr/share");
    dirs.extend(
        system
            .split(':')
            .filter(|s| !s.is_empty())
            .map(std::path::PathBuf::from),
    );
    dirs.into_iter().map(|d| d.join("applications")).collect()
}

#[cfg(target_os = "linux")]
mod linux {
    use super::{desktop_browser_name, xdg_application_dirs, Browser, Found};

    pub(super) fn detect() -> Vec<Found> {
        let env = |k: &str| std::env::var(k).ok();
        let dirs = xdg_application_dirs(
            env("XDG_DATA_HOME").as_deref(),
            env("HOME").as_deref(),
            env("XDG_DATA_DIRS").as_deref(),
        );
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for dir in dirs {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            let mut files: Vec<_> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|x| x == "desktop"))
                .collect();
            files.sort();
            for path in files {
                let Some(id) = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(str::to_string)
                else {
                    continue;
                };
                // The first dir that has an id decides it: a user's hidden copy hides the system one.
                if !seen.insert(id.clone()) {
                    continue;
                }
                let Ok(text) = std::fs::read_to_string(&path) else {
                    continue;
                };
                if let Some(name) = desktop_browser_name(&text) {
                    out.push(Found {
                        browser: Browser {
                            id: id.clone(),
                            name,
                        },
                        launch: id,
                    });
                }
            }
        }
        out
    }

    pub(super) fn open(f: &Found, url: &str) -> Result<(), String> {
        let id = f.launch.strip_suffix(".desktop").unwrap_or(&f.launch);
        let status = std::process::Command::new("gtk-launch")
            .arg(id)
            .arg(url)
            .status()
            .map_err(|e| format!("gtk-launch: {e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("gtk-launch exited with {status}"))
        }
    }
}

// ---- Windows ----

/// The program of a registry `shell\open\command` line: the quoted path, or the
/// path up to and including `.exe`.
#[cfg_attr(not(windows), allow(dead_code))]
fn exe_from_command(cmd: &str) -> Option<String> {
    let cmd = cmd.trim();
    let exe = if let Some(rest) = cmd.strip_prefix('"') {
        rest.split('"').next()?.to_string()
    } else {
        let end = cmd
            .to_ascii_lowercase()
            .find(".exe")
            .map(|i| i + 4)
            .unwrap_or(cmd.len());
        cmd[..end].trim().to_string()
    };
    (!exe.is_empty()).then_some(exe)
}

/// `reg query <…>\Clients\StartMenuInternet /s` → the clients that name a
/// program to open with: (registry key name, display name, program).
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_start_menu_internet(out: &str) -> Vec<Found> {
    const MARK: &str = "\\startmenuinternet\\";
    let mut order: Vec<String> = Vec::new();
    let mut names = std::collections::HashMap::<String, String>::new();
    let mut commands = std::collections::HashMap::<String, String>::new();
    let mut key: Option<(String, String)> = None; // (client id, rest of the path below it, lowercased)
    for line in out.lines() {
        if line.trim().is_empty() {
            continue;
        }
        if !line.starts_with(char::is_whitespace) {
            key = line.to_ascii_lowercase().find(MARK).map(|i| {
                let below = &line[i + MARK.len()..];
                let (id, rest) = below.split_once('\\').unwrap_or((below, ""));
                (id.to_string(), rest.to_ascii_lowercase())
            });
            if let Some((id, _)) = &key {
                if !order.contains(id) {
                    order.push(id.clone());
                }
            }
            continue;
        }
        let Some((id, rest)) = &key else { continue };
        let mut parts = line.trim_start().splitn(3, "    ");
        let (Some(name), Some(_type), Some(data)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        // The default value; its label is localised ("(Default)", "(Standard)", …).
        if !(name.starts_with('(') && name.ends_with(')')) {
            continue;
        }
        if rest.is_empty() {
            names.insert(id.clone(), data.trim().to_string());
        } else if rest == "shell\\open\\command" {
            commands.insert(id.clone(), data.trim().to_string());
        }
    }
    order
        .into_iter()
        .filter_map(|id| {
            let exe = exe_from_command(commands.get(&id)?)?;
            let name = names
                .get(&id)
                .cloned()
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| id.clone());
            Some(Found {
                browser: Browser { id, name },
                launch: exe,
            })
        })
        .collect()
}

#[cfg(windows)]
mod win {
    use super::{parse_start_menu_internet, Found};
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const KEYS: [&str; 3] = [
        "HKCU\\SOFTWARE\\Clients\\StartMenuInternet",
        "HKLM\\SOFTWARE\\Clients\\StartMenuInternet",
        "HKLM\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet",
    ];

    pub(super) fn detect() -> Vec<Found> {
        KEYS.iter()
            .filter_map(|k| {
                std::process::Command::new("reg")
                    .args(["query", k, "/s"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output()
                    .ok()
            })
            .filter(|o| o.status.success())
            .flat_map(|o| parse_start_menu_internet(&String::from_utf8_lossy(&o.stdout)))
            .collect()
    }

    pub(super) fn open(f: &Found, url: &str) -> Result<(), String> {
        std::process::Command::new(&f.launch)
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

fn detect() -> Vec<Found> {
    #[cfg(target_os = "macos")]
    return normalize(mac::detect());
    #[cfg(target_os = "linux")]
    return normalize(linux::detect());
    #[cfg(windows)]
    return normalize(win::detect());
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    return Vec::new();
}

#[cfg_attr(
    not(any(target_os = "macos", target_os = "linux", windows)),
    allow(unused_variables)
)]
fn open_found(f: &Found, url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::open(f, url);
    #[cfg(target_os = "linux")]
    return linux::open(f, url);
    #[cfg(windows)]
    return win::open(f, url);
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    return Err("opening with a chosen browser is not supported on this system".into());
}

/// The installed browsers, sorted by name; empty where none are found or the
/// platform is not supported.
#[tauri::command]
pub async fn browsers_list() -> Vec<Browser> {
    tauri::async_runtime::spawn_blocking(|| detect().into_iter().map(|f| f.browser).collect())
        .await
        .unwrap_or_default()
}

/// Opens `url` with the browser `id` names — one `browsers_list` returned.
#[tauri::command]
pub async fn browser_open(id: String, url: String) -> Result<(), String> {
    if !valid_url(&url) {
        return Err("not an http(s) link".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let found = detect()
            .into_iter()
            .find(|f| f.browser.id == id)
            .ok_or_else(|| "that browser was not found".to_string())?;
        open_found(&found, &url)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(id: &str, name: &str, launch: &str) -> Found {
        Found {
            browser: Browser {
                id: id.into(),
                name: name.into(),
            },
            launch: launch.into(),
        }
    }

    #[test]
    fn valid_url_takes_only_absolute_http_links_with_a_host() {
        for ok in [
            "https://example.com",
            "http://a.b/x?y=1#z",
            "HTTPS://EXAMPLE.COM/Up",
            "https://[::1]:8080/",
        ] {
            assert!(valid_url(ok), "{ok}");
        }
        for bad in [
            "",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,x",
            "https://",
            "https:///path",
            "http://?q",
            "https://a.b/ x",
            "https://a.b/\nx",
            "https://a.b/\"x",
            "-a https://a.b",
            "ftp://a.b",
            "https://@evil",
        ] {
            assert!(!valid_url(bad), "{bad:?}");
        }
        assert!(!valid_url(&format!("https://a.b/{}", "x".repeat(9000))));
    }

    #[test]
    fn normalize_keeps_the_first_of_an_id_drops_nameless_and_sorts_by_name() {
        let out = normalize(vec![
            found("org.mozilla.firefox", "Firefox", "1"),
            found("com.google.chrome", "Google Chrome", "2"),
            found("COM.GOOGLE.CHROME", "Chrome again", "3"),
            found("x", " ", "4"),
            found("a", "arc", "5"),
        ]);
        let names: Vec<_> = out
            .iter()
            .map(|f| (f.browser.name.as_str(), f.launch.as_str()))
            .collect();
        assert_eq!(
            names,
            [("arc", "5"), ("Firefox", "1"), ("Google Chrome", "2")]
        );
    }

    #[test]
    fn app_name_is_the_bundle_folder_without_app() {
        assert_eq!(
            app_name("/Applications/Google Chrome.app").as_deref(),
            Some("Google Chrome")
        );
        assert_eq!(
            app_name("/Applications/Safari.app/").as_deref(),
            Some("Safari")
        );
        assert_eq!(
            app_name("/Users/me/Applications/Arc.app").as_deref(),
            Some("Arc")
        );
        assert_eq!(app_name("/").as_deref(), None);
    }

    #[test]
    fn desktop_entries_count_when_a_visible_application_handles_http() {
        let firefox = "[Desktop Entry]\nName=Firefox\nName[de]=Firefox-Browser\nType=Application\nExec=firefox %u\nMimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;\n\n[Desktop Action new-window]\nName=New Window\n";
        assert_eq!(desktop_browser_name(firefox).as_deref(), Some("Firefox"));
        // https only, a hidden one, a link, and a handler named only outside the entry group.
        assert_eq!(
            desktop_browser_name(
                "[Desktop Entry]\nName=X\nType=Application\nMimeType=x-scheme-handler/https;\n"
            ),
            None
        );
        assert_eq!(desktop_browser_name("[Desktop Entry]\nName=X\nType=Application\nNoDisplay=true\nMimeType=x-scheme-handler/http;\n"), None);
        assert_eq!(
            desktop_browser_name(
                "[Desktop Entry]\nName=X\nType=Link\nMimeType=x-scheme-handler/http;\n"
            ),
            None
        );
        assert_eq!(desktop_browser_name("[Desktop Entry]\nName=X\nType=Application\n[Other]\nMimeType=x-scheme-handler/http;\n"), None);
        assert_eq!(desktop_browser_name("[Desktop Entry]\nName=X\nType=Application\nMimeType=x-scheme-handler/http-extra;\n"), None);
    }

    #[test]
    fn xdg_dirs_put_the_users_first_and_fall_back_to_the_defaults() {
        // Built with the same joins as the code, so the separators match on every host.
        let apps = |base: &str, rest: &[&str]| {
            rest.iter()
                .fold(std::path::PathBuf::from(base), |p, r| p.join(r))
                .join("applications")
        };
        assert_eq!(
            xdg_application_dirs(None, Some("/home/me"), None),
            [
                apps("/home/me", &[".local/share"]),
                apps("/usr/local/share", &[]),
                apps("/usr/share", &[])
            ]
        );
        assert_eq!(
            xdg_application_dirs(Some("/d"), Some("/home/me"), Some("/a:/b:")),
            [apps("/d", &[]), apps("/a", &[]), apps("/b", &[])]
        );
    }

    #[test]
    fn exe_from_command_takes_the_quoted_or_exe_path() {
        assert_eq!(
            exe_from_command("\"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe\"")
                .as_deref(),
            Some("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe")
        );
        assert_eq!(
            exe_from_command("C:\\Program Files\\Mozilla Firefox\\firefox.exe -osint -url")
                .as_deref(),
            Some("C:\\Program Files\\Mozilla Firefox\\firefox.exe")
        );
        assert_eq!(exe_from_command("\"\""), None);
    }

    #[test]
    fn start_menu_internet_parses_each_client_with_its_name_and_program() {
        let out = "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Google Chrome\r\n    (Default)    REG_SZ    Google Chrome\r\n\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Google Chrome\\Capabilities\r\n    ApplicationName    REG_SZ    Google Chrome\r\n\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Google Chrome\\shell\\open\\command\r\n    (Default)    REG_SZ    \"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe\"\r\n\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\FIREFOX.EXE\r\n    (Standard)    REG_SZ    Mozilla Firefox\r\n\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\FIREFOX.EXE\\shell\\open\\command\r\n    (Standard)    REG_SZ    \"C:\\Program Files\\Mozilla Firefox\\firefox.exe\"\r\n\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\NoCommand\r\n    (Default)    REG_SZ    Broken\r\n";
        assert_eq!(
            parse_start_menu_internet(out),
            [
                found(
                    "Google Chrome",
                    "Google Chrome",
                    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
                ),
                found(
                    "FIREFOX.EXE",
                    "Mozilla Firefox",
                    "C:\\Program Files\\Mozilla Firefox\\firefox.exe"
                ),
            ]
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_detection_runs_and_every_entry_is_named() {
        // Machine-dependent: whatever is installed, each entry has an id and a name.
        for f in detect() {
            assert!(
                !f.browser.id.is_empty() && !f.browser.name.is_empty(),
                "{f:?}"
            );
        }
    }
}
