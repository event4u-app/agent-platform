import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { chainEvents, clearedText, PART_MISSING_TEXT } from "../src/timeline/chain.js";
import { eventFile, type HookEventRecord } from "../src/hooks.js";
import { page } from "../src/timeline/page.js";
import type { AsEvent } from "../src/timeline/events.js";

// road-to-a-window-that-keeps-its-conversation 2.1, 2.3 (C3): `timeline <key>` of any part reads the
// conversation oldest part first, a `cleared` notice between parts; a part whose transcript is gone is
// one `part-missing` notice, never a silently shorter history. No stored text: the notices are written
// by the reader from the recorded edges.

const msg = (id: string, role: "user" | "assistant", text: string): AsEvent => ({ t: "message", id, role, text, images: 0 });

test("chainEvents: oldest part first, a cleared notice before every later part with what was carried", () => {
  const out = chainEvents([
    { key: "claude/work/aaaa-0001", events: [msg("a1", "user", "one"), msg("a2", "assistant", "two")] },
    { key: "claude/work/bbbb-0002", events: [msg("b1", "user", "three")], carry: { kind: "note", pins: 2 } },
    { key: "claude/work/cccc-0003", events: [msg("c1", "user", "four")] },
  ]);
  const A = "claude/work/aaaa-0001", B = "claude/work/bbbb-0002", C = "claude/work/cccc-0003";
  assert.deepEqual(out, [
    { ...msg("a1", "user", "one"), part: A },
    { ...msg("a2", "assistant", "two"), part: A },
    { t: "notice", id: "cleared:claude/work/bbbb-0002", kind: "cleared", text: clearedText({ kind: "note", pins: 2 }), carry: { kind: "note", pins: 2 }, part: B },
    { ...msg("b1", "user", "three"), part: B },
    { t: "notice", id: "cleared:claude/work/cccc-0003", kind: "cleared", text: clearedText(undefined), part: C },
    { ...msg("c1", "user", "four"), part: C },
  ]);
  assert.equal(clearedText(undefined), "Context cleared here: the agent does not have what is above.");
  assert.equal(clearedText({ kind: "note", pins: 2 }), "Context cleared here: the agent does not have what is above. Carried: a note the agent wrote, 2 pins.");
  assert.equal(clearedText({ kind: "handoff", pins: 1, automatic: true }), "Context cleared here (automatically): the agent does not have what is above. Carried: the handoff, 1 pin.");
  assert.equal(clearedText({ kind: "none" }), "Context cleared here: the agent does not have what is above. Nothing was carried.");
});

test("chainEvents: a part that is gone is one part-missing notice; a one-part conversation is its events unchanged", () => {
  const out = chainEvents([
    { key: "claude/work/aaaa-0001", events: null },
    { key: "claude/work/bbbb-0002", events: [msg("b1", "user", "x")], carry: { kind: "handoff" } },
  ]);
  assert.deepEqual(out.map((e) => (e.t === "notice" ? `${e.kind}:${e.id}` : e.t)), ["part-missing:part-missing:claude/work/aaaa-0001", "cleared:cleared:claude/work/bbbb-0002", "message"]);
  assert.equal((out[0] as { text: string }).text, PART_MISSING_TEXT);
  const one = [msg("a", "user", "y")];
  assert.deepEqual(chainEvents([{ key: "k", events: one }]), one);
});

test("R3: every event of a multi-part chain names the part it came from (`part`); a one-part read carries none; the input is not changed", () => {
  const a = [msg("a1", "user", "x")];
  const out = chainEvents([
    { key: "claude/work/aaaa-0001", events: a },
    { key: "claude/work/bbbb-0002", events: null },
    { key: "claude/work/cccc-0003", events: [msg("c1", "user", "z")] },
  ]);
  assert.deepEqual(out.map((e) => [e.t === "notice" ? e.kind : e.t, e.part]), [
    ["message", "claude/work/aaaa-0001"],
    ["cleared", "claude/work/bbbb-0002"],
    ["part-missing", "claude/work/bbbb-0002"],
    ["cleared", "claude/work/cccc-0003"],
    ["message", "claude/work/cccc-0003"],
  ]);
  assert.equal("part" in a[0], false, "the part's own events are copied, not tagged in place");
  assert.equal("part" in chainEvents([{ key: "k", events: [msg("a", "user", "y")] }])[0], false);
});

// ---- `timeline --json` over a conversation on disk ----

const ID = { a: "aaaa-1111-0001", b: "bbbb-2222-0002", c: "cccc-3333-0003" };
const line = (o: object) => JSON.stringify(o) + "\n";
const turn = (id: string, n: number) =>
  line({ type: "user", uuid: `${id}-u${n}`, timestamp: "2026-12-05T10:00:00.000Z", cwd: "/work/fx", sessionId: id, message: { role: "user", content: `prompt ${id} ${n}` } }) +
  line({ type: "assistant", uuid: `${id}-a${n}`, timestamp: "2026-12-05T10:00:01.000Z", cwd: "/work/fx", sessionId: id, message: { id: `msg-${id}-${n}`, role: "assistant", content: [{ type: "text", text: `answer ${id} ${n}` }] } });

/** A home with one Claude account: part a and tip c on disk, part b gone; the ring records both clears. */
function conversationHome(): string {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-chain-")));
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-work-fx"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  fs.writeFileSync(path.join(cfg, "projects", "-work-fx", `${ID.a}.jsonl`), turn(ID.a, 1) + turn(ID.a, 2));
  fs.writeFileSync(path.join(cfg, "projects", "-work-fx", `${ID.c}.jsonl`), turn(ID.c, 1));
  const ring = eventFile(home, "claude", "work");
  fs.mkdirSync(path.dirname(ring), { recursive: true });
  const start = (child: string, parent: string, carry?: object): HookEventRecord => ({ event: "SessionStart", sessionId: child, at: "2026-12-05T10:00:00.000Z", lineage: { parent, kind: "cleared", source: "bridge", ...(carry ? { carry } : {}) } as HookEventRecord["lineage"] });
  fs.writeFileSync(ring, line(start(ID.b, `claude/work/${ID.a}`, { kind: "note", pins: 1 })) + line(start(ID.c, ID.b)));
  return home;
}

function timeline(home: string, arg: string, flags: Record<string, unknown>): any {
  const mod = new URL("../src/commands/bridge.js", import.meta.url).href;
  const code = `const { cmdTimeline } = await import(${JSON.stringify(mod)}); await cmdTimeline(${JSON.stringify(arg)}, ${JSON.stringify({ json: true, ...flags })}, { engineAddress: null });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const shape = (events: AsEvent[]) => events.map((e) => (e.t === "notice" ? e.kind : e.t === "message" ? `${e.role}:${e.text}` : e.t));

test("timeline of any part: the whole conversation, oldest first; the gone part says so; the key is the tip", () => {
  const home = conversationHome();
  try {
    const want = [`user:prompt ${ID.a} 1`, `assistant:answer ${ID.a} 1`, `user:prompt ${ID.a} 2`, `assistant:answer ${ID.a} 2`, "cleared", "part-missing", "cleared", `user:prompt ${ID.c} 1`, `assistant:answer ${ID.c} 1`];
    for (const arg of [ID.a, `claude/work/${ID.b}`, ID.c]) {
      const o = timeline(home, arg, {});
      assert.equal(o.key, `claude/work/${ID.c}`, arg);
      assert.deepEqual(shape(o.events.filter((e: AsEvent) => e.t === "message" || e.t === "notice")), want, arg);
      assert.deepEqual(o.conversation, { root: `claude/work/${ID.a}`, parts: [`claude/work/${ID.a}`, `claude/work/${ID.b}`, `claude/work/${ID.c}`], tip: `claude/work/${ID.c}`, clears: 2 });
    }
    const o = timeline(home, ID.c, {});
    const cleared = o.events.find((e: AsEvent) => e.t === "notice" && e.kind === "cleared");
    assert.deepEqual(cleared.carry, { kind: "note", pins: 1 });
    assert.equal(cleared.id, `cleared:claude/work/${ID.b}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("R3: `timeline --json` of a chain names the source part on every event, on every page; each is a contract event", async () => {
  const { checkEvent } = await import("../src/contract/session-line.js");
  const home = conversationHome();
  try {
    const o = timeline(home, ID.c, {});
    assert.ok(o.events.length > 0);
    for (const e of o.events) assert.ok(typeof e.part === "string" && o.conversation.parts.includes(e.part), JSON.stringify(e));
    for (const e of o.events) assert.deepEqual(checkEvent(e), [], JSON.stringify(e));
    const byText = (t: string) => o.events.find((e: AsEvent) => e.t === "message" && e.text === t).part;
    assert.equal(byText(`prompt ${ID.a} 1`), `claude/work/${ID.a}`);
    assert.equal(byText(`answer ${ID.c} 1`), `claude/work/${ID.c}`);
    assert.equal(o.events.find((e: AsEvent) => e.t === "notice" && e.kind === "part-missing").part, `claude/work/${ID.b}`);
    const earlier = timeline(home, ID.c, { limit: "2", before: "4" });
    for (const e of earlier.events) assert.equal(e.part, `claude/work/${ID.a}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("timeline --before pages across parts: the earlier page ends where the later one starts", () => {
  const home = conversationHome();
  try {
    const all = timeline(home, ID.c, {});
    const last = timeline(home, ID.c, { limit: "2" });
    assert.equal(last.total, all.total);
    assert.ok(last.from > 0);
    const before = timeline(home, ID.c, { limit: "3", before: String(last.from) });
    assert.deepEqual([...before.events, ...last.events].map((e: AsEvent) => JSON.stringify(e)), all.events.slice(before.from).map((e: AsEvent) => JSON.stringify(e)));
    assert.ok(shape(before.events).includes("part-missing"), "the earlier page reaches into the earlier parts");
    // The same page from the pure reader: one index space over the chain.
    assert.deepEqual(page(all.events, 3, last.from).from, before.from);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("timeline --if-rev over a conversation: unchanged until any part changes", () => {
  const home = conversationHome();
  try {
    const first = timeline(home, ID.a, {});
    assert.ok(first.rev);
    assert.equal(timeline(home, ID.a, { "if-rev": first.rev }).unchanged, true);
    fs.appendFileSync(path.join(home, "claude", "work", "config", "projects", "-work-fx", `${ID.a}.jsonl`), "\n");
    assert.notEqual(timeline(home, ID.c, { "if-rev": first.rev }).unchanged, true, "an older part changed: read again");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("R3: `timeline <partKey> --image ID` reads the image from that part's transcript, never the tip's", () => {
  const home = conversationHome();
  try {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 7)]).toString("base64");
    const withImage = line({ type: "user", uuid: `${ID.a}-img`, timestamp: "2026-12-05T10:00:02.000Z", cwd: "/work/fx", sessionId: ID.a, message: { role: "user", content: [{ type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] } });
    fs.appendFileSync(path.join(home, "claude", "work", "config", "projects", "-work-fx", `${ID.a}.jsonl`), withImage);
    const o = timeline(home, `claude/work/${ID.a}`, { image: `${ID.a}-img` });
    assert.deepEqual(o, { mediaType: "image/png", data: PNG });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
