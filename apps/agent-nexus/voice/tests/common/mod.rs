#![allow(dead_code)]

use std::collections::BTreeSet;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

pub const RATE: u32 = 16_000;
pub const LOUD: i16 = 8000;

static SEQ: AtomicUsize = AtomicUsize::new(0);

/// A throw-away directory under the system temp dir, removed on drop.
pub struct Scratch {
    pub root: PathBuf,
}

impl Scratch {
    pub fn new(tag: &str) -> Scratch {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let root = std::env::temp_dir().join(format!(
            "nexus-voice-test-{}-{}-{}",
            std::process::id(),
            tag,
            n
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("cwd")).unwrap();
        std::fs::create_dir_all(root.join("home")).unwrap();
        std::fs::create_dir_all(root.join("in")).unwrap();
        // realpath so path comparisons survive /var → /private/var on macOS.
        let root = std::fs::canonicalize(&root).unwrap();
        Scratch { root }
    }
    pub fn cwd(&self) -> PathBuf {
        self.root.join("cwd")
    }
    pub fn home(&self) -> PathBuf {
        self.root.join("home")
    }
    pub fn voice_dir(&self) -> PathBuf {
        self.home().join(".agent-switch").join("voice")
    }
    pub fn input(&self, name: &str) -> PathBuf {
        self.root.join("in").join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// Segments of (milliseconds, loud?) rendered as a 16-bit PCM mono WAV.
pub fn wav_bytes(segments: &[(u32, bool)]) -> Vec<u8> {
    let mut samples: Vec<i16> = Vec::new();
    for &(ms, loud) in segments {
        let n = (RATE as u64 * ms as u64 / 1000) as usize;
        for i in 0..n {
            let s = if loud {
                let phase = (i as f64) * 2.0 * std::f64::consts::PI * 220.0 / RATE as f64;
                (phase.sin() * LOUD as f64) as i16
            } else {
                0
            };
            samples.push(s);
        }
    }
    let data_len = (samples.len() * 2) as u32;
    let mut b = Vec::with_capacity(44 + data_len as usize);
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + data_len).to_le_bytes());
    b.extend_from_slice(b"WAVE");
    b.extend_from_slice(b"fmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&RATE.to_le_bytes());
    b.extend_from_slice(&(RATE * 2).to_le_bytes());
    b.extend_from_slice(&2u16.to_le_bytes());
    b.extend_from_slice(&16u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        b.extend_from_slice(&s.to_le_bytes());
    }
    b
}

pub fn write_fixture(s: &Scratch, segments: &[(u32, bool)], transcript: &str) -> (PathBuf, PathBuf) {
    let wav = s.input("x.wav");
    let txt = s.input("x.txt");
    std::fs::write(&wav, wav_bytes(segments)).unwrap();
    std::fs::write(&txt, transcript).unwrap();
    (wav, txt)
}

pub struct Ear {
    pub child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<String>,
    pub lines: Vec<String>,
}

pub fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_nexus-voice")
}

pub fn spawn(s: &Scratch, extra: &[&str]) -> Ear {
    let dir = s.voice_dir();
    let mut cmd = Command::new(bin());
    cmd.arg("--dir")
        .arg(&dir)
        .args(["--owner-kind", "cli", "--speaker", "log"])
        .args(extra)
        .current_dir(s.cwd())
        .env("HOME", s.home())
        .env("USERPROFILE", s.home())
        .env("AGENT_SWITCH_HOME", s.home().join(".agent-switch"))
        .env("TMPDIR", s.home())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().expect("spawn nexus-voice");
    let stdout = child.stdout.take().unwrap();
    let (tx, rx) = channel();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            match line {
                Ok(l) => {
                    if tx.send(l).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });
    let stdin = child.stdin.take();
    Ear { child, stdin, rx, lines: Vec::new() }
}

pub fn spawn_file(s: &Scratch, wav: &Path, txt: &Path) -> Ear {
    spawn(
        s,
        &[
            "--from-file",
            wav.to_str().unwrap(),
            "--transcript",
            txt.to_str().unwrap(),
        ],
    )
}

impl Ear {
    pub fn send(&mut self, line: &str) {
        let w = self.stdin.as_mut().expect("stdin open");
        w.write_all(line.as_bytes()).unwrap();
        w.write_all(b"\n").unwrap();
        w.flush().unwrap();
    }

    pub fn close_stdin(&mut self) {
        self.stdin = None;
    }

    /// Reads lines until one contains `needle`; returns that line.
    pub fn wait_for(&mut self, needle: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok(l) => {
                    self.lines.push(l.clone());
                    if l.contains(needle) {
                        return l;
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    panic!("timed out waiting for {needle}; got {:#?}", self.lines)
                }
                Err(RecvTimeoutError::Disconnected) => {
                    panic!("stdout closed waiting for {needle}; got {:#?}", self.lines)
                }
            }
        }
    }

    /// Collects every remaining line until stdout closes, then the exit code.
    pub fn finish(&mut self) -> i32 {
        self.close_stdin();
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok(l) => self.lines.push(l),
                Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => panic!("ear did not exit; {:#?}", self.lines),
            }
        }
        self.child.wait().unwrap().code().unwrap_or(-1)
    }

    pub fn quit(&mut self) -> i32 {
        self.send(r#"{"cmd":"quit"}"#);
        self.finish()
    }

    pub fn has(&self, needle: &str) -> bool {
        self.lines.iter().any(|l| l.contains(needle))
    }

    pub fn count(&self, needle: &str) -> usize {
        self.lines.iter().filter(|l| l.contains(needle)).count()
    }
}

/// Every file (not directory) under `root`, relative.
pub fn snapshot(root: &Path) -> BTreeSet<PathBuf> {
    let mut out = BTreeSet::new();
    fn walk(base: &Path, p: &Path, out: &mut BTreeSet<PathBuf>) {
        if let Ok(rd) = std::fs::read_dir(p) {
            for e in rd.flatten() {
                let path = e.path();
                if path.is_dir() {
                    walk(base, &path, out);
                } else {
                    out.insert(path.strip_prefix(base).unwrap().to_path_buf());
                }
            }
        }
    }
    walk(root, root, &mut out);
    out
}
