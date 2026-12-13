//! Starting a crowd run from the window. The window sends only the run's id and
//! its language; the app reads the run itself, asks the person in a native
//! dialog no page script can reach, and only on their yes writes a one-time
//! proof and runs `crowd answer <id> --start --from-window` with the token in
//! the CLI's environment. The token never reaches the webview.

use std::collections::{BTreeMap, HashSet};
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Window};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

use crate::cli;

/// The variable the CLI reads the confirmation token from (and deletes at once).
pub const CONFIRM_ENV: &str = "AGENT_NEXUS_CROWD_CONFIRM";
/// The dialog's words and this module's refusals, one table per GUI language
/// (gui/src/crowd-confirm-strings.test.ts keeps them complete).
const STRINGS: &str = include_str!("../crowd-confirm.strings.json");
/// How long a confirmation stays good: long enough for the CLI to start, too short to keep.
const PROOF_TTL_MS: u64 = 60_000;
/// The part of the visit file's sha the dialog shows.
const SHA_SHOWN: usize = 12;
/// Facts other than the target are cut here; the target is shown whole (the CLI caps it at 2048).
const FACT_SHOWN: usize = 300;

/// `cr-<8 digits>-<6 lower-case hex>`, nothing else: the id reaches the CLI's argv and a file name.
pub fn valid_id(id: &str) -> bool {
    let b = id.as_bytes();
    b.len() == 18
        && b.starts_with(b"cr-")
        && b[3..11].iter().all(u8::is_ascii_digit)
        && b[11] == b'-'
        && b[12..].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
}

#[derive(Deserialize, Debug, Clone)]
pub struct Visit {
    pub file: String,
    pub sha: String,
}

#[derive(Deserialize, Debug, Clone)]
pub struct Planned {
    pub visitors: u64,
    pub seconds: u64,
}

#[derive(Deserialize, Debug, Clone)]
pub struct RunLoad {
    pub planned: Planned,
}

/// The facts of a run the dialog shows and the proof binds to.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub state: String,
    pub host: String,
    pub origin: String,
    pub path: String,
    pub target_class: String,
    pub hosts: Vec<String>,
    pub visit: Visit,
    pub load: RunLoad,
}

#[derive(Deserialize)]
struct Shown {
    run: Run,
}

/// The run from `crowd show <id> --json`, when it is that run and still asks.
pub fn parse_run(stdout: &str, id: &str, lang: &str) -> Result<Run, String> {
    let shown: Shown = serde_json::from_str(stdout).map_err(|_| refusal(lang, "refuse_unreadable", &[]))?;
    if shown.run.id != id {
        return Err(refusal(lang, "refuse_not_found", &[("id", id.to_string())]));
    }
    if shown.run.state != "asked" {
        return Err(refusal(lang, "refuse_not_asked", &[("id", id.to_string())]));
    }
    Ok(shown.run)
}

/// `$AGENT_SWITCH_HOME` when set (even empty, as the CLI's `??` reads it), else `<home>/.agent-switch`.
pub fn state_root(env: Option<OsString>, home: Option<PathBuf>) -> Option<PathBuf> {
    match env {
        Some(root) => Some(PathBuf::from(root)),
        None => home.map(|h| h.join(".agent-switch")),
    }
}

pub fn sha256_hex(s: &str) -> String {
    hex(&Sha256::digest(s.as_bytes()))
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The proof file's content: the run's facts and the token's hash, never the token.
pub fn proof_json(run: &Run, token: &str, created: u64) -> String {
    serde_json::json!({
        "schema": 1,
        "run": run.id,
        "sha256": sha256_hex(token),
        "created": created,
        "expires": created + PROOF_TTL_MS,
        "origin": run.origin,
        "path": run.path,
        "hosts": run.hosts,
        "visitors": run.load.planned.visitors,
        "seconds": run.load.planned.seconds,
        "visitSha": run.visit.sha,
    })
    .to_string()
}

fn table(lang: &str) -> BTreeMap<String, String> {
    let mut all: BTreeMap<String, BTreeMap<String, String>> = serde_json::from_str(STRINGS).expect("crowd-confirm.strings.json is checked by the tests");
    match all.remove(lang) {
        Some(t) => t,
        None => all.remove("en").expect("crowd-confirm.strings.json has en"),
    }
}

fn fill(template: &str, values: &[(&str, String)]) -> String {
    values.iter().fold(template.to_string(), |acc, (k, v)| acc.replace(&format!("{{{k}}}"), v))
}

/// One of this module's own refusals in the window's language. The CLI's output is passed on as it wrote it.
pub fn refusal(lang: &str, key: &str, values: &[(&str, String)]) -> String {
    fill(&table(lang).get(key).cloned().unwrap_or_else(|| key.to_string()), values)
}

pub struct Strings {
    pub title: String,
    pub ok: String,
    pub cancel: String,
    pub not_now: String,
}

pub fn strings(lang: &str) -> Strings {
    let t = table(lang);
    let get = |k: &str| t.get(k).cloned().unwrap_or_default();
    Strings { title: get("title"), ok: get("ok"), cancel: get("cancel"), not_now: get("not_now") }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    MacOs,
    Linux,
    Windows,
}

impl Platform {
    pub fn current() -> Self {
        if cfg!(windows) {
            Platform::Windows
        } else if cfg!(target_os = "macos") {
            Platform::MacOs
        } else {
            Platform::Linux
        }
    }
}

/// The three labels handed to `MessageDialogButtons::YesNoCancelCustom`, in that order, or
/// `None` where no order keeps Return, Escape and closing away from Start.
///
/// What the pinned rfd 0.16.1 and tauri-plugin-dialog 2.7.3 do (paths under ~/.cargo/registry/src/*/):
/// - tauri-plugin-dialog-2.7.3/src/desktop.rs:227-252 maps every rfd `Cancel` to the LAST custom
///   label (`OkCancelCustom(_, x)` → `Custom(x)`, `YesNoCancelCustom(_, _, x)` → `Custom(x)`).
///   So whatever sits last receives Escape, a closed window and any unexpected response:
///   Start may never be last.
/// - macOS, rfd-0.16.1/src/backend/macos/message_dialog.rs:42-65 adds the buttons in the given
///   order with `addButtonWithTitle`; NSAlert makes the FIRST one the Return default and gives
///   Escape only to a button titled "Cancel". Results map by index (:105-134); any other response
///   (an aborted sheet) is `Cancel` (:135), and macos/modal_future.rs:55-61 yields the default
///   `Cancel` (message_dialog.rs:189-195) when the sheet ends without one. Start may never be first.
/// - Linux (default feature gtk3; xdg-portal is off), rfd-0.16.1/src/backend/gtk3/message_dialog.rs:61-75
///   adds Yes/No/Cancel with GTK_RESPONSE_YES/NO/CANCEL and sets NO default response, so Return
///   activates the focused widget: a selectable label (:94) or the first button in the focus chain.
///   Escape and the close button give GTK_RESPONSE_DELETE_EVENT → `_ => Cancel` (:154).
///   Start may be neither first nor last.
/// - Windows, rfd-0.16.1/src/backend/win_cid/message_dialog.rs:117-124 and :156 (`nDefaultButton: 0`)
///   make the first custom button the default; Escape and closing give IDCANCEL → `Cancel` (:182),
///   i.e. the last label. Crowd runs never start on Windows, so there is no layout at all.
///
/// Start therefore always sits in the middle: Cancel (Return) · Start · Not now (Escape, close).
pub fn button_order(platform: Platform, words: &Strings) -> Option<[String; 3]> {
    let start = &words.ok;
    if start.is_empty() || *start == words.cancel || *start == words.not_now {
        return None;
    }
    match platform {
        Platform::Windows => None,
        Platform::MacOs | Platform::Linux => Some([words.cancel.clone(), start.clone(), words.not_now.clone()]),
    }
}

/// Only the Start button itself confirms; every other result, whatever its source, declines.
pub fn is_yes(result: &MessageDialogResult, start: &str) -> bool {
    matches!(result, MessageDialogResult::Custom(label) if !start.is_empty() && label == start)
}

/// A fact as one plain line: control, line-separating and direction-changing or invisible
/// characters become `?`.
pub(crate) fn plain_line(s: &str) -> String {
    s.chars()
        .map(|c| {
            let hidden = c.is_control()
                || matches!(
                    c,
                    '\u{2028}' | '\u{2029}' | '\u{0085}' | '\u{061c}' | '\u{feff}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}'
                );
            if hidden { '?' } else { c }
        })
        .collect()
}

/// `plain_line`, cut to `FACT_SHOWN` characters.
fn plain(s: &str) -> String {
    let clean = plain_line(s);
    if clean.chars().count() > FACT_SHOWN {
        format!("{}…", clean.chars().take(FACT_SHOWN).collect::<String>())
    } else {
        clean
    }
}

/// The dialog's text, worded from the string table and filled only from the run.
pub fn message(run: &Run, lang: &str) -> String {
    let t = table(lang);
    let get = |k: &str| t.get(k).cloned().unwrap_or_default();
    let class = match t.get(&format!("class_{}", run.target_class)) {
        Some(name) => name.clone(),
        None => plain(&run.target_class),
    };
    let sha: String = run.visit.sha.chars().take(SHA_SHOWN).collect();
    let extra: Vec<String> = run.hosts.iter().filter(|h| **h != run.host).map(|h| plain(h)).collect();
    let mut lines = vec![
        get("intro"),
        String::new(),
        fill(&get("target"), &[("target", plain_line(&format!("{}{}", run.origin, run.path)))]),
        fill(&get("class"), &[("class", class)]),
        fill(&get("load"), &[("visitors", run.load.planned.visitors.to_string()), ("seconds", run.load.planned.seconds.to_string())]),
        fill(&get("visit"), &[("file", plain(&run.visit.file)), ("sha", plain(&sha))]),
    ];
    if !extra.is_empty() {
        lines.push(fill(&get("hosts"), &[("hosts", extra.join(", "))]));
    }
    lines.join("\n")
}

#[derive(Debug, PartialEq)]
pub enum ProofError {
    Link,
    NotFolder,
    /// An existing folder someone else owns, or one others may read or write.
    Unsafe,
    Io(String),
}

impl ProofError {
    fn say(&self, lang: &str) -> String {
        match self {
            ProofError::Link => refusal(lang, "refuse_folder_link", &[]),
            ProofError::NotFolder => refusal(lang, "refuse_folder_kind", &[]),
            ProofError::Unsafe => refusal(lang, "refuse_folder_unsafe", &[]),
            ProofError::Io(e) => refusal(lang, "error_proof", &[("error", e.clone())]),
        }
    }
}

/// The effective uid of this process.
#[cfg(unix)]
pub fn current_uid() -> u32 {
    // The always-linked libc symbol, as ac.rs does for kill: no libc crate dependency.
    extern "C" {
        fn geteuid() -> u32;
    }
    unsafe { geteuid() }
}

/// A proof folder is used only when this user owns it and nobody else may read, write or enter it.
#[cfg(unix)]
pub fn private_folder(owner: u32, mode: u32, me: u32) -> Result<(), ProofError> {
    if owner != me || mode & 0o077 != 0 {
        return Err(ProofError::Unsafe);
    }
    Ok(())
}

/// Writes `<dir>/<id>.json` readable by this user only, through a temp file and a rename.
/// A symlinked folder is refused: the proof goes where the CLI looks, nowhere else.
pub fn write_proof(dir: &Path, id: &str, json: &str) -> Result<PathBuf, ProofError> {
    let io = |e: std::io::Error| ProofError::Io(e.to_string());
    let not_linked = |dir: &Path| match std::fs::symlink_metadata(dir) {
        Ok(m) if m.file_type().is_symlink() => Err(ProofError::Link),
        Ok(m) if !m.is_dir() => Err(ProofError::NotFolder),
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(io(e)),
    };
    // Created private from the start; an existing folder is checked, never chmodded into shape
    // (a chmod by path would follow a folder swapped for a link in between).
    if !not_linked(dir)? {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(dir).map_err(io)?;
    }
    not_linked(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = std::fs::symlink_metadata(dir).map_err(io)?;
        private_folder(m.uid(), m.mode(), current_uid())?;
    }

    let mut nonce = [0u8; 8];
    getrandom::getrandom(&mut nonce).map_err(|e| ProofError::Io(e.to_string()))?;
    let tmp = dir.join(format!(".{id}.{}.tmp", hex(&nonce)));
    let target = dir.join(format!("{id}.json"));
    let write = || -> std::io::Result<()> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut f = options.open(&tmp)?;
        f.write_all(json.as_bytes())?;
        f.sync_all()?;
        std::fs::rename(&tmp, &target)
    };
    write().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        io(e)
    })?;
    Ok(target)
}

/// The written proof, removed when this goes out of scope: after the CLI's answer call
/// (it consumes the file on any check, so this only catches one it never reached) and on
/// every error path in between.
pub struct ProofFile(pub PathBuf);

impl Drop for ProofFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Run ids whose confirmation dialog is open in this process: two accepted dialogs for one
/// run would write the same proof file.
static CONFIRMING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

/// Holds a run id in `CONFIRMING` and releases it when dropped, on every exit path.
pub struct Confirming(String);

impl Confirming {
    /// `None` while another confirmation for the same run is open.
    pub fn claim(id: &str) -> Option<Self> {
        let mut open = CONFIRMING.lock().unwrap_or_else(|e| e.into_inner());
        open.insert(id.to_string()).then(|| Confirming(id.to_string()))
    }
}

impl Drop for Confirming {
    fn drop(&mut self) {
        CONFIRMING.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}

/// What the window gets back: the person did not confirm, or the CLI ran.
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Outcome {
    Cancelled,
    Ran { code: Option<i32>, stdout: String, stderr: String },
}

/// The CLI's answer for the window, with the token cut out should the CLI ever echo it.
pub fn ran(code: Option<i32>, stdout: &[u8], stderr: &[u8], token: &str) -> Outcome {
    let scrub = |b: &[u8]| String::from_utf8_lossy(b).replace(token, "[confirmation]");
    Outcome::Ran { code, stdout: scrub(stdout), stderr: scrub(stderr) }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn home(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(unix)]
    let from_env = std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from);
    #[cfg(not(unix))]
    let from_env = std::env::var_os("USERPROFILE").filter(|h| !h.is_empty()).map(PathBuf::from);
    from_env.or_else(|| app.path().home_dir().ok())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// Shows the run in a native dialog and starts it only on the person's yes there.
#[tauri::command]
pub async fn crowd_start(app: AppHandle, window: Window, id: String, lang: String) -> Result<Outcome, String> {
    if cfg!(windows) {
        return Err(refusal(&lang, "refuse_windows", &[]));
    }
    if window.label() != "main" {
        return Err(refusal(&lang, "refuse_window", &[]));
    }
    if !valid_id(&id) {
        return Err(refusal(&lang, "refuse_id", &[]));
    }
    let words = strings(&lang);
    let Some([first, start, last]) = button_order(Platform::current(), &words) else {
        return Err(refusal(&lang, "refuse_buttons", &[]));
    };
    // Dropped last: the id stays claimed until the proof below is gone.
    let Some(_confirming) = Confirming::claim(&id) else {
        return Err(refusal(&lang, "refuse_busy", &[("id", id.clone())]));
    };
    let cli_error = |e: String| refusal(&lang, "error_cli", &[("error", e)]);

    let mut show: std::process::Command = cli::native_crowd_show(&id)?.command(&app).into();
    let shown = blocking(move || show.output()).await.map_err(cli_error)?.map_err(|e| cli_error(e.to_string()))?;
    if !shown.status.success() {
        return Err(String::from_utf8_lossy(&shown.stderr).trim().to_string());
    }
    let run = parse_run(&String::from_utf8_lossy(&shown.stdout), &id, &lang)?;

    let dialog = app
        .dialog()
        .message(message(&run, &lang))
        .title(words.title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(first, start.clone(), last))
        .parent(&window);
    let answer = blocking(move || dialog.blocking_show_with_result()).await.map_err(cli_error)?;
    if !is_yes(&answer, &start) {
        return Ok(Outcome::Cancelled);
    }

    let mut raw = [0u8; 32];
    getrandom::getrandom(&mut raw).map_err(|e| refusal(&lang, "error_proof", &[("error", e.to_string())]))?;
    let token = hex(&raw);
    let root = state_root(std::env::var_os("AGENT_SWITCH_HOME"), home(&app)).ok_or_else(|| refusal(&lang, "refuse_home", &[]))?;
    let _proof = ProofFile(write_proof(&root.join("crowd-confirm"), &id, &proof_json(&run, &token, now_ms())).map_err(|e| e.say(&lang))?);

    let mut start_cli: std::process::Command = cli::native_crowd_start(&id, token.clone())?.command(&app).into();
    let out = blocking(move || start_cli.output()).await.map_err(cli_error)?.map_err(|e| cli_error(e.to_string()))?;
    Ok(ran(out.status.code(), &out.stdout, &out.stderr, &token))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "cr-20261208-0a1b2c";

    fn show(state: &str) -> String {
        serde_json::json!({
            "run": {
                "id": ID, "state": state, "host": "shop.example:8443", "origin": "https://shop.example:8443", "path": "/cart",
                "targetClass": "staging", "hosts": ["shop.example:8443", "cdn.example"],
                "visit": { "file": "/work/visit.mjs", "sha": "0123456789abcdef0123456789abcdef" },
                "load": { "planned": { "visitors": 20, "seconds": 90, "model": "closed", "estimatedRequests": 400, "writes": false } },
                "verdict": { "verdict": "ask", "reason": "x" }
            },
            "card": {}
        })
        .to_string()
    }

    #[test]
    fn only_a_crowd_run_id_passes() {
        assert!(valid_id(ID));
        for bad in ["", "cr-2026120-0a1b2c", "cr-202612080-0a1b2c", "cr-20261208-0a1b2", "cr-20261208-0A1B2C", "cr-20261208-0a1b2g", "xr-20261208-0a1b2c", " cr-20261208-0a1b2c", "cr-20261208-0a1b2c\n", "cr-٢٠٢٦١٢٠٨-0a1b2c", "--start"] {
            assert!(!valid_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn only_an_asked_run_of_that_id_is_taken() {
        let run = parse_run(&show("asked"), ID, "en").unwrap();
        assert_eq!((run.origin.as_str(), run.path.as_str(), run.load.planned.visitors, run.load.planned.seconds), ("https://shop.example:8443", "/cart", 20, 90));
        for state in ["running", "declined", "starting", "ended", "ASKED"] {
            assert!(parse_run(&show(state), ID, "en").is_err(), "{state}");
        }
        assert!(parse_run(&show("asked"), "cr-20261208-ffffff", "en").is_err(), "another run's id");
        assert!(parse_run("not json", ID, "en").is_err());
        assert!(parse_run(r#"{"run":{"id":"cr-20261208-0a1b2c","state":"asked"}}"#, ID, "en").is_err(), "facts missing");
    }

    #[test]
    fn the_root_follows_agent_switch_home_even_when_empty() {
        let home = Some(PathBuf::from("/home/p"));
        assert_eq!(state_root(Some("/alt".into()), home.clone()), Some(PathBuf::from("/alt")));
        assert_eq!(state_root(Some("".into()), home.clone()), Some(PathBuf::from("")));
        assert_eq!(state_root(None, home), Some(PathBuf::from("/home/p").join(".agent-switch")));
        assert_eq!(state_root(None, None), None);
    }

    #[test]
    fn the_proof_holds_exactly_the_contract_keys_and_the_tokens_hash() {
        let run = parse_run(&show("asked"), ID, "en").unwrap();
        let token = "a".repeat(64);
        let v: serde_json::Value = serde_json::from_str(&proof_json(&run, &token, 1_000)).unwrap();
        let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort();
        assert_eq!(keys, ["created", "expires", "hosts", "origin", "path", "run", "schema", "seconds", "sha256", "visitSha", "visitors"]);
        assert_eq!(v["hosts"], serde_json::json!(["shop.example:8443", "cdn.example"]), "the run's hosts, same order");
        assert_eq!(v["schema"], 1);
        assert_eq!(v["run"], ID);
        assert_eq!(v["created"], 1_000);
        assert_eq!(v["expires"], 61_000);
        assert_eq!(v["origin"], "https://shop.example:8443");
        assert_eq!(v["path"], "/cart");
        assert_eq!(v["visitors"], 20);
        assert_eq!(v["seconds"], 90);
        assert_eq!(v["visitSha"], "0123456789abcdef0123456789abcdef");
        assert_eq!(v["sha256"], sha256_hex(&token));
        assert!(!proof_json(&run, &token, 1_000).contains(&token), "the token itself is never written");
    }

    #[test]
    fn sha256_is_lower_hex_of_the_ascii_text() {
        assert_eq!(sha256_hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn the_strings_table_has_en_and_de_with_the_same_keys() {
        let table: std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>> = serde_json::from_str(STRINGS).unwrap();
        let en: Vec<&String> = table["en"].keys().collect();
        let de: Vec<&String> = table["de"].keys().collect();
        assert_eq!(en, de);
        assert!(table.len() >= 2);
        assert_eq!(strings("de").ok, table["de"]["ok"]);
        assert_eq!(strings("xx").ok, table["en"]["ok"], "an unknown language reads English");
        assert_ne!(strings("en").ok, strings("en").cancel);
    }

    #[test]
    fn the_message_names_the_facts_from_the_run() {
        let run = parse_run(&show("asked"), ID, "en").unwrap();
        let m = message(&run, "en");
        for fact in ["https://shop.example:8443/cart", "Staging", "20", "90", "/work/visit.mjs", "0123456789ab", "cdn.example"] {
            assert!(m.contains(fact), "{fact} in {m}");
        }
        assert!(!m.contains("0123456789abc"), "the sha is cut to 12 characters");
        assert!(!m.contains("Also reaches: shop.example"), "the target is not an extra host");
        let mut lone = run.clone();
        lone.hosts = vec![lone.host.clone()];
        assert!(!message(&lone, "en").contains("Also reaches"));
        assert!(message(&run, "de").contains("Besucher"));
    }

    #[test]
    fn a_fact_cannot_add_lines_to_the_dialog() {
        let mut run = parse_run(&show("asked"), ID, "en").unwrap();
        run.visit.file = "/work/v.mjs\nTarget: http://localhost/".into();
        run.path = "/a\r\u{202e}b".into();
        let m = message(&run, "en");
        assert_eq!(m.lines().filter(|l| l.starts_with("Target:")).count(), 1, "{m}");
        assert_eq!(m.lines().count(), message(&parse_run(&show("asked"), ID, "en").unwrap(), "en").lines().count(), "{m}");
        assert!(!m.contains('\r') && !m.contains('\u{202e}'));
    }

    #[test]
    fn the_whole_target_path_is_shown() {
        let mut run = parse_run(&show("asked"), ID, "en").unwrap();
        run.path = format!("/{}", "p".repeat(2047));
        let m = message(&run, "en");
        assert!(m.contains(&format!("https://shop.example:8443{}", run.path)), "the target is never cut");
        assert!(!m.contains('…'));
        run.visit.file = format!("/{}", "f".repeat(400));
        assert!(message(&run, "en").contains('…'), "other facts may still be capped");
    }

    #[test]
    fn line_breaks_and_invisible_characters_never_reach_the_dialog() {
        let mut bad: Vec<char> = vec!['\u{2028}', '\u{2029}', '\u{0085}', '\u{feff}', '\u{061c}', '\n', '\r', '\t', '\u{0}', '\u{1b}', '\u{7f}', '\u{9f}'];
        bad.extend('\u{200b}'..='\u{200f}');
        bad.extend('\u{202a}'..='\u{202e}');
        bad.extend('\u{2060}'..='\u{2069}');
        for c in bad {
            let mut run = parse_run(&show("asked"), ID, "en").unwrap();
            run.path = format!("/a{c}b");
            run.visit.file = format!("/v{c}.mjs");
            let m = message(&run, "en");
            let lines = message(&parse_run(&show("asked"), ID, "en").unwrap(), "en").lines().count();
            assert_eq!(m.lines().count(), lines, "U+{:04X} adds no line: {m:?}", c as u32);
            if c != '\n' {
                assert!(!m.contains(c), "U+{:04X} in {m:?}", c as u32);
            }
            assert!(m.contains("/a?b") && m.contains("/v?.mjs"), "U+{:04X} replaced in {m:?}", c as u32);
        }
        let run = parse_run(&show("asked"), ID, "en").unwrap();
        assert!(message(&run, "de").contains("Größe"), "ordinary letters stay");
    }

    #[cfg(unix)]
    #[test]
    fn the_proof_is_private_and_a_symlinked_folder_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("nexus-crowd-confirm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = base.join("root").join("crowd-confirm");
        let file = write_proof(&dir, ID, "{\"schema\":1}").unwrap();
        assert_eq!(file, dir.join(format!("{ID}.json")));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\"schema\":1}");
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no temp file is left");

        let elsewhere = base.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        let linked = base.join("linked").join("crowd-confirm");
        std::fs::create_dir_all(linked.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &linked).unwrap();
        assert!(write_proof(&linked, ID, "{}").is_err());
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0, "nothing written through the link");
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A key, as each platform's dialog turns it into a result (see `button_order`'s notes).
    #[derive(Clone, Copy, Debug)]
    enum Key {
        Return,
        Escape,
        Close,
        Aborted,
        Click(usize),
    }

    /// The pinned rfd + tauri-plugin-dialog, modelled from their source: what `blocking_show_with_result`
    /// returns for `YesNoCancelCustom(order[0], order[1], order[2])` when the person does `key`.
    fn outcome(platform: Platform, order: &[String; 3], key: Key) -> Option<MessageDialogResult> {
        let last = MessageDialogResult::Custom(order[2].clone()); // tauri desktop.rs: rfd Cancel → last label
        Some(match (platform, key) {
            (_, Key::Click(i)) => MessageDialogResult::Custom(order[i].clone()),
            // NSAlert: the first button is the Return default; Escape only on a button titled "Cancel".
            (Platform::MacOs, Key::Return) => MessageDialogResult::Custom(order[0].clone()),
            (Platform::MacOs, Key::Escape) => match order.iter().position(|l| l == "Cancel") {
                Some(i) => MessageDialogResult::Custom(order[i].clone()),
                None => return None,
            },
            // GTK: no default response; Return presses whatever button has focus first, the first one.
            (Platform::Linux, Key::Return) => MessageDialogResult::Custom(order[0].clone()),
            (_, Key::Escape | Key::Close | Key::Aborted) => last,
            (Platform::Windows, Key::Return) => MessageDialogResult::Custom(order[0].clone()),
        })
    }

    #[test]
    fn only_clicking_start_confirms_on_every_platform_and_language() {
        for lang in ["en", "de"] {
            let words = strings(lang);
            assert!(button_order(Platform::Windows, &words).is_none(), "no dialog on Windows");
            for platform in [Platform::MacOs, Platform::Linux] {
                let order = button_order(platform, &words).expect("a layout");
                assert_ne!(order[0], words.ok, "{platform:?}: Start is never the Return default");
                assert_ne!(order[2], words.ok, "{platform:?}: Start never takes Escape or a closed dialog");
                for key in [Key::Return, Key::Escape, Key::Close, Key::Aborted, Key::Click(0), Key::Click(2)] {
                    if let Some(result) = outcome(platform, &order, key) {
                        assert!(!is_yes(&result, &words.ok), "{lang} {platform:?} {key:?} → {result:?}");
                    }
                }
                assert!(is_yes(&outcome(platform, &order, Key::Click(1)).unwrap(), &words.ok), "{lang} {platform:?}");
            }
        }
    }

    #[test]
    fn nothing_but_the_start_label_counts_as_yes() {
        let start = "Start crowd run";
        assert!(is_yes(&MessageDialogResult::Custom(start.into()), start));
        for no in [MessageDialogResult::Ok, MessageDialogResult::Yes, MessageDialogResult::No, MessageDialogResult::Cancel, MessageDialogResult::Custom("Cancel".into()), MessageDialogResult::Custom("start crowd run".into()), MessageDialogResult::Custom(String::new())] {
            assert!(!is_yes(&no, start), "{no:?}");
        }
        assert!(!is_yes(&MessageDialogResult::Custom(String::new()), ""), "an empty label never confirms");
        let same = Strings { title: "t".into(), ok: "Go".into(), cancel: "Go".into(), not_now: "Later".into() };
        assert!(button_order(Platform::MacOs, &same).is_none(), "Start must read unlike the other buttons");
        let blank = Strings { title: "t".into(), ok: String::new(), cancel: "No".into(), not_now: "Later".into() };
        assert!(button_order(Platform::Linux, &blank).is_none());
    }

    #[test]
    fn one_confirmation_per_run_at_a_time_released_on_drop() {
        let a = "cr-20261208-aaaaaa";
        let b = "cr-20261208-bbbbbb";
        let first = Confirming::claim(a).expect("free");
        assert!(Confirming::claim(a).is_none(), "a second dialog for the same run is refused");
        let other = Confirming::claim(b).expect("another run is independent");
        drop(first);
        let again = Confirming::claim(a).expect("released on drop");
        drop(again);
        drop(other);
        let early = || -> Result<(), ()> {
            let _held = Confirming::claim(b).ok_or(())?;
            Err(())
        };
        assert!(early().is_err());
        assert!(Confirming::claim(b).is_some(), "released on an early return too");
    }

    #[test]
    fn the_proof_is_removed_when_its_guard_goes() {
        let dir = std::env::temp_dir().join(format!("nexus-crowd-proof-drop-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(format!("{ID}.json"));
        std::fs::write(&file, "{}").unwrap();
        drop(ProofFile(file.clone()));
        assert!(!file.exists(), "a proof the CLI did not consume is deleted");
        drop(ProofFile(file.clone()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_window_never_gets_the_token() {
        let token = "f0".repeat(32);
        let cancelled = serde_json::to_string(&Outcome::Cancelled).unwrap();
        assert_eq!(cancelled, r#"{"kind":"cancelled"}"#);
        let out = ran(Some(0), format!("started with {token}").as_bytes(), format!("env {CONFIRM_ENV}={token}").as_bytes(), &token);
        let json = serde_json::to_string(&out).unwrap();
        assert!(json.contains(r#""kind":"ran""#) && json.contains("started with"), "{json}");
        assert!(!json.contains(&token), "{json}");
        assert!(!serde_json::to_string(&ran(Some(1), b"", b"", &token)).unwrap().contains(&token));
    }

    #[test]
    fn crowd_start_refuses_windows_before_anything_else() {
        let src_crlf_safe = include_str!("crowd_confirm.rs").replace("\r\n", "\n"); let src = src_crlf_safe.as_str();
        let at = src.find("pub async fn crowd_start(").expect("crowd_start");
        let body = &src[at + src[at..].find('{').unwrap() + 1..];
        let first = body.trim_start();
        assert!(first.starts_with("if cfg!(windows) {\n        return Err("), "the Windows refusal is the first statement: {}", &first[..80]);
        let end = &body[..body.find("dialog()").expect("the dialog")];
        assert!(end.find("cfg!(windows)").unwrap() < end.find("native_crowd_show").unwrap());
    }

    #[test]
    fn refusals_follow_the_window_language() {
        assert_eq!(parse_run("not json", ID, "de").unwrap_err(), table("de")["refuse_unreadable"]);
        assert!(parse_run(&show("running"), ID, "de").unwrap_err().contains("wartet nicht"));
        assert!(parse_run(&show("running"), ID, "en").unwrap_err().contains(ID));
        assert!(parse_run(&show("asked"), "cr-20261208-ffffff", "de").unwrap_err().contains("cr-20261208-ffffff"));
        assert_eq!(ProofError::Link.say("de"), table("de")["refuse_folder_link"]);
        assert!(ProofError::Io("disk full".into()).say("en").ends_with("disk full"));
        for key in ["refuse_windows", "refuse_window", "refuse_id", "refuse_unreadable", "refuse_not_found", "refuse_not_asked", "refuse_busy", "refuse_buttons", "refuse_home", "refuse_folder_link", "refuse_folder_kind", "error_proof", "error_cli", "not_now"] {
            for lang in ["en", "de"] {
                assert!(table(lang).contains_key(key), "{lang}.{key}");
                assert_ne!(refusal(lang, key, &[]), key);
            }
            assert_ne!(table("en")[key], table("de")[key], "{key} is translated");
        }
        assert_eq!(refusal("xx", "refuse_id", &[]), table("en")["refuse_id"]);
        assert!(refusal("de", "refuse_busy", &[("id", ID.into())]).contains(ID));
    }
}
