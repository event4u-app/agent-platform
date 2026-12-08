// The host's text recognition for pictures (src/clips-ocr.ts; roadmap step 7.5): a precompiled helper
// on macOS only, the picture on stdin, a hard timeout and an output cap; everything else is null
// ("not checked"). Stand-in helpers are small sh scripts; no test reads a real picture or runs Vision.
// With AGENT_NEXUS_OCR_HELPER pointing at a built helper on macOS, the last test runs it on a
// synthetic blank PNG.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { deflateSync } from "node:zlib";

import { hostRecognizer, OCR_HELPER_ENV, OCR_OUTPUT_CAP, ocrHelperPath, parseOcrOutput } from "../src/clips-ocr.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const canSpawnScripts = process.platform !== "win32";

const made: string[] = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function helper(body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-ocrhost-"));
  made.push(dir);
  const file = path.join(dir, "helper");
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  return file;
}

test("off macOS there is no recognizer, whatever the env names", () => {
  for (const platform of ["linux", "win32", "freebsd"] as NodeJS.Platform[]) {
    assert.equal(hostRecognizer({ platform, env: { [OCR_HELPER_ENV]: "/bin/sh" } }), null, platform);
    assert.equal(ocrHelperPath({ platform, env: {} }), null);
  }
  // This machine's own answer: null unless it is macOS with a helper.
  if (process.platform !== "darwin") assert.equal(hostRecognizer(), null);
});

test("on macOS: no helper, `off`, a relative path, a folder or a file that does not run is no recognizer", () => {
  const darwin = { platform: "darwin" as const };
  assert.equal(hostRecognizer({ ...darwin, env: {}, bundled: path.join(os.tmpdir(), "nx-no-such-helper") }), null);
  assert.equal(hostRecognizer({ ...darwin, env: { [OCR_HELPER_ENV]: "off" } }), null);
  assert.equal(hostRecognizer({ ...darwin, env: { [OCR_HELPER_ENV]: "nexus-ocr" } }), null, "never looked up on PATH");
  assert.equal(hostRecognizer({ ...darwin, env: { [OCR_HELPER_ENV]: os.tmpdir() } }), null);
  if (canSpawnScripts) {
    const notExec = helper("exit 0");
    fs.chmodSync(notExec, 0o600);
    assert.equal(hostRecognizer({ ...darwin, env: { [OCR_HELPER_ENV]: notExec } }), null);
  }
});

test("the helper's answer is read strictly", () => {
  assert.deepEqual(parseOcrOutput('{"v":1,"lines":["a","b"]}\n'), ["a", "b"]);
  assert.deepEqual(parseOcrOutput('banner\r\n{"v":1,"lines":[]}\r\n'), []);
  for (const bad of ["", "not json", '{"v":2,"lines":[]}', '{"v":1,"lines":"x"}', '{"v":1,"lines":[1]}', '{"v":1}', JSON.stringify({ v: 1, lines: Array(2001).fill("x") })])
    assert.equal(parseOcrOutput(bad), null, bad);
  // Over a limit is not a check: never cut to fit (a token past the cut would pass).
  assert.equal(parseOcrOutput(JSON.stringify({ v: 1, lines: ["y".repeat(4097)] })), null);
  assert.deepEqual(parseOcrOutput(JSON.stringify({ v: 1, lines: ["y".repeat(4096)] })), ["y".repeat(4096)]);
});

test("a stand-in helper: the picture arrives on stdin, nothing on argv but the mode, the lines come back", { skip: canSpawnScripts ? false : "Windows runs no sh script; its branch is the null above" }, () => {
  const h = helper(`n=$(wc -c | tr -d ' ')\nprintf '{"v":1,"lines":["%s","%s"]}\\n' "$n" "$1"`);
  const rec = hostRecognizer({ platform: "darwin", env: { [OCR_HELPER_ENV]: h } });
  assert.ok(rec);
  assert.deepEqual(rec(PNG, "image/png"), [String(PNG.length), "recognize"]);
});

test("a helper that fails, hangs, talks too much or answers nonsense is null, not an empty list", { skip: canSpawnScripts ? false : "Windows runs no sh script; its branch is the null above" }, () => {
  const run = (body: string, timeoutMs = 5_000) => hostRecognizer({ platform: "darwin", env: { [OCR_HELPER_ENV]: helper(body) }, timeoutMs })!(PNG, null);
  assert.equal(run("cat >/dev/null; exit 3"), null);
  assert.equal(run("exec sleep 30", 300), null, "timeout");
  assert.equal(run(`cat >/dev/null; head -c ${OCR_OUTPUT_CAP + 10} /dev/zero | tr '\\0' 'a'`), null, "output cap");
  assert.equal(run("cat >/dev/null; echo hello"), null);
  // A helper removed after the recognizer was made.
  const h = helper('cat >/dev/null; echo \'{"v":1,"lines":[]}\'');
  const rec = hostRecognizer({ platform: "darwin", env: { [OCR_HELPER_ENV]: h } })!;
  assert.deepEqual(rec(PNG, null), []);
  fs.rmSync(h);
  assert.equal(rec(PNG, null), null);
});

/** A blank 64x32 grey PNG, built here: no real picture. */
function blankPng(): Uint8Array {
  const crc = (buf: Buffer) => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const w = 64;
  const h = 32;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const raw = Buffer.alloc(h * (w + 1), 0x80);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

const realHelper = process.platform === "darwin" ? ocrHelperPath({ env: process.env }) : null;

test("the built helper (macOS, AGENT_NEXUS_OCR_HELPER set) reads a blank picture as no lines", { skip: realHelper && process.env[OCR_HELPER_ENV] ? false : "no built helper named by AGENT_NEXUS_OCR_HELPER on this macOS machine" }, () => {
  const rec = hostRecognizer({ env: process.env })!;
  assert.deepEqual(rec(blankPng(), "image/png"), []);
  assert.equal(rec(new Uint8Array([1, 2, 3, 4]), null), null, "not a picture: the helper fails, null");
});
