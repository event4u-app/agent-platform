// road-to-views-that-are-told 1.3: the engine keeps a parsed transcript in memory
// and reads only what was appended; `timeline --json` asks it first and answers the
// same bytes whether the engine, an older engine or no engine answered.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { OPS, parseRequest } from "../src/protocol/messages.js";
import { startEngineServer, timelineParams } from "../src/engine/server.js";
import { callEngine } from "../src/engine/client.js";
import { TimelineCache } from "../src/engine/timelines.js";
import { cmdTimeline } from "../src/commands/bridge.js";
import { fromClaudeText } from "../src/timeline/claude.js";
import { page, redactEvents } from "../src/timeline/page.js";
import { timelineReaderId } from "../src/timeline/reader-id.js";

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/timeline");
const fixture = fs.readFileSync(path.join(FIX, "claude-2.1.316.jsonl"));
const lines = fixture.toString("utf8").split("\n").filter(Boolean);

function dir(): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "t-")));
}
const sockIn = (d: string) => (process.platform === "win32" ? `\\\\.\\pipe\\asw-tl-${path.basename(d)}` : path.join(d, "e.sock"));
const close = (s: net.Server) => new Promise((r) => s.close(r));

/** What a whole read of the file answers for the page, as the CLI computes it. */
function wholePage(file: string, limit = 200, before?: number, from?: number) {
  const r = fromClaudeText(fs.readFileSync(file, "utf8"));
  const p = page(r.events, limit, before, from);
  p.events = redactEvents(p.events);
  return JSON.stringify({ version: r.version, newerThanFixtures: r.newerThanFixtures, page: p });
}
const answerOf = (a: { version: string | null; newerThanFixtures: boolean; page: unknown }) => JSON.stringify({ version: a.version, newerThanFixtures: a.newerThanFixtures, page: a.page });
const revOf = (file: string) => {
  const st = fs.statSync(file, { bigint: true });
  return `${st.size}-${st.mtimeNs}`;
};

test("timeline is the seventh op; an engine without the cache answers unknown_op", async () => {
  assert.deepEqual([...OPS], ["hello", "ingest", "hook", "sessions", "children", "watch", "timeline"]);
  assert.equal(parseRequest('{"id":1,"op":"timeline","params":{"file":"/x.jsonl"}}').op, "timeline");
  const d = dir();
  const server = await startEngineServer(sockIn(d), () => null);
  try {
    const [r] = await callEngine(sockIn(d), [{ op: "timeline", params: { file: path.join(d, "x.jsonl"), reader: timelineReaderId() } }]);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.error.code, "unknown_op");
  } finally {
    await close(server);
  }
});

test("timelineParams: an absolute .jsonl path, whole numbers, and this build's reader; anything else is refused", () => {
  const id = timelineReaderId();
  const file = path.join(os.tmpdir(), "a.jsonl");
  assert.deepEqual(timelineParams({ file, reader: id, limit: 5, before: 9 }, id), { file, limit: 5, before: 9 });
  assert.deepEqual(timelineParams({ file, reader: id }, id), { file, limit: 200 });
  for (const bad of [{ file: "a.jsonl", reader: id }, { file: path.join(os.tmpdir(), "a.json"), reader: id }, { file, reader: id, limit: -1 }, { file, reader: id, from: 1.5 }, { file, reader: id, before: "3" }, { reader: id }]) {
    assert.throws(() => timelineParams(bad, id), (e: any) => e.code === "bad_request", JSON.stringify(bad));
  }
  assert.throws(() => timelineParams({ file }, id), (e: any) => e.code === "rejected", "no reader named");
  assert.throws(() => timelineParams({ file, reader: "another build" }, id), (e: any) => e.code === "rejected", "another build's reader");
});

test("the cache: a grown transcript reads only its new bytes and answers what a whole read answers", async () => {
  const d = dir();
  const file = path.join(d, "s.jsonl");
  const cut = fixture.indexOf(0x0a, fixture.length >> 1) + 20; // inside a line
  fs.writeFileSync(file, fixture.subarray(0, cut));
  const cache = new TimelineCache({ chunkBytes: 1000 });
  const a = await cache.read(file, { limit: 200 });
  assert.equal(answerOf(a), wholePage(file));
  assert.equal(a.rev, revOf(file));
  assert.deepEqual([cache.stats().starts, cache.stats().bytesRead], [1, cut]);
  fs.appendFileSync(file, fixture.subarray(cut));
  const b = await cache.read(file, { limit: 200 });
  assert.equal(answerOf(b), wholePage(file));
  assert.deepEqual([cache.stats().starts, cache.stats().bytesRead], [1, fixture.length], "the second read took only the appended bytes");
  const c = await cache.read(file, { limit: 3, before: 10 });
  assert.equal(answerOf(c), wholePage(file, 3, 10), "an earlier page from the same state");
  assert.equal(answerOf(await cache.read(file, { limit: 200, from: 4 })), wholePage(file, 200, undefined, 4));
  assert.equal(cache.stats().bytesRead, fixture.length, "an unchanged file reads no bytes");
});

test("the cache starts over when the file shrank, was replaced or was rewritten under the same name", async () => {
  const d = dir();
  const file = path.join(d, "s.jsonl");
  fs.writeFileSync(file, fixture);
  const cache = new TimelineCache();
  await cache.read(file, { limit: 200 });

  fs.writeFileSync(file, lines.slice(0, 10).join("\n") + "\n"); // shrank
  assert.equal(answerOf(await cache.read(file, { limit: 200 })), wholePage(file));
  assert.equal(cache.stats().starts, 2);

  const other = path.join(d, "o.jsonl"); // replaced: a new file renamed over it, longer than before
  fs.writeFileSync(other, lines.slice(20).join("\n") + "\n" + lines.slice(0, 20).join("\n") + "\n");
  fs.renameSync(other, file);
  assert.equal(answerOf(await cache.read(file, { limit: 200 })), wholePage(file));
  assert.equal(cache.stats().starts, 3);

  // Truncated and written again in place, longer, with a different head: the inode stays.
  const fd = fs.openSync(file, "r+");
  fs.ftruncateSync(fd, 0);
  fs.writeSync(fd, Buffer.from(lines.slice(5).join("\n") + "\n" + lines.join("\n") + "\n"), 0, undefined, 0);
  fs.closeSync(fd);
  assert.equal(answerOf(await cache.read(file, { limit: 200 })), wholePage(file));
  assert.equal(cache.stats().starts, 4);

  // The same head, but the bytes just before the old end changed: also not trusted.
  const before = fs.readFileSync(file);
  const changed = Buffer.from(before);
  changed[changed.length - 3] = changed[changed.length - 3] === 0x61 ? 0x62 : 0x61;
  fs.writeFileSync(file, Buffer.concat([changed, Buffer.from(lines[0] + "\n")]));
  assert.equal(answerOf(await cache.read(file, { limit: 200 })), wholePage(file));
  assert.equal(cache.stats().starts, 5);
});

test("the cache is bounded: at most N transcripts and a byte budget, least recently used dropped first", async () => {
  const d = dir();
  const files = [0, 1, 2, 3].map((i) => path.join(d, `s${i}.jsonl`));
  for (const f of files) fs.writeFileSync(f, fixture);
  const cache = new TimelineCache({ maxEntries: 2, maxBytes: fixture.length * 3 });
  await cache.read(files[0], { limit: 1 });
  await cache.read(files[1], { limit: 1 });
  await cache.read(files[0], { limit: 1 }); // files[0] is now the most recent
  await cache.read(files[2], { limit: 1 });
  assert.deepEqual(cache.stats().files, [files[0], files[2]], "the least recently used one went");
  assert.equal(cache.stats().entries, 2);

  const budget = new TimelineCache({ maxEntries: 8, maxBytes: Math.floor(fixture.length * 2.5) });
  for (const f of files) await budget.read(f, { limit: 1 });
  assert.deepEqual(budget.stats().files, [files[2], files[3]], "the byte budget holds two of them");
  assert.ok(budget.stats().bytes <= Math.floor(fixture.length * 2.5));

  const tiny = new TimelineCache({ maxBytes: 100 });
  const a = await tiny.read(files[0], { limit: 200 });
  assert.equal(answerOf(a), wholePage(files[0]), "a transcript over the whole budget is still answered");
  assert.equal(tiny.stats().entries, 0, "but not kept");
  tiny.clear();
  cache.clear();
  assert.equal(cache.stats().entries, 0);
});

test("the cache answers reads of one file one after another, and refuses what is not a regular file", async () => {
  const d = dir();
  const file = path.join(d, "s.jsonl");
  fs.writeFileSync(file, fixture.subarray(0, 4000));
  const cache = new TimelineCache({ chunkBytes: 512 });
  const first = cache.read(file, { limit: 200 });
  fs.appendFileSync(file, fixture.subarray(4000));
  const [a, b] = await Promise.all([first, cache.read(file, { limit: 200 })]);
  assert.equal(answerOf(b), wholePage(file));
  assert.ok(a.page.total <= b.page.total);
  assert.equal(cache.stats().starts, 1);
  await assert.rejects(cache.read(d, { limit: 1 }));
  await assert.rejects(cache.read(path.join(d, "missing.jsonl"), { limit: 1 }));
});

test("the cache writes nothing to disk", async () => {
  const d = dir();
  const file = path.join(d, "s.jsonl");
  fs.writeFileSync(file, fixture);
  const cache = new TimelineCache();
  await cache.read(file, { limit: 200 });
  fs.appendFileSync(file, lines[0] + "\n");
  await cache.read(file, { limit: 200 });
  assert.deepEqual(fs.readdirSync(d), ["s.jsonl"]);
  assert.ok(!fs.readdirSync(process.env.AGENT_SWITCH_HOME!).some((n) => /timeline/i.test(n)));
});

// ---- the CLI: engine first, the same bytes either way ----------------------

const ID = "9f640d3b-0a51-47b5-944c-934d3148a098";

/** The fixture as a Claude session in this test process's own state folder (tests/isolate-state.ts). */
function claudeSession(): string {
  const cfg = path.join(process.env.AGENT_SWITCH_HOME!, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-work-fx"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  const transcript = path.join(cfg, "projects", "-work-fx", `${ID}.jsonl`);
  fs.writeFileSync(transcript, fixture);
  return transcript;
}

async function printed(f: () => Promise<void>): Promise<string> {
  const log = console.log;
  let out = "";
  console.log = (s: string) => void (out += s + "\n");
  try {
    await f();
  } finally {
    console.log = log;
  }
  return out;
}

test("timeline --json: the engine's answer is byte-identical to the direct read, for the newest and an earlier page", async () => {
  const transcript = claudeSession();
  const d = dir();
  const addr = sockIn(d);
  const cache = new TimelineCache();
  const server = await startEngineServer(addr, () => null, { timelines: cache });
  try {
    for (const flags of [{ json: true }, { json: true, limit: "3", before: "12" }, { json: true, from: "5" }] as Record<string, string | boolean>[]) {
      const direct = await printed(() => cmdTimeline(ID, flags, { engineAddress: null }));
      const viaEngine = await printed(() => cmdTimeline(ID, flags, { engineAddress: addr }));
      assert.equal(viaEngine, direct, JSON.stringify(flags));
    }
    assert.equal(cache.stats().starts, 1, "the engine answered, from one parse");
    fs.appendFileSync(transcript, lines.slice(0, 6).join("\n") + "\n");
    const direct = await printed(() => cmdTimeline(ID, { json: true }, { engineAddress: null }));
    assert.equal(await printed(() => cmdTimeline(ID, { json: true }, { engineAddress: addr })), direct, "after an append");
    assert.deepEqual([cache.stats().starts, cache.stats().bytesRead], [1, fs.statSync(transcript).size]);
  } finally {
    await close(server);
  }
});

test("timeline --json falls back to the direct read, with the same bytes, when no engine, an older engine or another build answers", async () => {
  claudeSession();
  const direct = await printed(() => cmdTimeline(ID, { json: true }, { engineAddress: null }));
  const d = dir();
  // No engine listens.
  assert.equal(await printed(() => cmdTimeline(ID, { json: true }, { engineAddress: sockIn(d) })), direct);
  // An engine from before the op.
  const older = await startEngineServer(sockIn(d), () => null);
  try {
    assert.equal(await printed(() => cmdTimeline(ID, { json: true }, { engineAddress: sockIn(d) })), direct);
  } finally {
    await close(older);
  }
  // An engine whose reader is another build's.
  const d2 = dir();
  const other = await startEngineServer(sockIn(d2), () => null, { timelines: new TimelineCache(), readerId: "another build" });
  try {
    assert.equal(await printed(() => cmdTimeline(ID, { json: true }, { engineAddress: sockIn(d2) })), direct);
  } finally {
    await close(other);
  }
});
