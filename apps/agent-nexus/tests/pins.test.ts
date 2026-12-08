import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { addPin, listPins, MAX_PINS, messageTokens, removePin, removePinsOf, removePinsOfParts } from "../src/pins.js";

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-pins-"));
const k = (n: string) => `claude/work/${n}`;

test("messageTokens counts about four bytes a token, rounded up, by bytes not characters", () => {
  assert.equal(messageTokens(""), 0);
  assert.equal(messageTokens("abcd"), 1);
  assert.equal(messageTokens("abcde"), 2);
  assert.equal(messageTokens("ä".repeat(4)), 2);
});

test("pins are references: root, message id and the part's key; no text column exists", { skip }, async () => {
  const store = await Store.open(storeFile(tmp()));
  try {
    addPin(store, k("a"), "m1", k("a"));
    addPin(store, k("a"), "m2", k("b"));
    addPin(store, k("a"), "m1", k("a")); // again: still one
    addPin(store, k("z"), "m9", k("z"));
    assert.deepEqual(listPins(store, k("a")).map((p) => [p.id, p.key]), [["m1", k("a")], ["m2", k("b")]]);
    const cols = store.db.all<{ name: string }>("PRAGMA table_info(pins)").map((c) => c.name).sort();
    assert.deepEqual(cols, ["key", "message_id", "pinned_at", "root"]);
    assert.equal(removePin(store, k("a"), "m1"), true);
    assert.equal(removePin(store, k("a"), "m1"), false);
    assert.deepEqual(listPins(store, k("a")).map((p) => p.id), ["m2"]);
    assert.equal(removePinsOf(store, k("a")), 1);
    assert.deepEqual(listPins(store, k("a")), []);
    assert.equal(listPins(store, k("z")).length, 1);
  } finally {
    store.close();
  }
});

test("a conversation holds at most MAX_PINS pins; the next is refused, never swapped in", { skip }, async () => {
  const store = await Store.open(storeFile(tmp()));
  try {
    for (let i = 0; i < MAX_PINS; i++) addPin(store, k("a"), `m${i}`, k("a"));
    assert.throws(() => addPin(store, k("a"), "extra", k("a")), /at most/);
    addPin(store, k("a"), "m0", k("a")); // an existing pin is not a new one
    assert.equal(listPins(store, k("a")).length, MAX_PINS);
  } finally {
    store.close();
  }
});

// ---- R3: a pin names its source part; the lookup reads that part's transcript, never the tip's ----

test("R3: `pin <partKey> <id>` of an earlier part pins the message there; `pins` reads it from that part, not the tip", { skip }, async () => {
  const { spawnSync } = await import("node:child_process");
  const { eventFile } = await import("../src/hooks.js");
  const ID = { a: "aaaa-1111-0001", b: "bbbb-2222-0002" };
  const line = (o: object) => JSON.stringify(o) + "\n";
  const turn = (id: string) =>
    line({ type: "user", uuid: `${id}-u1`, timestamp: "2026-12-05T10:00:00.000Z", cwd: "/work/fx", sessionId: id, message: { role: "user", content: `prompt ${id}` } }) +
    line({ type: "assistant", uuid: `${id}-a1`, timestamp: "2026-12-05T10:00:01.000Z", cwd: "/work/fx", sessionId: id, message: { id: `msg-${id}`, role: "assistant", content: [{ type: "text", text: `answer from part ${id}` }] } });
  const home = fs.realpathSync.native(tmp());
  try {
    const cfg = path.join(home, "claude", "work", "config");
    fs.mkdirSync(path.join(cfg, "projects", "-work-fx"), { recursive: true });
    fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
    for (const id of [ID.a, ID.b]) fs.writeFileSync(path.join(cfg, "projects", "-work-fx", `${id}.jsonl`), turn(id));
    const ring = eventFile(home, "claude", "work");
    fs.mkdirSync(path.dirname(ring), { recursive: true });
    fs.writeFileSync(ring, line({ event: "SessionStart", sessionId: ID.b, at: "2026-12-05T10:00:00.000Z", lineage: { parent: k(ID.a), kind: "cleared", source: "bridge" } }));
    const run = (fn: string, args: unknown[]) => {
      const mod = new URL("../src/commands/pins.js", import.meta.url).href;
      const code = `const m = await import(${JSON.stringify(mod)}); await m.${fn}(...${JSON.stringify(args)});`;
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", timeout: 30_000 });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    const msgId = `${ID.a}-u1`; // the user message: its id is the transcript line's uuid
    assert.deepEqual(run("cmdPin", [k(ID.a), msgId, { json: true }]), { pinned: true, id: msgId, key: k(ID.a), root: k(ID.a) });
    const want = { id: msgId, key: k(ID.a), tokens: messageTokens(`prompt ${ID.a}`) };
    // Asked through either part: the pin is the conversation's, its text read from part A.
    assert.deepEqual(run("cmdPins", [k(ID.a), { json: true }]), { pins: [want] });
    assert.deepEqual(run("cmdPins", [k(ID.b), { json: true }]), { pins: [want] });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("removePinsOfParts drops the named parts' pins only; a sibling part under the same root stays", { skip }, async () => {
  const store = await Store.open(storeFile(tmp()));
  try {
    addPin(store, k("a"), "m1", k("a"));
    addPin(store, k("a"), "m2", k("b"));
    addPin(store, k("a"), "m3", k("b"));
    addPin(store, k("z"), "m9", k("z"));
    assert.equal(removePinsOfParts(store, [k("b")]), 2);
    assert.deepEqual(listPins(store, k("a")).map((p) => p.id), ["m1"]);
    assert.equal(removePinsOfParts(store, [k("nope")]), 0);
    assert.equal(removePinsOfParts(store, []), 0);
    assert.equal(listPins(store, k("z")).length, 1);
  } finally {
    store.close();
  }
});
