//! Embedded PTY terminal — runs `agent-switch <args>` inside the app so
//! interactive flows (login, `run`) never open an external Terminal window.
//!
//! A real pty is required because `claude` is a TTY TUI (piped stdio would
//! break its raw-mode UI). Output streams to the frontend over a Tauri channel;
//! keystrokes and resizes come back via commands. Only the `agent-switch`
//! binary can be launched here — never an arbitrary command.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;

/// The only binary the embedded terminal may run.
const BIN: &str = "agent-switch";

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
pub struct PtyState(Mutex<HashMap<u64, Session>>);

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn size(rows: u16, cols: u16) -> PtySize {
    PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }
}

/// Open a pty running `agent-switch <args>`, streaming output to `on_event`.
/// Returns a session id for `term_write` / `term_resize` / `term_close`.
#[tauri::command]
pub fn term_open(
    state: State<PtyState>,
    on_event: Channel<TermEvent>,
    args: Vec<String>,
    rows: u16,
    cols: u16,
) -> Result<u64, String> {
    let pair = native_pty_system()
        .openpty(size(rows.max(1), cols.max(1)))
        .map_err(|e| e.to_string())?;

    let mut cmd = CommandBuilder::new(BIN);
    cmd.args(&args);
    // Inherit the recovered PATH (see recover_user_path) so `agent-switch` and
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

    state.0.lock().unwrap().insert(id, Session { writer, master: pair.master, child });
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
pub fn term_write(state: State<PtyState>, id: u64, data: String) -> Result<(), String> {
    let mut map = state.0.lock().unwrap();
    let s = map.get_mut(&id).ok_or("no such terminal")?;
    s.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    s.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_resize(state: State<PtyState>, id: u64, rows: u16, cols: u16) -> Result<(), String> {
    if let Some(s) = state.0.lock().unwrap().get(&id) {
        s.master.resize(size(rows.max(1), cols.max(1))).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn term_close(state: State<PtyState>, id: u64) -> Result<(), String> {
    if let Some(mut s) = state.0.lock().unwrap().remove(&id) {
        let _ = s.child.kill();
    }
    Ok(())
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
