#!/usr/bin/env node
// Keeps the link to an external source out of the tracked tree: the link is
// stored as an ENC1 token that only the key holder can read. Same scheme and
// token format as apps/agent-config/src/scripts/_lib/link_crypto.ts, so either
// side reads what the other wrote (tests/ac-tooling.test.mjs checks both ways);
// this copy is self-contained, so it runs without scripts/ac-run.mjs.
//
// The key is secrets.link_encryption_key in a gitignored .agent-settings.yml:
// the project's first, then ~/.event4u/agent-config/agent-settings.yml (legacy
// ~/.agent-config/agent-settings.yml), then EVENT4U_LINK_KEY. Encrypt uses the
// first key found; decrypt tries each in turn.
//
//   printf '%s' '<link>' | node scripts/link-crypto.mjs encrypt
//   node scripts/link-crypto.mjs decrypt --value 'ENC1:…'
//   node scripts/link-crypto.mjs keygen | keystatus
//
// Token: ENC1:<base64( salt[16] || nonce[16] || ciphertext || tag[32] )>.
// PBKDF2-HMAC-SHA256 (200 000 rounds, 64 bytes) splits into an encryption and a
// MAC key; the keystream is HMAC-SHA256(encKey, nonce || counter as 8-byte
// big-endian); the tag is HMAC-SHA256(macKey, salt || nonce || ciphertext).
// It hides sources from readers of the repository, not from someone holding
// the key file.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const MAGIC = "ENC1";
const SALT_LEN = 16;
const NONCE_LEN = 16;
const TAG_LEN = 32;
const ROUNDS = 200_000;

function derive(key, salt) {
  const dk = crypto.pbkdf2Sync(Buffer.from(key, "utf8"), salt, ROUNDS, 64, "sha256");
  return [dk.subarray(0, 32), dk.subarray(32)];
}

function keystream(encKey, nonce, n) {
  const blocks = [];
  for (let counter = 0, total = 0; total < n; counter += 1) {
    const ctr = Buffer.alloc(8);
    ctr.writeBigUInt64BE(BigInt(counter));
    const block = crypto.createHmac("sha256", encKey).update(nonce).update(ctr).digest();
    blocks.push(block);
    total += block.length;
  }
  return Buffer.concat(blocks).subarray(0, n);
}

function xor(a, b) {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i += 1) out[i] = a[i] ^ b[i];
  return out;
}

export function encrypt(plaintext, key) {
  if (!key) throw new Error("empty encryption key");
  const salt = crypto.randomBytes(SALT_LEN);
  const nonce = crypto.randomBytes(NONCE_LEN);
  const [encKey, macKey] = derive(key, salt);
  const pt = Buffer.from(plaintext, "utf8");
  const ct = xor(pt, keystream(encKey, nonce, pt.length));
  const tag = crypto.createHmac("sha256", macKey).update(Buffer.concat([salt, nonce, ct])).digest();
  return `${MAGIC}:${Buffer.concat([salt, nonce, ct, tag]).toString("base64")}`;
}

export function isToken(value) {
  return typeof value === "string" && value.startsWith(`${MAGIC}:`);
}

function decryptOne(token, key) {
  const raw = Buffer.from(token.slice(MAGIC.length + 1), "base64");
  if (raw.length < SALT_LEN + NONCE_LEN + TAG_LEN) throw new Error("token too short");
  const salt = raw.subarray(0, SALT_LEN);
  const nonce = raw.subarray(SALT_LEN, SALT_LEN + NONCE_LEN);
  const ct = raw.subarray(SALT_LEN + NONCE_LEN, raw.length - TAG_LEN);
  const tag = raw.subarray(raw.length - TAG_LEN);
  const [encKey, macKey] = derive(key, salt);
  const expected = crypto.createHmac("sha256", macKey).update(Buffer.concat([salt, nonce, ct])).digest();
  if (!crypto.timingSafeEqual(expected, tag)) throw new Error("authentication failed (wrong key or corrupt token)");
  return xor(ct, keystream(encKey, nonce, ct.length)).toString("utf8");
}

export function decrypt(token, keys) {
  if (!isToken(token)) throw new Error("not an ENC1 token");
  const candidates = (typeof keys === "string" ? [keys] : [...keys]).filter(Boolean);
  if (candidates.length === 0) throw new Error("no decryption key available");
  let last;
  for (const key of candidates) {
    try {
      return decryptOne(token, key);
    } catch (err) {
      last = err;
    }
  }
  throw new Error(`decryption failed with all configured keys: ${last.message}`);
}

// A line scan rather than a YAML parse: the key is one scalar, and this file
// stays free of dependencies. A settings path that is not a regular file is
// skipped; a regular file that cannot be read throws, so a broken project key
// never silently hands encryption to the global one. YAML's null spellings are
// a template placeholder, never a key anyone could rely on being secret.
function readKey(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*link_encryption_key:\s*["']?([^"'#\s]+)/.exec(line);
    if (m && !["null", "Null", "NULL", "~"].includes(m[1])) return m[1];
  }
  return null;
}

export function resolveKeys({ projectRoot = process.cwd(), home = os.homedir(), env = process.env } = {}) {
  const found = [
    readKey(path.join(projectRoot, ".agent-settings.yml")),
    readKey(path.join(home, ".event4u", "agent-config", "agent-settings.yml")) ??
      readKey(path.join(home, ".agent-config", "agent-settings.yml")),
    env.EVENT4U_LINK_KEY || null,
  ];
  return [...new Set(found.filter(Boolean))];
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const usage = "usage: link-crypto.mjs {encrypt,decrypt,keygen,keystatus} [--value V]\n";
  if (!["encrypt", "decrypt", "keygen", "keystatus"].includes(cmd)) {
    process.stderr.write(usage);
    return 2;
  }
  if (cmd === "keygen") {
    process.stdout.write(`${crypto.randomBytes(32).toString("base64url")}\n`);
    return 0;
  }
  let keys;
  try {
    keys = resolveKeys();
  } catch (err) {
    process.stderr.write(`error: cannot read a settings file: ${err.message}\n`);
    return 2;
  }
  if (cmd === "keystatus") {
    const home = os.homedir();
    const projectKey = readKey(path.join(process.cwd(), ".agent-settings.yml"));
    const globalKey =
      readKey(path.join(home, ".event4u", "agent-config", "agent-settings.yml")) ??
      readKey(path.join(home, ".agent-config", "agent-settings.yml"));
    process.stdout.write(`project key: ${projectKey ? "present" : "absent"}\n`);
    process.stdout.write(`user-global key: ${globalKey ? "present" : "absent"}\n`);
    process.stdout.write(`env EVENT4U_LINK_KEY: ${process.env.EVENT4U_LINK_KEY ? "present" : "absent"}\n`);
    process.stdout.write(`resolved key count: ${keys.length}\n`);
    return 0;
  }
  // Same reading as the reference CLI: the last --value wins, and a --value
  // with nothing after it falls back to stdin.
  let given = null;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--value") {
      given = rest[i + 1] ?? null;
      i += 1;
    } else if (rest[i].startsWith("--value=")) {
      given = rest[i].slice("--value=".length);
    }
  }
  const value = given !== null ? given : fs.readFileSync(0, "utf8").trim();
  if (keys.length === 0) {
    process.stderr.write(
      "error: no link_encryption_key found in project or user-global .agent-settings.yml (secrets.link_encryption_key)\n",
    );
    return 2;
  }
  try {
    process.stdout.write(`${cmd === "encrypt" ? encrypt(value, keys[0]) : decrypt(value, keys)}\n`);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  // exitCode rather than exit(): a pipe takes stdout asynchronously, and exit()
  // would cut a large token short while still reporting success.
  process.exitCode = main(process.argv.slice(2));
}
