//! One ear per user. Ownership is an exclusive advisory lock on
//! `<dir>/owner.lock`, held for the ear's whole life and released by the OS
//! when the process dies, so a live owner is never taken over and a dead one
//! is replaced at once. `<dir>/owner.json` is the readable record of the
//! owner, refreshed every second; it decides nothing.

use crate::json::{self, Obj};
use crate::store::Store;
use std::fs::{File, TryLockError};
use std::time::{SystemTime, UNIX_EPOCH};

pub const FILE: &str = "owner.json";
pub const LOCK: &str = "owner.lock";
pub const BEAT_MS: u64 = 1000;
/// Readers (the app, the CLI) count a record whose beat is older than this as
/// dead; the ear itself trusts only the lock.
pub const STALE_MS: u64 = 5000;

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Owner {
    pub pid: u64,
    pub kind: String,
    pub since: u64,
    pub beat: u64,
}

impl Owner {
    pub fn to_json(&self) -> String {
        Obj::new()
            .int("pid", self.pid)
            .str("kind", &self.kind)
            .int("since", self.since)
            .int("beat", self.beat)
            .end()
    }

    /// The shape `voice.error` names the owner in: the lease as read.
    pub fn public_json(&self) -> String {
        self.to_json()
    }

    pub fn parse(s: &str) -> Option<Owner> {
        let v = json::parse(s).ok()?;
        let num = |k: &str| v.get(k).and_then(|x| x.as_f64()).filter(|n| *n >= 0.0).map(|n| n as u64);
        Some(Owner {
            pid: num("pid")?,
            kind: match v.get("kind")?.as_str()? {
                k @ ("app" | "cli") => k.to_string(),
                _ => "unknown".to_string(),
            },
            since: num("since")?,
            beat: num("beat")?,
        })
    }
}

#[derive(Debug)]
pub enum Take {
    Taken(Lease),
    Busy(Owner),
}

pub struct Lease {
    store: Store,
    pub owner: Owner,
    last_beat: u64,
    /// Holding this open keeps the lock; dropping it releases ownership.
    _lock: File,
}

impl std::fmt::Debug for Lease {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Lease").field("owner", &self.owner).finish()
    }
}

fn unknown(now: u64) -> Owner {
    Owner { pid: 0, kind: "unknown".into(), since: 0, beat: now }
}

/// The record of a live owner; it may still be writing it right after locking.
fn record_of_holder(store: &Store, now: u64) -> Owner {
    for _ in 0..10 {
        if let Some(o) = store.read(FILE).ok().as_deref().and_then(Owner::parse) {
            return o;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    unknown(now)
}

pub fn take(store: Store, pid: u64, kind: &str) -> Result<Take, String> {
    take_at(store, pid, kind, now_ms())
}

pub fn take_at(store: Store, pid: u64, kind: &str, now: u64) -> Result<Take, String> {
    store.ensure_dir().map_err(|e| e.to_string())?;
    let lock = store.open_lock(LOCK).map_err(|e| e.to_string())?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return Ok(Take::Busy(record_of_holder(&store, now))),
        Err(TryLockError::Error(e)) => return Err(e.to_string()),
    }
    let me = Owner { pid, kind: kind.to_string(), since: now, beat: now };
    store.replace(FILE, me.to_json().as_bytes()).map_err(|e| e.to_string())?;
    Ok(Take::Taken(Lease { store, owner: me, last_beat: now, _lock: lock }))
}

impl Lease {
    /// Refreshes the record once a second; cheap to call more often. A record
    /// replaced or removed by someone else is simply written again.
    pub fn tick(&mut self, now: u64) {
        if now.saturating_sub(self.last_beat) < BEAT_MS {
            return;
        }
        self.last_beat = now;
        self.owner.beat = now;
        let _ = self.store.replace(FILE, self.owner.to_json().as_bytes());
    }

    /// Removes the record, then lets go of the lock. The lock file stays: removing
    /// it would let a waiter lock an unlinked file while a newcomer locks a new one.
    pub fn release(self) {
        let _ = self.store.remove(FILE);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{scratch, wipe};
    use std::path::PathBuf;

    fn dir(tag: &str) -> PathBuf {
        scratch(&format!("lease-{tag}"))
    }

    fn taken(t: Take) -> Lease {
        match t {
            Take::Taken(l) => l,
            Take::Busy(o) => panic!("busy: {o:?}"),
        }
    }

    #[test]
    fn second_taker_sees_the_owner() {
        let d = dir("busy");
        let a = taken(take_at(Store::new(&d), 11, "app", 1_000_000).unwrap());
        match take_at(Store::new(&d), 22, "cli", 1_002_000).unwrap() {
            Take::Busy(o) => {
                assert_eq!((o.pid, o.kind.as_str(), o.since), (11, "app", 1_000_000));
            }
            Take::Taken(_) => panic!("two owners"),
        }
        a.release();
        assert!(!d.join(FILE).exists());
        assert!(d.join(LOCK).exists());
        wipe(&d);
    }

    #[test]
    fn a_held_lock_is_never_taken_over_however_old_the_record() {
        let d = dir("held");
        let _a = taken(take_at(Store::new(&d), 11, "app", 1_000_000).unwrap());
        assert!(matches!(take_at(Store::new(&d), 22, "cli", 1_000_000 + 3_600_000).unwrap(), Take::Busy(_)));
        wipe(&d);
    }

    #[test]
    fn a_released_lock_is_taken_at_once_whatever_the_record_says() {
        let d = dir("released");
        let a = taken(take_at(Store::new(&d), 11, "app", 1_000_000).unwrap());
        drop(a);
        Store::new(&d).replace(FILE, Owner { pid: 9, kind: "app".into(), since: 1_000_000, beat: 1_000_000 }.to_json().as_bytes())
            .unwrap();
        let b = taken(take_at(Store::new(&d), 22, "cli", 1_000_001).unwrap());
        assert_eq!(Owner::parse(&std::fs::read_to_string(d.join(FILE)).unwrap()).unwrap().pid, 22);
        b.release();
        wipe(&d);
    }

    #[test]
    fn beats_rewrite_the_record_even_after_a_forgery() {
        let d = dir("beat");
        let mut a = taken(take_at(Store::new(&d), 11, "app", 1_000_000).unwrap());
        a.tick(1_000_500);
        let on_disk = || Owner::parse(&std::fs::read_to_string(d.join(FILE)).unwrap()).unwrap();
        assert_eq!(on_disk().beat, 1_000_000, "not a beat yet");
        a.tick(1_004_000);
        assert_eq!(on_disk().beat, 1_004_000);
        Store::new(&d).replace(FILE, Owner { pid: 9, kind: "app".into(), since: 1, beat: 1 }.to_json().as_bytes()).unwrap();
        a.tick(1_005_000);
        assert_eq!(on_disk().pid, 11);
        a.release();
        wipe(&d);
    }

    #[test]
    fn racing_takers_never_both_win() {
        for round in 0..20 {
            let d = dir(&format!("race{round}"));
            Store::new(&d).ensure_dir().unwrap();
            let handles: Vec<_> = (0..8u64)
                .map(|i| {
                    let d = d.clone();
                    std::thread::spawn(move || match take_at(Store::new(&d), 100 + i, "cli", 1_000_000) {
                        Ok(Take::Taken(l)) => Some(l),
                        _ => None,
                    })
                })
                .collect();
            // Every winner is kept alive until all have tried.
            let winners: Vec<Lease> = handles.into_iter().filter_map(|h| h.join().unwrap()).collect();
            assert_eq!(winners.len(), 1, "round {round}");
            drop(winners);
            wipe(&d);
        }
    }

    #[test]
    fn a_record_with_a_foreign_kind_reads_as_unknown() {
        let o = Owner::parse(r#"{"pid":1,"kind":"x","since":2,"beat":3}"#).unwrap();
        assert_eq!(o.kind, "unknown");
    }
}
