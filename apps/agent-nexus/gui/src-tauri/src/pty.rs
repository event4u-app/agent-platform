//! Embedded PTY terminal — runs `agent-nexus <args>` inside the app so
//! interactive flows (login, `run`) never open an external Terminal window.
//!
//! A real pty is required because `claude` is a TTY TUI (piped stdio would
//! break its raw-mode UI). Output streams to the frontend over a Tauri channel;
//! keystrokes and resizes come back via commands. Only the `agent-nexus`
//! binary can be launched here, with one of the operations in `TermOp`: the
//! argument list is built here from checked fields, never taken from the
//! caller. A session answers only to the window that opened it.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use regex::Regex;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{State, Window};

use crate::cli::{owned_by, take_owned, Owned};

/// The only binary the embedded terminal may run.
const BIN: &str = "agent-nexus";

/// The message a moved session is resumed with (the CLI's `CONTINUE_TEXT`).
const CONTINUE_TEXT: &str = "Continue where you left off.";

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Claude,
    Codex,
    Antigravity,
}

impl Provider {
    fn as_str(self) -> &'static str {
        match self {
            Provider::Claude => "claude",
            Provider::Codex => "codex",
            Provider::Antigravity => "antigravity",
        }
    }
}

/// Where a sign-in page opens; absent = the app's own sign-in window.
#[derive(Debug, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SignIn {
    DefaultBrowser,
    Browser {
        id: String,
        #[serde(default)]
        isolated: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolingAction {
    Install,
    Upgrade,
}

/// How `sessions resume` carries a session on (the CLI's `--how`).
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResumeHow {
    Continue,
    Fork,
    Account,
    Brief,
}

impl ResumeHow {
    fn as_str(self) -> &'static str {
        match self {
            ResumeHow::Continue => "continue",
            ResumeHow::Fork => "fork",
            ResumeHow::Account => "account",
            ResumeHow::Brief => "brief",
        }
    }
}

/// Where the resume preflight said the session would run: the plan the person confirmed.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResumeTarget {
    SameCwd,
    Worktree,
    NewWorktree,
}

impl ResumeTarget {
    fn as_str(self) -> &'static str {
        match self {
            ResumeTarget::SameCwd => "same_cwd",
            ResumeTarget::Worktree => "worktree",
            ResumeTarget::NewWorktree => "new_worktree",
        }
    }
}

/// Everything the embedded terminal can run.
#[derive(Debug, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum TermOp {
    Add {
        profile: String,
        provider: Provider,
        #[serde(default)]
        sign_in: Option<SignIn>,
    },
    Login {
        profile: String,
        provider: Provider,
        #[serde(default)]
        sign_in: Option<SignIn>,
    },
    Run {
        profile: String,
        provider: Provider,
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        effort: Option<String>,
        #[serde(default)]
        worktree: bool,
    },
    Takeover {
        session: String,
        to: String,
        #[serde(default)]
        provider: Option<Provider>,
        #[serde(default)]
        from: Option<String>,
        #[serde(default)]
        keep_source: bool,
        #[serde(default)]
        stop_source: bool,
        #[serde(default)]
        continue_prompt: bool,
    },
    /// The resume a finished switch request names (`run <profile> -- …`).
    ResumeRun {
        profile: String,
        provider: Provider,
        session: String,
        #[serde(default)]
        fork: bool,
        #[serde(default)]
        prompt: Option<String>,
    },
    HandoffSeed {
        to: String,
        provider: Provider,
        brief: String,
    },
    Compact {
        target: String,
        #[serde(default)]
        clear: bool,
    },
    Tooling {
        action: ToolingAction,
        tool: String,
    },
    HostAttach {
        key: String,
    },
    SessionsResume {
        key: String,
        #[serde(default)]
        how: Option<ResumeHow>,
        #[serde(default)]
        to: Option<String>,
        #[serde(default)]
        expect_target: Option<ResumeTarget>,
    },
    AgentsInstall {
        id: String,
    },
    OpenApp {
        app: String,
        profile: String,
    },
}

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

fn check(what: &str, value: &str, ok: bool) -> Result<(), String> {
    if ok {
        Ok(())
    } else {
        Err(format!("refused: not a valid {what}: {value:?}"))
    }
}

fn profile(v: &str) -> Result<(), String> {
    static R: OnceLock<Regex> = OnceLock::new();
    check("account name", v, re(&R, r"^[A-Za-z0-9._][A-Za-z0-9._-]{0,127}$").is_match(v))
}

fn session_id(v: &str) -> Result<(), String> {
    static R: OnceLock<Regex> = OnceLock::new();
    check("session id", v, re(&R, r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$").is_match(v))
}

fn session_key(v: &str) -> Result<(), String> {
    static R: OnceLock<Regex> = OnceLock::new();
    check("session", v, re(&R, r"^(?:claude|codex|antigravity|acp)/[A-Za-z0-9._-]{1,128}/[A-Za-z0-9._:-]{1,128}$").is_match(v))
}

fn model(v: &str) -> Result<(), String> {
    static R: OnceLock<Regex> = OnceLock::new();
    check("model or effort", v, re(&R, r"^[A-Za-z0-9][A-Za-z0-9_.:\[\]-]{0,127}$").is_match(v))
}

fn word(what: &str, v: &str) -> Result<(), String> {
    static R: OnceLock<Regex> = OnceLock::new();
    check(what, v, re(&R, r"^[A-Za-z0-9@][A-Za-z0-9@._/-]{0,127}$").is_match(v))
}

/// A path or prompt passed as one argument: not empty, no NUL or line break, and
/// never starting with `-`, so the program cannot read it as an option.
fn text(what: &str, v: &str, line_breaks: bool) -> Result<(), String> {
    let ok = !v.is_empty() && v.len() <= 16_384 && !v.starts_with('-') && !v.contains('\0') && (line_breaks || !v.contains(['\r', '\n']));
    check(what, v, ok)
}

fn sign_in_args(s: &Option<SignIn>) -> Result<Vec<String>, String> {
    static R: OnceLock<Regex> = OnceLock::new();
    Ok(match s {
        None => vec![],
        Some(SignIn::DefaultBrowser) => vec!["--window".into(), "browser".into()],
        Some(SignIn::Browser { id, isolated }) => {
            check("browser", id, re(&R, r"^[a-z0-9][a-z0-9-]{0,63}$").is_match(id))?;
            let mut a = vec!["--browser".to_string(), id.clone()];
            if *isolated {
                a.push("--isolated".into());
            }
            a
        }
    })
}

impl TermOp {
    /// The checked `agent-nexus` arguments for this operation.
    pub fn argv(&self) -> Result<Vec<String>, String> {
        let s = |v: &str| v.to_string();
        Ok(match self {
            TermOp::Add { profile: p, provider, sign_in } | TermOp::Login { profile: p, provider, sign_in } => {
                profile(p)?;
                let verb = if matches!(self, TermOp::Add { .. }) { "add" } else { "login" };
                let mut a = vec![s(verb), p.clone(), s("--provider"), s(provider.as_str())];
                a.extend(sign_in_args(sign_in)?);
                a
            }
            TermOp::Run { profile: p, provider, cwd, model: m, effort, worktree } => {
                profile(p)?;
                let mut a = vec![s("run"), p.clone(), s("--provider"), s(provider.as_str())];
                if let Some(dir) = cwd {
                    text("folder", dir, false)?;
                    a.extend([s("--cwd"), dir.clone()]);
                }
                if let Some(m) = m {
                    model(m)?;
                    a.extend([s("--model"), m.clone()]);
                }
                if let Some(e) = effort {
                    model(e)?;
                    a.extend([s("--effort"), e.clone()]);
                }
                if *worktree {
                    a.push(s("--worktree"));
                }
                a
            }
            TermOp::Takeover { session, to, provider, from, keep_source, stop_source, continue_prompt } => {
                session_id(session)?;
                profile(to)?;
                let mut a = vec![s("takeover"), session.clone(), s("--to"), to.clone()];
                if let Some(p) = provider {
                    a.extend([s("--provider"), s(p.as_str())]);
                }
                if let Some(f) = from {
                    profile(f)?;
                    a.extend([s("--from"), f.clone()]);
                }
                if *keep_source {
                    a.push(s("--keep-source"));
                }
                if *stop_source {
                    a.push(s("--stop-source"));
                }
                if *continue_prompt {
                    a.extend([s("--prompt"), s(CONTINUE_TEXT)]);
                }
                a
            }
            TermOp::ResumeRun { profile: p, provider, session, fork, prompt } => {
                profile(p)?;
                session_id(session)?;
                let mut a = vec![s("run"), p.clone()];
                match provider {
                    Provider::Claude => {
                        a.extend([s("--"), s("--resume"), session.clone()]);
                        if *fork {
                            a.push(s("--fork-session"));
                        }
                    }
                    Provider::Codex if !fork => a.extend([s("--provider"), s("codex"), s("--"), s("resume"), session.clone()]),
                    _ => return Err("refused: this resume is not one the app runs".into()),
                }
                if let Some(t) = prompt {
                    text("prompt", t, true)?;
                    a.push(t.clone());
                }
                a
            }
            TermOp::HandoffSeed { to, provider, brief } => {
                profile(to)?;
                text("brief path", brief, false)?;
                vec![s("handoff"), s("seed"), s("--to"), to.clone(), s("--provider"), s(provider.as_str()), s("--brief"), brief.clone()]
            }
            TermOp::Compact { target, clear } => {
                profile(target).or_else(|_| session_key(target))?;
                let mut a = vec![s("compact"), target.clone()];
                if *clear {
                    a.extend([s("--clear"), s("--confirmed")]);
                }
                a
            }
            TermOp::Tooling { action, tool } => {
                word("tool", tool)?;
                let verb = if *action == ToolingAction::Install { "install" } else { "upgrade" };
                vec![s("tooling"), s(verb), tool.clone()]
            }
            TermOp::HostAttach { key } => {
                session_key(key)?;
                vec![s("host"), s("attach"), key.clone()]
            }
            TermOp::SessionsResume { key, how, to, expect_target } => {
                session_key(key)?;
                let mut a = vec![s("sessions"), s("resume"), key.clone()];
                // `--to` belongs to "another account" and to nothing else; that way needs it.
                match (how, to) {
                    (Some(ResumeHow::Account), Some(acc)) => {
                        profile(acc)?;
                        a.extend([s("--how"), s("account"), s("--to"), acc.clone()]);
                    }
                    (Some(ResumeHow::Account), None) => return Err(s("refused: resuming on another account needs the account")),
                    (_, Some(_)) => return Err(s("refused: an account is only for resuming on another account")),
                    (Some(h), None) => a.extend([s("--how"), s(h.as_str())]),
                    (None, None) => {}
                }
                // The plan the window showed: the CLI refuses to run when it is another one now.
                if let Some(t) = expect_target {
                    a.extend([s("--expect-target"), s(t.as_str())]);
                }
                a.push(s("--yes"));
                a
            }
            TermOp::AgentsInstall { id } => {
                word("agent", id)?;
                vec![s("agents"), s("install"), id.clone()]
            }
            TermOp::OpenApp { app, profile: p } => {
                word("app", app)?;
                profile(p)?;
                vec![s("open"), app.clone(), p.clone()]
            }
        })
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TermEvent {
    Data { data: String },
    Exit { code: Option<i32> },
}

struct Session {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct PtyState(Mutex<Owned<Session>>);

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn size(rows: u16, cols: u16) -> PtySize {
    PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }
}

/// Open a pty running `agent-nexus` with `op`, streaming output to `on_event`.
/// Returns a session id for `term_write` / `term_resize` / `term_close`.
#[tauri::command]
pub fn term_open(
    window: Window,
    state: State<PtyState>,
    on_event: Channel<TermEvent>,
    op: TermOp,
    rows: u16,
    cols: u16,
) -> Result<u64, String> {
    let args = op.argv()?;
    let pair = native_pty_system()
        .openpty(size(rows.max(1), cols.max(1)))
        .map_err(|e| e.to_string())?;

    let mut cmd = CommandBuilder::new(BIN);
    cmd.args(&args);
    // Inherit the recovered PATH (see recover_user_path) so `agent-nexus` and
    // the provider CLIs resolve.
    if let Ok(path) = std::env::var("PATH") {
        cmd.env("PATH", path);
    }
    // A session started here is recorded as started in the app's terminal (`run` reads it).
    cmd.env("AGENT_SWITCH_ORIGIN", "pty");
    // Start in the app's own global dir (~/.agent-switch), not $HOME: the
    // terminal then touches one dedicated folder instead of every subfolder
    // under the user's home, keeping the macOS folder-access surface small.
    if let Ok(home) = std::env::var("HOME") {
        let dir = match std::env::var("AGENT_SWITCH_HOME") {
            Ok(root) if !root.is_empty() => std::path::PathBuf::from(root),
            _ => std::path::Path::new(&home).join(".agent-switch"),
        };
        let _ = std::fs::create_dir_all(&dir);
        cmd.cwd(if dir.is_dir() { dir } else { std::path::PathBuf::from(home) });
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);

    // Stream pty output to the channel until EOF (process closed the pty),
    // then report exit. A character split across two reads is held back until
    // its remaining bytes arrive (see take_utf8).
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    let data = take_utf8(&mut pending);
                    if data.is_empty() {
                        continue;
                    }
                    if on_event.send(TermEvent::Data { data }).is_err() {
                        break;
                    }
                }
            }
        }
        let _ = on_event.send(TermEvent::Exit { code: None });
    });

    state.0.lock().unwrap().insert(id, (window.label().to_string(), Session { writer, master: pair.master, child }));
    Ok(id)
}

/// Decode the complete UTF-8 in `pending` and leave an incomplete trailing
/// sequence in it for the next read. A pty read can end mid-character (`─` is
/// three bytes); decoding each chunk on its own turned the halves into `�`,
/// which also takes up the wrong number of columns and shifts every following
/// cursor move. Genuinely invalid bytes still become `�`.
fn take_utf8(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    let mut start = 0;
    loop {
        match std::str::from_utf8(&pending[start..]) {
            Ok(s) => {
                out.push_str(s);
                start = pending.len();
                break;
            }
            Err(e) => {
                let valid = start + e.valid_up_to();
                out.push_str(std::str::from_utf8(&pending[start..valid]).unwrap());
                match e.error_len() {
                    Some(bad) => {
                        out.push('\u{FFFD}');
                        start = valid + bad;
                    }
                    None => {
                        start = valid;
                        break;
                    }
                }
            }
        }
    }
    pending.drain(..start);
    out
}

#[tauri::command]
pub fn term_write(window: Window, state: State<PtyState>, id: u64, data: String) -> Result<(), String> {
    let mut map = state.0.lock().unwrap();
    let s = owned_by(&mut map, id, window.label()).ok_or("no such terminal")?;
    s.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    s.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_resize(window: Window, state: State<PtyState>, id: u64, rows: u16, cols: u16) -> Result<(), String> {
    if let Some(s) = owned_by(&mut state.0.lock().unwrap(), id, window.label()) {
        s.master.resize(size(rows.max(1), cols.max(1))).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn term_close(window: Window, state: State<PtyState>, id: u64) -> Result<(), String> {
    if let Some(mut s) = take_owned(&mut state.0.lock().unwrap(), id, window.label()) {
        let _ = s.child.kill();
    }
    Ok(())
}

#[cfg(test)]
mod op_tests {
    use super::TermOp;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Cases {
        valid: Vec<Valid>,
        invalid: Vec<serde_json::Value>,
    }

    #[derive(Deserialize)]
    struct Valid {
        op: serde_json::Value,
        argv: Vec<String>,
    }

    fn cases() -> Cases {
        serde_json::from_str(include_str!("../term-ops.cases.json")).unwrap()
    }

    #[test]
    fn every_operation_builds_exactly_its_argument_list() {
        for c in cases().valid {
            let op: TermOp = serde_json::from_value(c.op.clone()).unwrap_or_else(|e| panic!("{}: {e}", c.op));
            assert_eq!(op.argv().unwrap(), c.argv, "{}", c.op);
        }
    }

    #[test]
    fn a_malformed_operation_is_refused_before_a_pty_exists() {
        for raw in cases().invalid {
            let refused = match serde_json::from_value::<TermOp>(raw.clone()) {
                Err(_) => true,
                Ok(op) => op.argv().is_err(),
            };
            assert!(refused, "accepted: {raw}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::take_utf8;

    fn feed(chunks: &[&[u8]]) -> String {
        let mut pending = Vec::new();
        let mut out = String::new();
        for c in chunks {
            pending.extend_from_slice(c);
            out.push_str(&take_utf8(&mut pending));
        }
        out
    }

    #[test]
    fn a_character_split_across_reads_is_reassembled() {
        let line = "──── ❯ Try".as_bytes();
        for cut in 0..=line.len() {
            assert_eq!(feed(&[&line[..cut], &line[cut..]]), "──── ❯ Try", "cut at {cut}");
        }
    }

    #[test]
    fn an_incomplete_tail_waits_for_the_next_read() {
        let mut pending = "a─".as_bytes()[..2].to_vec();
        assert_eq!(take_utf8(&mut pending), "a");
        assert_eq!(pending, vec![0xE2]);
    }

    #[test]
    fn invalid_bytes_still_become_replacement_characters() {
        assert_eq!(feed(&[b"a\xFFb"]), "a\u{FFFD}b");
        assert_eq!(feed(&[b"\xE2\x94x"]), "\u{FFFD}x");
    }
}
