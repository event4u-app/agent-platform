import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { listPins } from "../src/pins.js";
import { PIN_BUDGET_TOKENS } from "../src/carry.js";
import { carryPlan, carryPrepare, generatorRunner, type CarryEnv } from "../src/commands/carry.js";
import { pinList, pinMessage } from "../src/commands/pins.js";

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

const ROOT = "claude/work/root-0001";
const TIP = "claude/work/tip-0001";

interface Fake {
  env: CarryEnv;
  store: Store;
  runs: { bin: string; args: string[]; cwd: string }[];
  dir: string;
}

async function fake(over: Partial<CarryEnv> = {}, texts: Record<string, Record<string, string>> = {}): Promise<Fake> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carrycmd-"));
  const store = await Store.open(storeFile(dir));
  const runs: Fake["runs"] = [];
  const env: CarryEnv = {
    store,
    edges: () => [{ child: TIP, parent: ROOT }],
    target: (key) => ({ key, provider: "claude", account: "work", sessionId: key.split("/")[2]!, cwd: "/work/app", transcript: "/t/x.jsonl" }),
    messages: (key) => (texts[key] ? new Map(Object.entries(texts[key]!)) : null),
    contextTokens: () => 80_000,
    agentConfigBin: () => "/bin/agent-config",
    run: (bin, args, o) => (runs.push({ bin, args, cwd: o.cwd }), { status: 0, stderr: "" }),
    handoffDir: () => path.join(dir, "handoff"),
    agentEnv: () => ({}),
    ...over,
  };
  return { env, store, runs, dir };
}

test("pin: a part's message is pinned under the conversation's root, by reference", { skip }, async () => {
  const f = await fake({}, { [ROOT]: { m1: "Use pnpm, never npm." } });
  try {
    const r = pinMessage(ROOT, "m1", true, f.env);
    assert.deepEqual(r, { pinned: true, id: "m1", key: ROOT, root: ROOT });
    assert.deepEqual(listPins(f.store, ROOT).map((p) => [p.id, p.key]), [["m1", ROOT]]);
    // any part of the conversation lists the same pins
    assert.deepEqual(pinList(TIP, f.env).pins, [{ id: "m1", key: ROOT, tokens: 5 }]);
    assert.deepEqual(pinMessage(ROOT, "m1", false, f.env), { pinned: false, id: "m1", key: ROOT, root: ROOT, removed: true });
    assert.deepEqual(pinList(TIP, f.env).pins, []);
  } finally {
    f.store.close();
  }
});

test("pin: an unknown message is refused, a non-Claude chat too, but unpinning always works", { skip }, async () => {
  const f = await fake({}, { [ROOT]: { m1: "x" } });
  try {
    assert.throws(() => pinMessage(ROOT, "nope", true, f.env), /no message nope/);
    const codex = await fake({ target: (key) => ({ key, provider: "codex", account: "work", sessionId: "s", cwd: "/x", transcript: "/t" }) });
    assert.throws(() => pinMessage("codex/work/s", "m1", true, codex.env), /Claude/);
    assert.doesNotThrow(() => pinMessage("codex/work/s", "m1", false, codex.env));
    codex.store.close();
    const gone = await fake({ target: (key) => ({ error: `no Claude or Codex session ${key}` }) });
    assert.deepEqual(pinMessage(ROOT, "m1", false, gone.env).removed, false);
    gone.store.close();
  } finally {
    f.store.close();
  }
});

test("plan: the ladder, the chosen step and the pins of the whole conversation with their tokens", { skip }, async () => {
  const f = await fake({}, { [ROOT]: { m1: "a".repeat(400) }, [TIP]: { m2: "b".repeat(40) } });
  try {
    pinMessage(ROOT, "m1", true, f.env);
    pinMessage(TIP, "m2", true, f.env);
    const plan = carryPlan(TIP, f.env);
    assert.equal(plan.chosen, "handoff");
    assert.deepEqual(plan.ladder.map((s) => s.kind), ["handoff", "note", "none"]);
    assert.deepEqual(plan.pins, [{ id: "m1", key: ROOT, tokens: 100, fits: true, label: "a".repeat(60) }, { id: "m2", key: TIP, tokens: 10, fits: true, label: "b".repeat(40) }]);
    assert.deepEqual(plan.budget, { tokens: PIN_BUDGET_TOKENS, used: 110 });
    assert.deepEqual(Object.keys(plan).sort(), ["budget", "chosen", "ladder", "pins"]);
  } finally {
    f.store.close();
  }
});

test("plan: without agent-config the note is chosen; a pin over the budget is marked, a missing one too", { skip }, async () => {
  const f = await fake({ agentConfigBin: () => null }, { [ROOT]: { big: "x".repeat(4 * PIN_BUDGET_TOKENS + 4), ok: "short" } });
  try {
    pinMessage(ROOT, "big", true, f.env);
    pinMessage(ROOT, "ok", true, f.env);
    f.store.db.run("INSERT INTO pins (root, message_id, key, pinned_at) VALUES (?, 'gone', ?, '2999-01-01')", ROOT, ROOT);
    const plan = carryPlan(ROOT, f.env);
    assert.equal(plan.chosen, "note");
    assert.deepEqual(plan.pins.map((p) => [p.id, p.fits]), [["big", false], ["ok", true], ["gone", false]]);
    assert.equal(plan.pins[2]!.missing, true);
    assert.equal(listPins(f.store, ROOT).length, 3, "planning drops nothing");
  } finally {
    f.store.close();
  }
});

test("prepare handoff: the generator runs for the tip in its folder; the carry says handoff", { skip }, async () => {
  const f = await fake();
  try {
    const out = carryPrepare(ROOT, "handoff", f.env);
    assert.deepEqual(out, { kind: "handoff" });
    assert.deepEqual(f.runs, [{ bin: "/bin/agent-config", args: ["handoff", "--session", "tip-0001"], cwd: "/work/app" }]);
  } finally {
    f.store.close();
  }
});

test("prepare note: pins that fit are copied verbatim into the prompt, the ones that do not are left out and not counted", { skip }, async () => {
  const f = await fake({}, { [ROOT]: { m1: "Never touch billing.", big: "y".repeat(4 * PIN_BUDGET_TOKENS + 8) } });
  try {
    pinMessage(ROOT, "m1", true, f.env);
    pinMessage(ROOT, "big", true, f.env);
    const out = carryPrepare(TIP, "note", f.env);
    assert.equal(out.kind, "note");
    assert.equal(out.pins, 1);
    assert.ok(out.notePrompt!.includes("Never touch billing."));
    assert.ok(!out.notePrompt!.includes("yyyy"));
    assert.equal(out.notePath, path.join(f.dir, "handoff", "note-root-0001.md"));
    assert.equal(out.maxNoteBytes, Math.floor(80_000 * 4 * 0.15));
  } finally {
    f.store.close();
  }
});

test("prepare: a step the ladder marks unavailable is refused with its reason", { skip }, async () => {
  const f = await fake({ agentConfigBin: () => null });
  try {
    assert.throws(() => carryPrepare(ROOT, "handoff", f.env), /agent-config is not installed/);
    assert.deepEqual(carryPrepare(ROOT, "none", f.env), { kind: "none" });
  } finally {
    f.store.close();
  }
});

test("plan: each pin names the first 60 characters of its message, for display only", { skip }, async () => {
  const long = "Never touch the billing module, not even to rename one of its files.";
  const f = await fake({}, { [ROOT]: { m1: long } });
  try {
    pinMessage(ROOT, "m1", true, f.env);
    f.store.db.run("INSERT INTO pins (root, message_id, key, pinned_at) VALUES (?, 'gone', ?, '2999-01-01')", ROOT, ROOT);
    const plan = carryPlan(TIP, f.env);
    assert.equal(plan.pins[0]!.label, long.slice(0, 60));
    assert.equal(plan.pins[1]!.missing, true);
    assert.equal(plan.pins[1]!.label, undefined);
    assert.deepEqual(plan.ladder.map((s) => s.code), ["handoff.available", "note.available", "none.available"]);
    // the pins list itself stays references only
    assert.deepEqual(pinList(TIP, f.env).pins.map((p) => Object.keys(p).sort()), [["id", "key", "tokens"], ["id", "key", "missing", "tokens"]]);
  } finally {
    f.store.close();
  }
});

test("generator run on Windows: a .cmd shim under a folder with a space goes through cmd.exe quoted, never shell:true", () => {
  const shim = "C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\\agent-config.cmd";
  const calls: { command: string; args: readonly string[]; o: Record<string, unknown> }[] = [];
  const run = generatorRunner({
    platform: "win32",
    env: { ComSpec: "C:\\Windows\\system32\\cmd.exe" },
    isFile: () => false,
    spawnSync: (command, args, o) => (calls.push({ command, args, o: o as Record<string, unknown> }), { status: 0, stderr: "" }),
  });
  assert.deepEqual(run(shim, ["handoff", "--session", "s-1"], { cwd: "C:\\work", env: {} }), { status: 0, stderr: "" });
  assert.equal(calls.length, 1);
  const c = calls[0]!;
  assert.equal(c.command, "C:\\Windows\\system32\\cmd.exe");
  assert.deepEqual(c.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.ok(c.args[3]!.startsWith(`""${shim}" `), c.args[3]);
  assert.notEqual(c.o.shell, true);
  assert.equal(c.o.windowsVerbatimArguments, true);
});

test("generator run on Windows: an .exe path with a space is spawned directly, without a shell", () => {
  const exe = "C:\\Program Files\\agent-config\\agent-config.exe";
  const calls: { command: string; args: readonly string[]; o: Record<string, unknown> }[] = [];
  const run = generatorRunner({ platform: "win32", env: {}, isFile: () => false, spawnSync: (command, args, o) => (calls.push({ command, args, o: o as Record<string, unknown> }), { status: 0, stderr: "" }) });
  run(exe, ["handoff", "--session", "s-1"], { cwd: "C:\\work", env: {} });
  assert.equal(calls[0]!.command, exe);
  assert.deepEqual(calls[0]!.args, ["handoff", "--session", "s-1"]);
  assert.notEqual(calls[0]!.o.shell, true);
});
