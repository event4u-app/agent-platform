// scripts/link-crypto.mjs keeps a source link out of the tracked tree as an
// ENC1 token, with plain Node and no install. The fixed vector below was minted
// by apps/agent-config/src/scripts/_lib/link_crypto.ts, so a token either side
// writes, the other side reads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { decrypt, encrypt, isToken, resolveKeys } from "../scripts/link-crypto.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "link-crypto.mjs");
const KEY = "test-key-abc123";
const KEY2 = "second-key-xyz789";
const PLAIN = "https://example.com/a-reference/repo";
const FROM_AGENT_CONFIG =
  "ENC1:OnvUQ0qhwNBT8eXDeEBednWPFkY6Jw+/tUNH1DBBye+2dEiiyHo3HOJrjqhXeU69ygcn2b4dJLittHw9+2M2AvUsl5exQ/FkxINpkuSbRHlKLnOlMU6M1AWSdEllHZVJ6HVzKQ==";

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "link-crypto-"));
  const home = path.join(dir, "home");
  const project = path.join(dir, "project");
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  return { home, project };
}

function run(args, { home, project }, extraEnv = {}, input) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, ...extraEnv };
  delete env.EVENT4U_LINK_KEY;
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: project, env, input, encoding: "utf8" });
}

test("reads a token agent-config's link_crypto wrote", () => {
  assert.equal(decrypt(FROM_AGENT_CONFIG, KEY), PLAIN);
});

test("round-trips and salts every token afresh", () => {
  const a = encrypt(PLAIN, KEY);
  const b = encrypt(PLAIN, KEY);
  assert.ok(isToken(a));
  assert.notEqual(a, b);
  assert.equal(decrypt(a, KEY), PLAIN);
  assert.equal(decrypt(b, KEY), PLAIN);
});

test("refuses the wrong key and a tampered token", () => {
  const token = encrypt(PLAIN, KEY);
  assert.throws(() => decrypt(token, KEY2), /decryption failed/);
  const raw = Buffer.from(token.slice(5), "base64");
  raw[40] ^= 1;
  assert.throws(() => decrypt("ENC1:" + raw.toString("base64"), KEY), /decryption failed/);
});

test("falls back to the next key in order", () => {
  assert.equal(decrypt(encrypt(PLAIN, KEY2), [KEY, KEY2]), PLAIN);
});

test("refuses an empty key, a non-token and an empty key list", () => {
  assert.throws(() => encrypt(PLAIN, ""), /empty encryption key/);
  assert.throws(() => decrypt("https://example.com", KEY), /not an ENC1 token/);
  assert.throws(() => decrypt(encrypt(PLAIN, KEY), []), /no decryption key available/);
  assert.equal(isToken(42), false);
});

test("resolves the project key before the user-global one", () => {
  const box = sandbox();
  fs.writeFileSync(path.join(box.project, ".agent-settings.yml"), `secrets:\n  link_encryption_key: "${KEY}"\n`);
  const global = path.join(box.home, ".event4u", "agent-config");
  fs.mkdirSync(global, { recursive: true });
  fs.writeFileSync(path.join(global, "agent-settings.yml"), `secrets:\n  link_encryption_key: ${KEY2}\n`);
  assert.deepEqual(resolveKeys({ projectRoot: box.project, home: box.home, env: {} }), [KEY, KEY2]);
});

test("the CLI encrypts from stdin and decrypts back with the global key", () => {
  const box = sandbox();
  const global = path.join(box.home, ".event4u", "agent-config");
  fs.mkdirSync(global, { recursive: true });
  fs.writeFileSync(path.join(global, "agent-settings.yml"), `secrets:\n  link_encryption_key: ${KEY}\n`);
  const enc = run(["encrypt"], box, {}, `${PLAIN}\n`);
  assert.equal(enc.status, 0, enc.stderr);
  const token = enc.stdout.trim();
  assert.ok(isToken(token));
  assert.ok(!enc.stdout.includes(PLAIN));
  const dec = run(["decrypt", "--value", token], box);
  assert.equal(dec.status, 0, dec.stderr);
  assert.equal(dec.stdout.trim(), PLAIN);
});

test("the CLI without any key exits 2 and says where the key belongs", () => {
  const box = sandbox();
  const res = run(["encrypt", "--value", PLAIN], box);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /secrets\.link_encryption_key/);
});

function withGlobalKey(box, key, legacy = false) {
  const dir = legacy ? path.join(box.home, ".agent-config") : path.join(box.home, ".event4u", "agent-config");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "agent-settings.yml"), `secrets:\n  link_encryption_key: ${key}\n`);
}

test("a large token reaches a pipe whole", () => {
  const box = sandbox();
  withGlobalKey(box, KEY);
  const big = "x".repeat(256 * 1024);
  const res = run(["encrypt"], box, {}, big);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(decrypt(res.stdout.trim(), KEY), big);
});

test("a placeholder key is no key", () => {
  const box = sandbox();
  for (const placeholder of ["null", "~"]) {
    fs.writeFileSync(path.join(box.project, ".agent-settings.yml"), `secrets:\n  link_encryption_key: ${placeholder}\n`);
    assert.deepEqual(resolveKeys({ projectRoot: box.project, home: box.home, env: {} }), []);
  }
});

test("an unreadable project settings path stops instead of falling back", () => {
  const box = sandbox();
  withGlobalKey(box, KEY);
  fs.mkdirSync(path.join(box.project, ".agent-settings.yml"));
  assert.deepEqual(resolveKeys({ projectRoot: box.project, home: box.home, env: {} }), [KEY]);
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    fs.rmdirSync(path.join(box.project, ".agent-settings.yml"));
    fs.writeFileSync(path.join(box.project, ".agent-settings.yml"), `secrets:\n  link_encryption_key: ${KEY2}\n`);
    fs.chmodSync(path.join(box.project, ".agent-settings.yml"), 0o000);
    const res = run(["encrypt", "--value", PLAIN], box);
    assert.notEqual(res.status, 0);
    assert.equal(res.stdout, "");
  }
});

test("a bare --value reads stdin, and the last --value wins", () => {
  const box = sandbox();
  withGlobalKey(box, KEY);
  const bare = run(["encrypt", "--value"], box, {}, PLAIN);
  assert.equal(bare.status, 0, bare.stderr);
  assert.equal(decrypt(bare.stdout.trim(), KEY), PLAIN);
  const twice = run(["encrypt", "--value=old", "--value=new"], box);
  assert.equal(decrypt(twice.stdout.trim(), KEY), "new");
});

test("the legacy global file and the environment are fallbacks for decrypt", () => {
  const token = encrypt(PLAIN, KEY2);
  const legacy = sandbox();
  withGlobalKey(legacy, KEY2, true);
  assert.equal(run(["decrypt", "--value", token], legacy).stdout.trim(), PLAIN);
  const viaEnv = sandbox();
  withGlobalKey(viaEnv, KEY);
  assert.equal(run(["decrypt", "--value", token], viaEnv, { EVENT4U_LINK_KEY: KEY2 }).stdout.trim(), PLAIN);
});

test("keystatus reports presence, never the key", () => {
  const box = sandbox();
  const res = run(["keystatus"], box, { EVENT4U_LINK_KEY: KEY });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /env EVENT4U_LINK_KEY: present/);
  assert.ok(!res.stdout.includes(KEY));
});
