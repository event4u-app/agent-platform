//! The CLI calls a window may make. A call runs only when its program, its
//! argument list and the calling window match a shape in cli-allowlist.json.
//! The process environment comes from the app, never from the caller: the CLI
//! runs on Node, which takes code from its environment.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use regex::Regex;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, Window};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

const ALLOWLIST: &str = include_str!("../cli-allowlist.json");
const DEFAULT_PROGRAM: &str = "agent-nexus";

#[derive(Deserialize)]
struct RawFile {
    classes: HashMap<String, String>,
    commands: Vec<RawShape>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawShape {
    id: String,
    #[serde(default)]
    cmd: Option<String>,
    windows: Vec<String>,
    #[serde(default)]
    spawn: bool,
    #[serde(default)]
    cwd: bool,
    #[serde(default)]
    check: Option<Check>,
    args: Vec<RawToken>,
}

/// A check a shape's values must also pass, beyond their text.
#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum Check {
    /// `--path` names an executable file called after `--provider`'s program.
    ProviderBinary,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RawToken {
    Word(String),
    Value { v: String },
    OneOf { one: Vec<String> },
    Optional { opt: Vec<RawToken> },
    Run { rest: String, min: usize, max: usize },
}

enum Token {
    Word(String),
    Value(Regex),
    OneOf(Vec<String>),
    Optional(Vec<Token>),
    Run(Regex, usize, usize),
}

pub struct Shape {
    pub id: String,
    pub program: String,
    pub windows: Vec<String>,
    pub spawn: bool,
    pub cwd: bool,
    pub check: Option<Check>,
    tokens: Vec<Token>,
}

pub struct Allowlist {
    pub shapes: Vec<Shape>,
}

fn class(classes: &HashMap<String, String>, name: &str) -> Result<Regex, String> {
    let src = classes.get(name).ok_or_else(|| format!("unknown class {name}"))?;
    Regex::new(&format!("^(?:{src})$")).map_err(|e| format!("class {name}: {e}"))
}

fn tokens(classes: &HashMap<String, String>, raw: Vec<RawToken>) -> Result<Vec<Token>, String> {
    raw.into_iter()
        .map(|t| {
            Ok(match t {
                RawToken::Word(w) => Token::Word(w),
                RawToken::Value { v } => Token::Value(class(classes, &v)?),
                RawToken::OneOf { one } => Token::OneOf(one),
                RawToken::Optional { opt } => Token::Optional(tokens(classes, opt)?),
                RawToken::Run { rest, min, max } => Token::Run(class(classes, &rest)?, min, max),
            })
        })
        .collect()
}

impl Allowlist {
    pub fn parse(json: &str) -> Result<Self, String> {
        let raw: RawFile = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let shapes = raw
            .commands
            .into_iter()
            .map(|s| {
                Ok(Shape {
                    tokens: tokens(&raw.classes, s.args).map_err(|e| format!("{}: {e}", s.id))?,
                    id: s.id,
                    program: s.cmd.unwrap_or_else(|| DEFAULT_PROGRAM.to_string()),
                    windows: s.windows,
                    spawn: s.spawn,
                    cwd: s.cwd,
                    check: s.check,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        if let Some(dup) = shapes.iter().enumerate().find_map(|(i, s)| shapes[..i].iter().any(|o| o.id == s.id).then_some(&s.id)) {
            return Err(format!("{dup} is listed twice"));
        }
        Ok(Self { shapes })
    }

    /// The shape `window` may run `program args` under, if any.
    pub fn find(&self, window: &str, program: &str, spawn: bool, args: &[String]) -> Option<&Shape> {
        self.shapes.iter().find(|s| {
            s.program == program && s.spawn == spawn && s.windows.iter().any(|w| w == window) && matches(&s.tokens, args)
        })
    }
}

fn matches(tokens: &[Token], args: &[String]) -> bool {
    matches_refs(&tokens.iter().collect::<Vec<_>>(), args)
}

/// Whether `args` is exactly one spelling of `tokens`, every argument used.
fn matches_refs(tokens: &[&Token], args: &[String]) -> bool {
    let Some((first, rest)) = tokens.split_first() else {
        return args.is_empty();
    };
    match first {
        Token::Word(w) => args.first() == Some(w) && matches_refs(rest, &args[1..]),
        Token::Value(re) => args.first().is_some_and(|a| re.is_match(a)) && matches_refs(rest, &args[1..]),
        Token::OneOf(words) => args.first().is_some_and(|a| words.contains(a)) && matches_refs(rest, &args[1..]),
        Token::Optional(group) => {
            let with: Vec<&Token> = group.iter().chain(rest.iter().copied()).collect();
            matches_refs(&with, args) || matches_refs(rest, args)
        }
        Token::Run(re, min, max) => (*min..=(*max).min(args.len()))
            .rev()
            .any(|n| args[..n].iter().all(|a| re.is_match(a)) && matches_refs(rest, &args[n..])),
    }
}

fn allowlist() -> &'static Allowlist {
    static LIST: OnceLock<Allowlist> = OnceLock::new();
    LIST.get_or_init(|| Allowlist::parse(ALLOWLIST).expect("cli-allowlist.json is checked by the tests"))
}

/// The value after `flag` in `args`.
fn flag_value<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).map(String::as_str)
}

/// A provider's program, linked by hand: an absolute path to an executable file
/// whose name is that program's (`claude`, `codex`, `agy`).
fn provider_binary(provider: &str, path: &str) -> Result<(), String> {
    let program = match provider {
        "claude" => "claude",
        "codex" => "codex",
        "antigravity" => "agy",
        _ => return Err("refused: unknown provider".into()),
    };
    let p = std::path::Path::new(path);
    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
    #[cfg(windows)]
    let named = [program.to_string(), format!("{program}.exe"), format!("{program}.cmd"), format!("{program}.bat")]
        .iter()
        .any(|n| n.eq_ignore_ascii_case(name));
    #[cfg(not(windows))]
    let named = name == program;
    if !p.is_absolute() || !named {
        return Err(format!("refused: link the {program} program itself, by its full path"));
    }
    let meta = std::fs::metadata(p).map_err(|_| format!("refused: there is no {program} at that path"))?;
    #[cfg(unix)]
    let runnable = std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o111 != 0;
    #[cfg(not(unix))]
    let runnable = true;
    if meta.is_file() && runnable {
        Ok(())
    } else {
        Err(format!("refused: {path} is not a program that can run"))
    }
}

fn refused(program: &str, args: &[String]) -> String {
    format!("refused: {program} {}", args.first().map(String::as_str).unwrap_or(""))
}

use gate::admit;
pub use gate::{native_crowd_show, native_crowd_start, native_env_keep_forever, native_env_share, native_env_share_for, native_env_share_for_preview, native_env_share_preview, Admitted};

/// The only way to a process: `admit` checks the call and returns an
/// `Admitted`, and only an `Admitted` builds the command.
mod gate {
    use super::*;

    pub struct Admitted {
        program: String,
        args: Vec<String>,
        cwd: Option<std::path::PathBuf>,
        /// Set only by `native_crowd_start`: a window's call never carries one.
        env: Option<(&'static str, String)>,
    }

    /// The call `window` asked for, when the allowlist and the shape's checks let it run.
    pub fn admit(window: &str, program: &str, spawn: bool, args: &[String], cwd: Option<String>) -> Result<Admitted, String> {
        let shape = allowlist().find(window, program, spawn, args).ok_or_else(|| refused(program, args))?;
        if shape.check == Some(Check::ProviderBinary) {
            provider_binary(flag_value(args, "--provider").unwrap_or(""), flag_value(args, "--path").unwrap_or(""))?;
        }
        let cwd = match (shape.cwd, cwd) {
            (false, None) => None,
            (true, Some(dir)) => {
                let dir = std::path::PathBuf::from(dir);
                if !(dir.is_absolute() && dir.is_dir()) {
                    return Err("refused: the working directory is not an existing absolute folder".into());
                }
                Some(dir)
            }
            _ => return Err(refused(program, args)),
        };
        Ok(Admitted { program: shape.program.clone(), args: args.to_vec(), cwd, env: None })
    }

    fn native(args: &[&str]) -> Admitted {
        Admitted { program: DEFAULT_PROGRAM.to_string(), args: args.iter().map(|a| a.to_string()).collect(), cwd: None, env: None }
    }

    /// `agent-nexus crowd show <id> --json`, run by the app itself (crowd_confirm.rs), never by a window.
    pub fn native_crowd_show(id: &str) -> Result<Admitted, String> {
        if !crate::crowd_confirm::valid_id(id) {
            return Err("refused: not a crowd run id".into());
        }
        Ok(native(&["crowd", "show", id, "--json"]))
    }

    /// `agent-nexus crowd answer <id> --start --from-window` with the confirmation token the
    /// native dialog produced. The only call that carries an environment.
    pub fn native_crowd_start(id: &str, token: String) -> Result<Admitted, String> {
        if !crate::crowd_confirm::valid_id(id) {
            return Err("refused: not a crowd run id".into());
        }
        if !(token.len() == 64 && token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))) {
            return Err("refused: not a confirmation token".into());
        }
        let mut a = native(&["crowd", "answer", id, "--start", "--from-window"]);
        a.env = Some((crate::crowd_confirm::CONFIRM_ENV, token));
        Ok(a)
    }

    fn env_checked(id: &str) -> Result<(), String> {
        if crate::env_share_confirm::valid_env_id(id) {
            Ok(())
        } else {
            Err("refused: not an environment id".into())
        }
    }

    fn minutes_checked(minutes: u32) -> Result<String, String> {
        if (1..=crate::env_share_confirm::MAX_MINUTES).contains(&minutes) {
            Ok(format!("{minutes}m"))
        } else {
            Err("refused: the window shares for 1 to 30 minutes".into())
        }
    }

    /// `agent-nexus environment share <id> --preview --for <N>m [--interface <i>] --json`, run by the
    /// app itself (env_share_confirm.rs), never by a window: it reads what a share would set.
    pub fn native_env_share_preview(id: &str, minutes: u32, iface: Option<&str>) -> Result<Admitted, String> {
        env_checked(id)?;
        let span = minutes_checked(minutes)?;
        let mut args = vec!["environment", "share", id, "--preview", "--for", &span];
        if let Some(i) = iface {
            if !crate::env_share_confirm::valid_iface(i) {
                return Err("refused: not an interface or address".into());
            }
            args.extend(["--interface", i]);
        }
        // This machine's environment, always (road-to-environments-wherever-they-run 3.5): a default machine never redirects it.
        args.extend(["--machine", "local", "--json"]);
        Ok(native(&args))
    }

    /// `agent-nexus environment lifetime <id> --share-for <N>m --preview --json` (the app's own call).
    pub fn native_env_share_for_preview(id: &str, minutes: u32) -> Result<Admitted, String> {
        env_checked(id)?;
        let span = minutes_checked(minutes)?;
        Ok(native(&["environment", "lifetime", id, "--share-for", &span, "--preview", "--machine", "local", "--json"]))
    }

    /// The confirmed share's environment: the token in agent-environment's variable, nowhere else.
    fn env_confirmed(mut a: Admitted, token: String) -> Result<Admitted, String> {
        if !(token.len() == 64 && token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))) {
            return Err("refused: not a confirmation token".into());
        }
        a.env = Some((crate::env_share_confirm::CONFIRM_ENV, token));
        Ok(a)
    }

    fn until_checked(until: &str) -> Result<(), String> {
        if crate::env_share_confirm::valid_until(until) {
            Ok(())
        } else {
            Err("refused: not an absolute deadline".into())
        }
    }

    /// `agent-nexus environment share <id> --for <until> --interface <address> --from-window --json`
    /// with the token the native dialog produced; the facts are the preview's absolute ones.
    pub fn native_env_share(id: &str, until: &str, address: &str, token: String) -> Result<Admitted, String> {
        env_checked(id)?;
        until_checked(until)?;
        if !crate::env_share_confirm::valid_iface(address) {
            return Err("refused: not an address".into());
        }
        env_confirmed(native(&["environment", "share", id, "--for", until, "--interface", address, "--from-window", "--machine", "local", "--json"]), token)
    }

    /// `agent-nexus environment lifetime <id> --share-for <until> --from-window --json` with the token.
    pub fn native_env_share_for(id: &str, until: &str, token: String) -> Result<Admitted, String> {
        env_checked(id)?;
        until_checked(until)?;
        env_confirmed(native(&["environment", "lifetime", id, "--share-for", until, "--from-window", "--machine", "local", "--json"]), token)
    }

    /// `agent-nexus environment lifetime <id> --for never --json`, only after the native dialog's act
    /// button (env_share_confirm.rs): the generic allowlist never carries `never`.
    pub fn native_env_keep_forever(id: &str) -> Result<Admitted, String> {
        env_checked(id)?;
        Ok(native(&["environment", "lifetime", id, "--for", "never", "--machine", "local", "--json"]))
    }

    impl Admitted {
        pub fn args(&self) -> &[String] {
            &self.args
        }

        pub fn env(&self) -> Option<(&str, &str)> {
            self.env.as_ref().map(|(k, v)| (*k, v.as_str()))
        }

        pub fn command(self, app: &AppHandle) -> tauri_plugin_shell::process::Command {
            let mut cmd = app.shell().command(&self.program).args(self.args());
            if let Some((key, value)) = self.env() {
                cmd = cmd.env(key, value);
            }
            match self.cwd {
                Some(dir) => cmd.current_dir(dir),
                None => cmd,
            }
        }
    }
}

#[derive(Serialize)]
pub struct CliOutput {
    code: Option<i32>,
    signal: Option<i32>,
    stdout: String,
    stderr: String,
}

#[tauri::command]
pub async fn cli_execute(app: AppHandle, window: Window, program: String, args: Vec<String>, cwd: Option<String>) -> Result<CliOutput, String> {
    let mut cmd: std::process::Command = admit(window.label(), &program, false, &args, cwd)?.command(&app).into();
    let out = tauri::async_runtime::spawn_blocking(move || cmd.output()).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    #[cfg(unix)]
    let signal = std::os::unix::process::ExitStatusExt::signal(&out.status);
    #[cfg(not(unix))]
    let signal = None;
    Ok(CliOutput {
        code: out.status.code(),
        signal,
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CliEvent {
    Stdout { data: String },
    Stderr { data: String },
    Error { message: String },
    Close { code: Option<i32>, signal: Option<i32> },
}

/// Entries keyed by id, each with the label of the window that created it.
pub type Owned<T> = HashMap<u64, (String, T)>;

/// Entry `id` when `window` created it; another window gets nothing.
pub fn owned_by<'a, T>(map: &'a mut Owned<T>, id: u64, window: &str) -> Option<&'a mut T> {
    map.get_mut(&id).filter(|(owner, _)| owner == window).map(|(_, v)| v)
}

/// Removes entry `id` when `window` created it.
pub fn take_owned<T>(map: &mut Owned<T>, id: u64, window: &str) -> Option<T> {
    owned_by(map, id, window)?;
    map.remove(&id).map(|(_, v)| v)
}

/// Running spawned calls.
#[derive(Default)]
pub struct CliState(Mutex<Owned<CommandChild>>);

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[tauri::command]
pub fn cli_spawn(app: AppHandle, window: Window, state: State<CliState>, program: String, args: Vec<String>, on_event: Channel<CliEvent>) -> Result<u64, String> {
    let (mut rx, child) = admit(window.label(), &program, true, &args, None)?.command(&app).spawn().map_err(|e| e.to_string())?;
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    state.0.lock().unwrap().insert(id, (window.label().to_string(), child));
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            let out = match event {
                CommandEvent::Stdout(b) => CliEvent::Stdout { data: String::from_utf8_lossy(&b).into_owned() },
                CommandEvent::Stderr(b) => CliEvent::Stderr { data: String::from_utf8_lossy(&b).into_owned() },
                CommandEvent::Error(message) => CliEvent::Error { message },
                CommandEvent::Terminated(p) => {
                    app.state::<CliState>().0.lock().unwrap().remove(&id);
                    CliEvent::Close { code: p.code, signal: p.signal }
                }
                _ => continue,
            };
            let _ = on_event.send(out);
        }
    });
    Ok(id)
}

#[tauri::command]
pub fn cli_write(window: Window, state: State<CliState>, id: u64, data: String) -> Result<(), String> {
    let mut map = state.0.lock().unwrap();
    let child = owned_by(&mut map, id, window.label()).ok_or("no such process")?;
    child.write(data.as_bytes()).map_err(|e| e.to_string())
}

/// Ends the stdin of spawned call `id`, for a call that reads its input to the end (`space add --body-file -`):
/// dropping the handle closes the pipe's write end. The call runs on and still sends its close; from here it
/// can no longer be written to or killed.
#[tauri::command]
pub fn cli_end_input(window: Window, state: State<CliState>, id: u64) -> Result<(), String> {
    drop(take_owned(&mut state.0.lock().unwrap(), id, window.label()));
    Ok(())
}

#[tauri::command]
pub fn cli_kill(window: Window, state: State<CliState>, id: u64) -> Result<(), String> {
    let child = take_owned(&mut state.0.lock().unwrap(), id, window.label());
    match child {
        Some(child) => child.kill().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        window: String,
        #[serde(default)]
        cmd: Option<String>,
        #[serde(default)]
        spawn: bool,
        args: Vec<String>,
        allowed: bool,
    }

    #[derive(Deserialize)]
    struct Cases {
        cases: Vec<Case>,
    }

    #[test]
    fn the_allowlist_parses_and_every_id_is_unique() {
        let list = Allowlist::parse(ALLOWLIST).unwrap();
        let mut ids: Vec<&str> = list.shapes.iter().map(|s| s.id.as_str()).collect();
        let n = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), n);
        for s in &list.shapes {
            assert!(s.windows.iter().all(|w| w == "main" || w == "tray"), "{} names a window outside main/tray", s.id);
            assert!(s.program == "agent-nexus" || s.program == "agent-config", "{}", s.id);
        }
    }

    #[test]
    fn the_conformance_cases_hold() {
        let list = Allowlist::parse(ALLOWLIST).unwrap();
        let cases: Cases = serde_json::from_str(include_str!("../cli-allowlist.cases.json")).unwrap();
        for c in cases.cases {
            let program = c.cmd.as_deref().unwrap_or(DEFAULT_PROGRAM);
            let got = list.find(&c.window, program, c.spawn, &c.args).is_some();
            assert_eq!(got, c.allowed, "{} {program} {:?} (spawn {})", c.window, c.args, c.spawn);
        }
    }

    #[test]
    fn the_cli_runs_only_through_the_gate() {
        let src = include_str!("cli.rs");
        let prod = &src[..src.find("#[cfg(test)]").unwrap()];
        assert_eq!(prod.matches(".shell()").count(), 1, "one place builds a process");
        let gate = prod.find("impl Admitted").expect("the admitted call builds the process");
        assert!(prod.find(".shell()").unwrap() > gate, "and that place is the admitted call");
        assert!(admit("tray", "agent-nexus", false, &s(&["uninstall", "--force"]), None).is_err());
        assert!(admit("main", "agent-nexus", false, &s(&["uninstall", "--force"]), None).is_ok());
    }

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[cfg(unix)]
    #[test]
    fn a_provider_link_names_an_executable_of_the_providers_own_name() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("nexus-provider-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("plain")).unwrap();
        let file = |name: &str, mode: u32| {
            let p = dir.join(name);
            std::fs::write(&p, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
            p.to_string_lossy().into_owned()
        };
        let claude = file("claude", 0o755);
        let agy = file("agy", 0o755);
        let sh = file("sh", 0o755);
        let not_exec = file("plain/codex", 0o644);
        std::fs::create_dir_all(dir.join("dir/codex")).unwrap();
        let link = dir.join("codex").to_string_lossy().into_owned();
        std::os::unix::fs::symlink(&claude, &link).unwrap();
        let folder = dir.join("dir/codex").to_string_lossy().into_owned();
        let link_call = |provider: &str, path: &str| admit("main", "agent-nexus", false, &s(&["providers", "link", "--provider", provider, "--path", path]), None);

        assert!(link_call("claude", &claude).is_ok());
        assert!(link_call("antigravity", &agy).is_ok());
        assert!(link_call("codex", &link).is_ok(), "an installer's link named after the program");
        assert!(link_call("codex", &claude).is_err(), "another provider's program");
        assert!(link_call("claude", &sh).is_err(), "a program of another name");
        assert!(link_call("codex", &not_exec).is_err(), "not executable");
        assert!(link_call("codex", &folder).is_err(), "a folder");
        assert!(link_call("claude", "claude").is_err(), "a relative path");
        assert!(link_call("claude", &dir.join("missing/claude").to_string_lossy()).is_err(), "no such file");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_the_native_crowd_start_carries_an_environment() {
        let id = "cr-20261208-0a1b2c";
        for args in [
            vec!["crowd", "answer", id, "--decline", "--from-window"],
            vec!["crowd", "show", id, "--json"],
            vec!["list", "--json"],
            vec!["uninstall", "--force"],
        ] {
            if let Ok(a) = admit("main", "agent-nexus", false, &s(&args), None) {
                assert_eq!(a.env(), None, "{args:?}: a window's call never carries an environment");
            }
        }
        let show = gate::native_crowd_show(id).unwrap();
        assert_eq!(show.args(), &s(&["crowd", "show", id, "--json"])[..]);
        assert_eq!(show.env(), None);
        let start = gate::native_crowd_start(id, "ab".repeat(32)).unwrap();
        assert_eq!(start.args(), &s(&["crowd", "answer", id, "--start", "--from-window"])[..]);
        assert_eq!(start.env(), Some(("AGENT_NEXUS_CROWD_CONFIRM", "ab".repeat(32).as_str())));
        for bad in ["cr-2026120-0a1b2c", "cr-20261208-0A1B2C", "cr-20261208-0a1b2c ", "--start", "cr-20261208-0a1b2c\n", "../x", ""] {
            assert!(gate::native_crowd_show(bad).is_err(), "{bad:?}");
            assert!(gate::native_crowd_start(bad, "ab".repeat(32)).is_err(), "{bad:?}");
        }
        assert!(gate::native_crowd_start(id, "short".into()).is_err(), "a token is 64 lower-case hex characters");

        let src = include_str!("cli.rs").replace("\r\n", "\n");
        let prod = &src[..src.find("#[cfg(test)]").unwrap()];
        assert_eq!(prod.matches("env = Some(").count(), 2, "two constructors set an environment");
        assert_eq!(prod.matches("env: Some(").count(), 0);
        let mut at = prod.match_indices("env = Some(").map(|(i, _)| i);
        let (crowd, share) = (at.next().unwrap(), at.next().unwrap());
        let start_fn = prod.find("pub fn native_crowd_start").expect("the native start constructor");
        assert!(crowd > start_fn && prod[start_fn..crowd].matches("fn ").count() == 1, "the native crowd start");
        let share_fn = prod.find("fn env_confirmed(").expect("the share confirmation");
        assert!(share > share_fn && prod[share_fn..share].matches("fn ").count() == 1, "and the share's confirmed act");
        assert_eq!(prod.matches("env_confirmed(native(").count(), 2, "used by the share and the longer share only");
    }

    #[test]
    fn env_share_native_calls_check_their_values_and_only_the_acts_carry_the_token() {
        let id = "shop.main";
        let until = "2026-12-12T10:30:00.000Z";
        let token = "cd".repeat(32);
        for a in [gate::native_env_share_preview(id, 15, Some("en0")).unwrap(), gate::native_env_share_for_preview(id, 30).unwrap(), gate::native_env_keep_forever(id).unwrap()] {
            assert_eq!(a.env(), None, "{:?}", a.args());
            assert!(a.args().iter().all(|x| x != "--from-window"));
        }
        assert_eq!(gate::native_env_keep_forever(id).unwrap().args(), &s(&["environment", "lifetime", id, "--for", "never", "--machine", "local", "--json"])[..]);
        // Every native environment call names this machine (road-to-environments-wherever-they-run 3.5).
        for a in [
            gate::native_env_share_preview(id, 15, None).unwrap(),
            gate::native_env_share_for_preview(id, 30).unwrap(),
            gate::native_env_share(id, until, "192.168.1.5", token.clone()).unwrap(),
            gate::native_env_share_for(id, until, token.clone()).unwrap(),
            gate::native_env_keep_forever(id).unwrap(),
        ] {
            let n = a.args().len();
            assert_eq!(&a.args()[n - 3..], &s(&["--machine", "local", "--json"])[..], "{:?}", a.args());
        }
        let share = gate::native_env_share(id, until, "192.168.1.5", token.clone()).unwrap();
        assert_eq!(share.env(), Some(("AGENT_ENVIRONMENT_SHARE_CONFIRM", token.as_str())));
        let longer = gate::native_env_share_for(id, until, token.clone()).unwrap();
        assert_eq!(longer.env(), Some(("AGENT_ENVIRONMENT_SHARE_CONFIRM", token.as_str())));
        for bad in ["Shop.main", "shop", "shop.main\n", "--from-window", "../x", ""] {
            assert!(gate::native_env_share_preview(bad, 15, None).is_err(), "{bad:?}");
            assert!(gate::native_env_share_for_preview(bad, 15).is_err(), "{bad:?}");
            assert!(gate::native_env_share(bad, until, "192.168.1.5", token.clone()).is_err(), "{bad:?}");
            assert!(gate::native_env_share_for(bad, until, token.clone()).is_err(), "{bad:?}");
            assert!(gate::native_env_keep_forever(bad).is_err(), "{bad:?}");
        }
        for m in [0, 31, 600] {
            assert!(gate::native_env_share_preview(id, m, None).is_err(), "{m}");
            assert!(gate::native_env_share_for_preview(id, m).is_err(), "{m}");
        }
        assert!(gate::native_env_share_preview(id, 15, Some("--from-window")).is_err());
        assert!(gate::native_env_share(id, "30m", "192.168.1.5", token.clone()).is_err(), "only an absolute deadline");
        assert!(gate::native_env_share(id, until, "-x", token.clone()).is_err());
        assert!(gate::native_env_share(id, until, "192.168.1.5", "short".into()).is_err());
        assert!(gate::native_env_share_for(id, until, "AB".repeat(32)).is_err(), "lower-case hex only");
        // The generic path refuses every one of these shapes, whatever the window.
        for w in ["main", "tray"] {
            for args in [share.args().to_vec(), longer.args().to_vec(), gate::native_env_share_preview(id, 15, None).unwrap().args().to_vec(), gate::native_env_share_for_preview(id, 15).unwrap().args().to_vec(), gate::native_env_keep_forever(id).unwrap().args().to_vec()] {
                assert!(admit(w, "agent-nexus", false, &args, None).is_err(), "{w} {args:?}");
            }
        }
    }

    #[test]
    fn only_the_window_that_created_an_entry_reaches_it() {
        let mut map: Owned<i32> = HashMap::new();
        map.insert(1, ("main".into(), 7));
        assert_eq!(owned_by(&mut map, 1, "tray"), None);
        assert_eq!(owned_by(&mut map, 2, "main"), None);
        assert_eq!(take_owned(&mut map, 1, "pet"), None);
        assert!(map.contains_key(&1));
        assert_eq!(owned_by(&mut map, 1, "main"), Some(&mut 7));
        assert_eq!(take_owned(&mut map, 1, "main"), Some(7));
        assert!(map.is_empty());
    }

    #[test]
    fn a_working_directory_is_taken_only_where_the_shape_names_one() {
        let tmp = std::env::temp_dir().to_string_lossy().into_owned();
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert!(admit("main", "agent-nexus", false, &s(&["dir", "--provider", "claude", "--json"]), Some(tmp.clone())).is_ok());
        assert!(admit("main", "agent-nexus", false, &s(&["dir", "--provider", "claude", "--json"]), Some("relative".into())).is_err());
        assert!(admit("main", "agent-nexus", false, &s(&["list", "--json"]), Some(tmp)).is_err());
        assert!(admit("main", "agent-nexus", false, &s(&["list", "--json"]), None).is_ok());
    }
}
