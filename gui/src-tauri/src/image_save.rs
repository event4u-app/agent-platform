//! An image edited for a hosted terminal session, saved so the agent there can read it by path (the terminal
//! takes a path, not bytes). Narrow on purpose: only PNG bytes (what the editor exports), at most MAX_BYTES,
//! written into Agent Switch's own cache folder under a name made from the content, never a name the webview
//! chooses. Files older than KEEP_SECS are removed on the next save.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use tauri::Manager;

/// The same cap the bridge puts on an attachment.
const MAX_BYTES: usize = 20 * 1024 * 1024;
/// A week, as the bridge keeps its staged attachments.
const KEEP_SECS: u64 = 7 * 24 * 3600;

const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

/// FNV-1a, 64 bit: a stable name from the content, so the same edit saved twice is one file. Not a security
/// property — the folder is the app's own and the bytes are checked as PNG either way.
fn name_of(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("edited-{h:016x}.png")
}

/// Removes this folder's files older than `keep`; a file that cannot be read or removed is left alone.
fn sweep(dir: &Path, keep: Duration, now: SystemTime) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        let old = meta.modified().ok().and_then(|m| now.duration_since(m).ok()).map(|age| age > keep).unwrap_or(false);
        if meta.is_file() && old {
            let _ = fs::remove_file(e.path());
        }
    }
}

fn save_into(dir: &Path, bytes: &[u8], now: SystemTime) -> Result<PathBuf, String> {
    if bytes.len() > MAX_BYTES {
        return Err("larger than 20 MB".into());
    }
    if !bytes.starts_with(&PNG_MAGIC) {
        return Err("not a PNG image".into());
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    sweep(dir, Duration::from_secs(KEEP_SECS), now);
    let path = dir.join(name_of(bytes));
    if path.exists() {
        // The same content: touch it, so this week's use keeps it.
        let _ = fs::File::options().append(true).open(&path);
        return Ok(path);
    }
    let tmp = dir.join(format!(".{}.tmp", std::process::id()));
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let _ = fs::remove_file(&tmp);
    let mut f = opts.open(&tmp).map_err(|e| e.to_string())?;
    f.write_all(bytes).map_err(|e| e.to_string())?;
    drop(f);
    fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(path)
}

/// The PNG arrives as the raw request body (no base64 round trip); the reply is the absolute path written.
#[tauri::command]
pub fn image_save(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the image's bytes".into());
    };
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("edited-images");
    let path = save_into(&dir, bytes, SystemTime::now())?;
    path.to_str().map(str::to_owned).ok_or_else(|| "the cache folder's path is not text".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("as-image-save-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    fn png(extra: u8) -> Vec<u8> {
        let mut v = PNG_MAGIC.to_vec();
        v.extend_from_slice(&[0, 0, 0, 13, extra]);
        v
    }

    #[test]
    fn saves_a_png_once_by_its_content_and_refuses_anything_else() {
        let d = dir("save");
        let now = SystemTime::now();
        let a = save_into(&d, &png(1), now).unwrap();
        assert!(a.starts_with(&d) && a.file_name().unwrap().to_str().unwrap().starts_with("edited-"));
        assert_eq!(fs::read(&a).unwrap(), png(1));
        assert_eq!(save_into(&d, &png(1), now).unwrap(), a, "the same edit is one file");
        assert_ne!(save_into(&d, &png(2), now).unwrap(), a);
        assert!(save_into(&d, b"GIF89a....", now).unwrap_err().contains("not a PNG"));
        let mut big = png(3);
        big.resize(MAX_BYTES + 1, 0);
        assert!(save_into(&d, &big, now).unwrap_err().contains("20 MB"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&a).unwrap().permissions().mode() & 0o777, 0o600);
            assert_eq!(fs::metadata(&d).unwrap().permissions().mode() & 0o777, 0o700);
        }
    }

    #[test]
    fn a_save_removes_what_is_older_than_a_week() {
        let d = dir("sweep");
        let now = SystemTime::now();
        let old = save_into(&d, &png(4), now).unwrap();
        let later = now + Duration::from_secs(KEEP_SECS + 60);
        let fresh = save_into(&d, &png(5), later).unwrap();
        assert!(!old.exists(), "a week-old edit is gone");
        assert!(fresh.exists());
    }
}
