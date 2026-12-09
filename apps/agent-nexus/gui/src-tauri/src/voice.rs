//! The ear (`nexus-voice`, docs/contracts/voice.md) as the app runs it. The
//! webview gets the ear's event lines and nothing else: no audio, no stderr,
//! and no say over which program runs or with which arguments. Rust finds the
//! binary, picks its directory and re-encodes every command from a closed set.
//!
//! The main window gets the lines over the channel it passes to `voice_start`,
//! which only Rust can write to. The tray and the pet get only the state lines
//! as events, which any window may also emit and any untargeted listener also
//! hears, so they carry no words and are only ever displayed.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};

/// The longest line passed on; a longer one is dropped whole. The ear keeps its
/// lines within 8 KiB; this leaves room for a final of 4096 multi-byte characters.
pub const MAX_LINE: usize = 16 * 1024;
const MAX_TEXT: usize = 4096;
const MAX_NAMES: usize = 256;
const MAX_NAME: usize = 128;
const STOP_GRACE: Duration = Duration::from_millis(1000);
/// Commands waiting for the ear to read them; a full queue refuses the next one.
const QUEUE: usize = 32;

#[cfg(windows)]
pub const EAR_FILE: &str = "nexus-voice.exe";
#[cfg(not(windows))]
pub const EAR_FILE: &str = "nexus-voice";

pub const LINE_EVENT: &str = "voice://line";
const LISTENERS: [&str; 2] = ["tray", "pet"];

pub const MUTE_LINE: &str = r#"{"cmd":"mute","on":true}"#;
const QUIT_LINE: &[u8] = b"{\"cmd\":\"quit\"}\n";

pub type EarLine = serde_json::Value;

#[derive(Deserialize, Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    De,
    En,
}

/// The commands a window may send. `quit` is not one: only `voice_stop` and
/// the app's exit end the ear.
#[derive(Deserialize, Serialize, Debug, PartialEq)]
#[serde(tag = "cmd", rename_all = "lowercase", deny_unknown_fields)]
pub enum EarCommand {
    Arm,
    Listen { lang: Lang },
    Stop,
    Cancel,
    Mute { on: bool },
    Say { id: String, text: String },
    Hush,
    Vocab { names: Vec<String> },
}

impl EarCommand {
    fn check(&self) -> Result<(), String> {
        match self {
            EarCommand::Say { id, text } => {
                if id.is_empty() || id.chars().count() > MAX_TEXT {
                    return Err("say id must be 1 to 4096 characters".into());
                }
                if text.chars().count() > MAX_TEXT {
                    return Err("say text longer than 4096 characters".into());
                }
            }
            EarCommand::Vocab { names } => {
                if names.len() > MAX_NAMES {
                    return Err("more than 256 names".into());
                }
                if names.iter().any(|n| n.chars().count() > MAX_NAME) {
                    return Err("a name longer than 128 characters".into());
                }
            }
            _ => {}
        }
        Ok(())
    }
}

/// The line to write for a command a window sent, or why it was refused.
/// The command must round-trip exactly, so an extra field never reaches the ear.
pub fn parse_command(v: &serde_json::Value) -> Result<String, String> {
    let cmd: EarCommand = serde_json::from_value(v.clone()).map_err(|e| e.to_string())?;
    cmd.check()?;
    if serde_json::to_value(&cmd).map_err(|e| e.to_string())? != *v {
        return Err("unknown field".into());
    }
    // serde_json escapes control characters, so the result is always one line.
    serde_json::to_string(&cmd).map_err(|e| e.to_string())
}

const STATES: &[&str] = &["off", "muted", "armed", "listening", "pause", "writing", "speaking"];
const REASONS: &[&str] = &["silence", "stop", "hard_stop"];
const ERROR_CODES: &[&str] = &["owner_busy", "no_device", "no_model", "bad_command", "io"];
const OWNER_KINDS: &[&str] = &["app", "cli"];

/// One field's type, as `gui/src/voice/protocol.ts` checks it.
#[derive(Clone, Copy)]
enum F {
    Str,
    Id,
    Num,
    Level,
    OneOf(&'static [&'static str]),
    Owner,
}

type Fields = &'static [(&'static str, F)];

fn spec(t: &str) -> Option<(Fields, Fields)> {
    Some(match t {
        "voice.state" => (&[("state", F::OneOf(STATES))], &[]),
        "voice.level" => (&[("level", F::Level)], &[]),
        "voice.partial" => (&[("utt", F::Id), ("text", F::Str)], &[]),
        "voice.final" => (&[("utt", F::Id), ("text", F::Str), ("lang", F::Id), ("engine", F::Id), ("start", F::Num), ("reason", F::OneOf(REASONS))], &[]),
        "voice.wake" => (&[("phrase", F::Str)], &[]),
        "voice.said" => (&[("id", F::Id)], &[]),
        "voice.error" => (&[("code", F::OneOf(ERROR_CODES)), ("message", F::Str)], &[("owner", F::Owner)]),
        _ => return None,
    })
}

// Lengths in UTF-16 units, as the webview's check counts them.
fn short(s: &str) -> bool {
    s.encode_utf16().count() <= MAX_TEXT
}

fn field_ok(v: &serde_json::Value, f: F) -> bool {
    match f {
        F::Str => v.as_str().is_some_and(short),
        F::Id => v.as_str().is_some_and(|s| !s.is_empty() && short(s)),
        F::Num => v.is_number(),
        F::Level => v.as_f64().is_some_and(|x| (0.0..=1.0).contains(&x)),
        F::OneOf(list) => v.as_str().is_some_and(|s| list.contains(&s)),
        F::Owner => v.as_object().is_some_and(|o| fields_ok(o, &[("pid", F::Num), ("kind", F::OneOf(OWNER_KINDS)), ("since", F::Num), ("beat", F::Num)], &[], &[])),
    }
}

fn fields_ok(o: &serde_json::Map<String, serde_json::Value>, req: Fields, opt: Fields, base: &[&str]) -> bool {
    let known = |k: &str| base.contains(&k) || req.iter().chain(opt).any(|(n, _)| *n == k);
    o.keys().all(|k| known(k))
        && req.iter().all(|(n, f)| o.get(*n).is_some_and(|v| field_ok(v, *f)))
        && opt.iter().all(|(n, f)| o.get(*n).is_none_or(|v| field_ok(v, *f)))
}

/// A line from the ear that may go to the windows, or `None` to drop it: every
/// event must have exactly the contract's fields with the contract's types.
pub fn filter_line(line: &[u8]) -> Option<serde_json::Value> {
    if line.len() > MAX_LINE {
        return None;
    }
    let v: serde_json::Value = serde_json::from_slice(line).ok()?;
    let o = v.as_object()?;
    if o.get("v")?.as_f64()? != 1.0 {
        return None;
    }
    let (req, opt) = spec(o.get("t")?.as_str()?)?;
    fields_ok(o, req, opt, &["v", "t"]).then_some(v)
}

/// A regular executable file at `p` itself: a symlink is refused, so the ear
/// that runs is the file shipped beside the app, not whatever a link names.
fn is_executable(p: &Path) -> bool {
    let Ok(m) = std::fs::symlink_metadata(p) else { return false };
    if !m.file_type().is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        m.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    true
}

/// The ear binary: beside the app's own executable and nowhere else. A
/// user-writable directory such as `<ROOT>/bin` would let any process of the
/// same user swap the program whose words reach the draft. Never from PATH.
pub fn resolve_ear(exe_dir: Option<&Path>) -> Option<PathBuf> {
    exe_dir.map(|d| d.join(EAR_FILE)).filter(|p| is_executable(p))
}

/// `$AGENT_SWITCH_HOME`, else `<home>/.agent-switch`, made absolute against
/// `cwd` so the ear's `--dir` means the same directory whatever its own cwd.
pub fn root_from(env: Option<&str>, home: &str, cwd: &Path) -> PathBuf {
    let r = match env {
        Some(h) if !h.is_empty() => PathBuf::from(h),
        _ => Path::new(home).join(".agent-switch"),
    };
    if r.is_absolute() {
        r
    } else {
        cwd.join(r)
    }
}

pub fn voice_root() -> Option<PathBuf> {
    let env = std::env::var("AGENT_SWITCH_HOME").ok();
    let home = if cfg!(windows) { std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) } else { std::env::var("HOME") }.unwrap_or_default();
    let cwd = std::env::current_dir().ok()?;
    Some(root_from(env.as_deref(), &home, &cwd))
}

pub fn voice_dir(root: &Path) -> PathBuf {
    root.join("voice")
}

/// Keeps the ear's last `voice.state` for a window that opens later.
pub fn remember_state(last: &Mutex<Option<String>>, v: &serde_json::Value) {
    if v.get("t").and_then(|t| t.as_str()) == Some("voice.state") {
        if let Some(s) = v.get("state").and_then(|s| s.as_str()) {
            *last.lock().unwrap() = Some(s.to_string());
        }
    }
}

/// Reads one line into `buf` without holding more than `max` bytes of it.
/// `None` at the end of input; `Some(false)` when the line was longer than
/// `max` (it is consumed and `buf` left empty).
pub fn read_bounded_line(r: &mut impl BufRead, max: usize, buf: &mut Vec<u8>) -> std::io::Result<Option<bool>> {
    buf.clear();
    let mut over = false;
    let mut any = false;
    loop {
        let avail = r.fill_buf()?;
        if avail.is_empty() {
            break;
        }
        any = true;
        let nl = avail.iter().position(|&b| b == b'\n');
        let chunk = &avail[..nl.unwrap_or(avail.len())];
        if !over {
            if buf.len() + chunk.len() > max {
                over = true;
                buf.clear();
            } else {
                buf.extend_from_slice(chunk);
            }
        }
        let used = nl.map(|i| i + 1).unwrap_or(avail.len());
        r.consume(used);
        if nl.is_some() {
            break;
        }
    }
    if !any {
        return Ok(None);
    }
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    Ok(Some(!over))
}

/// A running ear. Its stdin belongs to a writer thread, so an ear that stops
/// reading blocks that thread only, never a command or the app's shutdown.
struct Ear {
    pid: u32,
    child: Child,
    tx: Option<SyncSender<Vec<u8>>>,
}

impl Ear {
    fn new(mut child: Child) -> Option<Ear> {
        let mut stdin = child.stdin.take()?;
        let (tx, rx) = sync_channel::<Vec<u8>>(QUEUE);
        let writer = std::thread::Builder::new().name("voice-writer".into()).spawn(move || {
            for line in rx {
                if stdin.write_all(&line).and_then(|_| stdin.flush()).is_err() {
                    break;
                }
            }
        });
        if writer.is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        Some(Ear { pid: child.id(), child, tx: Some(tx) })
    }

    fn send(&mut self, line: &str) -> Result<(), String> {
        let tx = self.tx.as_ref().ok_or("voice_io")?;
        let mut bytes = Vec::with_capacity(line.len() + 1);
        bytes.extend_from_slice(line.as_bytes());
        bytes.push(b'\n');
        match tx.try_send(bytes) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(_)) => Err("voice_busy".into()),
            Err(TrySendError::Disconnected(_)) => Err("voice_io".into()),
        }
    }

    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// `quit` if the queue takes it, then stdin closed once the writer drains,
    /// then a kill at a deadline that no pending write can move.
    fn stop(mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.try_send(QUIT_LINE.to_vec());
        }
        let until = Instant::now() + STOP_GRACE;
        while Instant::now() < until {
            if !matches!(self.child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// One ear per app.
#[derive(Default)]
pub struct VoiceState {
    ear: Mutex<Option<Ear>>,
    /// The main window's channel from its latest `voice_start`.
    sink: Mutex<Option<Channel<EarLine>>>,
    last: Mutex<Option<String>>,
    dropped: AtomicU64,
}

#[derive(Serialize, Clone, Debug)]
pub struct VoiceStarted {
    pid: u32,
    already: bool,
    dropped: u64,
}

/// What the tray and the pet receive of a line: the state alone. The event
/// reaches every webview listening without a target, so words never ride it.
pub fn for_listeners(v: &serde_json::Value) -> Option<serde_json::Value> {
    (v.get("t").and_then(|t| t.as_str()) == Some("voice.state")).then(|| v.clone())
}

fn deliver(app: &AppHandle, state: &VoiceState, v: &serde_json::Value) {
    remember_state(&state.last, v);
    if let Some(ch) = state.sink.lock().unwrap().as_ref() {
        let _ = ch.send(v.clone());
    }
    if let Some(shown) = for_listeners(v) {
        for label in LISTENERS {
            let _ = app.emit_to(label, LINE_EVENT, &shown);
        }
    }
}

fn pump(app: AppHandle, out: ChildStdout, pid: u32) {
    let mut r = BufReader::new(out);
    let mut buf = Vec::new();
    let state = app.state::<VoiceState>();
    loop {
        match read_bounded_line(&mut r, MAX_LINE, &mut buf) {
            Ok(Some(true)) => match filter_line(&buf) {
                Some(v) => deliver(&app, &state, &v),
                None => {
                    state.dropped.fetch_add(1, Ordering::Relaxed);
                }
            },
            Ok(Some(false)) => {
                state.dropped.fetch_add(1, Ordering::Relaxed);
            }
            Ok(None) | Err(_) => break,
        }
    }
    // stdout closed: the ear ended (or was stopped). Reap it if it is still ours;
    // a newer ear already in the slot keeps its own state.
    let (ended, newer) = {
        let mut slot = state.ear.lock().unwrap();
        match slot.as_ref().map(|e| e.pid) {
            Some(p) if p == pid => (slot.take(), false),
            Some(_) => (None, true),
            None => (None, false),
        }
    };
    if let Some(ear) = ended {
        ear.stop();
    }
    if !newer {
        deliver(&app, &state, &serde_json::json!({ "v": 1, "t": "voice.state", "state": "off" }));
    }
}

/// Starts the ear, or returns the running one. Takes nothing from the window
/// that could name a program, a path or an argument; `on_line` is where the
/// main window hears the ear from now on.
#[tauri::command]
pub fn voice_start(app: AppHandle, state: State<'_, VoiceState>, on_line: Channel<EarLine>) -> Result<VoiceStarted, String> {
    let mut slot = state.ear.lock().unwrap();
    let dropped = state.dropped.load(Ordering::Relaxed);
    if let Some(ear) = slot.as_mut() {
        if ear.alive() {
            let pid = ear.pid;
            let last = state.last.lock().unwrap().clone();
            if let Some(s) = last {
                let _ = on_line.send(serde_json::json!({ "v": 1, "t": "voice.state", "state": s }));
            }
            *state.sink.lock().unwrap() = Some(on_line);
            return Ok(VoiceStarted { pid, already: true, dropped });
        }
        if let Some(dead) = slot.take() {
            dead.stop();
        }
    }
    *state.sink.lock().unwrap() = Some(on_line);
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));
    let bin = resolve_ear(exe_dir.as_deref()).ok_or("voice_unavailable")?;
    let root = voice_root().ok_or("voice_io")?;
    let dir = voice_dir(&root);
    std::fs::create_dir_all(&dir).map_err(|_| "voice_io")?;
    let mut cmd = Command::new(&bin);
    cmd.arg("--dir").arg(&dir).args(["--owner-kind", "app"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|_| "voice_unavailable")?;
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("voice_io".into());
    };
    let ear = Ear::new(child).ok_or("voice_io")?;
    let pid = ear.pid;
    *slot = Some(ear);
    drop(slot);
    let pump_app = app.clone();
    std::thread::Builder::new().name("voice-pump".into()).spawn(move || pump(pump_app, stdout, pid)).map_err(|_| "voice_io")?;
    Ok(VoiceStarted { pid, already: false, dropped })
}

/// One command from the closed set; anything else is refused and nothing is
/// written. Never waits on the ear: a full queue answers `voice_busy`.
#[tauri::command]
pub fn voice_command(state: State<'_, VoiceState>, cmd: serde_json::Value) -> Result<(), String> {
    let line = parse_command(&cmd).map_err(|_| "voice_bad_command")?;
    let mut slot = state.ear.lock().unwrap();
    let ear = slot.as_mut().ok_or("voice_not_running")?;
    ear.send(&line)
}

/// Mutes, and nothing else: unmuting goes through `voice_command`, which only
/// the main window may call. With no ear running the mic is already closed.
#[tauri::command]
pub fn voice_mute(state: State<'_, VoiceState>) -> Result<(), String> {
    let mut slot = state.ear.lock().unwrap();
    match slot.as_mut() {
        Some(ear) => ear.send(MUTE_LINE),
        None => Ok(()),
    }
}

/// The ear's last state as its own lines said it, or null before the first.
#[tauri::command]
pub fn voice_state(state: State<'_, VoiceState>) -> Option<String> {
    state.last.lock().unwrap().clone()
}

/// The system sound played before the mic opens by itself (OQ-V6). The webview has no audio API (csp.test.ts).
pub const TONE_SOUND: &str = "/System/Library/Sounds/Tink.aiff";

/// The player for the tone; macOS ships it.
const TONE_PLAYER: &str = "/usr/bin/afplay";

/// Plays `sound` with `player` to its end. Ok only when it played: a missing sound, a player that does not
/// start or one that exits with a failure is an error, so the window never opens the mic without the tone.
fn play_tone(player: &Path, sound: &Path) -> Result<(), String> {
    if !sound.is_file() {
        return Err("no_tone".into());
    }
    let status = Command::new(player).arg(sound).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().map_err(|_| "no_tone".to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("no_tone".into())
    }
}

/// Plays the fixed tone and returns once it ended; nothing comes from the window. Err when no tone was played,
/// including on every platform but macOS, which has none yet: the window then does not open the mic by itself.
#[tauri::command]
pub async fn voice_tone() -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        return Err("no_tone".into());
    }
    tauri::async_runtime::spawn_blocking(|| play_tone(Path::new(TONE_PLAYER), Path::new(TONE_SOUND))).await.map_err(|_| "no_tone".to_string())?
}

#[tauri::command]
pub async fn voice_stop(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || shutdown(&app.state::<VoiceState>())).await.map_err(|_| "voice_io".to_string())
}

/// Ends the ear if one runs; the app calls this on exit.
pub fn shutdown(state: &VoiceState) {
    let ear = state.ear.lock().unwrap().take();
    if let Some(ear) = ear {
        ear.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ok(v: serde_json::Value) -> String {
        parse_command(&v).unwrap_or_else(|e| panic!("{v} refused: {e}"))
    }
    fn bad(v: serde_json::Value) {
        assert!(parse_command(&v).is_err(), "{v} accepted");
    }

    #[test]
    fn each_contract_command_is_accepted_and_re_encoded() {
        assert_eq!(ok(json!({"cmd":"arm"})), r#"{"cmd":"arm"}"#);
        assert_eq!(ok(json!({"cmd":"listen","lang":"de"})), r#"{"cmd":"listen","lang":"de"}"#);
        assert_eq!(ok(json!({"cmd":"listen","lang":"en"})), r#"{"cmd":"listen","lang":"en"}"#);
        assert_eq!(ok(json!({"cmd":"stop"})), r#"{"cmd":"stop"}"#);
        assert_eq!(ok(json!({"cmd":"cancel"})), r#"{"cmd":"cancel"}"#);
        assert_eq!(ok(json!({"cmd":"mute","on":true})), r#"{"cmd":"mute","on":true}"#);
        assert_eq!(ok(json!({"cmd":"mute","on":false})), r#"{"cmd":"mute","on":false}"#);
        assert_eq!(ok(json!({"cmd":"say","id":"s1","text":"Hallo"})), r#"{"cmd":"say","id":"s1","text":"Hallo"}"#);
        assert_eq!(ok(json!({"cmd":"hush"})), r#"{"cmd":"hush"}"#);
        assert_eq!(ok(json!({"cmd":"vocab","names":["Nexus","Kai"]})), r#"{"cmd":"vocab","names":["Nexus","Kai"]}"#);
        assert_eq!(ok(json!({"cmd":"vocab","names":[]})), r#"{"cmd":"vocab","names":[]}"#);
    }

    #[test]
    fn a_re_encoded_command_is_one_line_whatever_the_text_holds() {
        let line = ok(json!({"cmd":"say","id":"s1","text":"one\ntwo\r\n{\"cmd\":\"quit\"}"}));
        assert!(!line.contains('\n') && !line.contains('\r'), "{line}");
    }

    #[test]
    fn unknown_commands_and_fields_are_refused() {
        bad(json!({"cmd":"quit"}));
        bad(json!({"cmd":"record"}));
        bad(json!({"cmd":"ARM"}));
        bad(json!({}));
        bad(json!("arm"));
        bad(json!(["arm"]));
        bad(json!(null));
        bad(json!({"cmd":"arm","path":"/tmp/x"}));
        bad(json!({"cmd":"mute","on":true,"dir":"/"}));
        bad(json!({"cmd":"listen","lang":"fr"}));
        bad(json!({"cmd":"listen"}));
        bad(json!({"cmd":"mute","on":"yes"}));
        bad(json!({"cmd":"mute"}));
        bad(json!({"cmd":"say","id":"s1"}));
        bad(json!({"cmd":"vocab","names":"Kai"}));
        bad(json!({"cmd":"arm","t":"voice.state"}));
        bad(json!({"cmd":"arm","v":1}));
    }

    #[test]
    fn oversized_say_and_vocab_are_refused() {
        ok(json!({"cmd":"say","id":"s1","text":"ä".repeat(4096)}));
        bad(json!({"cmd":"say","id":"s1","text":"a".repeat(4097)}));
        bad(json!({"cmd":"say","id":"","text":"x"}));
        bad(json!({"cmd":"say","id":"i".repeat(4097),"text":"x"}));
        ok(json!({"cmd":"vocab","names":vec!["n".repeat(128); 256]}));
        bad(json!({"cmd":"vocab","names":vec!["n"; 257]}));
        bad(json!({"cmd":"vocab","names":["n".repeat(129)]}));
        bad(json!({"cmd":"vocab","names":[1]}));
    }

    #[test]
    fn the_line_filter_passes_contract_events() {
        for l in [
            r#"{"v":1,"t":"voice.state","state":"listening"}"#,
            r#"{"v":1,"t":"voice.level","level":0.3}"#,
            r#"{"v":1,"t":"voice.partial","utt":"u1","text":"hi"}"#,
            r#"{"v":1,"t":"voice.final","utt":"u1","text":"hi","lang":"de","engine":"file","start":1,"reason":"silence"}"#,
            r#"{"v":1,"t":"voice.wake","phrase":"hey"}"#,
            r#"{"v":1,"t":"voice.said","id":"s1"}"#,
            r#"{"v":1,"t":"voice.error","code":"owner_busy","message":"m"}"#,
        ] {
            assert!(filter_line(l.as_bytes()).is_some(), "{l}");
        }
    }

    #[test]
    fn the_line_filter_drops_unknown_t_oversized_and_non_json() {
        for l in [
            r#"{"v":1,"t":"voice.audio","samples":[1,2]}"#,
            r#"{"v":1,"t":"voice.State","state":"off"}"#,
            r#"{"v":1,"state":"off"}"#,
            r#"{"v":2,"t":"voice.state","state":"off"}"#,
            r#"{"t":"voice.state","state":"off"}"#,
            r#"["voice.state"]"#,
            r#""voice.state""#,
            "not json",
            "",
        ] {
            assert!(filter_line(l.as_bytes()).is_none(), "{l}");
        }
        assert!(filter_line(&[0xff, 0xfe, b'{']).is_none());
        let pad = "x".repeat(MAX_LINE);
        let big = format!(r#"{{"v":1,"t":"voice.partial","utt":"u","text":"{pad}"}}"#);
        assert!(big.len() > MAX_LINE);
        assert!(filter_line(big.as_bytes()).is_none());
    }

    #[test]
    fn a_long_line_is_read_up_to_the_limit_and_the_rest_skipped() {
        let long = "y".repeat(MAX_LINE * 3);
        let input = format!("{long}\n{{\"v\":1,\"t\":\"voice.said\",\"id\":\"a\"}}\n");
        let mut r = std::io::BufReader::new(input.as_bytes());
        let mut buf = Vec::new();
        assert_eq!(read_bounded_line(&mut r, MAX_LINE, &mut buf).unwrap(), Some(false));
        assert!(buf.len() <= MAX_LINE);
        assert_eq!(read_bounded_line(&mut r, MAX_LINE, &mut buf).unwrap(), Some(true));
        assert!(filter_line(&buf).is_some());
        assert_eq!(read_bounded_line(&mut r, MAX_LINE, &mut buf).unwrap(), None);
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nx-voice-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn put_exe(p: &Path) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, b"#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[test]
    fn the_ear_is_found_next_to_the_app() {
        let exe = tmp("exe");
        assert_eq!(resolve_ear(Some(&exe)), None);
        put_exe(&exe.join(EAR_FILE));
        assert_eq!(resolve_ear(Some(&exe)), Some(exe.join(EAR_FILE)));
        assert_eq!(resolve_ear(None), None);
        let _ = std::fs::remove_dir_all(exe);
    }

    #[test]
    fn an_ear_in_the_nexus_bin_dir_is_never_launched() {
        let exe = tmp("only-root-exe");
        let root = tmp("only-root");
        put_exe(&root.join("bin").join(EAR_FILE));
        assert_eq!(resolve_ear(Some(&exe)), None);
        let src_crlf_safe = include_str!("voice.rs").replace("\r\n", "\n"); let src = src_crlf_safe.as_str();
        let at = src.find("pub fn resolve_ear(").unwrap();
        let body = &src[at..at + src[at..].find("\n}\n").unwrap()];
        assert!(!body.contains("\"bin\""), "{body}");
        let _ = std::fs::remove_dir_all(exe);
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_beside_the_app_is_not_the_ear() {
        let exe = tmp("link-exe");
        let elsewhere = tmp("link-target");
        let real = elsewhere.join("real-ear");
        put_exe(&real);
        std::os::unix::fs::symlink(&real, exe.join(EAR_FILE)).unwrap();
        assert_eq!(resolve_ear(Some(&exe)), None);
        let _ = std::fs::remove_dir_all(exe);
        let _ = std::fs::remove_dir_all(elsewhere);
    }

    #[test]
    fn tray_and_pet_get_only_the_state_never_words() {
        let state = json!({"v":1,"t":"voice.state","state":"listening"});
        assert_eq!(for_listeners(&state), Some(state.clone()));
        for v in [
            json!({"v":1,"t":"voice.partial","utt":"u1","text":"secret words"}),
            json!({"v":1,"t":"voice.final","utt":"u1","text":"secret words","lang":"de","engine":"file","start":1,"reason":"stop"}),
            json!({"v":1,"t":"voice.said","id":"s1"}),
            json!({"v":1,"t":"voice.error","code":"io","message":"m"}),
            json!({"v":1,"t":"voice.level","level":0.3}),
            json!({"v":1,"t":"voice.wake","phrase":"hey"}),
        ] {
            assert_eq!(for_listeners(&v), None, "{v}");
        }
    }

    #[test]
    fn a_directory_named_like_the_ear_is_not_the_ear() {
        let exe = tmp("dir");
        std::fs::create_dir_all(exe.join(EAR_FILE)).unwrap();
        assert_eq!(resolve_ear(Some(&exe)), None);
        let _ = std::fs::remove_dir_all(exe);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_is_not_executable_is_not_the_ear() {
        let exe = tmp("noexec");
        std::fs::write(exe.join(EAR_FILE), b"x").unwrap();
        assert_eq!(resolve_ear(Some(&exe)), None);
        let _ = std::fs::remove_dir_all(exe);
    }

    #[test]
    fn the_voice_dir_is_root_slash_voice() {
        assert_eq!(voice_dir(Path::new("/r")), Path::new("/r").join("voice"));
    }

    // The webview reaches the ear's location through no argument: the
    // commands that start or address the ear take none that could name a
    // path, a program or an argument list.
    #[test]
    fn binary_resolution_never_takes_a_webview_value() {
        let src_crlf_safe = include_str!("voice.rs").replace("\r\n", "\n"); let src = src_crlf_safe.as_str();
        let sig = |name: &str| -> String {
            let at = src.find(&format!("pub async fn {name}(")).or_else(|| src.find(&format!("pub fn {name}("))).unwrap_or_else(|| panic!("{name} missing"));
            let rest = &src[at..];
            rest[..rest.find(')').unwrap()].to_string()
        };
        let start = sig("voice_start");
        assert!(!start.contains("String") && !start.contains("PathBuf") && !start.contains("Value") && !start.contains("&str"), "{start}");
        let stop = sig("voice_stop");
        assert!(!stop.contains("String") && !stop.contains("Value"), "{stop}");
        let mute = sig("voice_mute");
        assert!(!mute.contains("String") && !mute.contains("Value") && !mute.contains("bool"), "{mute}");
        assert!(!src.contains("Command::new(\"nexus-voice\")"), "the ear is never looked up on PATH");
    }

    #[test]
    fn the_line_filter_refuses_known_events_with_extra_or_wrong_fields() {
        for l in [
            r#"{"v":1,"t":"voice.state","state":"listening","samples":[1,2]}"#,
            r#"{"v":1,"t":"voice.state","state":"shouting"}"#,
            r#"{"v":1,"t":"voice.state"}"#,
            r#"{"v":1,"t":"voice.level","level":1.5}"#,
            r#"{"v":1,"t":"voice.level","level":"0.3"}"#,
            r#"{"v":1,"t":"voice.partial","utt":"","text":"hi"}"#,
            r#"{"v":1,"t":"voice.partial","utt":"u1","text":"hi","audio":"AAAA"}"#,
            r#"{"v":1,"t":"voice.final","utt":"u1","text":"hi","lang":"de","engine":"file","start":1,"reason":"later"}"#,
            r#"{"v":1,"t":"voice.final","utt":"u1","text":"hi","lang":"de","engine":"file","reason":"stop"}"#,
            r#"{"v":1,"t":"voice.said","id":""}"#,
            r#"{"v":1,"t":"voice.error","code":"owner_busy","message":"m","owner":{"pid":1,"kind":"bot","since":1,"beat":1}}"#,
            r#"{"v":1,"t":"voice.error","code":"owner_busy","message":"m","owner":{"pid":1,"kind":"app","since":1,"beat":1,"x":1}}"#,
            r#"{"v":1,"t":"voice.error","code":"melted","message":"m"}"#,
            r#"{"v":1,"t":"voice.said","id":"s1","cmd":"quit"}"#,
        ] {
            assert!(filter_line(l.as_bytes()).is_none(), "{l}");
        }
        let long = format!(r#"{{"v":1,"t":"voice.partial","utt":"u1","text":"{}"}}"#, "a".repeat(4097));
        assert!(filter_line(long.as_bytes()).is_none());
        assert!(filter_line(br#"{"v":1,"t":"voice.error","code":"owner_busy","message":"m","owner":{"pid":1,"kind":"cli","since":1,"beat":2}}"#).is_some());
    }

    #[test]
    fn the_largest_valid_line_passes_and_the_limit_stays_bounded() {
        assert!(MAX_LINE >= 16 * 1024 && MAX_LINE <= 64 * 1024, "{MAX_LINE}");
        let text = "\u{e4}".repeat(4096);
        let l = format!(r#"{{"v":1,"t":"voice.final","utt":"u1","text":"{text}","lang":"de","engine":"file","start":1,"reason":"stop"}}"#);
        assert!(l.len() > 8 * 1024 && l.len() <= MAX_LINE, "{}", l.len());
        assert!(filter_line(l.as_bytes()).is_some());
    }

    #[test]
    fn a_relative_root_is_made_absolute_against_the_working_directory() {
        let cwd = std::env::temp_dir();
        let r = root_from(Some("rel/home"), "/h", &cwd);
        assert!(r.is_absolute(), "{}", r.display());
        assert_eq!(r, cwd.join("rel/home"));
        assert!(voice_dir(&r).is_absolute());
        let h = root_from(None, "relhome", &cwd);
        assert!(h.is_absolute(), "{}", h.display());
        let abs = cwd.join("abs");
        assert_eq!(root_from(Some(abs.to_str().unwrap()), "/h", Path::new("/elsewhere")), abs);
    }

    #[test]
    fn the_ear_is_started_without_a_working_directory_of_its_own() {
        let src_crlf_safe = include_str!("voice.rs").replace("\r\n", "\n"); let src = src_crlf_safe.as_str();
        let body = &src[src.find("pub fn voice_start(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(!body.contains(".current_dir("), "--dir must not depend on a cwd the app sets");
    }

    #[test]
    fn the_last_state_line_is_remembered_and_nothing_else() {
        let last = Mutex::new(None);
        remember_state(&last, &json!({"v":1,"t":"voice.level","level":0.2}));
        assert_eq!(*last.lock().unwrap(), None);
        remember_state(&last, &json!({"v":1,"t":"voice.state","state":"armed"}));
        assert_eq!(last.lock().unwrap().as_deref(), Some("armed"));
        remember_state(&last, &json!({"v":1,"t":"voice.state","state":"off"}));
        assert_eq!(last.lock().unwrap().as_deref(), Some("off"));
    }

    #[test]
    fn voice_state_is_read_only() {
        let src_crlf_safe = include_str!("voice.rs").replace("\r\n", "\n"); let src = src_crlf_safe.as_str();
        let at = src.find("pub fn voice_state(").expect("voice_state command");
        let sig = &src[at..at + src[at..].find('{').unwrap()];
        assert!(!sig.contains("AppHandle") && !sig.contains("Value") && !sig.contains("String,"), "{sig}");
        assert!(sig.contains("Option<String>"), "{sig}");
    }

    // The tray may mute; nothing it can call takes a value that unmutes.
    #[test]
    fn voice_mute_only_mutes() {
        let src_crlf_safe = include_str!("voice.rs").replace("\r\n", "\n"); let src = src_crlf_safe.as_str();
        let at = src.find("pub fn voice_mute(").unwrap();
        let sig = &src[at..at + src[at..].find(')').unwrap()];
        assert!(!sig.contains("bool") && !sig.contains("on:"), "{sig}");
        assert_eq!(MUTE_LINE, r#"{"cmd":"mute","on":true}"#);
    }

    // The main window gets ear lines only over the channel it handed to voice_start;
    // events go to the display-only windows, which a forged event can at most mislead.
    #[test]
    fn ear_lines_reach_main_only_through_its_channel() {
        assert!(!LISTENERS.contains(&"main"));
        let src_crlf_safe = include_str!("voice.rs").replace("\r\n", "\n"); let src = src_crlf_safe.as_str();
        let at = src.find("pub fn voice_start(").unwrap();
        let sig = &src[at..at + src[at..].find(')').unwrap()];
        assert!(sig.contains("Channel<"), "{sig}");
    }

    #[cfg(unix)]
    #[test]
    fn an_ear_that_never_reads_stdin_blocks_neither_commands_nor_stop() {
        let child = Command::new("sleep").arg("30").stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let mut ear = Ear::new(child).unwrap();
        let line = format!(r#"{{"cmd":"say","id":"s","text":"{}"}}"#, "x".repeat(4000));
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let t0 = Instant::now();
            let mut refused = 0;
            for _ in 0..200 {
                if ear.send(&line).is_err() {
                    refused += 1;
                }
            }
            let sent = t0.elapsed();
            let t1 = Instant::now();
            ear.stop();
            let _ = tx.send((refused, sent, t1.elapsed()));
        });
        let (refused, sent, stopped) = rx.recv_timeout(Duration::from_secs(10)).expect("send or stop blocked on a full pipe");
        assert!(refused > 0, "a full queue must refuse, not wait");
        assert!(sent < Duration::from_secs(1), "{sent:?}");
        assert!(stopped < STOP_GRACE + Duration::from_secs(2), "{stopped:?}");
    }

    #[test]
    fn the_tone_is_ok_only_when_it_played_to_its_end() {
        let missing = Path::new("/nowhere/at/all/Tink.aiff");
        assert!(play_tone(Path::new("/usr/bin/true"), missing).is_err(), "a missing sound plays nothing");
        // Stands in for the sound: `sh` "plays" it by running it, so it takes as long as a short sound.
        let sound = std::env::temp_dir().join(format!("nexus-tone-{}", std::process::id()));
        std::fs::write(&sound, "sleep 0.3\n").unwrap();
        assert!(play_tone(Path::new("/nowhere/afplay"), &sound).is_err(), "a player that cannot start plays nothing");
        if cfg!(unix) {
            assert!(play_tone(Path::new("/usr/bin/false"), &sound).is_err(), "a player that failed played nothing");
            let started = Instant::now();
            assert!(play_tone(Path::new("/bin/sh"), &sound).is_ok());
            assert!(started.elapsed() >= Duration::from_millis(300), "it returns only once the sound ended");
        }
        let _ = std::fs::remove_file(&sound);
    }
}
