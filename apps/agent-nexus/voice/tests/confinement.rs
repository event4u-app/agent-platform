//! Every filesystem write of the ear lives in `src/store.rs`, which confines it
//! to `--dir`. This test fails when a write API appears anywhere else in `src/`.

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

#[test]
fn only_the_store_module_writes_files() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let apis = write_apis();
    let mut hits = Vec::new();
    let mut scanned = 0;
    for entry in std::fs::read_dir(&src).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|e| e.to_str()) != Some("rs") {
            continue;
        }
        scanned += 1;
        if path.file_name().and_then(|n| n.to_str()) == Some("store.rs") {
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
    assert!(scanned >= 2, "scanned {scanned} files");
    assert!(hits.is_empty(), "write APIs outside store.rs:\n{}", hits.join("\n"));
}

#[test]
fn the_store_module_exists_and_holds_the_writes() {
    let store = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("store.rs");
    let text = std::fs::read_to_string(store).unwrap();
    assert!(write_apis().iter().any(|a| text.contains(a.as_str())));
}
