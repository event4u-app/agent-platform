//! One ear per user. Ownership is an exclusive advisory lock on
//! `<dir>/owner.lock`, held for the ear's whole life and released by the OS
//! when the process dies, so a live owner is never taken over and a dead one
//! is replaced at once. `<dir>/owner.json` is the readable record of the
//! owner, refreshed every second; it decides nothing.

use crate::json::{self, Obj};
use crate::store::{self, Ident, Store};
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
    /// The dir and lock file this lease holds; a path that no longer leads to
    /// them ends the lease, so the ear never writes into what replaced them.
    dir_id: Ident,
    lock_id: Ident,
    /// Holding this open keeps the lock; dropping it releases ownership.
    _lock: File,
}

impl Drop for Lease {
    /// Closing the file alone does not release the lock while a process forked
    /// meanwhile still holds a copy of it (until that child execs); unlocking does.
    fn drop(&mut self) {
        let _ = self._lock.unlock();
    }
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
    let dir_id = store.dir_ident().map_err(|e| e.to_string())?;
    let lock = store.open_lock(LOCK).map_err(|e| e.to_string())?;
    let lock_id = store::ident_of_open(&lock).map_err(|e| e.to_string())?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return Ok(Take::Busy(record_of_holder(&store, now))),
        Err(TryLockError::Error(e)) => return Err(e.to_string()),
    }
    let me = Owner { pid, kind: kind.to_string(), since: now, beat: now };
    let lease = Lease { store, owner: me, last_beat: now, dir_id, lock_id, _lock: lock };
    lease.holds()?;
    lease.store.replace(FILE, lease.owner.to_json().as_bytes()).map_err(|e| e.to_string())?;
    Ok(Take::Taken(lease))
}

impl Lease {
    /// Whether `--dir` and its `owner.lock` are still the ones this lease
    /// locked. A dir renamed, deleted or replaced, or a lock file swapped,
    /// means another ear can lock beside this one, so the lease is over.
    pub fn holds(&self) -> Result<(), String> {
        let dir = self.store.dir().display();
        match self.store.dir_ident() {
            Ok(id) if id == self.dir_id => {}
            Ok(_) => return Err(format!("the voice dir {dir} was replaced while this ear ran; it stops")),
            Err(e) => return Err(format!("the voice dir {dir} was renamed or removed while this ear ran ({e}); it stops")),
        }
        match self.store.ident(LOCK) {
            Ok(id) if id == self.lock_id => Ok(()),
            Ok(_) => Err(format!("{LOCK} in {dir} was replaced while this ear ran; it stops")),
            Err(e) => Err(format!("{LOCK} in {dir} was removed while this ear ran ({e}); it stops")),
        }
    }

    /// Checks the lease and refreshes the record once a second; cheap to call
    /// more often. A record replaced or removed by someone else is simply
    /// written again. An error means the lease is lost and nothing was written.
    pub fn tick(&mut self, now: u64) -> Result<(), String> {
        if now.saturating_sub(self.last_beat) < BEAT_MS {
            return Ok(());
        }
        self.last_beat = now;
        self.holds()?;
        self.owner.beat = now;
        let _ = self.store.replace(FILE, self.owner.to_json().as_bytes());
        Ok(())
    }

    /// Removes the record, then lets go of the lock; a lost lease removes
    /// nothing, since its path now leads to someone else's dir. The lock file
    /// stays: removing it would let a waiter lock an unlinked file while a
    /// newcomer locks a new one.
    pub fn release(self) {
        if self.holds().is_ok() {
            let _ = self.store.remove(FILE);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{plant, scratch, wipe};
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

    /// A process forked while the lease is held shares the lock's open file
    /// description until it execs (another test spawning `mkfifo`, say, or the
    /// app starting a child). Dropping the lease still releases the lock.
    #[cfg(unix)]
    #[test]
    fn a_dropped_lease_is_released_while_a_forked_child_still_shares_the_lock() {
        use std::os::unix::process::CommandExt;
        let d = dir("forked");
        let a = taken(take_at(Store::new(&d), 11, "app", 1_000_000).unwrap());
        let forked = d.join("forked");
        let done = d.join("done");
        let (marker, release) = (forked.clone(), done.clone());
        // `spawn` returns only once the child exec'd, so it runs beside the drop. The child sits
        // between fork and exec, holding a copy of every fd, until the parent has tried to take
        // the lease again: never a set time the parent could oversleep.
        let spawner = std::thread::spawn(move || {
            let mut cmd = std::process::Command::new("true");
            unsafe {
                cmd.pre_exec(move || {
                    plant::bytes(&marker, b"");
                    let end = std::time::Instant::now() + std::time::Duration::from_secs(30);
                    while !release.exists() && std::time::Instant::now() < end {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Ok(())
                });
            }
            cmd.status().unwrap();
        });
        let end = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while !forked.exists() && std::time::Instant::now() < end {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(forked.exists(), "the child forked");
        drop(a);
        let b = take_at(Store::new(&d), 22, "cli", 1_000_001).unwrap();
        plant::bytes(&done, b"");
        spawner.join().unwrap();
        let b = taken(b);
        b.release();
        wipe(&d);
    }

    #[test]
    fn beats_rewrite_the_record_even_after_a_forgery() {
        let d = dir("beat");
        let mut a = taken(take_at(Store::new(&d), 11, "app", 1_000_000).unwrap());
        a.tick(1_000_500).unwrap();
        let on_disk = || Owner::parse(&std::fs::read_to_string(d.join(FILE)).unwrap()).unwrap();
        assert_eq!(on_disk().beat, 1_000_000, "not a beat yet");
        a.tick(1_004_000).unwrap();
        assert_eq!(on_disk().beat, 1_004_000);
        Store::new(&d).replace(FILE, Owner { pid: 9, kind: "app".into(), since: 1, beat: 1 }.to_json().as_bytes()).unwrap();
        a.tick(1_005_000).unwrap();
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
    fn a_replaced_lock_file_ends_the_lease_and_nothing_is_written() {
        let d = dir("lock-swap");
        let mut a = taken(take_at(Store::new(&d), 11, "app", 1_000_000).unwrap());
        plant::gone(&d.join(LOCK));
        plant::bytes(&d.join(LOCK), b"");
        plant::gone(&d.join(FILE));
        assert!(a.tick(1_002_000).is_err());
        assert!(!d.join(FILE).exists(), "a lost lease wrote its record");
        a.release();
        wipe(&d);
    }

    #[test]
    fn a_moved_or_deleted_dir_ends_the_lease_and_neither_path_is_written() {
        let d = dir("dir-swap");
        let moved = dir("dir-swap-moved");
        let mut a = taken(take_at(Store::new(&d), 11, "app", 1_000_000).unwrap());
        let move_result = plant::moved(&d, &moved);
        if cfg!(windows) {
            // Windows refuses to rename a dir while a file in it is open, and the
            // lease holds owner.lock open: the dir cannot move under a live ear.
            assert!(move_result.is_err(), "Windows let the dir move under an open lock");
            a.tick(1_002_000).unwrap();
            a.release();
            assert!(!d.join(FILE).exists());
        } else {
            move_result.unwrap();
            Store::new(&d).ensure_dir().unwrap();
            assert!(a.tick(1_002_000).is_err());
            assert!(!d.join(FILE).exists());
            let record = std::fs::read_to_string(moved.join(FILE)).unwrap();
            a.release();
            assert_eq!(std::fs::read_to_string(moved.join(FILE)).unwrap(), record, "release touched the moved dir");
        }
        wipe(&d);
        wipe(&moved);

        let mut b = taken(take_at(Store::new(&d), 12, "app", 1_000_000).unwrap());
        wipe(&d);
        assert!(b.tick(1_002_000).is_err());
        assert!(!d.exists(), "a lost lease made its dir again");
        b.release();
    }

    #[test]
    fn a_record_with_a_foreign_kind_reads_as_unknown() {
        let o = Owner::parse(r#"{"pid":1,"kind":"x","since":2,"beat":3}"#).unwrap();
        assert_eq!(o.kind, "unknown");
    }
}
