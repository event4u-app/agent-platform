//! The recognizer side of the engine port.

/// Turns frames into words. `begin` starts an utterance at a source clock;
/// `feed` returns the words newly heard by that frame's end.
pub trait Recognizer {
    fn engine(&self) -> &'static str;
    fn begin(&mut self, lang: &str, clock_ms: u64);
    fn feed(&mut self, samples: &[i16], clock_ms: u64) -> Vec<String>;
    /// The utterance's words so far, raw (cleaning happens on the final).
    fn text(&self) -> String;
}

/// The file engine: a transcript of `<ms> <word>` lines. A word is heard once
/// the source clock passes its offset; words before `begin` are not heard.
pub struct TranscriptRecognizer {
    words: Vec<(u64, String)>,
    next: usize,
    heard: Vec<String>,
}

impl TranscriptRecognizer {
    pub fn parse(src: &str) -> Result<TranscriptRecognizer, String> {
        let mut words = Vec::new();
        for (i, line) in src.lines().enumerate() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let (ms, word) = line
                .split_once(char::is_whitespace)
                .ok_or_else(|| format!("transcript line {}: expected `<ms> <word>`", i + 1))?;
            let ms: u64 = ms.parse().map_err(|_| format!("transcript line {}: bad ms", i + 1))?;
            let word = word.trim();
            if word.is_empty() {
                return Err(format!("transcript line {}: no word", i + 1));
            }
            words.push((ms, word.to_string()));
        }
        words.sort_by_key(|w| w.0);
        Ok(TranscriptRecognizer { words, next: 0, heard: Vec::new() })
    }
}

impl Recognizer for TranscriptRecognizer {
    fn engine(&self) -> &'static str {
        "file"
    }

    fn begin(&mut self, _lang: &str, clock_ms: u64) {
        self.heard.clear();
        while self.next < self.words.len() && self.words[self.next].0 < clock_ms {
            self.next += 1;
        }
    }

    fn feed(&mut self, _samples: &[i16], clock_ms: u64) -> Vec<String> {
        let mut new = Vec::new();
        while self.next < self.words.len() && self.words[self.next].0 < clock_ms {
            new.push(self.words[self.next].1.clone());
            self.next += 1;
        }
        self.heard.extend(new.iter().cloned());
        new
    }

    fn text(&self) -> String {
        self.heard.join(" ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_arrive_when_the_clock_passes_them() {
        let mut r = TranscriptRecognizer::parse("100 open\r\n\n# note\n500 the  project\n").unwrap();
        r.begin("en", 0);
        assert!(r.feed(&[], 100).is_empty());
        assert_eq!(r.feed(&[], 120), vec!["open"]);
        assert_eq!(r.feed(&[], 600), vec!["the  project"]);
        assert_eq!(r.text(), "open the  project");
    }

    #[test]
    fn words_before_begin_are_not_heard_and_begin_resets() {
        let mut r = TranscriptRecognizer::parse("100 a\n300 b\n900 c").unwrap();
        r.begin("en", 200);
        assert_eq!(r.feed(&[], 400), vec!["b"]);
        r.begin("en", 400);
        assert_eq!(r.text(), "");
        assert_eq!(r.feed(&[], 1000), vec!["c"]);
    }

    #[test]
    fn bad_lines_are_refused() {
        for bad in ["x word", "100", "-5 w", "100 "] {
            assert!(TranscriptRecognizer::parse(bad).is_err(), "{bad:?}");
        }
    }
}
