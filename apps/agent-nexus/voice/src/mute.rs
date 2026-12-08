//! The CLI's mute flag, `<dir>/mute`: present means muted. The ear only reads
//! it, once per heartbeat, and acts on a change of the flag alone, so a mute or
//! unmute the app sends on stdin is not undone by a flag that did not move.

use crate::lease::BEAT_MS;
use crate::store::Store;

pub const FILE: &str = "mute";

/// Any readable file counts: a flag the CLI is still writing must already mute.
pub fn flag(store: &Store) -> bool {
    store.read(FILE).is_ok()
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

    /// The mute to apply now, when the flag changed since the last look (the
    /// first look reports only a raised flag). Looks at most once per beat.
    pub fn poll(&mut self, store: &Store, now: u64) -> Option<bool> {
        if now < self.next_check {
            return None;
        }
        self.next_check = now + BEAT_MS;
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
    use crate::store::{scratch, wipe};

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
}
