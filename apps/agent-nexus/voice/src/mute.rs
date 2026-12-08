//! The CLI's mute flag, `<dir>/mute`: present means muted. The ear only looks
//! at it, once per heartbeat, and the flag can only add a mute: its removal
//! reopens nothing, since any process of the user can delete the file. Only a
//! stdin `mute off`, sent while no flag exists, unmutes.

use crate::lease::BEAT_MS;
use crate::store::Store;

pub const FILE: &str = "mute";

/// Anything at the path mutes, whatever it is; it is never opened or read.
pub fn flag(store: &Store) -> bool {
    store.occupied(FILE)
}

pub struct MuteFlag {
    last: Option<bool>,
    next_check: u64,
}

impl Default for MuteFlag {
    fn default() -> Self {
        Self::new()
    }
}

impl MuteFlag {
    pub fn new() -> MuteFlag {
        MuteFlag { last: None, next_check: 0 }
    }

    /// The flag's change since the last look (the first look reports only a
    /// raised flag). Looks at most once per beat.
    pub fn poll(&mut self, store: &Store, now: u64) -> Option<bool> {
        if now < self.next_check {
            return None;
        }
        self.next_check = now + BEAT_MS;
        self.look(store)
    }

    /// Looks now, whatever the beat: a stdin unmute must see a flag raised
    /// since the last beat.
    pub fn look(&mut self, store: &Store) -> Option<bool> {
        let on = flag(store);
        let prev = self.last.replace(on);
        match prev {
            None => on.then_some(true),
            Some(p) if p != on => Some(on),
            Some(_) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{plant, scratch, wipe};

    #[test]
    fn reports_changes_only_and_at_most_once_per_beat() {
        let d = scratch("mute-flag");
        let s = Store::new(&d);
        s.ensure_dir().unwrap();
        let mut m = MuteFlag::new();
        assert_eq!(m.poll(&s, 1_000), None, "no flag at start: nothing to undo");
        s.create_new(FILE, b"on").unwrap();
        assert_eq!(m.poll(&s, 1_500), None, "not a beat yet");
        assert_eq!(m.poll(&s, 2_000), Some(true));
        assert_eq!(m.poll(&s, 3_000), None, "unchanged");
        s.remove(FILE).unwrap();
        assert_eq!(m.poll(&s, 4_000), Some(false));
        assert_eq!(m.poll(&s, 5_000), None);
        wipe(&d);
    }

    #[test]
    fn a_flag_present_at_start_mutes() {
        let d = scratch("mute-flag-start");
        let s = Store::new(&d);
        s.ensure_dir().unwrap();
        s.create_new(FILE, b"on").unwrap();
        assert_eq!(MuteFlag::new().poll(&s, 0), Some(true));
        wipe(&d);
    }

    /// `flag` in a thread, so a look that stalls fails the test instead of hanging it.
    fn look_within_a_second(s: &Store) -> bool {
        let dir = s.dir().to_path_buf();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(flag(&Store::new(&dir)));
        });
        rx.recv_timeout(std::time::Duration::from_secs(1)).expect("the look at the flag stalled")
    }

    #[test]
    fn anything_at_the_path_mutes_and_nothing_is_opened() {
        let d = scratch("mute-kinds");
        let s = Store::new(&d);
        s.ensure_dir().unwrap();
        assert!(!look_within_a_second(&s));
        plant::bytes(&d.join(FILE), &[0xff, 0xfe, 0x00, 0xc3]);
        assert!(look_within_a_second(&s), "a flag that is not UTF-8 mutes, as the CLI reports it");
        plant::gone(&d.join(FILE));
        plant::dir(&d.join(FILE));
        assert!(look_within_a_second(&s), "a directory named mute mutes");
        plant::gone(&d.join(FILE));
        wipe(&d);
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_or_a_link_at_the_path_mutes_without_stalling() {
        let d = scratch("mute-special");
        let s = Store::new(&d);
        s.ensure_dir().unwrap();
        let st = std::process::Command::new("mkfifo").arg(d.join(FILE)).status().unwrap();
        assert!(st.success());
        assert!(look_within_a_second(&s), "a FIFO mutes and is never opened");
        plant::gone(&d.join(FILE));
        plant::link(&d.join("nowhere"), &d.join(FILE));
        assert!(look_within_a_second(&s), "a dangling link mutes");
        plant::gone(&d.join(FILE));
        plant::link(&d, &d.join(FILE));
        assert!(look_within_a_second(&s), "a link to a directory mutes");
        wipe(&d);
    }
}
