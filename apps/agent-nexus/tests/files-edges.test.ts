// 0.4: file-system edges on macOS and Windows, one fixture per edge (roadmap road-to-a-project-tree-that-keeps-its-references).
// What this machine cannot show is simulated, and each such test says so in its name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { move, rename, trash, undo } from "../src/files/ops.js";
import { read } from "../src/files/read.js";
import { folderTrash, systemTrash } from "../src/files/trash.js";
import { expectRefused, snap, tmp, world } from "./files-helpers.js";

function caseInsensitive(dir: string): boolean {
  const probe = path.join(dir, "CaseProbe");
  fs.writeFileSync(probe, "");
  try {
    return fs.existsSync(path.join(dir, "caseprobe"));
  } finally {
    fs.rmSync(probe);
  }
}

test("edge: case-only rename, on this volume (case-insensitive on default macOS and Windows)", () => {
  const w = world();
  const folding = caseInsensitive(w.root);
  rename(w.deps, w.root, "src", "SRC");
  assert.deepEqual(fs.readdirSync(w.root).sort(), ["SRC", "a.txt", "dest"]);
  assert.equal(fs.existsSync(path.join(w.root, "src")), folding, "on a folding volume the old spelling still opens");
  undo(w.deps);
  assert.deepEqual(fs.readdirSync(w.root).sort(), ["a.txt", "dest", "src"]);
});

const second = [process.env.NEXUS_SECOND_VOLUME, "/dev/shm", "/Volumes/NexusTest"].find((d) => {
  if (!d) return false;
  try {
    return fs.statSync(d).isDirectory() && fs.statSync(d).dev !== fs.statSync(os.tmpdir()).dev && (fs.accessSync(d, fs.constants.W_OK), true);
  } catch {
    return false;
  }
});

test("edge: a move across real volumes (copy, verify, remove)", { skip: second ? false : "no second writable volume on this machine (set NEXUS_SECOND_VOLUME); the same path is simulated in files-ops (R6 across volumes)" }, () => {
  const w = world();
  const other = fs.realpathSync.native(fs.mkdtempSync(path.join(second!, "asw-vol-")));
  try {
    const r = move(w.deps, [{ root: w.root, path: "src" }], other, "");
    assert.equal(r.items[0].crossVolume, true);
    assert.equal(fs.readFileSync(path.join(other, "src", "b.ts"), "utf8"), "export const b = 1;\n");
    undo(w.deps);
    assert.equal(fs.readFileSync(path.join(w.root, "src", "b.ts"), "utf8"), "export const b = 1;\n");
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test("edge: a link out of a repository into a sibling repository of the same project is still refused", { skip: process.platform === "win32" ? "symlinks need a privilege on Windows" : false }, () => {
  const w = world();
  const sibling = path.join(w.base, "sibling");
  fs.mkdirSync(sibling);
  fs.writeFileSync(path.join(sibling, "x.ts"), "x\n");
  fs.symlinkSync(sibling, path.join(w.root, "shared"));
  expectRefused(() => read(w.root, "shared/x.ts"), "outside");
  expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, "shared"), "outside");
  // Through its own root it is reachable as usual.
  assert.equal(read(fs.realpathSync.native(sibling), "x.ts").content, "x\n");
});

test("edge: a locked file (Windows: another program holds it without delete sharing) is refused as locked, nothing half-moved", { skip: process.platform !== "win32" ? "Windows locking; simulated below on this platform" : false }, async () => {
  // Node's own fs.open always grants delete sharing on Windows, so it cannot make this lock:
  // a PowerShell child opens the file with FileShare.ReadWrite (no Delete), as an editor might.
  const w = world();
  const file = path.join(w.root, "a.txt");
  const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$f = [System.IO.File]::Open($env:NEXUS_LOCK, 'Open', 'ReadWrite', 'ReadWrite'); [Console]::Out.WriteLine('locked'); [Console]::Out.Flush(); Start-Sleep -Seconds 60; $f.Close()"], { env: { ...process.env, NEXUS_LOCK: file }, windowsHide: true });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("PowerShell did not take the lock within 30 s")), 30_000);
      ps.stdout.on("data", (b: Buffer) => {
        if (b.toString().includes("locked")) {
          clearTimeout(timer);
          resolve();
        }
      });
      ps.on("exit", (c) => {
        clearTimeout(timer);
        reject(new Error(`PowerShell exited ${c} before taking the lock`));
      });
    });
    const before = snap(w.root);
    expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, "dest"), "locked");
    expectRefused(() => trash(w.deps, [{ root: w.root, path: "a.txt" }]), "locked");
    assert.deepEqual(snap(w.root), before, "no placeholder, no second name, the file where it was");
  } finally {
    ps.kill();
  }
});

test("edge: a locked file, simulated (EBUSY raised right after the rename): refused as locked and rolled back", () => {
  const w = world();
  const before = snap(w.root);
  w.deps.at = (p) => {
    if (p === "step0:acted") throw Object.assign(new Error("resource busy or locked"), { code: "EBUSY", path: path.join(w.root, "a.txt") });
  };
  expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, "dest"), "locked");
  assert.deepEqual(snap(w.root), before, "the file is back where it was");
  assert.equal(w.deps.journal.list()[0].state, "rolled-back");
});

test("edge: a folder without write permission is refused as locked", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX permissions (and not as root)" : false }, () => {
  const w = world();
  fs.chmodSync(path.join(w.root, "dest"), 0o555);
  try {
    expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, "dest"), "locked");
    assert.ok(fs.existsSync(path.join(w.root, "a.txt")));
  } finally {
    fs.chmodSync(path.join(w.root, "dest"), 0o755);
  }
});

test("edge: trash availability on this system is answered, never assumed", () => {
  const t = systemTrash();
  const file = path.join(tmp("asw-trash-probe-"), "x.txt");
  fs.writeFileSync(file, "");
  const why = t.unavailable(file);
  assert.ok(why === null || (typeof why === "string" && why.length > 0));
  if (process.platform === "darwin") assert.equal(t.opaque, false);
  if (process.platform === "win32") assert.equal(t.opaque, true);
});

test("edge: the freedesktop trash writes its .trashinfo and undo removes it", () => {
  const w = world();
  const files = path.join(w.base, "Trash", "files");
  const info = path.join(w.base, "Trash", "info");
  w.deps.trash = folderTrash(files, info);
  trash(w.deps, [{ root: w.root, path: "a.txt" }]);
  const text = fs.readFileSync(path.join(info, "a.txt.trashinfo"), "utf8");
  assert.match(text, /^\[Trash Info\]\nPath=.*a\.txt\nDeletionDate=\d{4}-\d\d-\d\dT/);
  undo(w.deps);
  assert.deepEqual(fs.readdirSync(info), []);
  assert.ok(fs.existsSync(path.join(w.root, "a.txt")));
});

test("edge: two items with one name go to the trash under two names", () => {
  const w = world();
  fs.writeFileSync(path.join(w.root, "dest", "a.txt"), "second\n");
  trash(w.deps, [{ root: w.root, path: "a.txt" }, { root: w.root, path: "dest/a.txt" }]);
  assert.deepEqual(fs.readdirSync(w.trashDir).sort(), ["a 2.txt", "a.txt"]);
  undo(w.deps);
  assert.equal(fs.readFileSync(path.join(w.root, "dest", "a.txt"), "utf8"), "second\n");
});
