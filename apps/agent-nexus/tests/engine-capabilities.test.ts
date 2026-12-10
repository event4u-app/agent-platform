import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { CAPABILITIES, parseCapabilities, supports } from "../src/protocol/messages.js";
import { startEngineServer, storeHandler } from "../src/engine/server.js";
import { WatchHub } from "../src/engine/watch.js";
import { TimelineCache } from "../src/engine/timelines.js";
import { callEngine, engineCapabilities, engineTimeline, helloEngine, watchEngine } from "../src/engine/client.js";
import { capabilityNote } from "../src/commands/engine.js";
import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";

const storeSkip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cap-"));
const sockIn = (dir: string) => (process.platform === "win32" ? `\\\\.\\pipe\\asw-cap-${path.basename(dir)}` : path.join(dir, "e.sock"));
const close = (s: net.Server) => new Promise((r) => s.close(r));

/** A stand-in engine: `answer` gets each request and returns the response object (or null: no answer). Counts requests per op. */
async function fakeEngine(addr: string, answer: (req: any) => object | null): Promise<{ server: net.Server; asked: string[] }> {
  const asked: string[] = [];
  const server = net.createServer((c) => {
    let buf = "";
    c.setEncoding("utf8");
    c.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const req = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        asked.push(req.op);
        const res = answer(req);
        if (res) c.write(JSON.stringify(res) + "\n");
      }
    });
    c.on("error", () => {});
  });
  await new Promise<void>((r) => server.listen(addr, r));
  return { server, asked };
}

test("parseCapabilities keeps a flat map of whole numbers; no map is null, not empty", () => {
  assert.deepEqual(parseCapabilities({ protocol: 1, capabilities: { watch: 1, timeline: 2, odd: "3", half: 1.5, neg: -1, nested: { a: 1 } } }), { watch: 1, timeline: 2 });
  assert.equal(parseCapabilities({ protocol: 1 }), null);
  assert.equal(parseCapabilities({ protocol: 1, capabilities: [1, 2] }), null);
  assert.equal(parseCapabilities(null), null);
});

test("supports compares exactly: another version is unsupported, no map is unknown", () => {
  assert.equal(supports({ watch: CAPABILITIES.watch }, "watch"), "supported");
  assert.equal(supports({ watch: CAPABILITIES.watch + 1 }, "watch"), "unsupported");
  assert.equal(supports({ watch: CAPABILITIES.watch - 1 }, "watch"), "unsupported");
  assert.equal(supports({ watch: CAPABILITIES.watch }, "timeline"), "unsupported");
  assert.equal(supports(null, "watch"), "unknown");
  // A key a client does not know is no reason to refuse the rest.
  assert.equal(supports({ teleport: 4, watch: CAPABILITIES.watch }, "watch"), "supported");
});

test("hello says what this engine serves: the full map with store, hub and cache; without them, less", { skip: storeSkip }, async () => {
  const d = tmp();
  const store = await Store.open(storeFile(d));
  const full = await startEngineServer(sockIn(d), storeHandler(store, d, new WatchHub()), { hub: new WatchHub(), timelines: new TimelineCache() });
  try {
    const [r] = await callEngine(sockIn(d), [{ op: "hello" }]);
    assert.ok(r.ok);
    assert.deepEqual((r.result as any).capabilities, { ...CAPABILITIES });
    assert.equal((r.result as any).protocol, 1);
  } finally {
    await close(full);
  }
  // No hook root, no hub, no cache: the engine says so instead of answering unknown_op later.
  const bare = await startEngineServer(sockIn(d), storeHandler(store));
  try {
    const caps = await engineCapabilities(sockIn(d));
    assert.deepEqual(caps, { ingest: 1, sessions: 1, children: 1 });
    assert.equal(supports(caps, "watch"), "unsupported");
  } finally {
    await close(bare);
    store.close();
  }
});

test("an unknown op is answered with the asker's id, so a client can tell which request it was", async () => {
  const d = tmp();
  const server = await startEngineServer(sockIn(d), () => null);
  try {
    const answer = await new Promise<any>((resolve) => {
      const c = net.connect(sockIn(d));
      c.setEncoding("utf8");
      c.once("connect", () => c.write(JSON.stringify({ id: 7, op: "teleport" }) + "\n"));
      c.once("data", (l: string) => (c.destroy(), resolve(JSON.parse(l))));
    });
    assert.equal(answer.id, 7);
    assert.equal(answer.error.code, "unknown_op");
  } finally {
    await close(server);
  }
});

test("an engine from before the map answers watch with id null: unsupported at once, not unreachable after the wait", async () => {
  const d = tmp();
  // What a 2.12.0 engine (1582c34b9) writes: parseRequest throws before the id is read.
  const { server } = await fakeEngine(sockIn(d), (req) =>
    req.op === "hello" ? { id: req.id, ok: true, result: { protocol: 1, pid: 1, driver: "old" } } : { id: null, ok: false, error: { code: "unknown_op", message: `unknown op "${req.op}"` } },
  );
  try {
    const t0 = Date.now();
    const w = await watchEngine(sockIn(d), { onTopic() {}, timeoutMs: 5000 });
    assert.equal(w.status, "unsupported");
    assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
    assert.equal(await engineCapabilities(sockIn(d)), null);
  } finally {
    await close(server);
  }
});

test("a newer engine: a higher protocol and a capability this client does not know change nothing", async () => {
  const d = tmp();
  const { server } = await fakeEngine(sockIn(d), (req) =>
    req.op === "hello"
      ? { id: req.id, ok: true, result: { protocol: 99, pid: 1, driver: "next", capabilities: { watch: 2, timeline: 1, teleport: 4 } } }
      : req.op === "watch"
        ? { id: req.id, ok: true, result: { topics: ["sessions"] } }
        : null,
  );
  try {
    const hello = (await helloEngine(sockIn(d))) as { protocol: number };
    assert.equal(hello.protocol, 99);
    const caps = await engineCapabilities(sockIn(d));
    assert.deepEqual(caps, { watch: 2, timeline: 1, teleport: 4 });
    const w = await watchEngine(sockIn(d), { onTopic() {}, capabilities: caps });
    assert.equal(w.status, "watching");
    w.close();
  } finally {
    await close(server);
  }
});

test("asking for a contract the engine does not offer is unsupported, and the op is never sent", async () => {
  const d = tmp();
  const { server, asked } = await fakeEngine(sockIn(d), (req) => ({ id: req.id, ok: false, error: { code: "internal", message: "should not be asked" } }));
  try {
    const caps = { watch: CAPABILITIES.watch + 1, sessions: 1 }; // watch in another version, no timeline
    const w = await watchEngine(sockIn(d), { onTopic() {}, capabilities: caps });
    assert.equal(w.status, "unsupported");
    assert.equal(await engineTimeline(sockIn(d), path.join(d, "x.jsonl"), { limit: 10 }, "r", 1000, caps), null);
    assert.deepEqual(asked, []);
  } finally {
    await close(server);
  }
});

test("engine status names an engine that does not say what it can do", () => {
  assert.equal(capabilityNote({ ...CAPABILITIES }), "");
  assert.match(capabilityNote(null), /older engine/);
  assert.match(capabilityNote({ ingest: 1 }), /cannot: hook, sessions, children, watch, timeline/);
});
