//! When an utterance ends. All times are on the audio clock, relative to listen.

pub const DEFAULT_SILENCE_MS: u64 = 1200;
pub const NO_WORD_MS: u64 = 60_000;
pub const MAX_MS: u64 = 600_000;
/// Silence after speech shorter than this is a gap between words, not a pause.
pub const PAUSE_AFTER_MS: u64 = 250;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Reason {
    Silence,
    Stop,
    HardStop,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::Silence => "silence",
            Reason::Stop => "stop",
            Reason::HardStop => "hard_stop",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Step {
    None,
    Pause,
    Resume,
    End(Reason),
}

pub struct Endpointer {
    silence_ms: u64,
    speech_seen: bool,
    last_speech: u64,
    last_word: u64,
    paused: bool,
}

impl Endpointer {
    pub fn new(silence_ms: u64) -> Endpointer {
        Endpointer { silence_ms, speech_seen: false, last_speech: 0, last_word: 0, paused: false }
    }

    /// One frame ending at `at` ms after listen started.
    pub fn frame(&mut self, at: u64, speech: bool, new_words: bool) -> Step {
        if new_words {
            self.last_word = at;
        }
        if at >= MAX_MS || at.saturating_sub(self.last_word) >= NO_WORD_MS {
            return Step::End(Reason::HardStop);
        }
        if speech {
            self.speech_seen = true;
            self.last_speech = at;
            if self.paused {
                self.paused = false;
                return Step::Resume;
            }
            return Step::None;
        }
        if !self.speech_seen {
            return Step::None;
        }
        let quiet = at - self.last_speech;
        if quiet >= self.silence_ms {
            return Step::End(Reason::Silence);
        }
        if !self.paused && quiet >= PAUSE_AFTER_MS.min(self.silence_ms) {
            self.paused = true;
            return Step::Pause;
        }
        Step::None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs 20 ms frames; `speech(t)` and `word(t)` describe the audio.
    fn run(ep: &mut Endpointer, until: u64, speech: impl Fn(u64) -> bool, word: impl Fn(u64) -> bool) -> Vec<(u64, Step)> {
        let mut out = Vec::new();
        let mut t = 20;
        while t <= until {
            let s = ep.frame(t, speech(t), word(t));
            if s != Step::None {
                out.push((t, s));
                if matches!(s, Step::End(_)) {
                    break;
                }
            }
            t += 20;
        }
        out
    }

    #[test]
    fn silence_after_speech_ends_with_a_pause_first() {
        let mut ep = Endpointer::new(1200);
        let steps = run(&mut ep, 10_000, |t| t <= 1000, |t| t == 200);
        assert_eq!(steps, vec![(1260, Step::Pause), (2200, Step::End(Reason::Silence))]);
    }

    #[test]
    fn speech_after_a_short_gap_resumes() {
        let mut ep = Endpointer::new(1200);
        let steps = run(&mut ep, 10_000, |t| t <= 1000 || (1600..=2000).contains(&t), |t| t == 200);
        assert_eq!(
            steps,
            vec![
                (1260, Step::Pause),
                (1600, Step::Resume),
                (2260, Step::Pause),
                (3200, Step::End(Reason::Silence))
            ]
        );
    }

    #[test]
    fn no_speech_and_no_word_is_a_hard_stop_at_sixty_seconds() {
        let mut ep = Endpointer::new(1200);
        assert_eq!(run(&mut ep, 100_000, |_| false, |_| false), vec![(60_000, Step::End(Reason::HardStop))]);
    }

    #[test]
    fn noise_without_words_is_a_hard_stop_sixty_seconds_after_the_last_word() {
        let mut ep = Endpointer::new(1200);
        let steps = run(&mut ep, 200_000, |_| true, |t| t == 5000);
        assert_eq!(steps, vec![(65_000, Step::End(Reason::HardStop))]);
    }

    #[test]
    fn ten_minutes_in_all_is_a_hard_stop() {
        let mut ep = Endpointer::new(1200);
        let steps = run(&mut ep, 700_000, |_| true, |t| t % 10_000 == 0);
        assert_eq!(steps, vec![(600_000, Step::End(Reason::HardStop))]);
    }

    #[test]
    fn the_silence_limit_is_configurable() {
        let mut ep = Endpointer::new(400);
        let steps = run(&mut ep, 10_000, |t| t <= 1000, |t| t == 200);
        assert_eq!(steps, vec![(1260, Step::Pause), (1400, Step::End(Reason::Silence))]);
        let mut ep = Endpointer::new(100);
        let steps = run(&mut ep, 10_000, |t| t <= 1000, |_| false);
        assert_eq!(steps, vec![(1100, Step::End(Reason::Silence))]);
    }

    #[test]
    fn reasons_are_named_as_in_the_contract() {
        assert_eq!(Reason::Silence.as_str(), "silence");
        assert_eq!(Reason::Stop.as_str(), "stop");
        assert_eq!(Reason::HardStop.as_str(), "hard_stop");
    }
}
