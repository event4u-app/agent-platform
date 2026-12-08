//! Every filesystem write of the ear lives in `src/store.rs`, which confines it
//! to `--dir`. This test fails when a write API appears anywhere else in `src/`,
//! nested modules included.

use std::path::Path;

fn write_apis() -> Vec<String> {
    // Built from parts so this file does not match its own scan.
    [
        ["File", "::create"],
        ["Open", "Options"],
        ["fs::", "write"],
        ["fs::", "rename"],
        ["fs::", "copy"],
        ["fs::", "hard_link"],
        ["fs::", "remove_file"],
        ["fs::", "remove_dir"],
        ["create_", "dir"],
        ["set_", "permissions"],
        ["sym", "link"],
    ]
    .iter()
    .map(|p| p.concat())
    .collect()
}

/// Every `.rs` file under `src` that is not `src/store.rs` itself, at any depth,
/// with the write APIs it names; also the number of files scanned.
fn scan(src: &Path) -> (usize, Vec<String>) {
    let apis = write_apis();
    let exempt = src.join("store.rs");
    let mut hits = Vec::new();
    let mut scanned = 0;
    let mut dirs = vec![src.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if std::fs::symlink_metadata(&path).unwrap().is_dir() {
                dirs.push(path);
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            scanned += 1;
            if path == exempt {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (i, line) in text.lines().enumerate() {
                for api in &apis {
                    if line.contains(api.as_str()) {
                        hits.push(format!("{}:{}: {}", path.display(), i + 1, line.trim()));
                    }
                }
            }
        }
    }
    (scanned, hits)
}

#[test]
fn only_the_store_module_writes_files() {
    let (scanned, hits) = scan(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"));
    assert!(scanned >= 2, "scanned {scanned} files: a scan of nothing proves nothing");
    assert!(hits.is_empty(), "write APIs outside store.rs:\n{}", hits.join("\n"));
}

#[test]
fn the_scan_reaches_nested_modules_and_only_the_top_store_is_exempt() {
    let root = std::env::temp_dir().join(format!("nexus-voice-confinement-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let src = root.join("src");
    std::fs::create_dir_all(src.join("deep").join("er")).unwrap();
    let api = write_apis()[1].clone();
    std::fs::write(src.join("store.rs"), format!("// {api}\n")).unwrap();
    std::fs::write(src.join("lib.rs"), "mod deep;\n").unwrap();
    std::fs::write(src.join("deep").join("er").join("x.rs"), format!("let f = {api}::new();\n")).unwrap();
    std::fs::write(src.join("deep").join("store.rs"), format!("let g = {api}::new();\n")).unwrap();
    let (scanned, hits) = scan(&src);
    let _ = std::fs::remove_dir_all(&root);
    assert_eq!(scanned, 4, "{hits:?}");
    assert_eq!(hits.len(), 2, "{hits:?}");
}

#[test]
fn an_empty_tree_scans_nothing() {
    let root = std::env::temp_dir().join(format!("nexus-voice-confinement-empty-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let (scanned, _) = scan(&root);
    let _ = std::fs::remove_dir_all(&root);
    assert_eq!(scanned, 0);
}

#[test]
fn the_store_module_exists_and_holds_the_writes() {
    let store = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("store.rs");
    let text = std::fs::read_to_string(store).unwrap();
    assert!(write_apis().iter().any(|a| text.contains(a.as_str())));
}
