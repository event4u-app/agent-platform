import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { readHistory } from "../src/history.js";
import { appendEvent, readEvents, EVENT_RING_CAP } from "../src/hooks.js";
import { updateJsonLocked, writeJsonAtomic } from "../src/shared-json.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC_URL = (name: string): string => pathToFileURL(path.join(HERE, "..", "src", name)).href;

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "asw-shared-json-"));
}

/** Run `script` in a real node child; resolves when it exits 0. */
function child(script: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`child exited ${code}: ${err}`))));
  });
}

/** Two writers run while the parent keeps reading `file` with `read`; returns how many reads threw. */
async function race(file: string, scripts: string[], read: () => void): Promise<{ readErrors: number; reads: number }> {
  let done = false;
  const all = Promise.all(scripts.map(child)).finally(() => (done = true));
  let readErrors = 0;
  let reads = 0;
  while (!done) {
    try {
      read();
    } catch {
      readErrors++;
    }
    reads++;
    await new Promise((r) => setImmediate(r));
  }
  await all;
  return { readErrors, reads };
}

test("writeJsonAtomic leaves no temp file and replaces the content", () => {
  const dir = tmp();
  try {
    const f = path.join(dir, "sub", "x.json");
    writeJsonAtomic(f, { a: 1 });
    writeJsonAtomic(f, { a: 2 });
    assert.deepEqual(JSON.parse(fs.readFileSync(f, "utf8")), { a: 2 });
    assert.deepEqual(fs.readdirSync(path.dirname(f)), ["x.json"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("updateJsonLocked passes null for an absent file and returns the new value", () => {
  const dir = tmp();
  try {
    const f = path.join(dir, "n.json");
    assert.equal(updateJsonLocked<{ n: number }>(f, (c) => ({ n: (c?.n ?? 0) + 1 })).n, 1);
    assert.equal(updateJsonLocked<{ n: number }>(f, (c) => ({ n: (c?.n ?? 0) + 1 })).n, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("two processes appending history 200 times each leave 400 samples and no concurrent read fails", async () => {
  const dir = tmp();
  try {
    const f = path.join(dir, "usage-history.json");
    const script = (who: number): string => `
      import { appendSample } from ${JSON.stringify(SRC_URL("history.js"))};
      for (let i = 0; i < 200; i++) {
        appendSample(${JSON.stringify(f)}, { windows: [{ key: "five_hour", label: "5h", utilization: i, resetsAt: null }], routines: null, capturedAt: new Date(Date.UTC(2026, 0, 1, ${who}, 0, i)).toISOString() });
      }`;
    const { readErrors } = await race(f, [script(1), script(2)], () => {
      if (fs.existsSync(f)) JSON.parse(fs.readFileSync(f, "utf8"));
    });
    assert.equal(readErrors, 0, "a reader never saw a half-written file");
    assert.equal(readHistory(f).length, 400);
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp")), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("two processes appending 200 hook events each lose none and tear none", async () => {
  const dir = tmp();
  try {
    const f = path.join(dir, "events", "claude-work.jsonl");
    const script = (who: string): string => `
      import { appendEvent } from ${JSON.stringify(SRC_URL("hooks.js"))};
      for (let i = 0; i < 200; i++) appendEvent(${JSON.stringify(f)}, { event: "Stop", at: "2026-01-01T00:00:00.000Z", sessionId: "${who}" + i });`;
    const { readErrors } = await race(f, [script("a"), script("b")], () => {
      readEvents(f);
    });
    assert.equal(readErrors, 0);
    const ids = new Set(readEvents(f).map((e) => e.sessionId));
    assert.equal(ids.size, 400);
    for (const who of ["a", "b"]) for (let i = 0; i < 200; i++) assert.ok(ids.has(who + i), `${who}${i} kept`);
    // Every line of the file parses: nothing was torn.
    for (const line of fs.readFileSync(f, "utf8").split("\n").filter(Boolean)) JSON.parse(line);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("appendEvent rotates to .1 past the byte threshold and readEvents reads both generations", () => {
  const dir = tmp();
  try {
    const f = path.join(dir, "e.jsonl");
    for (let i = 0; i < 30; i++) appendEvent(f, { event: "Stop", at: "2026-01-01T00:00:00.000Z", sessionId: `s${i}` }, { rotateBytes: 600 });
    assert.ok(fs.existsSync(`${f}.1`), "rotated");
    assert.ok(fs.statSync(f).size < 600 + 200);
    assert.ok(!fs.existsSync(`${f}.rotate.lock`), "lock released");
    const ids = readEvents(f).map((e) => e.sessionId);
    assert.equal(ids[ids.length - 1], "s29");
    assert.deepEqual(ids, [...ids].sort((a, b) => Number(a!.slice(1)) - Number(b!.slice(1))), "oldest first");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a file cut off mid-line does not swallow the next record, and readEvents skips the torn line", () => {
  const dir = tmp();
  try {
    const f = path.join(dir, "e.jsonl");
    fs.writeFileSync(f, JSON.stringify({ event: "Stop", at: "x", sessionId: "keep" }) + "\n" + '{"event":"St');
    appendEvent(f, { event: "SessionEnd", at: "y", sessionId: "next" });
    assert.deepEqual(readEvents(f).map((e) => e.sessionId), ["keep", "next"]);
    assert.ok(EVENT_RING_CAP > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale rotation lock is taken over, a fresh one makes the writer skip rotation", () => {
  const dir = tmp();
  try {
    const f = path.join(dir, "e.jsonl");
    fs.writeFileSync(`${f}.rotate.lock`, "");
    for (let i = 0; i < 10; i++) appendEvent(f, { event: "Stop", at: "x", sessionId: `s${i}` }, { rotateBytes: 100 });
    assert.ok(!fs.existsSync(`${f}.1`), "fresh lock held: no rotation, appends still land");
    assert.equal(readEvents(f).length, 10);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(`${f}.rotate.lock`, old, old);
    appendEvent(f, { event: "Stop", at: "x", sessionId: "s10" }, { rotateBytes: 100 });
    assert.ok(fs.existsSync(`${f}.1`), "stale lock taken over");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
