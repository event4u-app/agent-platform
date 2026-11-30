//! An image the user dropped, read for its preview and the image editor. The webview only knows the
//! dropped path, never the bytes. Narrow on purpose: an absolute path to a regular file (never a link),
//! at most MAX_BYTES, and only if its first bytes say PNG, JPEG, GIF or WebP — anything else is refused,
//! so this cannot become a general file reader.

use std::fs;
use std::io::Read;
use std::path::Path;

/// The same cap the bridge puts on an attachment.
const MAX_BYTES: u64 = 20 * 1024 * 1024;

/// Whether the bytes start like an image the agents read: PNG, JPEG, GIF or WebP.
fn is_image(b: &[u8]) -> bool {
    b.starts_with(&[0x89, b'P', b'N', b'G'])
        || b.starts_with(&[0xff, 0xd8, 0xff])
        || b.starts_with(b"GIF8")
        || (b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP")
}

fn read(path: &str) -> Result<Vec<u8>, String> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err("not an absolute path".into());
    }
    let meta = fs::symlink_metadata(p).map_err(|e| e.to_string())?;
    if !meta.file_type().is_file() {
        return Err("not a file".into());
    }
    if meta.len() > MAX_BYTES {
        return Err("larger than 20 MB".into());
    }
    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // O_NOFOLLOW: a link swapped in after the check above is refused, not followed.
        opts.custom_flags(nofollow());
    }
    let mut bytes = Vec::new();
    opts.open(p)
        .map_err(|e| e.to_string())?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("larger than 20 MB".into());
    }
    if !is_image(&bytes) {
        return Err("not a PNG, JPEG, GIF or WebP image".into());
    }
    Ok(bytes)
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

/// The image's bytes, as an ArrayBuffer on the JS side.
#[tauri::command]
pub fn image_read(path: String) -> Result<tauri::ipc::Response, String> {
    read(&path).map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("as-image-read-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join(name);
        fs::File::create(&p).unwrap().write_all(bytes).unwrap();
        p
    }

    #[test]
    fn reads_an_image_and_refuses_everything_else() {
        let png = tmp("a.png", &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
        assert_eq!(read(png.to_str().unwrap()).unwrap().len(), 10);
        let txt = tmp("a.txt", b"secret=1");
        assert!(read(txt.to_str().unwrap()).unwrap_err().contains("not a PNG"));
        assert!(read("relative.png").unwrap_err().contains("absolute"));
        assert!(read(png.parent().unwrap().to_str().unwrap()).unwrap_err().contains("not a file"));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_link_even_to_an_image() {
        let png = tmp("b.png", &[0x89, b'P', b'N', b'G', 0, 0, 0, 0]);
        let link = png.with_file_name("link.png");
        let _ = fs::remove_file(&link);
        std::os::unix::fs::symlink(&png, &link).unwrap();
        assert!(read(link.to_str().unwrap()).unwrap_err().contains("not a file"));
    }

    #[test]
    fn knows_the_four_formats() {
        assert!(is_image(&[0xff, 0xd8, 0xff, 0xe0]));
        assert!(is_image(b"GIF89a"));
        assert!(is_image(b"RIFF\0\0\0\0WEBPVP8 "));
        assert!(!is_image(b"RIFF\0\0\0\0WAVE"));
        assert!(!is_image(b""));
    }
}
