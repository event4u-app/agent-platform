//! One file of an arena match's exchange (attacks, answers, revision, checks), read for the main window
//! while the match may still be open (boards-that-show-what-the-run-recorded 2.2). Not the CLI: any agent
//! session on the machine can run the CLI, and an open match's exchange must not reach an agent's context.
//!
//! Narrow on purpose: a plain run name, a match id `R<n>M<n>` and one of ten fixed file names; the file must
//! resolve, links followed, directly inside that match's own folder `<cwd>/agents/runtime/bracket/<run>/
//! matches/<match>/` (checked again after the open); at most MAX_BYTES; a missing file is `None`. Errors are the
//! stable codes below. It reads only — nothing is written, cached or kept.

use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

/// The same bound as Nexus's TEXT_BYTES (src/bracket.ts).
const MAX_BYTES: u64 = 512 * 1024;

/// The files agent-config writes per match (bracket/roles.ts) that a window may show.
pub const EXCHANGE_FILES: [&str; 10] = [
    "original-a.md",
    "original-b.md",
    "attacks-on-a.md",
    "attacks-on-b.md",
    "defence-a.md",
    "defence-b.md",
    "revised-a.md",
    "revised-b.md",
    "checks-a.txt",
    "checks-b.txt",
];

/// Nexus's RUN_NAME, `^[A-Za-z0-9._-]{1,80}$`, and never `.` or `..`.
fn plain_run(run: &str) -> bool {
    !run.is_empty()
        && run.len() <= 80
        && run != "."
        && run != ".."
        && run.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
}

/// `^R\d{1,3}M\d{1,3}$`.
fn match_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix('R') else { return false };
    let Some((round, num)) = rest.split_once('M') else { return false };
    let digits = |s: &str| (1..=3).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit());
    digits(round) && digits(num)
}

/// The error codes the window maps to its own (translated) text; stable, never prose:
/// - `too-large`: the file is over MAX_BYTES;
/// - `refused`: the arguments are outside the rules, or the file is not a regular file of that match's own
///   folder (a link to another match's file, out of the bracket folder, or swapped in after the check);
/// - `io`: the file system failed otherwise.
pub const ERR_TOO_LARGE: &str = "too-large";
pub const ERR_REFUSED: &str = "refused";
pub const ERR_IO: &str = "io";

fn read(cwd: &str, run: &str, matchid: &str, name: &str) -> Result<Option<String>, String> {
    let refused = || Err(ERR_REFUSED.to_string());
    if !Path::new(cwd).is_absolute() || !plain_run(run) || !match_id(matchid) || !EXCHANGE_FILES.contains(&name) {
        return refused();
    }
    let missing = |e: &std::io::Error| e.kind() == ErrorKind::NotFound;
    let root = match fs::canonicalize(Path::new(cwd).join("agents").join("runtime").join("bracket")) {
        Ok(r) => r,
        Err(e) if missing(&e) => return Ok(None),
        Err(_) => return Err(ERR_IO.into()),
    };
    // The match's own folder, built from plain parts on the canonical root: a file is this match's only when its
    // real path sits directly in it (no link on the way, not another match's file, not outside the root).
    let folder: PathBuf = root.join(run).join("matches").join(matchid);
    let file = folder.join(name);
    let real = match fs::canonicalize(&file) {
        Ok(r) => r,
        Err(e) if missing(&e) => return Ok(None),
        Err(_) => return Err(ERR_IO.into()),
    };
    if real.parent() != Some(folder.as_path()) {
        return refused();
    }
    let meta = fs::metadata(&real).map_err(|_| ERR_IO.to_string())?;
    if !meta.is_file() {
        return refused();
    }
    if meta.len() > MAX_BYTES {
        return Err(ERR_TOO_LARGE.into());
    }
    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // The canonical path's last part is no link; one swapped in after the check is refused, not followed.
        opts.custom_flags(nofollow());
    }
    let handle = opts.open(&real).map_err(|_| ERR_IO.to_string())?;
    // O_NOFOLLOW covers the last part only: a folder on the way swapped for a link between the check and the
    // open is caught here, by checking that the handle is the file the path names now, still in the folder.
    let opened = handle.metadata().map_err(|_| ERR_IO.to_string())?;
    if !opened.is_file() || !opened_is_checked(&opened, &real, &folder) {
        return refused();
    }
    let mut bytes = Vec::new();
    handle.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| ERR_IO.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(ERR_TOO_LARGE.into());
    }
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

/// Whether an opened handle (its metadata `opened`) is the file `path` names now: `path`, canonicalized again,
/// still sits directly in `folder`, and (unix) is the same file by device and inode. Windows has no stable file
/// index in std, so there only the re-canonicalized path is checked again.
fn opened_is_checked(opened: &fs::Metadata, path: &Path, folder: &Path) -> bool {
    let Ok(again) = fs::canonicalize(path) else { return false };
    if again.parent() != Some(folder) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(now) = fs::metadata(&again) else { return false };
        now.dev() == opened.dev() && now.ino() == opened.ino()
    }
    #[cfg(not(unix))]
    {
        let _ = opened;
        fs::metadata(&again).map(|m| m.is_file()).unwrap_or(false)
    }
}

/// O_NOFOLLOW for this platform (macOS 0x0100, Linux 0x20000).
#[cfg(unix)]
fn nofollow() -> i32 {
    if cfg!(target_os = "macos") {
        0x0100
    } else {
        0x20000
    }
}

/// The file's text; `None` when it does not exist; an error is one of the codes `too-large`, `refused`, `io`.
/// Granted to the main window only (capabilities/default.json).
#[tauri::command]
pub fn read_exchange_file(cwd: String, run: String, match_id: String, name: String) -> Result<Option<String>, String> {
    read(&cwd, &run, &match_id, &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A project folder with one run `demo` and its match folder R1M2.
    fn project(tag: &str) -> (PathBuf, PathBuf) {
        let cwd = std::env::temp_dir().join(format!("nx-exchange-{}-{}", std::process::id(), tag));
        let _ = fs::remove_dir_all(&cwd);
        let m = cwd.join("agents").join("runtime").join("bracket").join("demo").join("matches").join("R1M2");
        fs::create_dir_all(&m).unwrap();
        fs::write(m.join("attacks-on-a.md"), "ATTACK 1 [FATAL] x\r\nWhere: y\r\n").unwrap();
        fs::write(cwd.join("agents").join("runtime").join("bracket").join("demo").join("bracket.json"), "{}").unwrap();
        let cwd = fs::canonicalize(&cwd).unwrap();
        (cwd, m)
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn reads_an_allowed_file_and_stores_nothing() {
        let (cwd, m) = project("ok");
        let before: Vec<_> = fs::read_dir(&m).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(read(&s(&cwd), "demo", "R1M2", "attacks-on-a.md").unwrap().as_deref(), Some("ATTACK 1 [FATAL] x\r\nWhere: y\r\n"));
        let after: Vec<_> = fs::read_dir(&m).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(before, after);
    }

    #[test]
    fn missing_is_none() {
        let (cwd, _) = project("missing");
        assert_eq!(read(&s(&cwd), "demo", "R1M2", "defence-b.md").unwrap(), None);
        assert_eq!(read(&s(&cwd), "demo", "R1M9", "defence-b.md").unwrap(), None);
        assert_eq!(read(&s(&cwd), "other", "R1M2", "defence-b.md").unwrap(), None);
        let bare = std::env::temp_dir().join(format!("nx-exchange-{}-bare", std::process::id()));
        fs::create_dir_all(&bare).unwrap();
        assert_eq!(read(&s(&bare), "demo", "R1M2", "defence-b.md").unwrap(), None, "no bracket folder");
    }

    #[test]
    fn refuses_names_ids_and_runs_outside_the_rules() {
        let (cwd, _) = project("refuse");
        let c = s(&cwd);
        for name in ["seat.json", "verdict.json", "../bracket.json", "attacks-on-a.md/..", ""] {
            assert!(read(&c, "demo", "R1M2", name).is_err(), "{name}");
        }
        for id in ["R1M", "M1", "R1M2/..", "..", "R1234M1", "r1m2", "R1M2 "] {
            assert!(read(&c, "demo", id, "attacks-on-a.md").is_err(), "{id}");
        }
        for run in ["..", ".", "", "demo/..", "de mo", "a\\b", &"x".repeat(81)] {
            assert!(read(&c, run, "R1M2", "attacks-on-a.md").is_err(), "{run}");
        }
        assert!(read("agents", "demo", "R1M2", "attacks-on-a.md").is_err(), "a relative cwd");
    }

    #[test]
    fn refuses_a_file_over_the_cap() {
        let (cwd, m) = project("cap");
        fs::write(m.join("revised-a.md"), vec![b'x'; (MAX_BYTES + 1) as usize]).unwrap();
        assert!(read(&s(&cwd), "demo", "R1M2", "revised-a.md").is_err());
        fs::write(m.join("revised-b.md"), vec![b'x'; MAX_BYTES as usize]).unwrap();
        assert_eq!(read(&s(&cwd), "demo", "R1M2", "revised-b.md").unwrap().map(|t| t.len()), Some(MAX_BYTES as usize));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_link_out_of_the_bracket_folder() {
        let (cwd, m) = project("link");
        let outside = cwd.join("secret.md");
        fs::write(&outside, "outside").unwrap();
        std::os::unix::fs::symlink(&outside, m.join("defence-a.md")).unwrap();
        assert!(read(&s(&cwd), "demo", "R1M2", "defence-a.md").is_err());
        // A match folder that is itself a link out is refused the same way.
        let away = cwd.join("away");
        fs::create_dir_all(&away).unwrap();
        fs::write(away.join("revised-a.md"), "away").unwrap();
        std::os::unix::fs::symlink(&away, m.parent().unwrap().join("R1M3")).unwrap();
        assert!(read(&s(&cwd), "demo", "R1M3", "revised-a.md").is_err());
        // A link that stays inside the bracket folder is read.
        std::os::unix::fs::symlink(m.join("attacks-on-a.md"), m.join("attacks-on-b.md")).unwrap();
        assert!(read(&s(&cwd), "demo", "R1M2", "attacks-on-b.md").unwrap().is_some());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_link_to_another_match_inside_the_bracket_folder() {
        let (cwd, m) = project("sibling");
        // An open match's file, linked from a finished match: inside the bracket folder, but not this match's.
        let open = m.parent().unwrap().join("R1M1");
        fs::create_dir_all(&open).unwrap();
        fs::write(open.join("attacks-on-a.md"), "still secret").unwrap();
        std::os::unix::fs::symlink(open.join("attacks-on-a.md"), m.join("defence-a.md")).unwrap();
        assert_eq!(read(&s(&cwd), "demo", "R1M2", "defence-a.md"), Err("refused".to_string()));
        // A match folder that links to another match folder inside the run.
        std::os::unix::fs::symlink(&open, m.parent().unwrap().join("R1M4")).unwrap();
        assert_eq!(read(&s(&cwd), "demo", "R1M4", "attacks-on-a.md"), Err("refused".to_string()));
    }

    #[test]
    fn errors_are_stable_codes() {
        let (cwd, m) = project("codes");
        fs::write(m.join("revised-a.md"), vec![b'x'; (MAX_BYTES + 1) as usize]).unwrap();
        assert_eq!(read(&s(&cwd), "demo", "R1M2", "revised-a.md"), Err("too-large".to_string()));
        assert_eq!(read(&s(&cwd), "demo", "R1M2", "seat.json"), Err("refused".to_string()));
        assert_eq!(read(&s(&cwd), "..", "R1M2", "revised-a.md"), Err("refused".to_string()));
        assert_eq!(read("agents", "demo", "R1M2", "revised-a.md"), Err("refused".to_string()));
        fs::create_dir_all(m.join("checks-a.txt")).unwrap();
        assert_eq!(read(&s(&cwd), "demo", "R1M2", "checks-a.txt"), Err("refused".to_string()), "a folder is not a file");
    }

    /// After open, the handle must be the file that was checked: a path swapped in between is refused.
    #[cfg(unix)]
    #[test]
    fn the_opened_file_must_be_the_checked_one() {
        let (_cwd, m) = project("swap");
        let m = fs::canonicalize(&m).unwrap();
        let file = m.join("attacks-on-a.md");
        let handle = fs::File::open(&file).unwrap();
        let meta = handle.metadata().unwrap();
        assert!(opened_is_checked(&meta, &file, &m), "unchanged: the same file");
        // Replaced by another file under the same name (a new inode).
        fs::remove_file(&file).unwrap();
        fs::write(&file, "other").unwrap();
        assert!(!opened_is_checked(&meta, &file, &m), "a different file now stands at the path");
        // The path now links to another match's file: re-canonicalized, it leaves the match folder.
        let open = m.parent().unwrap().join("R1M1");
        fs::create_dir_all(&open).unwrap();
        fs::write(open.join("x.md"), "x").unwrap();
        let handle2 = fs::File::open(open.join("x.md")).unwrap();
        fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(open.join("x.md"), &file).unwrap();
        assert!(!opened_is_checked(&handle2.metadata().unwrap(), &file, &m), "same inode, but outside the match folder");
        // The path is gone.
        fs::remove_file(&file).unwrap();
        assert!(!opened_is_checked(&meta, &file, &m));
    }

    #[cfg(windows)]
    #[test]
    fn refuses_parent_steps_on_windows() {
        let (cwd, _) = project("win");
        assert!(read(&s(&cwd), "..", "R1M2", "attacks-on-a.md").is_err());
        assert!(read(&s(&cwd), "demo", "R1M2", "..\\bracket.json").is_err());
    }
}
