//! Nexus Voice, "the ear": one process per user that listens, speaks, and
//! reports in JSON lines. Contract: `docs/contracts/voice.md`.

pub mod audio;
pub mod cmd;
pub mod ear;
pub mod endpoint;
pub mod json;
pub mod lease;
pub mod mute;
pub mod recog;
pub mod speak;
pub mod store;
pub mod text;

use audio::{FileSource, NoSource, Source};
use ear::{Ear, Flow};
use json::Obj;
use lease::Take;
use recog::TranscriptRecognizer;
use speak::{Speaker, SpeakerKind};
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender, TryRecvError, TrySendError};
use std::sync::Arc;
use std::time::Duration;

pub const EXIT_OK: i32 = 0;
pub const EXIT_FAILED: i32 = 1;
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_OWNER_BUSY: i32 = 3;

/// Frames processed between looks at stdin; bounds how late a `stop` lands.
const FRAMES_PER_TURN: usize = 25;
const IDLE_WAIT: Duration = Duration::from_millis(100);
const SPEAKING_WAIT: Duration = Duration::from_millis(20);

#[derive(Debug, PartialEq)]
pub struct Args {
    pub dir: PathBuf,
    pub owner_kind: String,
    pub from_file: Option<PathBuf>,
    pub transcript: Option<PathBuf>,
    pub speaker: SpeakerKind,
    pub silence_ms: u64,
}

pub fn parse_args(argv: &[String]) -> Result<Args, String> {
    let mut dir = None;
    let mut owner_kind = None;
    let mut from_file = None;
    let mut transcript = None;
    let mut speaker = SpeakerKind::Os;
    let mut silence_ms = endpoint::DEFAULT_SILENCE_MS;
    let mut it = argv.iter();
    while let Some(a) = it.next() {
        let mut val = || it.next().cloned().ok_or_else(|| format!("{a} needs a value"));
        match a.as_str() {
            "--dir" => dir = Some(PathBuf::from(val()?)),
            "--owner-kind" => {
                let v = val()?;
                if v != "app" && v != "cli" {
                    return Err("--owner-kind is app or cli".into());
                }
                owner_kind = Some(v);
            }
            "--from-file" => from_file = Some(PathBuf::from(val()?)),
            "--transcript" => transcript = Some(PathBuf::from(val()?)),
            "--speaker" => {
                speaker = match val()?.as_str() {
                    "os" => SpeakerKind::Os,
                    "log" => SpeakerKind::Log,
                    _ => return Err("--speaker is os or log".into()),
                }
            }
            "--silence-ms" => {
                silence_ms = val()?
                    .parse::<u64>()
                    .ok()
                    .filter(|n| (100..=endpoint::NO_WORD_MS).contains(n))
                    .ok_or("--silence-ms is a number from 100 to 60000")?;
            }
            other => return Err(format!("unknown argument {other}")),
        }
    }
    if transcript.is_some() && from_file.is_none() {
        return Err("--transcript needs --from-file".into());
    }
    Ok(Args {
        dir: dir.ok_or("--dir is required")?,
        owner_kind: owner_kind.ok_or("--owner-kind is required")?,
        from_file,
        transcript,
        speaker,
        silence_ms,
    })
}

fn error_line(code: &str, message: &str, owner: Option<&str>) -> String {
    let room = json::LINE_MAX - 128 - owner.map_or(0, str::len);
    let mut o = Obj::new().int("v", 1).str("t", "voice.error").str("code", code).str("message", &json::fit(message, room));
    if let Some(owner) = owner {
        o = o.raw("owner", owner);
    }
    o.end()
}

fn say_line(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

const USAGE: &str = "usage: nexus-voice --dir <dir> --owner-kind app|cli \
[--from-file x.wav --transcript x.txt] [--speaker os|log] [--silence-ms N]";

/// Longest command line the ear buffers; the longest legal one is a `say`
/// of 4096 characters or a vocab of 256 short names, well under this.
const MAX_LINE: usize = 64 * 1024;

#[derive(Debug, PartialEq)]
pub enum Read {
    Line,
    TooLong,
    Eof,
}

/// Reads one line into `buf` holding at most `cap` bytes; a longer line is
/// skipped to its newline without being kept.
pub fn read_capped_line<R: BufRead>(r: &mut R, buf: &mut Vec<u8>, cap: usize) -> io::Result<Read> {
    let mut too_long = false;
    loop {
        let chunk = r.fill_buf()?;
        if chunk.is_empty() {
            return Ok(if too_long {
                Read::TooLong
            } else if buf.is_empty() {
                Read::Eof
            } else {
                Read::Line
            });
        }
        let (take, done) = match chunk.iter().position(|&b| b == b'\n') {
            Some(i) => (i + 1, true),
            None => (chunk.len(), false),
        };
        if !too_long {
            if buf.len() + take > cap + 1 {
                too_long = true;
                buf.clear();
            } else {
                buf.extend_from_slice(&chunk[..take]);
            }
        }
        r.consume(take);
        if done {
            return Ok(if too_long { Read::TooLong } else { Read::Line });
        }
    }
}

/// Command lines waiting for the main loop; more are dropped, never queued.
pub const MAX_QUEUED_LINES: usize = 64;

pub enum Msg {
    Line(String),
    Bad,
    TooLong,
    Eof,
}

/// Reads stdin lines into `tx` until EOF. A line that finds the queue full is
/// dropped and counted in `dropped`; the end of input is the sender's drop.
pub fn pump_lines<R: BufRead>(mut r: R, tx: SyncSender<Msg>, dropped: &AtomicUsize) {
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let msg = match read_capped_line(&mut r, &mut buf, MAX_LINE) {
            Ok(Read::Eof) | Err(_) => return,
            Ok(Read::TooLong) => Msg::TooLong,
            Ok(Read::Line) => match String::from_utf8(buf.clone()) {
                Ok(s) => Msg::Line(s),
                Err(_) => Msg::Bad,
            },
        };
        match tx.try_send(msg) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                dropped.fetch_add(1, Ordering::SeqCst);
            }
            Err(TrySendError::Disconnected(_)) => return,
        }
    }
}

pub fn run() -> i32 {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let args = match parse_args(&argv) {
        Ok(a) => a,
        Err(e) => {
            say_line(&error_line("bad_command", &e, None));
            eprintln!("{USAGE}");
            return EXIT_USAGE;
        }
    };

    // The lease comes first: no source may open before this ear owns the dir.
    let mut lease = match lease::take(store::Store::new(&args.dir), std::process::id() as u64, &args.owner_kind) {
        Ok(Take::Taken(l)) => l,
        Ok(Take::Busy(o)) => {
            let msg = format!("another ear owns {} (pid {}, {})", args.dir.display(), o.pid, o.kind);
            say_line(&error_line("owner_busy", &msg, Some(&o.public_json())));
            return EXIT_OWNER_BUSY;
        }
        Err(e) => {
            say_line(&error_line("io", &format!("cannot take the lease: {e}"), None));
            return EXIT_FAILED;
        }
    };

    let transcript = match &args.transcript {
        Some(p) => std::fs::read_to_string(p).map_err(|e| format!("transcript: {e}")),
        None => Ok(String::new()),
    };
    let recog = match transcript.and_then(|t| TranscriptRecognizer::parse(&t)) {
        Ok(r) => r,
        Err(e) => {
            say_line(&error_line("io", &e, None));
            lease.release();
            return EXIT_FAILED;
        }
    };
    let source: Box<dyn Source> = match &args.from_file {
        Some(p) => Box::new(FileSource::new(p.clone())),
        None => Box::new(NoSource),
    };

    let mut ear = Ear::new(
        std::io::stdout(),
        source,
        Box::new(recog),
        Speaker::new(args.speaker),
        args.silence_ms,
        lease::now_ms,
    );
    let flag_store = store::Store::new(&args.dir);
    let mut mute_flag = mute::MuteFlag::new();
    if let Some(on) = mute_flag.poll(&flag_store, lease::now_ms()) {
        ear.set_mute_flag(on);
    }
    ear.start();

    let (tx, rx) = sync_channel(MAX_QUEUED_LINES);
    let dropped = Arc::new(AtomicUsize::new(0));
    let dropped_in = dropped.clone();
    std::thread::spawn(move || pump_lines(std::io::stdin().lock(), tx, &dropped_in));

    let mut busy = true;
    let mut lease_lost: Option<String> = None;
    let code = 'main: loop {
        let first = if busy {
            match rx.try_recv() {
                Ok(m) => Some(m),
                Err(TryRecvError::Empty) => None,
                Err(TryRecvError::Disconnected) => Some(Msg::Eof),
            }
        } else {
            let wait = if ear.is_speaking() { SPEAKING_WAIT } else { IDLE_WAIT };
            match rx.recv_timeout(wait) {
                Ok(m) => Some(m),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => Some(Msg::Eof),
            }
        };
        let mut next = first;
        while let Some(m) = next.take() {
            match m {
                Msg::Eof => break 'main EXIT_OK,
                Msg::Bad => ear.error("bad_command", "a command line is not UTF-8"),
                Msg::TooLong => ear.error("bad_command", "a command line is longer than 64 KiB"),
                Msg::Line(l) => {
                    let l = l.trim();
                    if !l.is_empty() {
                        match cmd::parse(l) {
                            Ok(c) => {
                                if c == cmd::Cmd::Mute(false) {
                                    if let Some(on) = mute_flag.look(&flag_store) {
                                        ear.set_mute_flag(on);
                                    }
                                }
                                if let Flow::Quit = ear.handle(c) {
                                    break 'main EXIT_OK;
                                }
                            }
                            Err(e) => ear.error("bad_command", &e),
                        }
                    }
                }
            }
            next = match rx.try_recv() {
                Ok(m) => Some(m),
                Err(TryRecvError::Empty) => None,
                Err(TryRecvError::Disconnected) => Some(Msg::Eof),
            };
        }
        let lost = dropped.swap(0, Ordering::SeqCst);
        if lost > 0 {
            ear.error(
                "bad_command",
                &format!("{lost} command lines dropped: more than {MAX_QUEUED_LINES} were waiting"),
            );
        }

        if ear.is_speaking() {
            ear.pump_speech();
        }
        busy = false;
        for _ in 0..FRAMES_PER_TURN {
            if !ear.step_audio() {
                break;
            }
            busy = true;
        }

        if let Some(on) = mute_flag.poll(&flag_store, lease::now_ms()) {
            ear.set_mute_flag(on);
        }

        if let Err(e) = lease.tick(lease::now_ms()) {
            lease_lost = Some(e);
            break 'main EXIT_FAILED;
        }
    };
    match lease_lost {
        Some(e) => ear.lost(&e),
        None => ear.shutdown(),
    }
    lease.release();
    code
}

#[cfg(test)]
mod tests {
    #[test]
    fn capped_reader_skips_a_long_line_and_keeps_the_next() {
        let mut src = Vec::new();
        src.extend_from_slice(b"ab\n");
        src.extend(std::iter::repeat(b'x').take(100));
        src.extend_from_slice(b"\ncd");
        let mut r = std::io::BufReader::with_capacity(7, &src[..]);
        let mut buf = Vec::new();
        assert_eq!(super::read_capped_line(&mut r, &mut buf, 10).unwrap(), super::Read::Line);
        assert_eq!(buf, b"ab\n");
        buf.clear();
        assert_eq!(super::read_capped_line(&mut r, &mut buf, 10).unwrap(), super::Read::TooLong);
        assert!(buf.is_empty());
        assert_eq!(super::read_capped_line(&mut r, &mut buf, 10).unwrap(), super::Read::Line);
        assert_eq!(buf, b"cd");
        buf.clear();
        assert_eq!(super::read_capped_line(&mut r, &mut buf, 10).unwrap(), super::Read::Eof);
    }

    use super::*;

    fn a(s: &str) -> Vec<String> {
        s.split_whitespace().map(str::to_string).collect()
    }

    #[test]
    fn parses_the_contract_arguments() {
        let x = parse_args(&a("--dir d --owner-kind app --from-file x.wav --transcript x.txt --speaker log --silence-ms 900"))
            .unwrap();
        assert_eq!(x.dir, PathBuf::from("d"));
        assert_eq!(x.owner_kind, "app");
        assert_eq!(x.from_file, Some(PathBuf::from("x.wav")));
        assert_eq!(x.speaker, SpeakerKind::Log);
        assert_eq!(x.silence_ms, 900);
        let y = parse_args(&a("--dir d --owner-kind cli")).unwrap();
        assert_eq!(y.speaker, SpeakerKind::Os);
        assert_eq!(y.silence_ms, 1200);
    }

    #[test]
    fn refuses_bad_arguments() {
        for bad in [
            "",
            "--dir d",
            "--owner-kind app",
            "--dir d --owner-kind tray",
            "--dir d --owner-kind app --speaker loud",
            "--dir d --owner-kind app --silence-ms 5",
            "--dir d --owner-kind app --silence-ms x",
            "--dir d --owner-kind app --transcript t.txt",
            "--dir d --owner-kind app --wat",
            "--dir",
        ] {
            assert!(parse_args(&a(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_full_queue_drops_lines_and_counts_them() {
        let input: String = (0..100).map(|i| format!("{{\"n\":{i}}}\n")).collect();
        let (tx, rx) = sync_channel(MAX_QUEUED_LINES);
        let dropped = AtomicUsize::new(0);
        pump_lines(input.as_bytes(), tx, &dropped);
        assert_eq!(dropped.load(Ordering::SeqCst), 100 - MAX_QUEUED_LINES);
        let kept: Vec<String> = rx
            .iter()
            .map(|m| match m {
                Msg::Line(l) => l,
                _ => panic!("only lines"),
            })
            .collect();
        assert_eq!(kept.len(), MAX_QUEUED_LINES);
        assert_eq!(kept[0], "{\"n\":0}\n");
    }

    #[test]
    fn owner_busy_line_names_the_owner() {
        let o = lease::Owner { pid: 7, kind: "app".into(), since: 5, beat: 6 };
        assert_eq!(
            error_line("owner_busy", "m", Some(&o.public_json())),
            r#"{"v":1,"t":"voice.error","code":"owner_busy","message":"m","owner":{"pid":7,"kind":"app","since":5,"beat":6}}"#
        );
    }
}
