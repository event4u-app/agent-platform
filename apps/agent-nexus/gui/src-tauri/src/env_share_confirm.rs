//! Sharing an Agent Environment from the window (road-to-environments-started-from-nexus 2.3).
//! The window sends only the environment's id, the operation (share or share for longer), the
//! minutes, an interface and its language. The app reads what the share would set from the
//! product's own preview, shows those facts in a native dialog no page script can reach, and only
//! on the person's click of the act's button writes a one-time proof and runs the share with the
//! token in that one call's environment. The token never reaches the webview.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde::Deserialize;
use tauri::{AppHandle, Window};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::cli::{self, Admitted};
use crate::crowd_confirm::{self, button_order, is_yes, plain_line, ran, sha256_hex, write_proof, Confirming, Outcome, Platform, ProofError, ProofFile};

/// The variable agent-environment reads the confirmation token from (and deletes at once).
pub const CONFIRM_ENV: &str = "AGENT_ENVIRONMENT_SHARE_CONFIRM";
/// The dialogs' words and this module's refusals, one table per GUI language
/// (gui/src/env-share-confirm-strings.test.ts keeps them complete).
const STRINGS: &str = include_str!("../env-share-confirm.strings.json");
const ALLOWLIST: &str = include_str!("../cli-allowlist.json");
/// How long a proof stays good at most: the product refuses one that lives longer.
const PROOF_TTL_MS: u64 = 60_000;
/// The window's rule: a share from here lasts at most 30 minutes (the terminal's `--for` stays the product's).
pub const MAX_MINUTES: u32 = 30;
/// Facts are cut here in the dialog.
const FACT_SHOWN: usize = 300;

/// The allowlist's own ENV_ID class, so the window and this module never disagree on an id.
static ENV_ID: LazyLock<Regex> = LazyLock::new(|| {
    let raw: serde_json::Value = serde_json::from_str(ALLOWLIST).expect("cli-allowlist.json is checked by the tests");
    let src = raw["classes"]["ENV_ID"].as_str().expect("cli-allowlist.json has ENV_ID");
    Regex::new(&format!("^(?:{src})$")).expect("ENV_ID compiles")
});
static IFACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9._:%][A-Za-z0-9._:%-]{0,63}$").unwrap());
static INSTANCE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9A-Za-z:.+-]{1,64}$").unwrap());
static UNTIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,3})?)?Z$").unwrap());

pub fn valid_env_id(id: &str) -> bool {
    ENV_ID.is_match(id)
}

/// An interface name or an address (`en0`, `192.168.1.5`, `fe80::1%en0`); never one that reads as an option.
pub fn valid_iface(s: &str) -> bool {
    IFACE.is_match(s)
}

/// What binds every interface: the window never asks for that (the product's ALL_INTERFACES, and `[::]`).
pub fn all_interfaces(s: &str) -> bool {
    matches!(s, "0.0.0.0" | "::" | "[::]")
}

/// The run or share a preview speaks for: a run id or an ISO time, copied into the proof unchanged.
pub fn valid_instance(s: &str) -> bool {
    INSTANCE.is_match(s)
}

/// An `valid_until` deadline as epoch milliseconds (`None` for an impossible date).
pub fn iso_ms(s: &str) -> Option<u64> {
    if !valid_until(s) {
        return None;
    }
    let n = |a: usize, b: usize| s.get(a..b)?.parse::<u64>().ok();
    let (y, mo, d, h, mi) = (n(0, 4)?, n(5, 7)?, n(8, 10)?, n(11, 13)?, n(14, 16)?);
    let sec = if s.as_bytes().get(16) == Some(&b':') { n(17, 19)? } else { 0 };
    let ms = match s.find('.') {
        Some(dot) => {
            let frac = &s[dot + 1..s.len() - 1];
            frac.parse::<u64>().ok()? * 10u64.pow(3 - frac.len() as u32)
        }
        None => 0,
    };
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let month_days = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if !(1..=12).contains(&mo) || d == 0 || d > month_days[(mo - 1) as usize] || h > 23 || mi > 59 || sec > 59 || y < 1970 {
        return None;
    }
    // Days since 1970-01-01 (Howard Hinnant's days_from_civil, unsigned for years from 1970).
    let (yy, mm) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = yy / 400;
    let yoe = yy - era * 400;
    let doy = (153 * mm + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 24 + h) * 60 + mi) * 60_000 + sec * 1000 + ms)
}

/// An absolute ISO deadline in UTC, as the product's preview gives it.
pub fn valid_until(s: &str) -> bool {
    UNTIL.is_match(s)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Operation {
    Share,
    ShareFor,
}

impl Operation {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "share" => Some(Operation::Share),
            "share-for" => Some(Operation::ShareFor),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Operation::Share => "share",
            Operation::ShareFor => "share-for",
        }
    }
}

/// What the window asked for, checked before any process runs.
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub id: String,
    pub operation: Operation,
    pub minutes: u32,
    pub iface: Option<String>,
}

pub fn check_request(id: &str, operation: &str, minutes: u32, iface: Option<&str>, lang: &str) -> Result<Request, String> {
    if !valid_env_id(id) {
        return Err(refusal(lang, "refuse_id", &[]));
    }
    let Some(operation) = Operation::parse(operation) else {
        return Err(refusal(lang, "refuse_operation", &[]));
    };
    if !(1..=MAX_MINUTES).contains(&minutes) {
        return Err(refusal(lang, "refuse_minutes", &[]));
    }
    if iface.is_some_and(all_interfaces) {
        return Err(refusal(lang, "refuse_all_interfaces", &[]));
    }
    if iface.is_some_and(|i| !valid_iface(i)) {
        return Err(refusal(lang, "refuse_interface", &[]));
    }
    Ok(Request { id: id.to_string(), operation, minutes, iface: iface.map(str::to_string) })
}

/// Windows: the product counts an unreadable process table as an agent, so sharing (and keeping
/// indefinitely) is refused there from a terminal as well; the refusal says so instead of
/// naming a command that would fail the same way.
pub fn windows_gate(platform: Platform, lang: &str) -> Result<(), String> {
    match platform {
        Platform::Windows => Err(refusal(lang, "refuse_windows", &[])),
        Platform::MacOs | Platform::Linux => Ok(()),
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Confirm {
    pub dir: String,
    pub env: String,
    #[serde(default)]
    pub max_age_ms: Option<u64>,
}

/// The product's preview: what the share would set. The dialog and the proof read only this.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub id: String,
    pub operation: String,
    pub data_class: String,
    /// The resolved bind address (never only an interface name): what the act binds.
    pub address: String,
    pub url: String,
    pub until: String,
    #[serde(default)]
    pub capped: Option<bool>,
    #[serde(default)]
    pub current: Option<String>,
    /// The run (share) or the running share (share-for) this answer speaks for; the proof names it,
    /// so a replaced run or a new share under the same id never matches an old dialog.
    pub instance: String,
    pub confirm: Confirm,
}

pub fn parse_preview(stdout: &str, req: &Request, lang: &str) -> Result<Preview, String> {
    let unreadable = || refusal(lang, "refuse_unreadable", &[]);
    let p: Preview = serde_json::from_str(stdout).map_err(|_| unreadable())?;
    if p.id != req.id || p.operation != req.operation.name() {
        return Err(refusal(lang, "refuse_other", &[("id", req.id.clone())]));
    }
    let dir = &p.confirm.dir;
    if p.confirm.env != CONFIRM_ENV || dir.is_empty() || dir.contains('\0') || !Path::new(dir).is_absolute() {
        return Err(refusal(lang, "refuse_confirm", &[]));
    }
    // The deadline and the address go back on the act's command line; the class into the proof.
    if all_interfaces(&p.address) {
        return Err(refusal(lang, "refuse_all_interfaces", &[]));
    }
    if !valid_until(&p.until) || !valid_iface(&p.address) || p.data_class.is_empty() || !valid_instance(&p.instance) {
        return Err(unreadable());
    }
    if req.operation == Operation::ShareFor {
        let (Some(until), Some(current)) = (iso_ms(&p.until), p.current.as_deref().and_then(iso_ms)) else {
            return Err(unreadable());
        };
        if until <= current {
            return Err(refusal(lang, "refuse_not_longer", &[]));
        }
    }
    Ok(p)
}

fn table(lang: &str) -> BTreeMap<String, String> {
    let mut all: BTreeMap<String, BTreeMap<String, String>> = serde_json::from_str(STRINGS).expect("env-share-confirm.strings.json is checked by the tests");
    match all.remove(lang) {
        Some(t) => t,
        None => all.remove("en").expect("env-share-confirm.strings.json has en"),
    }
}

fn fill(template: &str, values: &[(&str, String)]) -> String {
    values.iter().fold(template.to_string(), |acc, (k, v)| acc.replace(&format!("{{{k}}}"), v))
}

/// One of this module's own refusals in the window's language.
pub fn refusal(lang: &str, key: &str, values: &[(&str, String)]) -> String {
    fill(&table(lang).get(key).cloned().unwrap_or_else(|| key.to_string()), values)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Act {
    Share,
    ShareFor,
    Keep,
}

/// The dialog's title and three buttons for `act`, in crowd_confirm's shape (its `button_order` lays them out).
pub fn words(lang: &str, act: Act, minutes: u32) -> crowd_confirm::Strings {
    let t = table(lang);
    let get = |k: &str| t.get(k).cloned().unwrap_or_default();
    let (title, ok) = match act {
        Act::Share => ("title_share", "ok_share"),
        Act::ShareFor => ("title_share_for", "ok_share_for"),
        Act::Keep => ("title_keep", "ok_keep"),
    };
    let minutes = [("minutes", minutes.to_string())];
    crowd_confirm::Strings { title: fill(&get(title), &minutes), ok: fill(&get(ok), &minutes), cancel: get("cancel"), not_now: get("not_now") }
}

/// A fact as one plain line, cut to `FACT_SHOWN` characters.
fn plain(s: &str) -> String {
    let clean = plain_line(s);
    if clean.chars().count() > FACT_SHOWN {
        format!("{}…", clean.chars().take(FACT_SHOWN).collect::<String>())
    } else {
        clean
    }
}

/// The share dialog's text, worded from the string table and filled only from the preview.
pub fn message(p: &Preview, lang: &str, minutes: u32) -> String {
    let t = table(lang);
    let get = |k: &str| t.get(k).cloned().unwrap_or_default();
    let class = match t.get(&format!("class_{}", p.data_class)) {
        Some(name) => name.clone(),
        None => plain(&p.data_class),
    };
    let longer = p.operation == Operation::ShareFor.name();
    let mut lines = vec![
        fill(&get(if longer { "intro_share_for" } else { "intro_share" }), &[("minutes", minutes.to_string())]),
        String::new(),
        fill(&get("env"), &[("id", plain(&p.id))]),
        fill(&get("class"), &[("class", class)]),
        get("plain_http"),
        fill(&get("address"), &[("address", plain(&p.address))]),
        fill(&get("url"), &[("url", plain(&p.url))]),
    ];
    if longer {
        if let Some(current) = &p.current {
            lines.push(fill(&get("current"), &[("current", plain(current))]));
        }
    }
    lines.push(fill(&get("until"), &[("until", plain(&p.until))]));
    if p.capped == Some(true) {
        lines.push(get("capped"));
    }
    lines.join("\n")
}

/// The keep-indefinitely dialog's text.
pub fn message_keep(id: &str, lang: &str) -> String {
    fill(&table(lang).get("intro_keep").cloned().unwrap_or_default(), &[("id", plain(id))])
}

/// The proof file's content: the preview's facts and the token's hash, never the token.
pub fn proof_json(p: &Preview, token: &str, created: u64) -> String {
    let ttl = p.confirm.max_age_ms.map_or(PROOF_TTL_MS, |max| max.min(PROOF_TTL_MS));
    serde_json::json!({
        "schema": 1,
        "operation": p.operation,
        "env": p.id,
        "dataClass": p.data_class,
        "address": p.address,
        "until": p.until,
        "instance": p.instance,
        "created": created,
        "expires": created + ttl,
        "sha256": sha256_hex(token),
    })
    .to_string()
}

/// The CLI call the preview asks for: `share <id> --preview --for <N>m [--interface <i>]` or `lifetime <id> --share-for <N>m --preview`.
pub fn preview_call(req: &Request) -> Result<Admitted, String> {
    match req.operation {
        Operation::Share => cli::native_env_share_preview(&req.id, req.minutes, req.iface.as_deref()),
        Operation::ShareFor => cli::native_env_share_for_preview(&req.id, req.minutes),
    }
}

/// The confirmed act, built only from the preview's absolute facts, so nothing is recomputed after the dialog.
pub fn act_call(p: &Preview, token: String) -> Result<Admitted, String> {
    match Operation::parse(&p.operation) {
        Some(Operation::Share) => cli::native_env_share(&p.id, &p.until, &p.address, token),
        Some(Operation::ShareFor) => cli::native_env_share_for(&p.id, &p.until, token),
        None => Err("refused: not a share".into()),
    }
}

/// A failed CLI call's message: the error the JSON names, else stderr, else the exit code.
pub fn cli_failure(code: Option<i32>, stdout: &[u8], stderr: &[u8], lang: &str) -> String {
    let said = serde_json::from_slice::<serde_json::Value>(stdout).ok().and_then(|v| v["error"]["message"].as_str().map(str::to_string));
    if let Some(message) = said.filter(|m| !m.trim().is_empty()) {
        return message;
    }
    let err = String::from_utf8_lossy(stderr).trim().to_string();
    if !err.is_empty() {
        return err;
    }
    refusal(lang, "error_cli", &[("error", code.map_or_else(|| "no exit code".to_string(), |c| format!("exit {c}")))])
}

fn proof_error(e: &ProofError, lang: &str) -> String {
    match e {
        ProofError::Link => refusal(lang, "refuse_folder_link", &[]),
        ProofError::NotFolder => refusal(lang, "refuse_folder_kind", &[]),
        ProofError::Unsafe => refusal(lang, "refuse_folder_unsafe", &[]),
        ProofError::Io(e) => refusal(lang, "error_proof", &[("error", e.clone())]),
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// Shows what a share would set in a native dialog and shares only on the person's click of the act's button.
#[tauri::command]
pub async fn environment_share(app: AppHandle, window: Window, id: String, operation: String, minutes: u32, iface: Option<String>, lang: String) -> Result<Outcome, String> {
    windows_gate(Platform::current(), &lang)?;
    if window.label() != "main" && window.label() != "tray" {
        return Err(refusal(&lang, "refuse_window", &[]));
    }
    let req = check_request(&id, &operation, minutes, iface.as_deref(), &lang)?;
    let act = if req.operation == Operation::Share { Act::Share } else { Act::ShareFor };
    let w = words(&lang, act, req.minutes);
    let Some([first, ok, last]) = button_order(Platform::current(), &w) else {
        return Err(refusal(&lang, "refuse_buttons", &[]));
    };
    // Dropped last: the id stays claimed until the proof below is gone.
    let Some(_confirming) = Confirming::claim(&format!("env:{}", req.id)) else {
        return Err(refusal(&lang, "refuse_busy", &[("id", req.id.clone())]));
    };
    let cli_error = |e: String| refusal(&lang, "error_cli", &[("error", e)]);

    let mut show: std::process::Command = preview_call(&req)?.command(&app).into();
    let shown = blocking(move || show.output()).await.map_err(cli_error)?.map_err(|e| cli_error(e.to_string()))?;
    if !shown.status.success() {
        return Err(cli_failure(shown.status.code(), &shown.stdout, &shown.stderr, &lang));
    }
    let preview = parse_preview(&String::from_utf8_lossy(&shown.stdout), &req, &lang)?;

    let mut dialog = app
        .dialog()
        .message(message(&preview, &lang, req.minutes))
        .title(w.title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(first, ok.clone(), last));
    // The tray's popover hides when it loses focus: a sheet on it could not be seen.
    if window.label() == "main" {
        dialog = dialog.parent(&window);
    }
    let answer = blocking(move || dialog.blocking_show_with_result()).await.map_err(cli_error)?;
    if !is_yes(&answer, &ok) {
        return Ok(Outcome::Cancelled);
    }

    let mut raw = [0u8; 32];
    getrandom::getrandom(&mut raw).map_err(|e| refusal(&lang, "error_proof", &[("error", e.to_string())]))?;
    let token = crowd_confirm::hex(&raw);
    let _proof = ProofFile(write_proof(Path::new(&preview.confirm.dir), &preview.id, &proof_json(&preview, &token, now_ms())).map_err(|e| proof_error(&e, &lang))?);

    let mut act_cli: std::process::Command = act_call(&preview, token.clone())?.command(&app).into();
    let out = blocking(move || act_cli.output()).await.map_err(cli_error)?.map_err(|e| cli_error(e.to_string()))?;
    Ok(ran(out.status.code(), &out.stdout, &out.stderr, &token))
}

/// Keeps an environment running with no end, only after the person clicks the act's button in a
/// native dialog: no page script can set `never`. The product's person check is the floor.
#[tauri::command]
pub async fn environment_keep_forever(app: AppHandle, window: Window, id: String, lang: String) -> Result<Outcome, String> {
    windows_gate(Platform::current(), &lang)?;
    if window.label() != "main" {
        return Err(refusal(&lang, "refuse_window_keep", &[]));
    }
    if !valid_env_id(&id) {
        return Err(refusal(&lang, "refuse_id", &[]));
    }
    let w = words(&lang, Act::Keep, MAX_MINUTES);
    let Some([first, ok, last]) = button_order(Platform::current(), &w) else {
        return Err(refusal(&lang, "refuse_buttons", &[]));
    };
    let Some(_confirming) = Confirming::claim(&format!("env:{id}")) else {
        return Err(refusal(&lang, "refuse_busy", &[("id", id.clone())]));
    };
    let cli_error = |e: String| refusal(&lang, "error_cli", &[("error", e)]);

    let dialog = app
        .dialog()
        .message(message_keep(&id, &lang))
        .title(w.title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(first, ok.clone(), last))
        .parent(&window);
    let answer = blocking(move || dialog.blocking_show_with_result()).await.map_err(cli_error)?;
    if !is_yes(&answer, &ok) {
        return Ok(Outcome::Cancelled);
    }
    let mut keep: std::process::Command = cli::native_env_keep_forever(&id)?.command(&app).into();
    let out = blocking(move || keep.output()).await.map_err(cli_error)?.map_err(|e| cli_error(e.to_string()))?;
    Ok(Outcome::Ran { code: out.status.code(), stdout: String::from_utf8_lossy(&out.stdout).into_owned(), stderr: String::from_utf8_lossy(&out.stderr).into_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_plugin_dialog::MessageDialogResult;

    const ID: &str = "shop.main";
    const UNTIL: &str = "2026-12-12T10:30:00.000Z";
    // `Path::is_absolute` needs a drive on Windows; the parser runs there too, before the command's own refusal.
    #[cfg(windows)]
    const CONFIRM_DIR: &str = r"C:\p\.agent-environment\share-confirm";
    #[cfg(not(windows))]
    const CONFIRM_DIR: &str = "/home/p/.agent-environment/share-confirm";

    fn req(operation: Operation) -> Request {
        Request { id: ID.into(), operation, minutes: 30, iface: None }
    }

    fn answer(operation: &str) -> serde_json::Value {
        serde_json::json!({
            "contract": 1, "id": ID, "operation": operation, "dataClass": "real", "dataClassDeclared": true,
            "address": "192.168.1.5", "interface": "en0", "url": "http://192.168.1.5:8443/", "until": UNTIL,
            "capped": false, "current": if operation == "share-for" { serde_json::json!("2026-12-12T10:10:00.000Z") } else { serde_json::Value::Null },
            "instance": if operation == "share-for" { "2026-12-12T09:55:00.000Z" } else { "2026-12-12T09:00:00.000Z" },
            "confirm": { "dir": CONFIRM_DIR, "env": CONFIRM_ENV, "maxAgeMs": 60000 }
        })
    }

    fn preview(operation: &str) -> Preview {
        let op = Operation::parse(operation).unwrap();
        parse_preview(&answer(operation).to_string(), &req(op), "en").unwrap()
    }

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn env_share_ids_follow_the_allowlists_env_id_class() {
        for good in ["shop.main", "a.b", "my-shop.feat-1"] {
            assert!(valid_env_id(good), "{good}");
        }
        for bad in ["", "shop", "Shop.main", "shop.main ", "shop.main\n", "-shop.main", "shop.main/x", "../x", "--from-window", "shop..main", "shop.main.x"] {
            assert!(!valid_env_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn env_share_requests_are_checked_before_anything_runs() {
        let ok = check_request(ID, "share", 15, Some("en0"), "en").unwrap();
        assert_eq!(ok, Request { id: ID.into(), operation: Operation::Share, minutes: 15, iface: Some("en0".into()) });
        assert_eq!(check_request(ID, "share-for", 30, None, "en").unwrap().operation, Operation::ShareFor);
        assert_eq!(check_request("Shop", "share", 15, None, "en").unwrap_err(), refusal("en", "refuse_id", &[]));
        for op in ["", "Share", "unshare", "keep", "share ", "share-for\n", "lifetime"] {
            assert_eq!(check_request(ID, op, 15, None, "en").unwrap_err(), refusal("en", "refuse_operation", &[]), "{op:?}");
        }
        for m in [0, 31, 60, 1440, u32::MAX] {
            assert_eq!(check_request(ID, "share", m, None, "en").unwrap_err(), refusal("en", "refuse_minutes", &[]), "{m}");
        }
        for m in [1, 15, 30] {
            assert!(check_request(ID, "share", m, None, "en").is_ok(), "{m}");
        }
        for i in ["192.168.1.5", "fe80::1%en0", "en0", "eth0.100", "::1"] {
            assert!(check_request(ID, "share", 15, Some(i), "en").is_ok(), "{i}");
        }
        for i in ["", "--from-window", "-x", "en 0", "en0\n", "a\"b", "a/b", "a;b", &"x".repeat(65), "en0\u{202e}"] {
            assert_eq!(check_request(ID, "share", 15, Some(i), "en").unwrap_err(), refusal("en", "refuse_interface", &[]), "{i:?}");
        }
    }

    #[test]
    fn env_share_never_binds_every_interface_from_the_window() {
        for all in ["0.0.0.0", "::", "[::]"] {
            assert_eq!(check_request(ID, "share", 15, Some(all), "en").unwrap_err(), refusal("en", "refuse_all_interfaces", &[]), "{all}");
            assert_eq!(check_request(ID, "share", 15, Some(all), "de").unwrap_err(), refusal("de", "refuse_all_interfaces", &[]), "{all}");
            for op in ["share", "share-for"] {
                let mut v = answer(op);
                v["address"] = all.into();
                let o = Operation::parse(op).unwrap();
                assert_eq!(parse_preview(&v.to_string(), &req(o), "en").unwrap_err(), refusal("en", "refuse_all_interfaces", &[]), "{op} {all}");
            }
        }
    }

    #[test]
    fn env_share_preview_names_the_instance_the_proof_carries() {
        assert_eq!(preview("share").instance, "2026-12-12T09:00:00.000Z");
        assert_eq!(preview("share-for").instance, "2026-12-12T09:55:00.000Z");
        let mut missing = answer("share");
        missing.as_object_mut().unwrap().remove("instance");
        assert_eq!(parse_preview(&missing.to_string(), &req(Operation::Share), "en").unwrap_err(), refusal("en", "refuse_unreadable", &[]));
        for bad in [serde_json::json!(""), serde_json::json!("a b"), serde_json::json!("x".repeat(65)), serde_json::json!("run\n2"), serde_json::json!("--x\u{202e}"), serde_json::json!(7), serde_json::Value::Null] {
            let mut v = answer("share");
            v["instance"] = bad.clone();
            assert_eq!(parse_preview(&v.to_string(), &req(Operation::Share), "en").unwrap_err(), refusal("en", "refuse_unreadable", &[]), "{bad}");
        }
        for good in ["1765530000000", "2026-12-12T09:00:00+01:00", &"z".repeat(64)] {
            let mut v = answer("share");
            v["instance"] = good.into();
            assert_eq!(parse_preview(&v.to_string(), &req(Operation::Share), "en").unwrap().instance, good);
        }
    }

    #[test]
    fn env_share_for_must_lengthen_the_running_share() {
        let refuse = |current: serde_json::Value| {
            let mut v = answer("share-for");
            v["current"] = current;
            parse_preview(&v.to_string(), &req(Operation::ShareFor), "en")
        };
        let not_longer = refusal("en", "refuse_not_longer", &[]);
        assert_eq!(refuse(serde_json::json!(UNTIL)).unwrap_err(), not_longer, "the same end");
        assert_eq!(refuse(serde_json::json!("2026-12-12T10:30:00Z")).unwrap_err(), not_longer, "the same end, written without milliseconds");
        assert_eq!(refuse(serde_json::json!("2026-12-12T10:45:00.000Z")).unwrap_err(), not_longer, "an end that would come sooner");
        assert_eq!(refuse(serde_json::json!("2027-01-01T00:00:00.000Z")).unwrap_err(), not_longer, "a later day");
        assert_eq!(refuse(serde_json::Value::Null).unwrap_err(), refusal("en", "refuse_unreadable", &[]), "a lengthening names the running end");
        assert_eq!(refuse(serde_json::json!("soon")).unwrap_err(), refusal("en", "refuse_unreadable", &[]));
        assert!(refuse(serde_json::json!("2026-12-12T10:29:59.999Z")).is_ok(), "one millisecond longer lengthens");
        assert!(refuse(serde_json::json!("2025-12-31T23:59:59Z")).is_ok());
        assert_eq!(iso_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_ms("2000-03-01T00:00:00.5Z"), Some(951_868_800_500));
        assert_eq!(iso_ms("2026-02-30T00:00:00Z"), None);
    }

    #[test]
    fn env_share_for_words_say_how_many_minutes_from_now() {
        for (lang, want) in [("en", "15 more minutes from now"), ("de", "15 Minuten ab jetzt")] {
            let w = words(lang, Act::ShareFor, 15);
            assert!(w.ok.contains(want), "{lang}: {}", w.ok);
            assert!(message(&preview("share-for"), lang, 15).contains(want), "{lang}");
            assert!(!w.ok.contains("longer") && !w.ok.contains("länger"), "{lang}: {}", w.ok);
        }
        assert!(words("en", Act::ShareFor, 30).ok.contains("30 more minutes"));
        assert!(!words("en", Act::Share, 15).ok.contains('{'));
    }

    #[test]
    fn env_share_on_windows_says_it_is_not_available_there_yet() {
        let en = windows_gate(Platform::Windows, "en").unwrap_err();
        assert_eq!(en, refusal("en", "refuse_windows", &[]));
        assert!(en.contains("not available on Windows yet") && en.contains("person from an agent"), "{en}");
        let de = windows_gate(Platform::Windows, "de").unwrap_err();
        assert!(de.contains("unter Windows noch nicht") && de.contains("Person"), "{de}");
        for text in [&en, &de] {
            // No terminal command to try: the product refuses it there as well.
            assert!(!text.contains("agent-environment ") && !text.contains("Type this") && !text.contains("Tippe"), "{text}");
        }
        for p in [Platform::MacOs, Platform::Linux] {
            assert!(windows_gate(p, "en").is_ok(), "{p:?}");
        }
    }

    #[test]
    fn env_share_preview_is_taken_only_when_it_answers_for_that_id_and_operation() {
        let p = preview("share");
        assert_eq!((p.id.as_str(), p.data_class.as_str(), p.address.as_str(), p.until.as_str()), (ID, "real", "192.168.1.5", UNTIL));
        assert_eq!(preview("share-for").current.as_deref(), Some("2026-12-12T10:10:00.000Z"));
        let refuse = |v: serde_json::Value, op: Operation| parse_preview(&v.to_string(), &req(op), "en");

        let mut other = answer("share");
        other["id"] = "shop.other".into();
        assert_eq!(refuse(other, Operation::Share).unwrap_err(), refusal("en", "refuse_other", &[("id", ID.into())]));
        assert!(refuse(answer("share"), Operation::ShareFor).is_err(), "another operation");
        assert!(refuse(answer("share-for"), Operation::Share).is_err(), "another operation");
        for (key, bad) in [("dir", serde_json::json!("relative/share-confirm")), ("dir", serde_json::json!("")), ("env", serde_json::json!("AGENT_NEXUS_CROWD_CONFIRM")), ("dir", serde_json::json!(format!("{CONFIRM_DIR}\u{0}b")))] {
            let mut v = answer("share");
            v["confirm"][key] = bad.clone();
            assert_eq!(refuse(v, Operation::Share).unwrap_err(), refusal("en", "refuse_confirm", &[]), "{key} {bad}");
        }
        for missing in ["dataClass", "address", "until", "url", "confirm", "id", "operation"] {
            let mut v = answer("share");
            v.as_object_mut().unwrap().remove(missing);
            assert_eq!(refuse(v, Operation::Share).unwrap_err(), refusal("en", "refuse_unreadable", &[]), "{missing}");
        }
        for (key, bad) in [("until", "in 30 minutes"), ("until", "30m"), ("until", "2026-12-12T10:30:00+01:00"), ("until", "--from-window"), ("address", "--from-window"), ("address", "a b"), ("address", ""), ("dataClass", "")] {
            let mut v = answer("share");
            v[key] = bad.into();
            assert!(refuse(v, Operation::Share).is_err(), "{key} {bad:?}");
        }
        assert_eq!(parse_preview("not json", &req(Operation::Share), "de").unwrap_err(), refusal("de", "refuse_unreadable", &[]));
    }

    #[test]
    fn env_share_dialog_names_the_facts_from_the_preview() {
        let p = preview("share");
        let m = message(&p, "en", 30);
        for fact in ["shop.main", "customer data", "Plain HTTP", "192.168.1.5", "http://192.168.1.5:8443/", UNTIL] {
            assert!(m.contains(fact), "{fact} in {m}");
        }
        assert!(!m.contains("Shared now until"), "a new share has no current deadline");
        let longer = message(&preview("share-for"), "en", 30);
        assert!(longer.contains("Shared now until: 2026-12-12T10:10:00.000Z") && longer.contains(UNTIL), "{longer}");
        let mut synthetic = p.clone();
        synthetic.data_class = "synthetic".into();
        assert!(!message(&synthetic, "en", 30).contains("customer data"));
        let mut unknown = p.clone();
        unknown.data_class = "odd\nData: synthetic".into();
        assert_eq!(message(&unknown, "en", 30).lines().filter(|l| l.starts_with("Data:")).count(), 1);
        let mut capped = p.clone();
        capped.capped = Some(true);
        assert!(message(&capped, "en", 30).contains("shortened"));
        assert!(message(&p, "de", 30).contains("Kundendaten") && message(&p, "de", 30).contains("Einfaches HTTP"));
        let keep = message_keep(ID, "en");
        assert!(keep.contains("shop.main") && keep.contains("no end"), "{keep}");
    }

    #[test]
    fn env_share_facts_cannot_add_lines_to_the_dialog() {
        let lines = message(&preview("share-for"), "en", 30).lines().count();
        let mut bad: Vec<char> = vec!['\u{2028}', '\u{2029}', '\u{0085}', '\u{feff}', '\u{061c}', '\n', '\r', '\t', '\u{0}', '\u{1b}', '\u{7f}', '\u{9f}'];
        bad.extend('\u{200b}'..='\u{200f}');
        bad.extend('\u{202a}'..='\u{202e}');
        bad.extend('\u{2060}'..='\u{2069}');
        for c in bad {
            let mut p = preview("share-for");
            p.url = format!("http://x{c}Address: 10.0.0.1/");
            p.data_class = format!("real{c}x");
            p.address = format!("1.2.3.4{c}y");
            p.current = Some(format!("now{c}Shared until: never"));
            p.id = format!("shop{c}.main");
            let m = message(&p, "en", 30);
            assert_eq!(m.lines().count(), lines, "U+{:04X} adds no line: {m:?}", c as u32);
            assert_eq!(m.lines().filter(|l| l.starts_with("Shared until:")).count(), 1, "U+{:04X}: {m:?}", c as u32);
            if c != '\n' {
                assert!(!m.contains(c), "U+{:04X} in {m:?}", c as u32);
            }
        }
        let mut long = preview("share");
        long.url = format!("http://{}", "u".repeat(400));
        assert!(message(&long, "en", 30).contains('…'), "a fact is capped");
    }

    #[test]
    fn env_share_proof_holds_the_contract_keys_and_the_tokens_hash_only() {
        let p = preview("share");
        let token = "a".repeat(64);
        let text = proof_json(&p, &token, 1_000);
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort();
        assert_eq!(keys, ["address", "created", "dataClass", "env", "expires", "instance", "operation", "schema", "sha256", "until"]);
        assert_eq!(v["instance"], "2026-12-12T09:00:00.000Z", "copied from the preview unchanged");
        assert_eq!(v["schema"], 1);
        assert_eq!(v["operation"], "share");
        assert_eq!(v["env"], ID);
        assert_eq!(v["dataClass"], "real");
        assert_eq!(v["address"], "192.168.1.5");
        assert_eq!(v["until"], UNTIL);
        assert_eq!(v["created"], 1_000);
        assert_eq!(v["expires"], 61_000);
        assert_eq!(v["sha256"], sha256_hex(&token));
        assert!(!text.contains(&token), "the token itself is never written");
        let mut short = p.clone();
        short.confirm.max_age_ms = Some(20_000);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&proof_json(&short, &token, 1_000)).unwrap()["expires"], 21_000, "never longer than the product allows");
        let mut long = p.clone();
        long.confirm.max_age_ms = Some(600_000);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&proof_json(&long, &token, 1_000)).unwrap()["expires"], 61_000, "never longer than 60 s");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&proof_json(&preview("share-for"), &token, 0)).unwrap()["operation"], "share-for");
    }

    #[test]
    fn env_share_calls_carry_the_token_only_in_the_act_and_only_from_the_preview() {
        let pv = preview_call(&Request { id: ID.into(), operation: Operation::Share, minutes: 15, iface: Some("en0".into()) }).unwrap();
        assert_eq!(pv.args(), &s(&["environment", "share", ID, "--preview", "--for", "15m", "--interface", "en0", "--machine", "local", "--json"])[..]);
        assert_eq!(pv.env(), None);
        let plain = preview_call(&Request { id: ID.into(), operation: Operation::Share, minutes: 30, iface: None }).unwrap();
        assert_eq!(plain.args(), &s(&["environment", "share", ID, "--preview", "--for", "30m", "--machine", "local", "--json"])[..]);
        let longer = preview_call(&req(Operation::ShareFor)).unwrap();
        assert_eq!(longer.args(), &s(&["environment", "lifetime", ID, "--share-for", "30m", "--preview", "--machine", "local", "--json"])[..]);
        assert_eq!(longer.env(), None);

        let token = "ab".repeat(32);
        // The page asked for en0; the act binds the address the preview resolved, nothing else.
        let act = act_call(&preview("share"), token.clone()).unwrap();
        assert_eq!(act.args(), &s(&["environment", "share", ID, "--for", UNTIL, "--interface", "192.168.1.5", "--from-window", "--machine", "local", "--json"])[..]);
        assert_eq!(act.env(), Some((CONFIRM_ENV, token.as_str())));
        let act = act_call(&preview("share-for"), token.clone()).unwrap();
        assert_eq!(act.args(), &s(&["environment", "lifetime", ID, "--share-for", UNTIL, "--from-window", "--machine", "local", "--json"])[..]);
        assert_eq!(act.env(), Some((CONFIRM_ENV, token.as_str())));
        assert!(!act.args().iter().any(|a| a.contains(&token)), "the token is never an argument");
        assert!(act_call(&preview("share"), "short".into()).is_err());
        let mut odd = preview("share");
        odd.operation = "keep".into();
        assert!(act_call(&odd, token.clone()).is_err());
    }

    #[test]
    fn env_share_cli_failures_say_the_products_message() {
        let json = br#"{"contract":1,"error":{"exit":2,"message":"needs: person","needs":"person"}}"#;
        assert_eq!(cli_failure(Some(2), json, b"", "en"), "needs: person");
        assert_eq!(cli_failure(Some(1), b"", b"  boom \n", "en"), "boom");
        assert!(cli_failure(None, b"", b"", "de").contains("agent-nexus"), "the app's own words when nothing was said");
    }

    #[test]
    fn env_share_strings_have_en_and_de_with_the_same_keys() {
        let table: BTreeMap<String, BTreeMap<String, String>> = serde_json::from_str(STRINGS).unwrap();
        assert_eq!(table["en"].keys().collect::<Vec<_>>(), table["de"].keys().collect::<Vec<_>>());
        for act in [Act::Share, Act::ShareFor, Act::Keep] {
            let w = words("en", act, 15);
            assert!(!w.ok.is_empty() && w.ok != w.cancel && w.ok != w.not_now && !w.title.is_empty(), "{act:?}");
            assert_eq!(words("xx", act, 15).ok, w.ok, "an unknown language reads English");
            assert_ne!(words("de", act, 15).ok, w.ok);
        }
        assert_eq!(words("en", Act::Share, 15).ok, table["en"]["ok_share"]);
        assert_eq!(words("en", Act::ShareFor, 15).ok, table["en"]["ok_share_for"].replace("{minutes}", "15"));
        assert_eq!(words("en", Act::Keep, 15).ok, table["en"]["ok_keep"]);
        assert_eq!(proof_error(&ProofError::Link, "de"), table["de"]["refuse_folder_link"]);
    }

    /// The pinned rfd + tauri-plugin-dialog as crowd_confirm's tests model them: what a key gives.
    fn outcome(platform: Platform, order: &[String; 3], key: u8) -> Option<MessageDialogResult> {
        let last = MessageDialogResult::Custom(order[2].clone());
        Some(match (platform, key) {
            (_, b'0'..=b'2') => MessageDialogResult::Custom(order[(key - b'0') as usize].clone()),
            (_, b'R') => MessageDialogResult::Custom(order[0].clone()),
            (Platform::MacOs, b'E') => match order.iter().position(|l| l == "Cancel") {
                Some(i) => MessageDialogResult::Custom(order[i].clone()),
                None => return None,
            },
            _ => last,
        })
    }

    #[test]
    fn env_share_only_the_acts_button_confirms_on_every_platform_and_language() {
        for lang in ["en", "de"] {
            for act in [Act::Share, Act::ShareFor, Act::Keep] {
                let w = words(lang, act, 15);
                assert!(button_order(Platform::Windows, &w).is_none(), "no dialog on Windows");
                for platform in [Platform::MacOs, Platform::Linux] {
                    let order = button_order(platform, &w).expect("a layout");
                    assert_eq!(order[1], w.ok, "{lang} {act:?}: the act sits in the middle");
                    // Return, Escape, close, an aborted sheet, the other two buttons.
                    for key in [b'R', b'E', b'C', b'A', b'0', b'2'] {
                        if let Some(result) = outcome(platform, &order, key) {
                            assert!(!is_yes(&result, &w.ok), "{lang} {act:?} {platform:?} {} → {result:?}", key as char);
                        }
                    }
                    assert!(is_yes(&outcome(platform, &order, b'1').unwrap(), &w.ok));
                    for other in [MessageDialogResult::Ok, MessageDialogResult::Yes, MessageDialogResult::Cancel, MessageDialogResult::No] {
                        assert!(!is_yes(&other, &w.ok), "{other:?}");
                    }
                }
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn env_share_proof_is_private_named_after_the_env_and_removed_with_its_guard() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("nexus-env-share-confirm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = base.join("home").join("share-confirm");
        let p = preview("share");
        let file = write_proof(&dir, &p.id, &proof_json(&p, &"c".repeat(64), 5)).unwrap();
        assert_eq!(file, dir.join("shop.main.json"));
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        drop(ProofFile(file.clone()));
        assert!(!file.exists(), "removed when the call returns");

        let elsewhere = base.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        let linked = base.join("linked").join("share-confirm");
        std::fs::create_dir_all(linked.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &linked).unwrap();
        assert_eq!(write_proof(&linked, ID, "{}").unwrap_err(), ProofError::Link);
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0, "nothing written through the link");

        // An existing folder others may read or write is refused, and never chmodded into shape.
        let open = base.join("open").join("share-confirm");
        std::fs::create_dir_all(&open).unwrap();
        for mode in [0o755, 0o750, 0o701, 0o707] {
            std::fs::set_permissions(&open, std::fs::Permissions::from_mode(mode)).unwrap();
            assert_eq!(write_proof(&open, ID, "{}").unwrap_err(), ProofError::Unsafe, "{mode:o}");
            assert_eq!(std::fs::metadata(&open).unwrap().permissions().mode() & 0o777, mode, "{mode:o} left as it was");
            assert_eq!(std::fs::read_dir(&open).unwrap().count(), 0, "nothing written into it");
        }
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(write_proof(&open, ID, "{}").is_ok(), "a private folder of ours is used");
        let file_there = base.join("file").join("share-confirm");
        std::fs::create_dir_all(file_there.parent().unwrap()).unwrap();
        std::fs::write(&file_there, "x").unwrap();
        assert_eq!(write_proof(&file_there, ID, "{}").unwrap_err(), ProofError::NotFolder);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn env_share_proof_folder_must_be_ours_and_private() {
        let me = crowd_confirm::current_uid();
        assert_eq!(crowd_confirm::private_folder(me, 0o40700, me), Ok(()));
        assert_eq!(crowd_confirm::private_folder(me + 1, 0o40700, me), Err(ProofError::Unsafe), "someone else's folder");
        assert_eq!(crowd_confirm::private_folder(me, 0o40770, me), Err(ProofError::Unsafe));
        assert_eq!(crowd_confirm::private_folder(me, 0o40704, me), Err(ProofError::Unsafe));
    }

    #[test]
    fn env_share_window_never_gets_the_token() {
        let token = "f0".repeat(32);
        let out = ran(Some(0), format!("shared with {token}").as_bytes(), format!("{CONFIRM_ENV}={token}").as_bytes(), &token);
        let json = serde_json::to_string(&out).unwrap();
        assert!(json.contains("shared with") && !json.contains(&token), "{json}");
    }

    /// The commands' bodies, read from this file (CRLF-safe).
    fn body_of(name: &str) -> String {
        let src = include_str!("env_share_confirm.rs").replace("\r\n", "\n");
        let at = src.find(&format!("pub async fn {name}(")).expect(name);
        let open = at + src[at..].find('{').unwrap() + 1;
        let end = open + src[open..].find("\n}\n").unwrap();
        src[open..end].to_string()
    }

    #[test]
    fn env_share_commands_refuse_windows_first_and_take_no_facts_from_the_page() {
        let src = include_str!("env_share_confirm.rs").replace("\r\n", "\n");
        assert!(src.contains("pub async fn environment_share(app: AppHandle, window: Window, id: String, operation: String, minutes: u32, iface: Option<String>, lang: String) -> Result<Outcome, String>"), "the page sends only id, operation, minutes, interface and language");
        assert!(src.contains("pub async fn environment_keep_forever(app: AppHandle, window: Window, id: String, lang: String) -> Result<Outcome, String>"));
        for name in ["environment_share", "environment_keep_forever"] {
            let body = body_of(name);
            assert!(body.trim_start().starts_with("windows_gate(Platform::current(),"), "{name}: the Windows refusal is the first statement");
        }
        let share = body_of("environment_share");
        let order = ["windows_gate(", "check_request(", "preview_call(", "parse_preview(", "message(&preview", "is_yes(", "write_proof(", "act_call(&preview"];
        let at: Vec<usize> = order.iter().map(|n| share.find(n).unwrap_or_else(|| panic!("{n}"))).collect();
        assert!(at.windows(2).all(|w| w[0] < w[1]), "checks, preview, dialog, proof, act in that order: {at:?}");
        assert!(share.contains("let _proof = ProofFile("), "the proof guard lives until the act returned");
        assert!(share.contains("ran(out.status.code(), &out.stdout, &out.stderr, &token)"), "the token is scrubbed from what the page gets");
        let keep = body_of("environment_keep_forever");
        assert!(keep.find("is_yes(").unwrap() < keep.find("native_env_keep_forever").unwrap(), "never set before the act's button");
        assert!(keep.contains(r#"window.label() != "main""#), "the main window only");
    }
}
