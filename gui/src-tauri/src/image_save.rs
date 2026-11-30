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

/// The file name a saved copy gets from the image's own name: its stem, kept to letters, digits, space, dot,
/// dash and underscore (anything else becomes a dash), at most 80 characters, with " (marked)" and ".png".
fn export_name(name: &str, n: u32) -> String {
    let stem = name.rsplit(['/', '\\']).next().unwrap_or("");
    let stem = stem.rsplit_once('.').map(|(s, _)| s).unwrap_or(stem);
    let mut clean: String = stem.chars().map(|c| if c.is_alphanumeric() || matches!(c, ' ' | '.' | '-' | '_') { c } else { '-' }).take(80).collect();
    clean = clean.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if clean.is_empty() {
        clean = "image".into();
    }
    if n <= 1 { format!("{clean} (marked).png") } else { format!("{clean} (marked {n}).png") }
}

/// Writes a copy the user keeps into `dir`, never over a file already there: the next free name wins.
fn export_into(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.len() > MAX_BYTES {
        return Err("larger than 20 MB".into());
    }
    if !bytes.starts_with(&PNG_MAGIC) {
        return Err("not a PNG image".into());
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    for n in 1..1000 {
        let path = dir.join(export_name(name, n));
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut f) => {
                f.write_all(bytes).map_err(|e| e.to_string())?;
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("too many copies with this name already".into())
}

/// Undoes encodeURIComponent; a malformed escape stays as it is.
fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() && s.is_char_boundary(i + 3) {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Shows a saved file in the system's file manager; a failure here leaves the saved file as it is.
fn reveal(path: &Path) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg("-R").arg(path).spawn();
    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("explorer").arg(format!("/select,{}", path.display())).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(dir) = path.parent() {
        let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
    }
}

/// "Save to Downloads" in the image editor: the PNG as the raw body, the image's name in the `x-image-name`
/// header (only its stem is used, cleaned). Saved next to the user's downloads and shown there; the reply is
/// the path written.
#[tauri::command]
pub fn image_export(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the image's bytes".into());
    };
    let name = request.headers().get("x-image-name").and_then(|v| v.to_str().ok()).map(pct_decode).unwrap_or_default();
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let path = export_into(&dir, &name, bytes)?;
    reveal(&path);
    path.to_str().map(str::to_owned).ok_or_else(|| "the downloads folder's path is not text".into())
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
    fn an_export_takes_the_next_free_name_and_never_overwrites() {
        let d = dir("export");
        let a = export_into(&d, "limits.png", &png(6)).unwrap();
        assert_eq!(a.file_name().unwrap(), "limits (marked).png");
        let b = export_into(&d, "limits.png", &png(7)).unwrap();
        assert_eq!(b.file_name().unwrap(), "limits (marked 2).png");
        assert_eq!(fs::read(&a).unwrap(), png(6), "the first copy is untouched");
        assert_eq!(export_name("../../etc/pass:wd.png", 1), "pass-wd (marked).png");
        assert_eq!(export_name("", 1), "image (marked).png");
        assert_eq!(export_name("...", 1), "image (marked).png");
        assert_eq!(export_name(&pct_decode("M%C3%BCller%20Liste.png"), 1), "Müller Liste (marked).png");
        assert_eq!(pct_decode("100%"), "100%");
        assert!(export_into(&d, "x.png", b"GIF89a....").unwrap_err().contains("not a PNG"));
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
