//! The ear's state machine: commands in, frames through, lines out.

use crate::audio::{self, Source, SourceError};
use crate::cmd::Cmd;
use crate::endpoint::{Endpointer, Reason, Step};
use crate::json::{self, Obj};
use crate::recog::Recognizer;
use crate::speak::{Said, Speaker};
use crate::text;
use std::io::Write;

const LEVEL_EVERY_MS: u64 = 100;
/// Room for one string field: a line's other fields take well under 256 bytes.
const FIELD_ROOM: usize = json::LINE_MAX - 256;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum State {
    Off,
    Muted,
    Armed,
    Listening,
    Pause,
    Writing,
    Speaking,
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            State::Off => "off",
            State::Muted => "muted",
            State::Armed => "armed",
            State::Listening => "listening",
            State::Pause => "pause",
            State::Writing => "writing",
            State::Speaking => "speaking",
        }
    }
}

struct Utterance {
    id: u64,
    lang: String,
    start: u64,
    listen_clock: u64,
    ep: Endpointer,
    paused: bool,
    next_level: u64,
    peak: f64,
}

pub enum Flow {
    Go,
    Quit,
}

pub struct Ear<W: Write> {
    out: W,
    source: Box<dyn Source>,
    recog: Box<dyn Recognizer>,
    speaker: Speaker,
    silence_ms: u64,
    names: Vec<String>,
    muted: bool,
    /// The CLI's mute flag is raised: no stdin command reopens the source.
    flag: bool,
    utt: Option<Utterance>,
    utt_seq: u64,
    shown: Option<State>,
    now_ms: fn() -> u64,
}

fn cap(s: &str) -> String {
    json::fit(s, FIELD_ROOM)
}

impl<W: Write> Ear<W> {
    pub fn new(
        out: W,
        source: Box<dyn Source>,
        recog: Box<dyn Recognizer>,
        speaker: Speaker,
        silence_ms: u64,
        now_ms: fn() -> u64,
    ) -> Ear<W> {
        Ear {
            out,
            source,
            recog,
            speaker,
            silence_ms,
            names: Vec::new(),
            muted: false,
            flag: false,
            utt: None,
            utt_seq: 0,
            shown: None,
            now_ms,
        }
    }

    fn line(&mut self, s: String) {
        // A closed stdout means nobody listens any more; the stdin EOF ends the ear.
        let _ = writeln!(self.out, "{s}");
        let _ = self.out.flush();
    }

    fn base(t: &str) -> Obj {
        Obj::new().int("v", 1).str("t", t)
    }

    pub fn error(&mut self, code: &str, message: &str) {
        let l = Self::base("voice.error").str("code", code).str("message", &cap(message)).end();
        self.line(l);
    }

    fn source_error(&mut self, e: SourceError) {
        match e {
            SourceError::NoDevice(m) => self.error("no_device", &m),
            SourceError::Io(m) => self.error("io", &m),
        }
    }

    fn show(&mut self, s: State) {
        if self.shown != Some(s) {
            self.shown = Some(s);
            let l = Self::base("voice.state").str("state", s.as_str()).end();
            self.line(l);
        }
    }

    /// Re-sends the current state even when unchanged: the answer to a refused command.
    fn reshow(&mut self) {
        self.shown = None;
        self.show(self.state());
    }

    pub fn state(&self) -> State {
        if self.speaker.is_speaking() {
            return State::Speaking;
        }
        if self.muted {
            return State::Muted;
        }
        match &self.utt {
            Some(u) if u.paused => State::Pause,
            Some(_) => State::Listening,
            None if self.source.is_open() => State::Armed,
            None => State::Off,
        }
    }

    fn settle(&mut self) {
        let s = self.state();
        self.show(s);
    }

    pub fn start(&mut self) {
        self.settle();
    }

    fn open(&mut self) -> bool {
        match self.source.open() {
            Ok(()) => true,
            Err(e) => {
                self.source_error(e);
                false
            }
        }
    }

    pub fn handle(&mut self, cmd: Cmd) -> Flow {
        match cmd {
            Cmd::Arm => {
                if self.muted {
                    self.reshow();
                } else if self.open() {
                    self.settle();
                }
            }
            Cmd::Listen { lang } => {
                if self.muted {
                    self.reshow();
                } else if self.utt.is_none() && self.open() {
                    self.settle();
                    self.utt_seq += 1;
                    let clock = self.source.clock_ms();
                    self.recog.begin(&lang, clock);
                    self.utt = Some(Utterance {
                        id: self.utt_seq,
                        lang,
                        start: (self.now_ms)(),
                        listen_clock: clock,
                        ep: Endpointer::new(self.silence_ms),
                        paused: false,
                        next_level: LEVEL_EVERY_MS,
                        peak: 0.0,
                    });
                    self.settle();
                }
            }
            Cmd::Stop => {
                if self.utt.is_some() {
                    self.finish(Reason::Stop);
                }
            }
            Cmd::Cancel => {
                if self.utt.take().is_some() {
                    self.settle();
                }
            }
            Cmd::Mute(true) => {
                self.utt = None;
                self.source.close();
                self.muted = true;
                self.settle();
            }
            Cmd::Mute(false) => {
                if self.flag {
                    self.reshow();
                } else if self.muted {
                    self.muted = false;
                    self.open();
                    self.settle();
                }
            }
            Cmd::Say { id, text } => {
                if json::escaped_len(&id) > FIELD_ROOM {
                    self.error("bad_command", "say id too long to fit a line");
                    return Flow::Go;
                }
                if let Err(e) = self.speaker.say(&id, &text) {
                    self.error("bad_command", &e);
                    return Flow::Go;
                }
                self.settle();
                self.pump_speech();
            }
            Cmd::Hush => {
                for id in self.speaker.hush() {
                    self.said(&id);
                }
                self.settle();
            }
            Cmd::Vocab(names) => self.names = names,
            Cmd::Quit => return Flow::Quit,
        }
        Flow::Go
    }

    /// The CLI mute flag was raised or removed. Raised, it mutes and outranks
    /// stdin; removed, it only stops refusing a stdin unmute and reopens nothing.
    pub fn set_mute_flag(&mut self, on: bool) {
        self.flag = on;
        if on {
            self.handle(Cmd::Mute(true));
        }
    }

    fn said(&mut self, id: &str) {
        let l = Self::base("voice.said").str("id", &cap(id)).end();
        self.line(l);
    }

    pub fn is_speaking(&self) -> bool {
        self.speaker.is_speaking()
    }

    pub fn pump_speech(&mut self) {
        for d in self.speaker.poll() {
            match d {
                Said::Done(id) => self.said(&id),
                Said::Failed(id, msg) => {
                    self.error("no_device", &format!("OS voice: {msg}"));
                    self.said(&id);
                }
            }
        }
        self.settle();
    }

    fn finish(&mut self, reason: Reason) {
        let u = match self.utt.take() {
            Some(u) => u,
            None => return,
        };
        self.show(State::Writing);
        let text = text::clean_final(&self.recog.text(), &u.lang, &self.names);
        let l = Self::base("voice.final")
            .str("utt", &format!("u{}", u.id))
            .str("text", &cap(&text))
            .str("lang", &u.lang)
            .str("engine", self.recog.engine())
            .int("start", u.start)
            .str("reason", reason.as_str())
            .end();
        self.line(l);
        self.settle();
    }

    /// Processes one frame. False when there is nothing to do right now
    /// (not listening, speaking, or the source has no frame).
    pub fn step_audio(&mut self) -> bool {
        if self.utt.is_none() || self.speaker.is_speaking() || !self.source.is_open() {
            return false;
        }
        let frame = match self.source.next_frame() {
            Ok(Some(f)) => f,
            Ok(None) => return false,
            Err(e) => {
                self.utt = None;
                self.source.close();
                self.source_error(e);
                self.settle();
                return false;
            }
        };
        let new_words = self.recog.feed(&frame.samples, frame.end_ms);
        if !new_words.is_empty() {
            let u = self.utt.as_ref().unwrap().id;
            let text = self.recog.text();
            let l = Self::base("voice.partial").str("utt", &format!("u{u}")).str("text", &cap(&text)).end();
            self.line(l);
        }
        let speech = audio::is_speech(&frame.samples);
        let level = audio::rms(&frame.samples);
        let u = self.utt.as_mut().unwrap();
        let rel = frame.end_ms.saturating_sub(u.listen_clock);
        u.peak = u.peak.max(level);
        let mut level_line = None;
        if rel >= u.next_level {
            // Scaled so ordinary speech reaches the upper half of the meter.
            level_line = Some((u.peak * 4.0).min(1.0));
            u.peak = 0.0;
            u.next_level = (rel / LEVEL_EVERY_MS + 1) * LEVEL_EVERY_MS;
        }
        let step = u.ep.frame(rel, speech, !new_words.is_empty());
        if let Some(x) = level_line {
            let l = Self::base("voice.level").num2("level", x).end();
            self.line(l);
        }
        match step {
            Step::None => {}
            Step::Pause => {
                self.utt.as_mut().unwrap().paused = true;
                self.settle();
            }
            Step::Resume => {
                self.utt.as_mut().unwrap().paused = false;
                self.settle();
            }
            Step::End(r) => self.finish(r),
        }
        true
    }

    /// Ends the ear because its lease is lost: one `io` error, then `off`
    /// even if `off` was the last state shown.
    pub fn lost(&mut self, message: &str) {
        self.error("io", message);
        self.shown = None;
        self.shutdown();
    }

    /// Ends the ear: speech stops, the utterance is dropped, the source closes.
    pub fn shutdown(&mut self) {
        self.speaker.hush();
        self.utt = None;
        self.source.close();
        self.muted = false;
        self.flag = false;
        self.show(State::Off);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::Frame;
    use crate::recog::TranscriptRecognizer;
    use crate::speak::SpeakerKind;
    use std::cell::RefCell;
    use std::rc::Rc;

    /// A scripted source: `ms` of loud or quiet audio, then nothing.
    struct Fake {
        plan: Vec<(u64, bool)>,
        clock: u64,
        open: bool,
        opens: Rc<RefCell<u32>>,
    }

    impl Source for Fake {
        fn open(&mut self) -> Result<(), SourceError> {
            *self.opens.borrow_mut() += 1;
            self.open = true;
            Ok(())
        }
        fn close(&mut self) {
            self.open = false;
        }
        fn is_open(&self) -> bool {
            self.open
        }
        fn next_frame(&mut self) -> Result<Option<Frame>, SourceError> {
            let mut t = 0;
            for &(ms, loud) in &self.plan {
                if self.clock < t + ms {
                    self.clock += 20;
                    let v = if loud { 8000 } else { 0 };
                    return Ok(Some(Frame { samples: vec![v; 320], end_ms: self.clock }));
                }
                t += ms;
            }
            Ok(None)
        }
        fn clock_ms(&self) -> u64 {
            self.clock
        }
    }

    fn ear(plan: Vec<(u64, bool)>, transcript: &str) -> (Ear<Vec<u8>>, Rc<RefCell<u32>>) {
        let opens = Rc::new(RefCell::new(0));
        let src = Fake { plan, clock: 0, open: false, opens: opens.clone() };
        let e = Ear::new(
            Vec::new(),
            Box::new(src),
            Box::new(TranscriptRecognizer::parse(transcript).unwrap()),
            Speaker::new(SpeakerKind::Log),
            1200,
            || 1_700_000_000_000,
        );
        (e, opens)
    }

    fn drain(e: &mut Ear<Vec<u8>>) {
        while e.step_audio() {}
    }

    fn lines(e: &Ear<Vec<u8>>) -> Vec<String> {
        String::from_utf8(e.out.clone()).unwrap().lines().map(str::to_string).collect()
    }

    #[test]
    fn exact_lines_of_one_utterance() {
        let (mut e, _) = ear(vec![(300, true), (1300, false)], "100 hallo\n");
        e.start();
        e.handle(Cmd::Listen { lang: "de".into() });
        drain(&mut e);
        e.shutdown();
        let got: Vec<String> = lines(&e).into_iter().collect();
        assert_eq!(
            got,
            vec![
                r#"{"v":1,"t":"voice.state","state":"off"}"#,
                r#"{"v":1,"t":"voice.state","state":"armed"}"#,
                r#"{"v":1,"t":"voice.state","state":"listening"}"#,
                r#"{"v":1,"t":"voice.level","level":0.98}"#,
                r#"{"v":1,"t":"voice.partial","utt":"u1","text":"hallo"}"#,
                r#"{"v":1,"t":"voice.level","level":0.98}"#,
                r#"{"v":1,"t":"voice.level","level":0.98}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.state","state":"pause"}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.level","level":0}"#,
                r#"{"v":1,"t":"voice.state","state":"writing"}"#,
                r#"{"v":1,"t":"voice.final","utt":"u1","text":"hallo","lang":"de","engine":"file","start":1700000000000,"reason":"silence"}"#,
                r#"{"v":1,"t":"voice.state","state":"armed"}"#,
                r#"{"v":1,"t":"voice.state","state":"off"}"#,
            ]
        );
    }

    #[test]
    fn nothing_is_heard_while_speaking() {
        let (mut e, _) = ear(vec![(2000, true)], "100 a\n");
        e.start();
        e.handle(Cmd::Listen { lang: "en".into() });
        e.speaker.say("x", "One.").unwrap();
        assert!(!e.step_audio(), "half duplex: no frame while speaking");
        e.pump_speech();
        assert!(e.step_audio());
    }

    #[test]
    fn mute_closes_and_listen_while_muted_only_repeats_the_state() {
        let (mut e, opens) = ear(vec![(2000, true)], "");
        e.start();
        e.handle(Cmd::Arm);
        assert_eq!(*opens.borrow(), 1);
        e.handle(Cmd::Mute(true));
        assert!(!e.source.is_open());
        e.handle(Cmd::Listen { lang: "en".into() });
        e.handle(Cmd::Arm);
        assert_eq!(*opens.borrow(), 1, "muted never opens the source");
        assert!(!e.step_audio());
        let l = lines(&e);
        assert_eq!(l.iter().filter(|x| x.contains("muted")).count(), 3);
        e.handle(Cmd::Mute(false));
        assert_eq!(*opens.borrow(), 2);
        assert_eq!(e.state(), State::Armed);
    }

    #[test]
    fn the_flag_outranks_a_stdin_unmute() {
        let (mut e, opens) = ear(vec![(2000, true)], "");
        e.start();
        e.set_mute_flag(true);
        e.handle(Cmd::Mute(false));
        e.handle(Cmd::Listen { lang: "en".into() });
        e.handle(Cmd::Arm);
        assert_eq!(*opens.borrow(), 0);
        assert_eq!(e.state(), State::Muted);
        e.set_mute_flag(false);
        assert_eq!(*opens.borrow(), 0, "removing the flag reopens nothing");
        assert_eq!(e.state(), State::Muted);
        e.handle(Cmd::Mute(false));
        assert_eq!(*opens.borrow(), 1);
        assert_eq!(e.state(), State::Armed);
    }

    #[test]
    fn a_removed_flag_alone_never_unmutes() {
        let (mut e, opens) = ear(vec![(2000, true)], "");
        e.start();
        e.handle(Cmd::Arm);
        e.set_mute_flag(true);
        e.set_mute_flag(false);
        e.handle(Cmd::Arm);
        e.handle(Cmd::Listen { lang: "en".into() });
        assert_eq!(*opens.borrow(), 1);
        assert_eq!(e.state(), State::Muted);
        assert!(!lines(&e).iter().skip_while(|l| !l.contains("muted")).any(|l| l.contains("armed")));
    }

    #[test]
    fn every_line_fits_the_byte_limit() {
        let word = "€".repeat(4000);
        let (mut e, _) = ear(vec![(300, true), (1300, false)], &format!("100 {word}\n120 {word}\n"));
        e.start();
        e.handle(Cmd::Listen { lang: "en".into() });
        drain(&mut e);
        e.error("io", &"\u{1}".repeat(4000));
        e.handle(Cmd::Say { id: "€".repeat(4000), text: "Ja.".into() });
        let l = lines(&e);
        assert!(l.iter().all(|x| x.len() <= json::LINE_MAX), "{:?}", l.iter().map(String::len).max());
        assert!(l.iter().any(|x| x.contains("voice.final")));
        assert!(!l.iter().any(|x| x.contains("voice.said")));
    }

    #[test]
    fn mute_drops_a_running_utterance_without_a_final() {
        let (mut e, _) = ear(vec![(2000, true)], "100 a\n");
        e.start();
        e.handle(Cmd::Listen { lang: "en".into() });
        drain(&mut e);
        e.handle(Cmd::Mute(true));
        assert!(!lines(&e).iter().any(|l| l.contains("voice.final")));
    }

    #[test]
    fn levels_are_at_most_ten_per_second_of_audio() {
        let (mut e, _) = ear(vec![(10_000, true)], "");
        e.start();
        e.handle(Cmd::Listen { lang: "en".into() });
        drain(&mut e);
        let n = lines(&e).iter().filter(|l| l.contains("voice.level")).count();
        assert!(n <= 100 && n >= 99, "{n}");
    }

    #[test]
    fn a_second_utterance_gets_the_next_id() {
        let (mut e, _) = ear(vec![(300, true), (1300, false), (300, true), (1300, false)], "100 a\n1700 b\n");
        e.start();
        e.handle(Cmd::Listen { lang: "en".into() });
        drain(&mut e);
        e.handle(Cmd::Listen { lang: "en".into() });
        drain(&mut e);
        let finals: Vec<String> = lines(&e).into_iter().filter(|l| l.contains("voice.final")).collect();
        assert_eq!(finals.len(), 2);
        assert!(finals[0].contains(r#""utt":"u1","text":"a""#));
        assert!(finals[1].contains(r#""utt":"u2","text":"b""#));
    }
}
