import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { OPS, WATCH_TOPICS, parseRequest, type WatchTopic } from "../src/protocol/messages.js";
import { startEngineServer, storeHandler } from "../src/engine/server.js";
import { WatchHub, limitsFingerprint } from "../src/engine/watch.js";
import { callEngine, watchEngine } from "../src/engine/client.js";
import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";

const storeSkip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

// Short roots: a Unix socket path must stay under ~104 bytes.
function root(): string {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "w-"));
  fs.mkdirSync(path.join(r, "claude", "work", "config"), { recursive: true });
  return r;
}
const cfgOf = (r: string) => path.join(r, "claude", "work", "config");
const sockIn = (dir: string) => (process.platform === "win32" ? `\\\\.\\pipe\\asw-watch-${path.basename(dir)}` : path.join(dir, "e.sock"));
const close = (s: net.Server) => new Promise((r) => s.close(r));

/** Resolves once `topics` (in any order, duplicates allowed) were all seen, or rejects after `ms`. */
function collect(ms = 2000) {
  const seen: WatchTopic[] = [];
  const waiters: { want: WatchTopic[]; resolve: () => void }[] = [];
  const push = (t: WatchTopic) => {
    seen.push(t);
    for (const w of [...waiters]) if (w.want.every((x) => seen.includes(x))) (waiters.splice(waiters.indexOf(w), 1), w.resolve());
  };
  const until = (...want: WatchTopic[]) =>
    new Promise<void>((resolve, reject) => {
      if (want.every((x) => seen.includes(x))) return resolve();
      const t = setTimeout(() => reject(new Error(`no ${want.join("+")} notice within ${ms} ms (saw ${seen.join(",") || "none"})`)), ms);
      waiters.push({ want, resolve: () => (clearTimeout(t), resolve()) });
    });
  return { seen, push, until, reset: () => seen.splice(0) };
}

test("watch is the sixth op (timeline came seventh, tests/engine-timeline.test.ts); its topics are a closed list", () => {
  assert.deepEqual([...OPS], ["hello", "ingest", "hook", "sessions", "children", "watch", "timeline"]);
  assert.deepEqual([...WATCH_TOPICS], ["sessions", "needs", "limits"]);
  assert.deepEqual(parseRequest('{"id":1,"op":"watch","params":{"topics":["needs"]}}'), { id: 1, op: "watch", params: { topics: ["needs"] } });
});

test("watch: the connection stays open; a hook is followed by `sessions`, a question by `needs`; notices carry only the topic", { skip: storeSkip }, async () => {
  const r = root();
  const store = await Store.open(storeFile(r));
  const addr = sockIn(r);
  const hub = new WatchHub();
  const server = await startEngineServer(addr, storeHandler(store, r, hub), { hub });
  const got = collect();
  const lines: string[] = [];
  const w = await watchEngine(addr, { onTopic: got.push, onLine: (l) => lines.push(l) });
  try {
    assert.equal(w.status, "watching");
    const env = { CLAUDE_CONFIG_DIR: cfgOf(r) };
    const [a] = await callEngine(addr, [{ op: "hook", params: { payload: { hook_event_name: "SessionStart", session_id: "s1", source: "startup" }, env } }]);
    assert.ok(a.ok && (a.result as any).stored);
    await got.until("sessions");
    assert.ok(!got.seen.includes("needs"), "a session start asks nothing");
    got.reset();
    await callEngine(addr, [{ op: "hook", params: { payload: { hook_event_name: "Notification", session_id: "s1", notification_type: "permission_prompt", message: "secret prompt text" }, env } }]);
    await got.until("sessions", "needs");
    got.reset();
    await callEngine(addr, [{ op: "hook", params: { payload: { hook_event_name: "StopFailure", session_id: "s1", error: "rate_limit" }, env } }]);
    await got.until("sessions", "needs");
    const notices = lines.filter((l) => !/"id"/.test(l));
    assert.ok(notices.length >= 3);
    for (const l of notices) assert.match(l, /^\{"topic":"(sessions|needs|limits)"\}$/, "a notice is the topic and nothing else");
    assert.ok(!lines.join("\n").includes("secret"), "no prompt text crosses the watch connection");
  } finally {
    w.close();
    await close(server);
    store.close();
  }
});

test("watch: only the asked topics are sent; an unknown topic is refused", { skip: storeSkip }, async () => {
  const r = root();
  const store = await Store.open(storeFile(r));
  const addr = sockIn(r);
  const hub = new WatchHub();
  const server = await startEngineServer(addr, storeHandler(store, r, hub), { hub });
  const got = collect();
  const w = await watchEngine(addr, { topics: ["limits"], onTopic: got.push });
  try {
    const [bad] = await callEngine(addr, [{ op: "watch", params: { topics: ["sessions", "prompts"] } }]);
    assert.equal(!bad.ok && bad.error.code, "bad_request");
    await callEngine(addr, [{ op: "hook", params: { payload: { hook_event_name: "SessionStart", session_id: "s1" }, env: { CLAUDE_CONFIG_DIR: cfgOf(r) } } }]);
    hub.publish("limits");
    await got.until("limits");
    assert.deepEqual(got.seen, ["limits"]);
  } finally {
    w.close();
    await close(server);
    store.close();
  }
});

test("an engine without the op answers unknown_op and the client reports `unsupported` (the app keeps polling)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w-"));
  const addr = sockIn(dir);
  // An engine of this build without a hub, and an older engine that never heard of `watch`.
  const plain = await startEngineServer(addr, () => "x");
  try {
    const [r] = await callEngine(addr, [{ op: "watch" }]);
    assert.equal(!r.ok && r.error.code, "unknown_op");
    const w = await watchEngine(addr, { onTopic: () => assert.fail("no notice from an engine that cannot watch") });
    assert.equal(w.status, "unsupported");
  } finally {
    await close(plain);
  }
  const old = net.createServer((s) => {
    s.setEncoding("utf8");
    s.on("data", (d: string) => {
      for (const l of d.split("\n").filter(Boolean)) s.write(JSON.stringify({ id: JSON.parse(l).id, ok: false, error: { code: "unknown_op", message: 'unknown op "watch"' } }) + "\n");
    });
  });
  const addr2 = sockIn(fs.mkdtempSync(path.join(os.tmpdir(), "w-")));
  await new Promise<void>((res) => old.listen(addr2, res));
  try {
    assert.equal((await watchEngine(addr2, { onTopic: () => {} })).status, "unsupported");
  } finally {
    await close(old);
  }
  assert.equal((await watchEngine(sockIn(fs.mkdtempSync(path.join(os.tmpdir(), "w-"))), { onTopic: () => {}, timeoutMs: 500 })).status, "unreachable");
});

test("a watcher that never reads does not delay a hook answer", { skip: storeSkip }, async () => {
  const r = root();
  const store = await Store.open(storeFile(r));
  const addr = sockIn(r);
  const hub = new WatchHub();
  const server = await startEngineServer(addr, storeHandler(store, r, hub), { hub });
  // Subscribes, then stops reading for good.
  const slow = net.connect(addr);
  await new Promise<void>((res) => slow.once("connect", () => res()));
  slow.write(JSON.stringify({ id: 1, op: "watch" }) + "\n");
  await new Promise<void>((res) => slow.once("data", () => (slow.pause(), res())));
  try {
    const env = { CLAUDE_CONFIG_DIR: cfgOf(r) };
    const started = Date.now();
    for (let i = 0; i < 20; i++) {
      // Flood the slow watcher between hook calls: thousands of notices it never reads.
      for (let k = 0; k < 500; k++) hub.publish(WATCH_TOPICS[k % 3]);
      await new Promise((res) => setImmediate(res));
      const [a] = await callEngine(addr, [{ op: "hook", params: { payload: { hook_event_name: "Stop", session_id: `s${i}` }, env } }], 2000);
      assert.ok(a.ok && (a.result as any).stored);
    }
    assert.ok(Date.now() - started < 10_000, "twenty hook answers next to a stuck watcher");
    for (const n of hub.pendingCounts()) assert.ok(n <= WATCH_TOPICS.length, `a watcher's backlog is bounded (saw ${n})`);
  } finally {
    slow.destroy();
    await close(server);
    store.close();
  }
});

/** A socket stand-in whose kernel buffer is full: every write needs a drain. */
class StuckSocket extends EventEmitter {
  writes: string[] = [];
  destroyed = false;
  writableNeedDrain = false;
  write(s: string) {
    this.writes.push(s);
    this.writableNeedDrain = true;
    return false;
  }
  destroy() {
    this.destroyed = true;
    this.emit("close");
  }
}

test("WatchHub: a backed-up watcher keeps at most one pending notice per topic, catches up on drain, and is cut off when it lags too long", async () => {
  let now = 0;
  const hub = new WatchHub({ lagMs: 1000, now: () => now });
  const s = new StuckSocket();
  hub.add(s, ["sessions", "needs", "limits"]);
  hub.publish("sessions");
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(s.writes, ['{"topic":"sessions"}\n']);
  for (let i = 0; i < 1000; i++) hub.publish(WATCH_TOPICS[i % 3]);
  await new Promise((res) => setImmediate(res));
  assert.equal(s.writes.length, 1, "nothing is written while the socket needs a drain");
  assert.deepEqual(hub.pendingCounts(), [3]);
  s.writableNeedDrain = false;
  s.emit("drain");
  await new Promise((res) => setImmediate(res));
  assert.equal(s.writes.length, 2, "on drain the coalesced notices go out in one write");
  assert.deepEqual(s.writes[1].trim().split("\n").map((l) => JSON.parse(l).topic).sort(), ["limits", "needs", "sessions"]);
  hub.publish("needs");
  now += 1001;
  hub.publish("needs");
  assert.equal(s.destroyed, true, "a watcher stuck past lagMs is disconnected");
  assert.deepEqual(hub.pendingCounts(), [], "and forgotten");
});

test("limitsFingerprint: a changed number changes it; a new capture time alone does not", () => {
  const snap = (used: number, at: string) => ({ "claude/work": { windows: [{ key: "five_hour", label: "5h", utilization: used, resetsAt: "2026-12-07T15:00:00Z" }], routines: null, capturedAt: at } as any });
  assert.equal(limitsFingerprint(snap(10, "2026-12-07T10:00:00Z")), limitsFingerprint(snap(10, "2026-12-07T10:05:00Z")));
  assert.notEqual(limitsFingerprint(snap(10, "2026-12-07T10:00:00Z")), limitsFingerprint(snap(11, "2026-12-07T10:00:00Z")));
});

test("startEngine: notify('limits') reaches a watcher; stop() ends with a watcher still connected", { skip: storeSkip || (process.platform === "win32" ? "Unix socket path" : false) }, async () => {
  const { startEngine } = await import("../src/engine/run.js");
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "e-"));
  const engine = await startEngine(r, () => {});
  assert.ok(engine);
  const got = collect();
  const w = await watchEngine(engine!.address, { onTopic: got.push });
  assert.equal(w.status, "watching");
  engine!.notify("limits");
  await got.until("limits");
  await engine!.stop(); // must not wait for the watcher to hang up
  await w.closed;
});
