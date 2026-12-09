//! Agent Nexus's own sign-in window (owner, 2026-11-29): `agent-nexus login`
//! running in the app's terminal hands the provider's sign-in page here instead
//! of to a browser, and later the login mail's link, so the whole sign-in —
//! page, magic link, consent — happens in one window the app owns.
//!
//! The window is private (`incognito`): a fresh session per sign-in, so a
//! previous account's cookies never sign the next one in. It has no capability,
//! so the page it shows has no Tauri IPC. Only https pages of the providers'
//! sign-in hosts are opened on request; what the page navigates to by itself
//! (its own steps, the local callback) is the page's business.

use serde::Deserialize;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WebviewWindowBuilder};

pub const SIGNIN_WINDOW_LABEL: &str = "sign-in";

/// Hosts a sign-in page or a login mail's link may be on.
const HOSTS: &[&str] = &[
    // `claude auth login` hands over https://claude.com/cai/oauth/authorize… (seen 2026-11-29).
    "claude.com",
    "www.claude.com",
    "claude.ai",
    "www.claude.ai",
    "console.anthropic.com",
    "platform.claude.com",
    "auth.openai.com",
    "chatgpt.com",
];

/// The URL when it is an https page on one of [`HOSTS`], else an error naming why.
pub fn allowed(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "not a URL".to_string())?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return Err("only plain https pages are opened".into());
    }
    match url.host_str() {
        Some(h) if HOSTS.contains(&h) => Ok(url),
        _ => Err("not a sign-in page".into()),
    }
}

/// An e-mail address plain enough to place in a script: one `@`, no spaces, quotes or angle brackets.
pub fn plain_email(s: &str) -> Option<&str> {
    let ok = s.len() <= 254
        && s.matches('@').count() == 1
        && !s.starts_with('@')
        && !s.ends_with('@')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || "@.+-_".contains(c));
    ok.then_some(s)
}

/// How much of a Claude sign-in the window does by itself (owner, 2026-11-29; the
/// sign-in dialog's "Sign-in steps"): fill in the address only, also press
/// "Continue with email", or also press "Authorize" on the consent page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Auto {
    Off,
    Email,
    All,
}

impl Auto {
    /// Unknown or missing → `All`, the default.
    pub fn parse(s: Option<&str>) -> Auto {
        match s {
            Some("off") => Auto::Off,
            Some("email") => Auto::Email,
            _ => Auto::All,
        }
    }
}

/// Runs in every page of the window, on Claude's own pages only: types the
/// account's address into the e-mail field once, like a password manager, and
/// as far as `auto` allows presses the e-mail continue button (never a "Continue
/// with Google" or other provider button) and the consent page's Authorize
/// button — each once per page. A check the page puts in front (a captcha) is
/// left to the person.
pub fn fill_script(email: Option<&str>, auto: Auto) -> String {
    let email = serde_json::to_string(&email.unwrap_or("")).unwrap_or_else(|_| "\"\"".into());
    let (press_continue, press_authorize) = match auto {
        Auto::Off => (false, false),
        Auto::Email => (true, false),
        Auto::All => (true, true),
    };
    format!(
        r#"(() => {{
  if (!/(^|\.)claude\.(ai|com)$/.test(location.hostname)) return;
  const email = {email};
  const pressContinue = {press_continue};
  const pressAuthorize = {press_authorize};
  const done = {{ fill: !email, cont: !pressContinue || !email, auth: !pressAuthorize }};
  const usable = (b) => b && !b.disabled && b.getAttribute("aria-disabled") !== "true" && b.offsetParent !== null;
  const label = (b) => (b.innerText || b.textContent || "").trim();
  const other = /google|apple|microsoft|sso|github/i;
  const step = () => {{
    const input = document.querySelector('input[type="email"], input[name="email"], input#email');
    if (!done.fill && input) {{
      if (!input.value) {{
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        set.call(input, email);
        input.dispatchEvent(new Event("input", {{ bubbles: true }}));
        input.dispatchEvent(new Event("change", {{ bubbles: true }}));
        input.focus();
      }}
      done.fill = true;
    }}
    if (!done.cont && input && input.value.trim().toLowerCase() === email.toLowerCase()) {{
      const scope = input.form || document;
      const buttons = [...scope.querySelectorAll('button')].filter((b) => usable(b) && !other.test(label(b)));
      const b = buttons.find((x) => x.type === "submit") || buttons.find((x) => /continue|weiter/i.test(label(x)) && /mail/i.test(label(x)));
      if (b) {{ done.cont = true; setTimeout(() => b.click(), 300); }}
    }}
    if (!done.auth && /oauth\/authorize/.test(location.pathname)) {{
      const b = [...document.querySelectorAll('button')].find((x) => usable(x) && /^(authorize|autorisieren|allow|zulassen|genehmigen)$/i.test(label(x)));
      if (b) {{ done.auth = true; setTimeout(() => b.click(), 300); }}
    }}
    return done.fill && done.cont && done.auth;
  }};
  const start = () => {{
    if (step()) return;
    const obs = new MutationObserver(() => {{ if (step()) obs.disconnect(); }});
    obs.observe(document.documentElement, {{ childList: true, subtree: true, attributes: true }});
    setTimeout(() => obs.disconnect(), 120000);
  }};
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
}})();"#
    )
}

/// A box in the app's page (CSS pixels from the page's top left): where the
/// sign-in shows inside the app instead of as a window of its own.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Slot {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Put the frameless sign-in window exactly over `slot` of the main window.
fn place(app: &AppHandle, win: &tauri::WebviewWindow, slot: Slot) {
    let Some(main) = app.get_webview_window("main") else { return };
    let (Ok(inner), Ok(scale)) = (main.inner_position(), main.scale_factor()) else { return };
    let origin = inner.to_logical::<f64>(scale);
    let _ = win.set_position(LogicalPosition::new(origin.x + slot.x, origin.y + slot.y));
    let _ = win.set_size(LogicalSize::new(slot.width.max(200.0), slot.height.max(200.0)));
}

/// The page's slot moved or changed size (scroll, resize, the dialog growing).
#[tauri::command]
pub fn signin_window_place(app: AppHandle, slot: Slot) {
    if let Some(w) = app.get_webview_window(SIGNIN_WINDOW_LABEL) {
        place(&app, &w, slot);
    }
}

/// `op`: `open` (a fresh window on the page, attached to the app's window —
/// frameless over `slot` when the page has one, so it sits inside the dialog;
/// `email` is typed into the sign-in form and `auto` says which buttons the
/// window presses itself), `nav` (the login mail's link, in the
/// same window so its session signs in), `close`.
#[tauri::command]
pub fn signin_window(app: AppHandle, op: String, url: Option<String>, email: Option<String>, slot: Option<Slot>, auto: Option<String>) -> Result<(), String> {
    let existing = app.get_webview_window(SIGNIN_WINDOW_LABEL);
    if op == "close" {
        if let Some(w) = existing {
            let _ = w.close();
        }
        return Ok(());
    }
    if op != "open" && op != "nav" {
        return Err("unknown sign-in window operation".into());
    }
    let url = allowed(url.as_deref().unwrap_or(""))?;
    if let Some(w) = existing {
        if op == "nav" {
            w.navigate(url).map_err(|e| format!("the sign-in window could not load the page: {e}"))?;
            let _ = w.show();
            let _ = w.set_focus();
            return Ok(());
        }
        // A new sign-in starts from a fresh window: its own session and its own address to fill in.
        let _ = w.destroy();
    }
    let main = app.get_webview_window("main");
    let (w, h) = (520.0, 720.0);
    let mut builder = WebviewWindowBuilder::new(&app, SIGNIN_WINDOW_LABEL, WebviewUrl::External(url))
        .title("Sign in — Agent Nexus")
        .inner_size(w, h)
        .incognito(true);
    builder = if slot.is_some() {
        builder.decorations(false).resizable(false).shadow(false).skip_taskbar(true)
    } else {
        builder.min_inner_size(420.0, 560.0)
    };
    let auto = Auto::parse(auto.as_deref());
    let email = email.as_deref().and_then(plain_email);
    if email.is_some() || auto == Auto::All {
        builder = builder.initialization_script(fill_script(email, auto));
    }
    if let Some(main) = main.as_ref() {
        // A child of the app's window: it sits over it and moves with it.
        builder = builder.parent(main).map_err(|e| format!("the sign-in window could not attach: {e}"))?;
    }
    let win = builder.build().map_err(|e| format!("the sign-in window failed to open: {e}"))?;
    if let Some(slot) = slot {
        place(&app, &win, slot);
    } else if let Some(main) = main.as_ref() {
        if let (Ok(pos), Ok(size), Ok(scale)) = (main.outer_position(), main.outer_size(), main.scale_factor()) {
            let (pw, ph) = ((w * scale) as i32, (h * scale) as i32);
            let x = pos.x + (size.width as i32 - pw).max(0) / 2;
            let y = pos.y + (size.height as i32 - ph).max(0) / 2;
            let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
        }
    }
    let _ = win.set_focus();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{allowed, fill_script, plain_email, Auto};

    #[test]
    fn only_plain_addresses_reach_the_script() {
        assert_eq!(plain_email("mathias.b@galawork.de"), Some("mathias.b@galawork.de"));
        assert_eq!(plain_email("a+b@x.de"), Some("a+b@x.de"));
        assert_eq!(plain_email("a\"};alert(1);//@x.de"), None);
        assert_eq!(plain_email("a b@x.de"), None);
        assert_eq!(plain_email("no-at"), None);
        assert_eq!(plain_email("a@b@c"), None);
        let s = fill_script(Some("mathias.b@galawork.de"), Auto::Off);
        assert!(s.contains(r#"const email = "mathias.b@galawork.de";"#));
        assert!(s.contains("claude\\.(ai|com)"));
        assert!(s.contains("const pressContinue = false;") && s.contains("const pressAuthorize = false;"), "off only fills in");
        let s = fill_script(Some("a@b.de"), Auto::Email);
        assert!(s.contains("const pressContinue = true;") && s.contains("const pressAuthorize = false;"));
        let s = fill_script(None, Auto::All);
        assert!(s.contains("const pressContinue = true;") && s.contains("const pressAuthorize = true;"));
        assert!(s.contains("google|apple|microsoft|sso|github"), "never presses another provider's button");
    }

    #[test]
    fn the_steps_default_to_all() {
        assert_eq!(Auto::parse(None), Auto::All);
        assert_eq!(Auto::parse(Some("bogus")), Auto::All);
        assert_eq!(Auto::parse(Some("off")), Auto::Off);
        assert_eq!(Auto::parse(Some("email")), Auto::Email);
    }

    #[test]
    fn only_https_sign_in_hosts() {
        assert!(allowed("https://claude.ai/oauth/authorize?x=1").is_ok());
        assert!(allowed("https://claude.com/cai/oauth/authorize?code=true").is_ok());
        assert!(allowed("https://claude.com.evil.example/cai/oauth/authorize").is_err());
        assert!(allowed("https://claude.ai/magic-link#abc").is_ok());
        assert!(allowed("http://claude.ai/login").is_err());
        assert!(allowed("https://claude.ai.evil.example/login").is_err());
        // secret-allow-next-line db-connection-uri -- test URL with literal user and pw, proving userinfo is refused (owner-confirmed 2026-12-09)
        assert!(allowed("https://user:pw@claude.ai/login").is_err());
        assert!(allowed("https://claude.ai:8443/login").is_err());
        assert!(allowed("file:///etc/passwd").is_err());
        assert!(allowed("javascript:alert(1)").is_err());
        assert!(allowed("").is_err());
    }
}
