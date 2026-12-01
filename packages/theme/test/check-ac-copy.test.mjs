// The byte check against agent-config's copy of the token source.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareAcCopy } from "../scripts/check-ac-copy.mjs";
import { TOKENS_FILE } from "../src/tokens.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "check-ac-copy.mjs");

function root(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "theme-ac-"));
  if (content !== undefined) {
    fs.mkdirSync(path.join(dir, "apps", "agent-config", "tokens"), { recursive: true });
    fs.writeFileSync(path.join(dir, "apps", "agent-config", "tokens", "event4u-agent-tokens.json"), content);
  }
  return dir;
}
const run = (dir) => spawnSync(process.execPath, [SCRIPT, "--root", dir], { encoding: "utf8" });

test("without agent-config in the checkout the copy is reported as not checked", () => {
  const dir = root();
  assert.equal(compareAcCopy(dir).status, "not checked");
  const r = run(dir);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /not checked/);
});

test("an equal copy passes", () => {
  const r = run(root(fs.readFileSync(TOKENS_FILE)));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^OK/);
});

test("a copy that differs by one byte fails", () => {
  const bytes = fs.readFileSync(TOKENS_FILE);
  const changed = Buffer.concat([bytes, Buffer.from(" ")]);
  const r = run(root(changed));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /DRIFT/);
});

test("a checkout's line endings are not a difference: git stores both copies with LF", () => {
  const crlf = fs.readFileSync(TOKENS_FILE, "utf8").replace(/\n/g, "\r\n");
  const r = run(root(crlf));
  assert.equal(r.status, 0, r.stderr);
});
