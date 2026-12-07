// `agent-nexus engine watch` (road-to-views-that-are-told 2.3): the app holds
// this process through its existing spawn path and reads one JSON line per
// notice. The first line says whether a watch is held at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { startEngineServer } from "../src/engine/server.js";
import { WatchHub } from "../src/engine/watch.js";
import { engineWatch, parseWatchTopics } from "../src/commands/engine.js";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "ew-"));
const sockIn = (d: string) => (process.platform === "win32" ? `\\\\.\\pipe\\asw-ewcli-${path.basename(d)}` : path.join(d, "e.sock"));
const close = (s: net.Server) => new Promise((r) => s.close(r));

function lines() {
  const got: string[] = [];
  const waiters: { n: number; resolve: () => void }[] = [];
  const out = (l: string) => {
    got.push(l);
    for (const w of [...waiters]) if (got.length >= w.n) (waiters.splice(waiters.indexOf(w), 1), w.resolve());
  };
  const until = (n: number, ms = 2000) =>
    new Promise<void>((resolve, reject) => {
      if (got.length >= n) return resolve();
      const t = setTimeout(() => reject(new Error(`only ${got.length} of ${n} lines: ${got.join(" | ")}`)), ms);
      waiters.push({ n, resolve: () => (clearTimeout(t), resolve()) });
    });
  return { got, out, until };
}

test("engine watch: a status line, then one line per notice; it ends when the engine hangs up", async () => {
  const d = dir();
  const addr = sockIn(d);
  const hub = new WatchHub();
  const server = await startEngineServer(addr, () => "x", { hub });
  const l = lines();
  try {
    const done = engineWatch(addr, undefined, l.out);
    await l.until(1);
    assert.deepEqual(JSON.parse(l.got[0]!), { status: "watching" });
    hub.publish("needs");
    await l.until(2);
    hub.publish("sessions");
    hub.publish("limits");
    await l.until(4);
    assert.deepEqual(l.got.slice(1).map((x) => JSON.parse(x)), [{ topic: "needs" }, { topic: "sessions" }, { topic: "limits" }]);
    hub.closeAll();
    assert.equal(await done, 0, "the engine hung up: a clean end, the app starts a new watch later");
  } finally {
    hub.closeAll();
    await close(server);
  }
});

test("engine watch --topics: only the topics asked for", async () => {
  const d = dir();
  const addr = sockIn(d);
  const hub = new WatchHub();
  const server = await startEngineServer(addr, () => "x", { hub });
  const l = lines();
  try {
    const done = engineWatch(addr, ["needs"], l.out);
    await l.until(1);
    hub.publish("sessions");
    hub.publish("needs");
    await l.until(2);
    assert.deepEqual(JSON.parse(l.got[1]!), { topic: "needs" });
    hub.closeAll();
    await done;
    assert.equal(l.got.length, 2);
  } finally {
    await close(server);
  }
});

test("engine watch: an older engine says unsupported, no engine says unreachable; both end at once with a failure code", async () => {
  const d = dir();
  const addr = sockIn(d);
  const plain = await startEngineServer(addr, () => "x");
  try {
    const l = lines();
    assert.equal(await engineWatch(addr, undefined, l.out), 1);
    assert.deepEqual(l.got.map((x) => JSON.parse(x)), [{ status: "unsupported" }]);
  } finally {
    await close(plain);
  }
  const l = lines();
  assert.equal(await engineWatch(sockIn(dir()), undefined, l.out, 300), 1);
  assert.deepEqual(l.got.map((x) => JSON.parse(x)), [{ status: "unreachable" }]);
});

test("--topics takes a comma list of the closed topic list and refuses anything else", () => {
  assert.equal(parseWatchTopics(undefined), undefined);
  assert.deepEqual(parseWatchTopics("needs,limits"), ["needs", "limits"]);
  assert.throws(() => parseWatchTopics("needs,prompts"), /prompts/);
  assert.throws(() => parseWatchTopics(""), /topics/);
  assert.throws(() => parseWatchTopics(true), /topics/);
});
