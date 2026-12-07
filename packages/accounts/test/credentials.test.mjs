// Moved with src/credentials.ts from both products. Only the file backend
// (linux/win32) is exercised, against temp dirs: the darwin store would reach
// the real keychain through `security`.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { credentialStore } from "../src/credentials.ts";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "accounts-cred-"));
}

test("credentialStore selects a file-only store off darwin (no OS entry)", () => {
  for (const platform of ["linux", "win32"]) {
    const store = credentialStore(platform);
    assert.equal(store.removeEntry("/anything/config"), false);
    assert.doesNotThrow(() => store.clearStale("/anything/config"));
  }
});

test("file store reads .credentials.json from a config dir", () => {
  const dir = tmpDir();
  try {
    const cred = '{"claudeAiOauth":{"accessToken":"tok"}}';
    fs.writeFileSync(path.join(dir, ".credentials.json"), cred);
    const store = credentialStore("linux");
    assert.equal(store.read(dir), cred);
    assert.equal(store.readDefault(dir), cred);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("file store returns null when no credential file exists", () => {
  const dir = tmpDir();
  try {
    assert.equal(credentialStore("win32").read(dir), null);
    assert.equal(credentialStore("win32").readDefault(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the store has no write: the products never write Claude Code's credential storage", () => {
  for (const platform of ["darwin", "linux", "win32"]) assert.equal("write" in credentialStore(platform), false, platform);
});
