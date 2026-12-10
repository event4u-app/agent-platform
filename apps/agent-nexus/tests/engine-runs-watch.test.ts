// Run files reach an open board (road-to-boards-that-show-what-the-run-recorded 1.5, F8).
// A council seat line or a bracket match file is written by the agent, not through a hook,
// so the engine's `sessions` notice never follows it. These tests run a real engine socket
// over a temporary project folder (never the person's state) and time what a watcher hears.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import type { WatchTopic } from "../src/protocol/messages.js";
import { startEngineServer, storeHandler } from "../src/engine/server.js";
import { WatchHub } from "../src/engine/watch.js";
import { callEngine, watchEngine } from "../src/engine/client.js";
import { RunFolders, runFolderTargets, runFolderWatches, watchRunFolders } from "../src/engine/run-folders.js";
import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";

const storeSkip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

/** The board's budget for a run-file change (roadmap 1.5 verify). */
const BUDGET_MS = 5000;

function root(): string {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "rw-"));
  fs.mkdirSync(path.join(r, "claude", "work", "config"), { recursive: true });
  return r;
}
const sockIn = (dir: string) => (process.platform === "win32" ? `\\\\.\\pipe\\asw-runs-${path.basename(dir)}` : path.join(dir, "e.sock"));
const close = (s: net.Server) => new Promise((r) => s.close(r));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A project with a council live log and a bracket run, as Agent Config lays them out. */
function project(r: string): { cwd: string; live: string; match: string } {
  const cwd = path.join(r, "proj");
  const live = path.join(cwd, "agents", "runtime", "council", "live", "c1", "live.jsonl");
  const run = path.join(cwd, "agents", "runtime", "bracket", "run1");
  fs.mkdirSync(path.dirname(live), { recursive: true });
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(live, '{"seat":"a","text":"first"}\n');
  fs.writeFileSync(path.join(run, "bracket.json"), "{}\n");
  return { cwd, live, match: path.join(run, "m1-verdict.md") };
}

/** Milliseconds until `topic` arrives, or null when it did not within `ms`. */
function firstOf(seen: { topic: WatchTopic; at: number }[], topic: WatchTopic, since: number, ms: number): Promise<number | null> {
  return new Promise((resolve) => {
    const end = Date.now() + ms;
    const look = () => {
      const hit = seen.find((s) => s.topic === topic && s.at >= since);
      if (hit) return resolve(hit.at - since);
      if (Date.now() >= end) return resolve(null);
      setTimeout(look, 25);
    };
    look();
  });
}

async function engine(r: string) {
  const store = await Store.open(storeFile(r));
  const addr = sockIn(r);
  const hub = new WatchHub();
  const server = await startEngineServer(addr, storeHandler(store, r, hub), { hub });
  const stopRuns = watchRunFolders(hub, () => store.recentCwds(), { refreshMs: 0 });
  return {
    store,
    addr,
    hub,
    async close() {
      stopRuns();
      await close(server);
      store.close();
    },
  };
}

test("measured: a watcher that asks for no topic (the app's window watch) hears nothing of a run-file write within 5 s", { skip: storeSkip }, async () => {
  const r = root();
  const p = project(r);
  const e = await engine(r);
  const seen: { topic: WatchTopic; at: number }[] = [];
  const w = await watchEngine(e.addr, { onTopic: (topic) => seen.push({ topic, at: Date.now() }) });
  try {
    assert.equal(w.status, "watching");
    await callEngine(e.addr, [{ op: "hook", params: { payload: { hook_event_name: "SessionStart", session_id: "s1", cwd: p.cwd }, env: { CLAUDE_CONFIG_DIR: path.join(r, "claude", "work", "config") } } }]);
    await wait(200);
    const since = Date.now();
    fs.appendFileSync(p.live, '{"seat":"b","text":"second"}\n');
    fs.writeFileSync(p.match, "verdict\n");
    await wait(BUDGET_MS);
    assert.deepEqual(seen.filter((s) => s.at >= since), [], "no notice follows a run-file write: without `runs` the board waits for its 60 s poll");
    assert.equal(e.hub.wanted("runs"), false, "nobody asked for runs: the engine watches no run folder");
  } finally {
    w.close();
    await e.close();
  }
});

test("a watcher of `runs` hears a council seat line and a bracket match file within 5 s, as the topic alone", { skip: storeSkip }, async () => {
  const r = root();
  const p = project(r);
  const e = await engine(r);
  const seen: { topic: WatchTopic; at: number }[] = [];
  const lines: string[] = [];
  await callEngine(e.addr, [{ op: "hook", params: { payload: { hook_event_name: "SessionStart", session_id: "s1", cwd: p.cwd }, env: { CLAUDE_CONFIG_DIR: path.join(r, "claude", "work", "config") } } }]);
  const w = await watchEngine(e.addr, { topics: ["sessions", "runs"], onTopic: (topic) => seen.push({ topic, at: Date.now() }), onLine: (l) => lines.push(l) });
  try {
    assert.equal(w.status, "watching");
    await wait(300); // fs.watch arms asynchronously on some platforms
    let since = Date.now();
    fs.appendFileSync(p.live, '{"seat":"b","text":"second"}\n');
    const seat = await firstOf(seen, "runs", since, BUDGET_MS);
    assert.notEqual(seat, null, "a seat line reaches the watcher");
    await wait(100);
    since = Date.now();
    fs.writeFileSync(p.match, "verdict\n");
    const match = await firstOf(seen, "runs", since, BUDGET_MS);
    assert.notEqual(match, null, "a match file reaches the watcher");
    for (const l of lines.filter((x) => !/"id"/.test(x))) assert.match(l, /^\{"topic":"(sessions|runs)"\}$/, "a notice is the topic and nothing else");
    console.log(`# runs notice after a seat line: ${seat} ms; after a match file: ${match} ms`);
  } finally {
    w.close();
  }
  // The way out: the last watcher of `runs` gone, every folder watch ends.
  for (let i = 0; i < 40 && e.hub.wanted("runs"); i++) await wait(25);
  assert.equal(e.hub.wanted("runs"), false);
  await e.close();
});

test("an engine asked for no topic sends the three it always sent, never `runs`", { skip: storeSkip }, async () => {
  const r = root();
  const e = await engine(r);
  try {
    const [a] = await callEngine(e.addr, [{ op: "watch" }]);
    assert.ok(a.ok);
    assert.deepEqual((a.result as { topics: string[] }).topics, ["sessions", "needs", "limits"]);
  } finally {
    await e.close();
  }
});

test("hub: demand for a topic starts with the first watcher of it and ends with the last", () => {
  const hub = new WatchHub();
  const states: boolean[] = [];
  hub.onDemand("runs", (on) => states.push(on));
  const sock = () => {
    const closers: (() => void)[] = [];
    return {
      write: () => true,
      writableNeedDrain: false,
      once(ev: string, fn: () => void) {
        if (ev === "close") closers.push(fn);
        return this;
      },
      destroy() {},
      close: () => closers.forEach((f) => f()),
    };
  };
  const a = sock();
  const b = sock();
  hub.add(a, ["sessions"]);
  assert.deepEqual(states, []);
  hub.add(a, ["sessions", "runs"]);
  hub.add(b, ["runs"]);
  assert.deepEqual(states, [true]);
  a.close();
  assert.deepEqual(states, [true]);
  hub.add(b, ["needs"]); // asking again replaces the topics
  assert.deepEqual(states, [true, false]);
  hub.add(b, ["runs"]);
  hub.closeAll();
  assert.deepEqual(states, [true, false, true, false]);
});

test("targets: only agents/runtime/bracket and agents/runtime/council under a session folder, links resolved and confined, newest first, bounded", () => {
  const r = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rt-")));
  const mk = (...p: string[]) => (fs.mkdirSync(path.join(r, ...p), { recursive: true }), path.join(r, ...p));
  const a = mk("a");
  mk("a", "agents", "runtime", "bracket");
  mk("a", "agents", "runtime", "council");
  const b = mk("b");
  mk("b", "agents", "runtime", "council");
  const outside = mk("elsewhere");
  const c = mk("c");
  mk("c", "agents", "runtime");
  let linked = true;
  try {
    fs.symlinkSync(outside, path.join(c, "agents", "runtime", "bracket"), "junction");
  } catch {
    linked = false; // no right to make links here (Windows without developer mode)
  }
  const got = runFolderTargets([b, a, a, "relative/path", c, path.join(r, "missing")], 16);
  assert.deepEqual(got, [path.join(b, "agents", "runtime", "council"), path.join(a, "agents", "runtime", "bracket"), path.join(a, "agents", "runtime", "council")]);
  if (linked) assert.ok(!got.some((g) => g.startsWith(outside)), "a link out of the session folder is not followed");
  assert.equal(runFolderWatches([b, a], 2).length, 2, "at most `max` folder watches, a missing root's parent counted");
});

test("folder watches: a failing fs.watch never throws, stop ends every watch, the next start watches again", () => {
  const r = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rf-")));
  fs.mkdirSync(path.join(r, "agents", "runtime", "council"), { recursive: true });
  fs.mkdirSync(path.join(r, "agents", "runtime", "bracket"), { recursive: true });
  const open = new Set<string>();
  let calls = 0;
  const watch = ((dir: string) => {
    calls++;
    if (dir.endsWith("bracket")) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    open.add(dir);
    return { close: () => open.delete(dir), on: () => undefined } as unknown as fs.FSWatcher;
  }) as unknown as typeof fs.watch;
  let changes = 0;
  const f = new RunFolders({ cwds: () => [r], onChange: () => changes++, watch });
  f.start();
  assert.equal(open.size, 1, "the council folder is watched, the failing one is skipped");
  f.stop();
  assert.equal(open.size, 0, "stop closes every folder watch");
  f.start();
  assert.ok(calls >= 3);
  f.stop();
  assert.equal(open.size, 0);
  assert.equal(changes, 0);
});

test("M2: a run folder made after the watch started is watched once its parent changes, without waiting for a `sessions` publish", () => {
  const r = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rf-late-")));
  const runtime = path.join(r, "agents", "runtime");
  fs.mkdirSync(path.join(runtime, "council"), { recursive: true });
  const open = new Map<string, { recursive: boolean; listener: (ev: string, name: string | null) => void }>();
  const watch = ((dir: string, opts: { recursive: boolean }, listener: (ev: string, name: string | null) => void) => {
    open.set(dir, { recursive: opts.recursive, listener });
    return { close: () => open.delete(dir), on: () => undefined } as unknown as fs.FSWatcher;
  }) as unknown as typeof fs.watch;
  let changes = 0;
  const f = new RunFolders({ cwds: () => [r], onChange: () => changes++, watch });
  f.start();
  assert.deepEqual(f.folders().sort(), [runtime, path.join(runtime, "council")].sort(), "the missing bracket root's parent is watched");
  assert.equal(open.get(runtime)!.recursive, false, "the parent is watched without recursion");
  open.get(runtime)!.listener("rename", "notes.txt");
  assert.equal(open.has(path.join(runtime, "bracket")), false, "an unrelated name in the parent changes nothing");
  fs.mkdirSync(path.join(runtime, "bracket"));
  open.get(runtime)!.listener("rename", "bracket");
  assert.deepEqual(f.folders().sort(), [path.join(runtime, "bracket"), path.join(runtime, "council")].sort(), "the new root is watched; the parent watch ends with nothing missing");
  assert.equal(open.get(path.join(runtime, "bracket"))!.recursive, true);
  assert.equal(changes, 0, "a parent change is not a run change");
  f.stop();
  assert.equal(open.size, 0, "stop ends the parent watch too");
});

test("M2: the parent watch is confined to <cwd>/agents/runtime and counted in the cap", () => {
  const r = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rf-cap-")));
  const a = path.join(r, "a");
  const b = path.join(r, "b");
  fs.mkdirSync(path.join(a, "agents", "runtime"), { recursive: true });
  fs.mkdirSync(path.join(b, "agents"), { recursive: true });
  const open = new Set<string>();
  const watch = ((dir: string) => (open.add(dir), { close: () => open.delete(dir), on: () => undefined })) as unknown as typeof fs.watch;
  const f = new RunFolders({ cwds: () => [a, b], onChange: () => undefined, watch, max: 1 });
  f.start();
  assert.deepEqual(f.folders(), [path.join(a, "agents", "runtime")], "one parent for both missing roots; b has no agents/runtime, so nothing above it is watched");
  f.stop();
  const g = new RunFolders({ cwds: () => [b], onChange: () => undefined, watch });
  g.start();
  assert.deepEqual(g.folders(), [], "never <cwd>/agents or <cwd> itself");
  g.stop();
});

test("M2 (real fs.watch): a bracket root made after start is watched, and a match file in it is a run change", async () => {
  const r = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rf-real-")));
  const runtime = path.join(r, "agents", "runtime");
  fs.mkdirSync(runtime, { recursive: true });
  let changes = 0;
  const f = new RunFolders({ cwds: () => [r], onChange: () => changes++ });
  f.start();
  try {
    assert.deepEqual(f.folders(), [runtime]);
    await wait(200);
    fs.mkdirSync(path.join(runtime, "bracket", "run1"), { recursive: true });
    for (let i = 0; i < 100 && !f.folders().includes(path.join(runtime, "bracket")); i++) await wait(25);
    assert.ok(f.folders().includes(path.join(runtime, "bracket")), "the new root is watched");
    await wait(200);
    fs.writeFileSync(path.join(runtime, "bracket", "run1", "bracket.json"), "{}\n");
    for (let i = 0; i < 100 && changes === 0; i++) await wait(25);
    assert.ok(changes > 0, "a file in the new root is a run change");
  } finally {
    f.stop();
  }
});
