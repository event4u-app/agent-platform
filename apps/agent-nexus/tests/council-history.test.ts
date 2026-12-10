import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { parseLive, readCouncils, readLiveHistory } from "../src/council-runs.js";
import { foldLive, liveHistorySteps, parseLiveEvents } from "../src/council-live-fold.js";
import { councilHistory } from "../src/commands/workflows.js";
import { RPC_METHODS } from "../src/remote.js";

// Roadmap boards-that-show-what-the-run-recorded 3.1: council history folds the first n lines of live.jsonl.

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "as-ch-"));
const ev = (o: Record<string, unknown>, at = "2026-11-24T10:00:00Z") => JSON.stringify({ v: 1, at, ...o }) + "\n";

const HEAD = ev({ type: "run.started", subcommand: "run", ask: "Ship it?", seats: [{ id: "anthropic#architect", member: "anthropic", model: "sonnet", role: "Architect" }, { id: "anthropic#skeptic", member: "anthropic", model: "opus", role: "Skeptic" }, { id: "gemini#outsider", member: "gemini", role: "Outsider", absent: "member \"gemini\" is not at the table" }] });
const BODY =
  ev({ type: "seat.started", seat: "anthropic#architect", turn: 1 }, "2026-11-24T10:00:01Z") +
  ev({ type: "seat.finished", seat: "anthropic#architect", turn: 1, ok: true, headline: "Verdict: ship it", output_tokens: 900, latency_ms: 4000 }, "2026-11-24T10:00:02Z") +
  ev({ type: "human.said", text: "Mind the upgrade path.", before: "anthropic#skeptic" }, "2026-11-24T10:00:03Z") +
  ev({ type: "run.paused", before: "anthropic#skeptic" }, "2026-11-24T10:00:04Z") +
  ev({ type: "run.resumed" }, "2026-11-24T10:00:05Z") +
  ev({ type: "seat.started", seat: "anthropic#skeptic", turn: 1 }, "2026-11-24T10:00:06Z") +
  ev({ type: "human.refused" }, "2026-11-24T10:00:07Z") +
  ev({ type: "seat.finished", seat: "anthropic#skeptic", turn: 1, ok: false, error: "timeout" }, "2026-11-24T10:00:08Z") +
  ev({ type: "seat.started", seat: "anthropic#skeptic", turn: 2 }, "2026-11-24T10:00:09Z") +
  ev({ type: "seat.finished", seat: "anthropic#skeptic", turn: 2, ok: true, headline: "Verdict: hold" }, "2026-11-24T10:00:10Z") +
  ev({ type: "run.finished", status: "completed" }, "2026-11-24T10:00:11Z");
const FULL = HEAD + BODY;
const STOPPED = HEAD + ev({ type: "seat.started", seat: "anthropic#architect", turn: 1 }) + ev({ type: "run.stopping", by: "human" }) + ev({ type: "seat.skipped", seat: "anthropic#skeptic", turn: 1 }) + ev({ type: "run.finished", status: "stopped" });
const OPEN = HEAD + ev({ type: "seat.started", seat: "anthropic#architect", turn: 1 });
const FIXTURES = { FULL, STOPPED, OPEN, CRLF: FULL.replace(/\n/g, "\r\n"), TORN: FULL + '{"type":"seat.sta' };

function table(stem: string, text: string) {
  const cwd = tmp();
  const dir = path.join(cwd, "agents", "runtime", "council", "live", stem);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "live.jsonl"), text);
  return { cwd, dir, stem };
}

test("foldLive over every event equals parseLive: today's table is the history's last frame", () => {
  for (const [name, text] of Object.entries(FIXTURES))
    for (const live of [true, false]) assert.deepEqual(foldLive(parseLiveEvents(text), "c", live), parseLive(text, "c", live), `${name}, session ${live ? "live" : "ended"}`);
  assert.equal(foldLive(parseLiveEvents("{}\n"), "c", true), null, "no run.started: no table");
});

test("a prefix of n events is exactly the table of the first n lines: never a later state, headline or turn", () => {
  const lines = FULL.split("\n").filter(Boolean);
  const events = parseLiveEvents(FULL);
  assert.equal(events.length, lines.length);
  for (let n = 0; n <= events.length; n++) {
    const prefix = lines.slice(0, n).join("\n");
    assert.deepEqual(foldLive(events, "c", true, { upTo: n, feedKeep: Infinity }), n ? foldLive(parseLiveEvents(prefix), "c", true, { feedKeep: Infinity }) : null, `prefix ${n}`);
    const frame = foldLive(events, "c", true, { upTo: n });
    const later = lines.slice(n).join("\n");
    for (const s of frame?.seats ?? []) {
      if (s.headline) assert.ok(prefix.includes(s.headline), `prefix ${n}: ${s.id}'s headline is in the first ${n} lines`);
      if (s.turn) assert.ok(prefix.includes(`"turn":${s.turn}`), `prefix ${n}: ${s.id}'s turn is in the first ${n} lines`);
    }
    if (later.includes("Verdict: hold")) assert.ok(!JSON.stringify(frame).includes("Verdict: hold"), `prefix ${n} does not know the skeptic's final answer`);
  }
  const before = foldLive(events, "c", true, { upTo: 9 })!;
  assert.deepEqual(before.seats.map((s) => [s.id, s.state, s.turn]), [["anthropic#architect", "answered", 1], ["anthropic#skeptic", "failed", 1], ["gemini#outsider", "absent", 0]]);
  assert.equal(before.status, "running", "an unfinished prefix of a live session runs");
  assert.equal(foldLive(events, "c", true, { upTo: 5 })!.status, "paused");
});

test("liveHistorySteps: the whole feed, each line with the event count that makes it", () => {
  const steps = liveHistorySteps(parseLiveEvents(FULL), "c");
  assert.deepEqual(steps.map((s) => s.n), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(steps[0]!.text, "Architect is thinking (turn 1)");
  const events = parseLiveEvents(FULL);
  for (const s of steps) assert.deepEqual(foldLive(events, "c", true, { upTo: s.n, feedKeep: Infinity })!.feed.at(-1), { at: s.at, text: s.text, kind: s.kind, code: s.code, ...(s.params ? { params: s.params } : {}) }, `step ${s.n}`);
  let long = HEAD;
  for (let i = 1; i <= 60; i++) long += ev({ type: "seat.started", seat: "anthropic#architect", turn: i }) + ev({ type: "seat.finished", seat: "anthropic#architect", turn: i, ok: true, headline: `h${i}` });
  assert.equal(parseLive(long, "c", true)!.feed.length, 40, "the live table keeps 40");
  assert.equal(liveHistorySteps(parseLiveEvents(long), "c").length, 120, "history reaches every line (F5)");
});

test("readLiveHistory: every event, bounded the way the table bounds them, nothing else carried", () => {
  const big = HEAD + ev({ type: "seat.finished", seat: "anthropic#architect", turn: 1, ok: true, headline: "h".repeat(500), error: "e".repeat(900), secret: "never leaves" }) + ev({ type: "human.said", text: "x".repeat(5000) });
  const t = table("c-big", big);
  const h = readLiveHistory(t.cwd, t.stem, true)!;
  assert.deepEqual([h.total, h.pruned, h.events.length], [3, false, 3]);
  const fin = h.events[1]!;
  assert.deepEqual([String(fin.headline).length, String(fin.error).length, "secret" in fin], [160, 300, false]);
  assert.equal(String(h.events[2]!.text).length, 2000);
  assert.ok(!("ask" in h.events[0]!), "the ask stays with the board's own read");
  assert.deepEqual(foldLive(h.events, t.stem, true), parseLive(big, t.stem, true), "the bounded events fold to today's table");
  const full = table("c-full", FULL);
  assert.deepEqual(foldLive(readLiveHistory(full.cwd, full.stem, false)!.events, full.stem, false), parseLive(FULL, full.stem, false));
});

test("readLiveHistory: a log over the read bound is marked pruned, its head is gone", () => {
  let text = FULL;
  while (text.length < 2.2 * 1024 * 1024) text += ev({ type: "human.said", text: "y".repeat(1500) });
  const t = table("c-pruned", text);
  const h = readLiveHistory(t.cwd, t.stem, true)!;
  assert.equal(h.pruned, true);
  assert.ok(h.total < text.split("\n").filter(Boolean).length);
  assert.ok(!h.events.some((e) => e.type === "run.started"), "the head is past the bound");
  assert.equal(foldLive(h.events, t.stem, true), null);
});

const linkable = process.platform === "win32" ? "symlinks need privileges on Windows" : false;

test("readLiveHistory: confined to the council's live folder", () => {
  const t = table("c-ok", FULL);
  assert.equal(readLiveHistory(t.cwd, "../c-ok", true), null, "not a run name");
  assert.equal(readLiveHistory(t.cwd, "c-none", true), null, "no such table");
  assert.equal(readLiveHistory(tmp(), "c-ok", true), null, "no live folder");
});

test("readLiveHistory: a live.jsonl that links out of the live folder reads nothing", { skip: linkable }, () => {
  const outside = path.join(fs.realpathSync.native(tmp()), "elsewhere.jsonl");
  fs.writeFileSync(outside, FULL);
  const t = table("c-link", "");
  fs.rmSync(path.join(t.dir, "live.jsonl"));
  fs.symlinkSync(outside, path.join(t.dir, "live.jsonl"));
  assert.equal(readLiveHistory(t.cwd, t.stem, true), null);
});

test("workflows --council RUN --history --json: the first folder that has the table answers", () => {
  const t = table("c-cli", FULL);
  const out = councilHistory([tmp(), t.cwd], t.stem, true);
  assert.ok(!("error" in out));
  assert.deepEqual(Object.keys(out).sort(), ["council", "events", "pruned", "sessionLive", "total"]);
  assert.deepEqual([out.council, out.total, out.pruned, out.sessionLive, out.events.length], ["c-cli", 12, false, true, 12]);
  assert.deepEqual(councilHistory([tmp()], "c-cli", true), { error: "no live council c-cli" });
  assert.deepEqual(councilHistory([t.cwd], "../x", true), { error: "../x is not a council run name" });
});

test("history has no agent door: no MCP tool, no remote rpc method (AC-6)", () => {
  const nx = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const reach = /readLiveHistory|council-live-fold|liveHistorySteps|--history/;
  assert.ok(!Object.keys(RPC_METHODS).some((m) => /history|council/i.test(m)), "remote rpc offers no council history");
  const link = path.join(nx, "src", "link");
  for (const f of fs.readdirSync(link).filter((n) => n.endsWith(".ts"))) assert.ok(!reach.test(fs.readFileSync(path.join(link, f), "utf8")), `src/link/${f} names no council history`);
  assert.ok(!reach.test(fs.readFileSync(path.join(nx, "src", "remote.ts"), "utf8")), "src/remote.ts names no council history");
  const allow = JSON.parse(fs.readFileSync(path.join(nx, "gui", "src-tauri", "cli-allowlist.json"), "utf8")) as { commands: { id: string; windows: string[]; args: unknown[] }[] };
  const entries = allow.commands.filter((c) => JSON.stringify(c.args).includes("--history"));
  assert.deepEqual(entries.map((c) => [c.id, c.windows]), [["workflows-council-history", ["main"]]], "only the main window reads council history");
});

test("a named live.jsonl over the read bound whose head was cut: the view says so, so history can be offered (F4)", () => {
  let text = FULL;
  while (text.length < 2.2 * 1024 * 1024) text += ev({ type: "human.said", text: "y".repeat(1500) });
  const t = table("c-cut", text);
  const mentions = `agents/runtime/council/responses/${t.stem}`;
  const views = readCouncils(t.cwd, mentions, true);
  const v = views.find((x) => x.name === t.stem);
  assert.ok(v, "the run is on the board");
  assert.equal(v.live, undefined, "nothing to fold");
  assert.equal(v.livePruned, true);
  // with a response file the marker joins that view
  const resp = path.join(t.cwd, "agents", "runtime", "council", "responses");
  fs.mkdirSync(resp, { recursive: true });
  fs.writeFileSync(path.join(resp, `${t.stem}.json`), JSON.stringify({ subcommand: "run", responses: [] }));
  const joined = readCouncils(t.cwd, mentions + ` responses/${t.stem}.json`, true).filter((x) => x.name === t.stem);
  assert.equal(joined.length, 1);
  assert.equal(joined[0]!.livePruned, true);
  // a small log carries no marker
  const small = table("c-small", FULL);
  assert.equal(readCouncils(small.cwd, `responses/${small.stem}`, true)[0]!.livePruned, undefined);
});

test("every feed line carries a stable code and its params; the English text stays for the CLI (F8)", () => {
  const live = parseLive(FULL, "c", true)!;
  assert.deepEqual(
    live.feed.map((f) => [f.code, f.params ?? {}]),
    [
      ["seat.thinking", { seat: "Architect", turn: 1 }],
      ["seat.answered", { seat: "Architect", headline: "Verdict: ship it" }],
      ["human.said", { text: "Mind the upgrade path." }],
      ["run.paused", {}],
      ["run.resumed", {}],
      ["seat.thinking", { seat: "Skeptic", turn: 1 }],
      ["human.refused", {}],
      ["seat.failed", { seat: "Skeptic", error: "timeout" }],
      ["seat.thinking", { seat: "Skeptic", turn: 2 }],
      ["seat.answered", { seat: "Skeptic", headline: "Verdict: hold" }],
      ["run.finished.completed", {}],
    ],
  );
  assert.equal(live.feed[0]!.text, "Architect is thinking (turn 1)");
  assert.equal(live.feed.at(-1)!.text, "The table finished");
  const stopped = parseLive(STOPPED, "c", true)!;
  assert.deepEqual(stopped.feed.map((f) => f.code), ["seat.thinking", "run.stopping.you", "run.finished.stopped"]);
  const limit = parseLive(HEAD + ev({ type: "run.stopping", by: "pause-limit" }), "c", true)!;
  assert.deepEqual([limit.feed[0]!.code, limit.feed[0]!.text], ["run.stopping.pauseLimit", "The pause ran out — the table stops"]);
  const plain = parseLive(HEAD + ev({ type: "seat.finished", seat: "anthropic#architect", ok: true }) + ev({ type: "seat.finished", seat: "anthropic#skeptic", ok: false }), "c", true)!;
  assert.deepEqual(plain.feed.map((f) => [f.code, f.params, f.text]), [["seat.answeredPlain", { seat: "Architect" }, "Architect: answered"], ["seat.failedPlain", { seat: "Skeptic" }, "Skeptic failed: no answer"]]);
});
