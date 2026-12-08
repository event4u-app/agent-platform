mod common;

use common::*;
use nexus_voice::json::{self, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

fn parse(line: &str) -> Value {
    json::parse(line).unwrap_or_else(|e| panic!("not JSON: {line}: {e}"))
}

fn field<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("missing {k}"))
}

fn finals(ear: &Ear) -> Vec<Value> {
    ear.lines
        .iter()
        .map(|l| parse(l))
        .filter(|v| v.get("t").and_then(Value::as_str) == Some("voice.final"))
        .collect()
}

/// Mirrors the contract's field table: no line carries a field the contract does not list.
fn assert_contract(lines: &[String]) {
    for l in lines {
        let v = parse(l);
        assert_eq!(v.get("v").and_then(Value::as_f64), Some(1.0), "{l}");
        let t = v.get("t").and_then(Value::as_str).unwrap_or_else(|| panic!("no t: {l}"));
        let allowed: &[&str] = match t {
            "voice.state" => &["state"],
            "voice.level" => &["level"],
            "voice.partial" => &["utt", "text"],
            "voice.final" => &["utt", "text", "lang", "engine", "start", "reason"],
            "voice.said" => &["id"],
            "voice.error" => &["code", "message", "owner"],
            other => panic!("unknown t {other}"),
        };
        for (k, val) in v.as_obj().unwrap() {
            if k == "v" || k == "t" {
                continue;
            }
            assert!(allowed.contains(&k.as_str()), "field {k} not allowed in {l}");
            if let Some(s) = val.as_str() {
                assert!(s.chars().count() <= 4096, "{l}");
            }
        }
        if t == "voice.level" {
            let x = field(&v, "level").as_f64().unwrap();
            assert!((0.0..=1.0).contains(&x), "{l}");
        }
    }
}

const SPEECH_THEN_SILENCE: &str = "200 open\n500 the\n800 project\n";

#[test]
fn speech_then_silence_gives_partials_and_a_final_by_silence() {
    let s = Scratch::new("silence");
    let (wav, txt) = write_fixture(&s, &[(100, false), (1000, true), (2000, false)], SPEECH_THEN_SILENCE);
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    let fin = parse(&ear.wait_for("voice.final"));
    assert_eq!(field(&fin, "utt").as_str(), Some("u1"));
    assert_eq!(field(&fin, "text").as_str(), Some("open the project"));
    assert_eq!(field(&fin, "reason").as_str(), Some("silence"));
    assert_eq!(field(&fin, "lang").as_str(), Some("en"));
    assert_eq!(field(&fin, "engine").as_str(), Some("file"));
    assert!(field(&fin, "start").as_f64().unwrap() > 1.6e12);
    assert_eq!(ear.quit(), 0);
    assert!(ear.count("voice.partial") >= 3);
    assert!(ear.has(r#""text":"open""#));
    assert!(ear.has(r#""state":"listening""#));
    assert!(ear.has(r#""state":"pause""#));
    assert!(ear.has(r#""state":"writing""#));
    assert_contract(&ear.lines);
    // 3.1 s of audio: at most 10 level lines per second of audio.
    assert!(ear.count("voice.level") <= 32, "{}", ear.count("voice.level"));
    assert!(ear.count("voice.level") >= 1);
}

#[test]
fn event_order_matches_a_mic() {
    let s = Scratch::new("order");
    let (wav, txt) = write_fixture(&s, &[(1000, true), (1500, false)], "100 hello\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"de"}"#);
    ear.wait_for("voice.final");
    assert_eq!(ear.quit(), 0);
    let kinds: Vec<String> = ear
        .lines
        .iter()
        .filter(|l| !l.contains("voice.level"))
        .map(|l| {
            let v = parse(l);
            let t = v.get("t").and_then(Value::as_str).unwrap().to_string();
            match v.get("state").and_then(Value::as_str) {
                Some(st) => format!("{t}:{st}"),
                None => t,
            }
        })
        .collect();
    assert_eq!(
        kinds,
        vec![
            "voice.state:off",
            "voice.state:armed",
            "voice.state:listening",
            "voice.partial",
            "voice.state:pause",
            "voice.state:writing",
            "voice.final",
            "voice.state:armed",
            "voice.state:off",
        ]
    );
}

#[test]
fn stop_ends_the_utterance_with_reason_stop() {
    let s = Scratch::new("stop");
    let (wav, txt) = write_fixture(&s, &[(2000, true)], "100 eins\n900 zwei\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"de"}"#);
    ear.wait_for(r#""text":"eins zwei""#);
    ear.send(r#"{"cmd":"stop"}"#);
    let fin = parse(&ear.wait_for("voice.final"));
    assert_eq!(field(&fin, "reason").as_str(), Some("stop"));
    assert_eq!(field(&fin, "text").as_str(), Some("eins zwei"));
    assert_eq!(ear.quit(), 0);
    assert_contract(&ear.lines);
}

#[test]
fn cancel_drops_the_utterance_without_a_final() {
    let s = Scratch::new("cancel");
    let (wav, txt) = write_fixture(&s, &[(2000, true)], "100 eins\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"de"}"#);
    ear.wait_for("voice.partial");
    ear.send(r#"{"cmd":"cancel"}"#);
    ear.wait_for(r#""state":"armed""#);
    assert_eq!(ear.quit(), 0);
    assert_eq!(finals(&ear).len(), 0, "{:#?}", ear.lines);
}

#[test]
fn sixty_seconds_without_a_word_is_a_hard_stop_faster_than_real_time() {
    let s = Scratch::new("hard");
    let (wav, txt) = write_fixture(&s, &[(61_000, false)], "");
    let began = Instant::now();
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    let fin = parse(&ear.wait_for("voice.final"));
    assert_eq!(field(&fin, "reason").as_str(), Some("hard_stop"));
    assert_eq!(field(&fin, "text").as_str(), Some(""));
    assert!(began.elapsed() < Duration::from_secs(20));
    assert_eq!(ear.quit(), 0);
    assert!(ear.count("voice.level") <= 601);
    assert_contract(&ear.lines);
}

#[test]
fn ghost_only_utterance_gives_empty_text() {
    let s = Scratch::new("ghost");
    let (wav, txt) = write_fixture(
        &s,
        &[(1000, true), (1500, false)],
        "100 Thanks\n300 for\n500 watching!\n",
    );
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    let fin = parse(&ear.wait_for("voice.final"));
    assert_eq!(field(&fin, "text").as_str(), Some(""));
    assert_eq!(field(&fin, "reason").as_str(), Some("silence"));
    assert_eq!(ear.quit(), 0);
}

#[test]
fn vocab_corrects_a_near_miss_on_the_final() {
    let s = Scratch::new("vocab");
    let (wav, txt) = write_fixture(
        &s,
        &[(1000, true), (1500, false)],
        "100 open\n300 wurzelwerg\n500 now\n",
    );
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"vocab","names":["Wurzelwerk"]}"#);
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    let fin = parse(&ear.wait_for("voice.final"));
    assert_eq!(field(&fin, "text").as_str(), Some("open Wurzelwerk now"));
    assert_eq!(ear.quit(), 0);
}

#[test]
fn mute_closes_the_source_and_a_listen_while_muted_is_refused() {
    let s = Scratch::new("mute");
    let (wav, txt) = write_fixture(&s, &[(1000, true), (1500, false)], "100 hello\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"arm"}"#);
    ear.wait_for(r#""state":"armed""#);
    ear.send(r#"{"cmd":"mute","on":true}"#);
    ear.wait_for(r#""state":"muted""#);
    // While muted the WAV may be removed: the source is closed, nothing holds it.
    std::fs::remove_file(&wav).unwrap();
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    ear.wait_for(r#""state":"muted""#);
    assert_eq!(ear.count(r#""state":"muted""#), 2);
    ear.send(r#"{"cmd":"mute","on":false}"#);
    // Reopening a removed file fails like an unplugged device.
    ear.wait_for("no_device");
    assert_eq!(ear.quit(), 0);
    assert!(!ear.has(r#""state":"listening""#));
    assert!(!ear.has("voice.partial"));
    assert_contract(&ear.lines);
}

#[test]
fn unmute_rearms() {
    let s = Scratch::new("unmute");
    let (wav, txt) = write_fixture(&s, &[(1000, true), (1500, false)], "100 hello\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"mute","on":true}"#);
    ear.wait_for(r#""state":"muted""#);
    ear.send(r#"{"cmd":"mute","on":false}"#);
    ear.wait_for(r#""state":"armed""#);
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    let fin = parse(&ear.wait_for("voice.final"));
    assert_eq!(field(&fin, "text").as_str(), Some("hello"));
    assert_eq!(ear.quit(), 0);
}

#[test]
fn listen_without_a_file_answers_no_device_naming_the_benchmark() {
    let s = Scratch::new("nodev");
    let mut ear = spawn(&s, &[]);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    let e = parse(&ear.wait_for("voice.error"));
    assert_eq!(field(&e, "code").as_str(), Some("no_device"));
    assert!(field(&e, "message").as_str().unwrap().contains("0.5"));
    assert_eq!(ear.quit(), 0);
    assert_contract(&ear.lines);
}

#[test]
fn a_file_that_is_not_pcm16_mono_is_refused() {
    let s = Scratch::new("badwav");
    let wav = s.input("x.wav");
    let txt = s.input("x.txt");
    let mut b = wav_bytes(&[(500, true)]);
    b[22] = 2; // channels = 2
    std::fs::write(&wav, b).unwrap();
    std::fs::write(&txt, "").unwrap();
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    let e = parse(&ear.wait_for("voice.error"));
    assert_eq!(field(&e, "code").as_str(), Some("io"));
    assert_eq!(ear.quit(), 0);
    assert!(!ear.has(r#""state":"listening""#));
}

#[test]
fn bad_commands_answer_bad_command_and_change_nothing() {
    let s = Scratch::new("bad");
    let mut ear = spawn(&s, &[]);
    ear.wait_for(r#""state":"off""#);
    for bad in [
        "not json",
        r#"{"cmd":"dance"}"#,
        r#"{"cmd":"listen","lang":"fr"}"#,
        r#"{"cmd":"mute"}"#,
        r#"{"cmd":"say","id":"1"}"#,
        r#"{"cmd":"stop","extra":1}"#,
        r#"{"cmd":"vocab","names":[1]}"#,
        r#"[1,2]"#,
    ] {
        ear.send(bad);
        let e = parse(&ear.wait_for("voice.error"));
        assert_eq!(field(&e, "code").as_str(), Some("bad_command"), "{bad}");
    }
    assert_eq!(ear.quit(), 0);
    assert_eq!(ear.count("voice.state"), 1, "{:#?}", ear.lines); // off at start, nothing changed
    assert_contract(&ear.lines);
}

#[test]
fn say_with_the_log_speaker_speaks_and_reports_said() {
    let s = Scratch::new("say");
    let mut ear = spawn(&s, &[]);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"say","id":"q1","text":"First. Second one? Third!"}"#);
    ear.wait_for(r#""state":"speaking""#);
    let said = parse(&ear.wait_for("voice.said"));
    assert_eq!(field(&said, "id").as_str(), Some("q1"));
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"hush"}"#);
    assert_eq!(ear.quit(), 0);
    assert_eq!(ear.count("voice.said"), 1);
    assert_contract(&ear.lines);
}

#[test]
fn second_ear_names_the_owner_and_exits_3() {
    let s = Scratch::new("busy");
    let mut a = spawn(&s, &[]);
    a.wait_for(r#""state":"off""#);
    let a_pid = a.child.id();
    let missing = s.input("never-opened.wav");
    let mut b = spawn(
        &s,
        &["--from-file", missing.to_str().unwrap(), "--transcript", missing.to_str().unwrap()],
    );
    let code = b.finish();
    assert_eq!(code, 3);
    assert_eq!(b.lines.len(), 1, "{:#?}", b.lines);
    let e = parse(&b.lines[0]);
    assert_eq!(field(&e, "code").as_str(), Some("owner_busy"));
    let owner = field(&e, "owner");
    assert_eq!(field(owner, "pid").as_f64(), Some(a_pid as f64));
    assert_eq!(field(owner, "kind").as_str(), Some("cli"));
    assert!(field(owner, "since").as_f64().is_some());
    assert!(field(owner, "beat").as_f64().is_some());
    assert_contract(&b.lines);
    assert_eq!(a.quit(), 0);
    assert!(!s.voice_dir().join("owner.json").exists());
}

#[test]
fn a_stale_lease_is_taken_over() {
    let s = Scratch::new("stale");
    std::fs::create_dir_all(s.voice_dir()).unwrap();
    let old = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
        - 10_000;
    std::fs::write(
        s.voice_dir().join("owner.json"),
        format!(r#"{{"pid":999999,"kind":"app","since":{old},"beat":{old}}}"#),
    )
    .unwrap();
    let mut ear = spawn(&s, &[]);
    ear.wait_for(r#""state":"off""#);
    let lease = json::parse(&std::fs::read_to_string(s.voice_dir().join("owner.json")).unwrap()).unwrap();
    assert_eq!(field(&lease, "pid").as_f64(), Some(ear.child.id() as f64));
    assert_eq!(field(&lease, "kind").as_str(), Some("cli"));
    assert_eq!(ear.quit(), 0);
}

/// The record decides nothing: with no live process holding the lock, a fresh
/// record of a dead process is replaced at once.
#[test]
fn a_fresh_record_without_a_live_owner_is_taken_over() {
    let s = Scratch::new("fresh");
    std::fs::create_dir_all(s.voice_dir()).unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    std::fs::write(
        s.voice_dir().join("owner.json"),
        format!(r#"{{"pid":999999,"kind":"app","since":{now},"beat":{now}}}"#),
    )
    .unwrap();
    let mut ear = spawn(&s, &[]);
    ear.wait_for(r#""state":"off""#);
    let lease = json::parse(&std::fs::read_to_string(s.voice_dir().join("owner.json")).unwrap()).unwrap();
    assert_eq!(field(&lease, "pid").as_f64(), Some(ear.child.id() as f64));
    assert_eq!(ear.quit(), 0);
}

#[test]
fn stdin_eof_releases_the_lease_and_exits_0() {
    let s = Scratch::new("eof");
    let mut ear = spawn(&s, &[]);
    ear.wait_for(r#""state":"off""#);
    assert!(s.voice_dir().join("owner.json").exists());
    assert_eq!(ear.finish(), 0);
    assert!(!s.voice_dir().join("owner.json").exists());
}

#[test]
fn the_ear_writes_nothing_but_its_lease() {
    let s = Scratch::new("confine");
    let (wav, txt) = write_fixture(&s, &[(500, false), (1000, true), (2000, false)], SPEECH_THEN_SILENCE);
    let before = snapshot(&s.root);
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    let lease = std::path::PathBuf::from("home/.agent-switch/voice/owner.json");
    let lock = std::path::PathBuf::from("home/.agent-switch/voice/owner.lock");
    // The record is rewritten through a temp file beside it on every heartbeat.
    let beat_tmp = std::path::PathBuf::from("home/.agent-switch/voice/owner.json.tmp");
    let mut during = snapshot(&s.root);
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    ear.wait_for("voice.partial");
    during.extend(snapshot(&s.root));
    ear.send(r#"{"cmd":"say","id":"a","text":"Done."}"#);
    ear.wait_for("voice.said");
    if !ear.has("voice.final") {
        ear.wait_for("voice.final");
    }
    during.extend(snapshot(&s.root));
    let created: Vec<_> = during.difference(&before).filter(|p| **p != beat_tmp).cloned().collect();
    assert_eq!(created, vec![lease, lock.clone()]);
    assert_eq!(ear.quit(), 0);
    let mut after_quit = before.clone();
    after_quit.insert(lock);
    assert_eq!(snapshot(&s.root), after_quit, "only the empty lock file stays");
}

fn keys(v: &Value) -> Vec<String> {
    let mut k: Vec<String> = v.as_obj().unwrap().iter().map(|(k, _)| k.clone()).collect();
    k.sort();
    k
}

/// The TS contract slice's fixtures (`tests/fixtures/voice/`) and the ear's own
/// lines must have the same fields per event kind, with values of the same JSON type.
#[test]
fn emitted_lines_have_the_shapes_of_the_shared_fixtures() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/voice");
    let mut fixtures: Vec<Value> = Vec::new();
    for e in std::fs::read_dir(&dir).expect("shared fixtures") {
        let p = e.unwrap().path();
        if p.extension().and_then(|x| x.to_str()) == Some("json") {
            let text = std::fs::read_to_string(&p).unwrap().replace("\r\n", "\n");
            fixtures.push(json::parse(text.trim()).unwrap_or_else(|e| panic!("{}: {e}", p.display())));
        }
    }
    assert!(fixtures.len() >= 6);

    let s = Scratch::new("shapes");
    let (wav, txt) = write_fixture(&s, &[(1000, true), (1500, false)], "100 hallo\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"de"}"#);
    ear.wait_for("voice.final");
    ear.send(r#"{"cmd":"say","id":"s1","text":"Ja."}"#);
    ear.wait_for("voice.said");
    ear.send(r#"{"cmd":"nope"}"#);
    ear.wait_for("voice.error");
    let mut busy = spawn(&s, &[]);
    busy.finish();
    assert_eq!(ear.quit(), 0);
    let mine: Vec<Value> = ear.lines.iter().chain(busy.lines.iter()).map(|l| parse(l)).collect();

    let type_of = |v: &Value| match v {
        Value::Str(_) => "string",
        Value::Num(_) => "number",
        Value::Obj(_) => "object",
        Value::Bool(_) => "bool",
        _ => "other",
    };
    let mut checked = 0;
    for f in &fixtures {
        let t = f.get("t").and_then(Value::as_str).unwrap();
        let twin = mine.iter().find(|m| {
            m.get("t").and_then(Value::as_str) == Some(t) && f.get("owner").is_some() == m.get("owner").is_some()
        });
        let Some(m) = twin else {
            assert_eq!(t, "voice.wake", "no emitted line for fixture {t}");
            continue;
        };
        assert_eq!(keys(f), keys(m), "fields of {t}");
        for (k, fv) in f.as_obj().unwrap() {
            assert_eq!(type_of(fv), type_of(m.get(k).unwrap()), "{t}.{k}");
            if let (Value::Obj(_), Value::Obj(_)) = (fv, m.get(k).unwrap()) {
                assert_eq!(keys(fv), keys(m.get(k).unwrap()), "{t}.{k}");
            }
        }
        checked += 1;
    }
    assert!(checked >= 7, "{checked}");
}

#[test]
fn a_command_line_over_64_kib_is_refused_and_the_next_line_still_works() {
    let s = Scratch::new("longline");
    let mut ear = spawn(&s, &[]);
    ear.wait_for(r#""state":"off""#);
    let long = format!(r#"{{"cmd":"say","id":"1","text":"{}"}}"#, "a".repeat(200_000));
    ear.send(&long);
    let e = parse(&ear.wait_for("voice.error"));
    assert_eq!(field(&e, "code").as_str(), Some("bad_command"));
    assert!(field(&e, "message").as_str().unwrap().contains("64 KiB"), "{e:?}");
    ear.send(r#"{"cmd":"mute","on":true}"#);
    ear.wait_for(r#""state":"muted""#);
    assert_eq!(ear.count("voice.error"), 1, "{:#?}", ear.lines);
    assert_eq!(ear.quit(), 0);
    assert_contract(&ear.lines);
}

#[test]
fn the_mute_flag_file_mutes_on_the_heartbeat_and_its_removal_alone_reopens_nothing() {
    let s = Scratch::new("muteflag");
    let (wav, txt) = write_fixture(&s, &[(1000, true), (1500, false)], "100 hello\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"arm"}"#);
    ear.wait_for(r#""state":"armed""#);
    let flag = s.voice_dir().join("mute");
    std::fs::write(&flag, "on").unwrap();
    let t = Instant::now();
    ear.wait_for(r#""state":"muted""#);
    assert!(t.elapsed() < Duration::from_secs(3), "muted within a heartbeat or two");
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    ear.wait_for(r#""state":"muted""#);
    std::fs::remove_file(&flag).unwrap();
    let seen = ear.lines.len();
    std::thread::sleep(Duration::from_millis(2500));
    ear.send(r#"{"cmd":"arm"}"#);
    ear.wait_for(r#""state":"muted""#);
    assert!(!ear.lines[seen..].iter().any(|l| l.contains("armed")), "{:#?}", ear.lines);
    ear.send(r#"{"cmd":"mute","on":false}"#);
    ear.wait_for(r#""state":"armed""#);
    assert_eq!(ear.quit(), 0);
    assert!(!ear.has(r#""state":"listening""#));
    assert_contract(&ear.lines);
}

#[test]
fn a_stdin_unmute_right_after_the_flag_appears_is_refused() {
    let s = Scratch::new("flagrace");
    let (wav, txt) = write_fixture(&s, &[(1000, true), (1500, false)], "100 hello\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"mute","on":true}"#);
    ear.wait_for(r#""state":"muted""#);
    std::fs::write(s.voice_dir().join("mute"), "on").unwrap();
    ear.send(r#"{"cmd":"mute","on":false}"#);
    ear.wait_for(r#""state":"muted""#);
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(ear.quit(), 0);
    assert!(!ear.has(r#""state":"armed""#), "{:#?}", ear.lines);
}

#[test]
fn an_ear_started_under_the_mute_flag_starts_muted_and_leaves_the_flag() {
    let s = Scratch::new("muteflag-start");
    std::fs::create_dir_all(s.voice_dir()).unwrap();
    std::fs::write(s.voice_dir().join("mute"), "on").unwrap();
    let (wav, txt) = write_fixture(&s, &[(1000, true), (1500, false)], "100 hello\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    let first = ear.wait_for("voice.state");
    assert!(first.contains(r#""state":"muted""#), "{first}");
    ear.send(r#"{"cmd":"arm"}"#);
    ear.wait_for(r#""state":"muted""#);
    assert_eq!(ear.quit(), 0);
    assert_eq!(std::fs::read_to_string(s.voice_dir().join("mute")).unwrap(), "on", "the ear only reads the flag");
}

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting until {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64
}

#[cfg(unix)]
#[test]
fn a_symlinked_owner_json_never_redirects_a_heartbeat() {
    let s = Scratch::new("symlink-owner");
    let outside = s.input("outside.txt");
    std::fs::write(&outside, "keep").unwrap();
    let mut ear = spawn(&s, &[]);
    ear.wait_for(r#""state":"off""#);
    let owner = s.voice_dir().join("owner.json");
    std::fs::remove_file(&owner).unwrap();
    std::os::unix::fs::symlink(&outside, &owner).unwrap();
    wait_until("a heartbeat replaced the link or wrote through it", || {
        let link = std::fs::symlink_metadata(&owner).map(|m| m.file_type().is_symlink()).unwrap_or(false);
        !link || std::fs::read_to_string(&outside).unwrap() != "keep"
    });
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep", "the link target was written");
    assert!(!std::fs::symlink_metadata(&owner).unwrap().file_type().is_symlink());
    let lease = json::parse(&std::fs::read_to_string(&owner).unwrap()).unwrap();
    assert_eq!(field(&lease, "pid").as_f64(), Some(ear.child.id() as f64));
    assert_eq!(ear.quit(), 0);
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep");
}

#[cfg(unix)]
#[test]
fn a_symlinked_dir_is_refused_and_nothing_lands_in_its_target() {
    let s = Scratch::new("symlink-dir");
    let target = s.input("elsewhere");
    std::fs::create_dir_all(&target).unwrap();
    std::fs::create_dir_all(s.voice_dir().parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&target, s.voice_dir()).unwrap();
    let mut ear = spawn(&s, &[]);
    let code = ear.finish();
    assert_eq!(code, 1, "{:#?}", ear.lines);
    let e = parse(&ear.lines[0]);
    assert_eq!(field(&e, "code").as_str(), Some("io"));
    assert!(snapshot(&target).is_empty(), "{:?}", snapshot(&target));
}

#[test]
fn a_live_owner_is_never_taken_over_even_when_its_record_looks_stale() {
    let s = Scratch::new("live-stale");
    let mut a = spawn(&s, &[]);
    a.wait_for(r#""state":"off""#);
    let old = now_ms() - 60_000;
    let owner = s.voice_dir().join("owner.json");
    let tmp = s.voice_dir().join("forged.tmp");
    std::fs::write(&tmp, format!(r#"{{"pid":999999,"kind":"app","since":{old},"beat":{old}}}"#)).unwrap();
    std::fs::rename(&tmp, &owner).unwrap();
    let mut b = spawn(&s, &[]);
    let code = b.finish();
    assert_eq!(code, 3, "a second ear ran beside a live one: {:#?}", b.lines);
    assert!(b.lines[0].contains("owner_busy"));
    wait_until("the live owner restored its record", || {
        std::fs::read_to_string(&owner)
            .ok()
            .and_then(|t| json::parse(&t).ok())
            .and_then(|v| v.get("pid").and_then(Value::as_f64))
            == Some(a.child.id() as f64)
    });
    assert_eq!(a.quit(), 0);
}

#[test]
fn a_killed_owner_is_taken_over_at_once_even_with_a_fresh_record() {
    let s = Scratch::new("killed");
    let mut a = spawn(&s, &[]);
    a.wait_for(r#""state":"off""#);
    a.child.kill().unwrap();
    a.child.wait().unwrap();
    let owner = s.voice_dir().join("owner.json");
    let now = now_ms();
    std::fs::write(&owner, format!(r#"{{"pid":999999,"kind":"app","since":{now},"beat":{now}}}"#)).unwrap();
    let mut b = spawn(&s, &[]);
    b.wait_for(r#""state":"off""#);
    let lease = json::parse(&std::fs::read_to_string(&owner).unwrap()).unwrap();
    assert_eq!(field(&lease, "pid").as_f64(), Some(b.child.id() as f64));
    assert_eq!(b.quit(), 0);
}

#[test]
fn a_short_wav_without_trailing_silence_still_ends_by_silence() {
    let s = Scratch::new("short");
    let (wav, txt) = write_fixture(&s, &[(1000, true)], "100 hello\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    let fin = parse(&ear.wait_for("voice.final"));
    assert_eq!(field(&fin, "text").as_str(), Some("hello"));
    assert_eq!(field(&fin, "reason").as_str(), Some("silence"));
    assert_eq!(ear.quit(), 0);
    assert_contract(&ear.lines);
}

#[test]
fn the_mute_flag_wins_over_a_stdin_unmute_listen_or_arm() {
    let s = Scratch::new("flagwins");
    std::fs::create_dir_all(s.voice_dir()).unwrap();
    std::fs::write(s.voice_dir().join("mute"), "on").unwrap();
    let (wav, txt) = write_fixture(&s, &[(1000, true), (1500, false)], "100 hello\n");
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"muted""#);
    ear.send(r#"{"cmd":"mute","on":false}"#);
    ear.wait_for("voice.state");
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    ear.wait_for("voice.state");
    ear.send(r#"{"cmd":"arm"}"#);
    ear.wait_for("voice.state");
    assert_eq!(ear.count(r#""state":"muted""#), 4, "{:#?}", ear.lines);
    std::fs::remove_file(s.voice_dir().join("mute")).unwrap();
    std::thread::sleep(Duration::from_millis(2500));
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    ear.wait_for("voice.state");
    assert_eq!(ear.count(r#""state":"muted""#), 5, "a removed flag alone reopens nothing: {:#?}", ear.lines);
    ear.send(r#"{"cmd":"mute","on":false}"#);
    ear.wait_for(r#""state":"armed""#);
    assert_eq!(ear.quit(), 0);
    assert!(!ear.has(r#""state":"listening""#));
}

/// Renames `from` to `to`; false where the OS refuses while the ear holds a file
/// inside it (Windows), which keeps the ear's dir in place just as well.
fn try_rename(from: &Path, to: &Path) -> bool {
    std::fs::rename(from, to).is_ok()
}

fn files_with_contents(root: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    snapshot(root).into_iter().map(|p| {
        let bytes = std::fs::read(root.join(&p)).unwrap_or_default();
        (p, bytes)
    }).collect()
}

#[test]
fn an_ear_whose_dir_is_renamed_exits_and_touches_neither_path() {
    let s = Scratch::new("renamed");
    let mut a = spawn(&s, &[]);
    a.wait_for(r#""state":"off""#);
    let moved = s.home().join("voice-moved");
    if !try_rename(&s.voice_dir(), &moved) {
        assert_eq!(a.quit(), 0);
        return;
    }
    let moved_before = files_with_contents(&moved);
    let mut b = spawn(&s, &[]);
    b.wait_for(r#""state":"off""#);
    a.wait_for("voice.error");
    let code = a.finish();
    assert_eq!(code, 1, "{:#?}", a.lines);
    let err = a.lines.iter().find(|l| l.contains("voice.error")).cloned().unwrap_or_default();
    assert!(err.contains(r#""code":"io""#), "{:#?}", a.lines);
    assert!(a.lines.last().unwrap().contains(r#""state":"off""#), "{:#?}", a.lines);
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(files_with_contents(&moved), moved_before, "the old ear wrote into the moved dir");
    let lease = json::parse(&std::fs::read_to_string(s.voice_dir().join("owner.json")).unwrap()).unwrap();
    assert_eq!(field(&lease, "pid").as_f64(), Some(b.child.id() as f64), "the old ear touched the new dir");
    assert_eq!(b.quit(), 0);
}

#[test]
fn an_ear_whose_dir_is_deleted_exits() {
    let s = Scratch::new("deleted");
    let mut a = spawn(&s, &[]);
    a.wait_for(r#""state":"off""#);
    if std::fs::remove_dir_all(s.voice_dir()).is_err() {
        assert_eq!(a.quit(), 0);
        return;
    }
    a.wait_for("voice.error");
    let code = a.finish();
    assert_eq!(code, 1, "{:#?}", a.lines);
    assert!(a.has(r#""code":"io""#), "{:#?}", a.lines);
    assert!(!s.voice_dir().exists(), "the ear made its dir again");
}

const LINE_MAX: usize = 8 * 1024;

#[test]
fn every_line_fits_8_kib_with_three_byte_characters() {
    let s = Scratch::new("bytes");
    let word = "€".repeat(4000);
    let (wav, txt) = write_fixture(&s, &[(1000, true), (1500, false)], &format!("100 {word}\n200 {word}\n"));
    let mut ear = spawn_file(&s, &wav, &txt);
    ear.wait_for(r#""state":"off""#);
    ear.send(&format!(r#"{{"cmd":"{}"}}"#, "€".repeat(5000)));
    ear.wait_for("voice.error");
    ear.send(&format!(r#"{{"cmd":"x","{}":1}}"#, "\\u0001".repeat(4000)));
    ear.wait_for("voice.error");
    ear.send(&format!(r#"{{"cmd":"say","id":"{}","text":"Ja."}}"#, "€".repeat(4000)));
    ear.wait_for("voice.error");
    ear.send(r#"{"cmd":"listen","lang":"en"}"#);
    ear.wait_for("voice.final");
    assert_eq!(ear.quit(), 0);
    for l in &ear.lines {
        assert!(l.len() <= LINE_MAX, "a line of {} bytes: {}…", l.len(), &l[..80]);
    }
    assert!(ear.count("voice.partial") >= 1);
    assert!(!ear.has("voice.said"), "a say whose id cannot fit a line is refused");
    assert_contract(&ear.lines);
}
