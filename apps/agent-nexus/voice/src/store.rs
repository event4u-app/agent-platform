//! The only place the ear writes to the file system. Every write lands in the
//! `--dir` it was given, by plain file name; audio is never written.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: &Path) -> Store {
        Store { dir: dir.to_path_buf() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn path(&self, name: &str) -> io::Result<PathBuf> {
        let plain = !name.is_empty()
            && name != "."
            && name != ".."
            && !name.contains(['/', '\\', ':', '\0']);
        if !plain {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a plain file name"));
        }
        Ok(self.dir.join(name))
    }

    /// Creates the dir, refusing one that is a symlink: every write below
    /// would otherwise land in the link's target.
    pub fn ensure_dir(&self) -> io::Result<()> {
        if let Ok(m) = fs::symlink_metadata(&self.dir) {
            if m.file_type().is_symlink() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!("{} is a symlink", self.dir.display()),
                ));
            }
        }
        fs::create_dir_all(&self.dir)
    }

    /// Replaces `name` by writing a fresh file beside it and renaming it over:
    /// a symlink at `name` is replaced, its target never written.
    pub fn replace(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        let tmp_name = format!("{name}.tmp");
        let tmp = self.path(&tmp_name)?;
        let p = self.path(name)?;
        self.remove(&tmp_name)?;
        if !self.create_new(&tmp_name, bytes)? {
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, format!("{tmp_name} appeared meanwhile")));
        }
        fs::rename(&tmp, &p).inspect_err(|_| {
            let _ = fs::remove_file(&tmp);
        })
    }

    /// Opens `name` for locking, creating it empty; never through a symlink.
    pub fn open_lock(&self, name: &str) -> io::Result<File> {
        let p = self.path(name)?;
        match OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(f) => return Ok(f),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
        let not_plain = || io::Error::new(io::ErrorKind::InvalidInput, format!("{name} is not a plain file"));
        let before = fs::symlink_metadata(&p)?;
        if !before.file_type().is_file() {
            return Err(not_plain());
        }
        // Without create or truncate, opening a link swapped in meanwhile writes nothing;
        // the identity check below then refuses it.
        let f = OpenOptions::new().write(true).open(&p)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let opened = f.metadata()?;
            let now = fs::symlink_metadata(&p)?;
            if !now.file_type().is_file() || (opened.dev(), opened.ino()) != (now.dev(), now.ino()) {
                return Err(not_plain());
            }
        }
        Ok(f)
    }

    /// Creates `name` only if it does not exist yet; `Ok(false)` when it does.
    pub fn create_new(&self, name: &str, bytes: &[u8]) -> io::Result<bool> {
        let p = self.path(name)?;
        match OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(mut f) => {
                if let Err(e) = f.write_all(bytes) {
                    drop(f);
                    let _ = fs::remove_file(&p);
                    return Err(e);
                }
                Ok(true)
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub fn remove(&self, name: &str) -> io::Result<()> {
        match fs::remove_file(self.path(name)?) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            r => r,
        }
    }

    pub fn read(&self, name: &str) -> io::Result<String> {
        let mut s = String::new();
        File::open(self.path(name)?)?.read_to_string(&mut s)?;
        Ok(s)
    }

    pub fn modified(&self, name: &str) -> io::Result<SystemTime> {
        fs::metadata(self.path(name)?)?.modified()
    }
}

/// A fresh, empty directory under the system temp dir for unit tests.
#[cfg(test)]
pub fn scratch(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("nexus-voice-unit-{}-{tag}", std::process::id()));
    wipe(&d);
    d
}

#[cfg(test)]
pub fn wipe(d: &Path) {
    let _ = fs::remove_dir_all(d);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_stay_in_the_dir() {
        let d = scratch("store-names");
        let s = Store::new(&d.join("voice"));
        s.ensure_dir().unwrap();
        for bad in ["", ".", "..", "../x", "a/b", "a\\b", "c:x"] {
            assert!(s.create_new(bad, b"x").is_err(), "{bad}");
            assert!(s.replace(bad, b"x").is_err(), "{bad}");
            assert!(s.open_lock(bad).is_err(), "{bad}");
            assert!(s.remove(bad).is_err(), "{bad}");
        }
        assert!(!d.join("x").exists());
        wipe(&d);
    }

    #[test]
    fn create_new_is_exclusive_and_replace_swaps_the_file() {
        let d = scratch("store-excl");
        let s = Store::new(&d);
        s.ensure_dir().unwrap();
        assert!(s.create_new("a", b"1").unwrap());
        assert!(!s.create_new("a", b"2").unwrap());
        assert_eq!(s.read("a").unwrap(), "1");
        s.replace("a", b"22").unwrap();
        assert_eq!(s.read("a").unwrap(), "22");
        assert!(!d.join("a.tmp").exists());
        s.remove("a").unwrap();
        s.remove("a").unwrap();
        wipe(&d);
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_replaced_or_refused_never_followed() {
        let d = scratch("store-links");
        let s = Store::new(&d.join("voice"));
        s.ensure_dir().unwrap();
        let target = d.join("target");
        std::fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, d.join("voice").join("a")).unwrap();
        s.replace("a", b"mine").unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
        assert!(!std::fs::symlink_metadata(d.join("voice").join("a")).unwrap().file_type().is_symlink());
        std::os::unix::fs::symlink(&target, d.join("voice").join("l")).unwrap();
        assert!(s.open_lock("l").is_err());
        std::os::unix::fs::symlink(d.join("nowhere"), d.join("voice").join("m")).unwrap();
        assert!(s.open_lock("m").is_err());
        assert!(!d.join("nowhere").exists());
        std::os::unix::fs::symlink(&target, d.join("linkdir")).unwrap();
        assert!(Store::new(&d.join("linkdir")).ensure_dir().is_err());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
        wipe(&d);
    }
}
