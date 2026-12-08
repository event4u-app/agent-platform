//! Speech out: the OS voice, one sentence at a time so `hush` stops promptly.
//! What may be spoken (quiet hours, code, secrets) is the app's decision.

use std::collections::VecDeque;
use std::io::Write;
use std::process::{Child, Command, Stdio};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SpeakerKind {
    Os,
    Log,
}

/// Control characters become spaces; `[[ ]]` would be speech commands to `say`.
pub fn sanitize(text: &str) -> String {
    let s: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    s.replace("[[", " ").replace("]]", " ")
}

pub fn sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = text.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        cur.push(c);
        let end = matches!(c, '.' | '!' | '?' | '…' | ';')
            && chars.get(i + 1).map(|n| n.is_whitespace()).unwrap_or(true);
        if end || c == '\n' {
            let t = cur.trim();
            if !t.is_empty() {
                out.push(t.to_string());
            }
            cur.clear();
        }
    }
    let t = cur.trim();
    if !t.is_empty() {
        out.push(t.to_string());
    }
    out
}

pub enum Said {
    Done(String),
    Failed(String, String),
}

struct Job {
    id: String,
    left: VecDeque<String>,
}

pub struct Speaker {
    kind: SpeakerKind,
    jobs: VecDeque<Job>,
    child: Option<Child>,
}

/// Sentences waiting to be spoken, across all `say`s; more are refused.
pub const MAX_QUEUED_SENTENCES: usize = 32;

/// An absolute path: a `say` found on PATH could be anyone's program.
const SAY: &str = "/usr/bin/say";

/// The text goes in on stdin, never as an argument, and never through a shell.
fn os_voice_command() -> Command {
    let mut c = Command::new(SAY);
    c.args(["-f", "-"]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
    c
}

fn os_voice(sentence: &str) -> std::io::Result<Child> {
    if !cfg!(target_os = "macos") {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "no OS voice on this platform"));
    }
    let mut child = os_voice_command().spawn()?;
    if let Some(mut w) = child.stdin.take() {
        let _ = w.write_all(sentence.as_bytes());
    }
    Ok(child)
}

impl Speaker {
    pub fn new(kind: SpeakerKind) -> Speaker {
        Speaker { kind, jobs: VecDeque::new(), child: None }
    }

    pub fn is_speaking(&self) -> bool {
        !self.jobs.is_empty()
    }

    /// Queues `text` as id `id`; refused whole when its sentences do not fit the queue.
    pub fn say(&mut self, id: &str, text: &str) -> Result<(), String> {
        let left: VecDeque<String> = sentences(&sanitize(text)).into();
        let queued: usize = self.jobs.iter().map(|j| j.left.len()).sum();
        if queued + left.len() > MAX_QUEUED_SENTENCES {
            return Err(format!(
                "speech queue full: {queued} sentences waiting, {} more would pass {MAX_QUEUED_SENTENCES}",
                left.len()
            ));
        }
        self.jobs.push_back(Job { id: id.to_string(), left });
        Ok(())
    }

    /// Moves speech along; returns the ids that finished.
    pub fn poll(&mut self) -> Vec<Said> {
        let mut done = Vec::new();
        loop {
            if let Some(c) = self.child.as_mut() {
                match c.try_wait() {
                    Ok(None) => return done,
                    _ => self.child = None,
                }
            }
            let job = match self.jobs.front_mut() {
                Some(j) => j,
                None => return done,
            };
            match job.left.pop_front() {
                None => {
                    let j = self.jobs.pop_front().unwrap();
                    done.push(Said::Done(j.id));
                }
                Some(sentence) => match self.kind {
                    SpeakerKind::Log => eprintln!("say: {sentence}"),
                    SpeakerKind::Os => match os_voice(&sentence) {
                        Ok(c) => self.child = Some(c),
                        Err(e) => {
                            let j = self.jobs.pop_front().unwrap();
                            done.push(Said::Failed(j.id, e.to_string()));
                        }
                    },
                },
            }
        }
    }

    /// Stops speaking now; returns every id that will not be spoken further.
    pub fn hush(&mut self) -> Vec<String> {
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        self.jobs.drain(..).map(|j| j.id).collect()
    }
}

impl Drop for Speaker {
    fn drop(&mut self) {
        self.hush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_on_sentence_ends() {
        assert_eq!(
            sentences("First. Second one? Third! v1.2 stays\nnext line"),
            vec!["First.", "Second one?", "Third!", "v1.2 stays", "next line"]
        );
        assert!(sentences("   ").is_empty());
    }

    #[test]
    fn strips_control_characters_and_speech_commands() {
        assert_eq!(sanitize("a\u{1b}[31mb\u{7}c"), "a [31mb c");
        assert_eq!(sanitize("[[volm 0]]hi"), " volm 0 hi");
    }

    #[test]
    fn log_speaker_finishes_jobs_in_order() {
        let mut s = Speaker::new(SpeakerKind::Log);
        s.say("a", "One. Two.").unwrap();
        s.say("b", "").unwrap();
        assert!(s.is_speaking());
        let ids: Vec<String> = s
            .poll()
            .into_iter()
            .map(|d| match d {
                Said::Done(id) => id,
                Said::Failed(id, _) => panic!("{id} failed"),
            })
            .collect();
        assert_eq!(ids, vec!["a", "b"]);
        assert!(!s.is_speaking());
    }

    /// The voice is never looked up on PATH: on macOS it is an absolute path,
    /// and elsewhere nothing is run at all (`/usr/bin/say` has no drive on
    /// Windows, so it is not absolute there and must never be spawned).
    #[test]
    fn the_os_voice_is_an_absolute_program_path() {
        if cfg!(target_os = "macos") {
            let c = os_voice_command();
            assert!(std::path::Path::new(c.get_program()).is_absolute(), "{:?}", c.get_program());
        } else {
            let e = os_voice("hello").err().expect("an OS voice was spawned off macOS");
            assert_eq!(e.kind(), std::io::ErrorKind::NotFound);
        }
    }

    #[test]
    fn the_queue_is_bounded_and_refuses_whole_says() {
        let mut s = Speaker::new(SpeakerKind::Log);
        for i in 0..MAX_QUEUED_SENTENCES {
            s.say(&i.to_string(), "One.").unwrap();
        }
        assert!(s.say("x", "One more.").is_err());
        assert_eq!(s.hush().len(), MAX_QUEUED_SENTENCES);
        let too_many = "A. ".repeat(MAX_QUEUED_SENTENCES + 1);
        assert!(s.say("y", &too_many).is_err());
        assert!(!s.is_speaking());
        s.say("z", &"A. ".repeat(MAX_QUEUED_SENTENCES)).unwrap();
    }

    #[test]
    fn hush_drops_everything_queued() {
        let mut s = Speaker::new(SpeakerKind::Log);
        s.say("a", "One.").unwrap();
        s.say("b", "Two.").unwrap();
        assert_eq!(s.hush(), vec!["a", "b"]);
        assert!(!s.is_speaking());
        assert!(s.poll().is_empty());
    }
}
