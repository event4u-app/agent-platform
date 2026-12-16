import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  BYTES_PER_TOKEN,
  carryLadder,
  DEFAULT_NOTE_BYTES,
  MIN_NOTE_BYTES,
  NOTE_SHARE,
  noteBytesLimit,
  notePrompt,
  PIN_BUDGET_TOKENS,
  planPins,
  prepareCarry,
  type CarryContext,
  type CarryRunner,
} from "../src/carry.js";

const facts = { provider: "claude", agentConfig: true, cwd: "/work/app" };

test("ladder: agent-config's generator first, then the note, none always last and available", () => {
  const l = carryLadder(facts);
  assert.deepEqual(l.ladder.map((s) => [s.kind, s.available]), [["handoff", true], ["note", true], ["none", true]]);
  assert.equal(l.chosen, "handoff");
  for (const s of l.ladder) assert.ok(s.reason.length > 10, `${s.kind} has a reason`);
  assert.equal(l.ladder[1]!.cost, "one more turn");
  assert.equal(l.ladder[0]!.cost, undefined);
});

test("ladder: a Codex chat carries a note; agent-config's handoff is out until it is known to reach a thread the window starts", () => {
  const l = carryLadder({ ...facts, provider: "codex" });
  assert.equal(l.chosen, "note");
  assert.deepEqual(l.ladder.map((s) => [s.kind, s.available, s.code]), [["handoff", false, "handoff.unprobed"], ["note", true, "note.available"], ["none", true, "none.available"]]);
  assert.match(l.ladder[0]!.reason, /Codex thread/);
});

test("ladder: without agent-config the note is chosen and the reason says why the handoff is out", () => {
  const l = carryLadder({ ...facts, agentConfig: false });
  assert.equal(l.chosen, "note");
  assert.equal(l.ladder[0]!.available, false);
  assert.match(l.ladder[0]!.reason, /agent-config is not installed/);
  assert.match(l.ladder[1]!.reason, /agent writes/);
});

test("ladder: no folder blocks the generator; another provider leaves only none", () => {
  const noCwd = carryLadder({ ...facts, cwd: null });
  assert.equal(noCwd.ladder[0]!.available, false);
  assert.match(noCwd.ladder[0]!.reason, /folder/);
  assert.equal(noCwd.chosen, "note");
  const other = carryLadder({ provider: "antigravity", agentConfig: true, cwd: "/x" });
  assert.deepEqual(other.ladder.map((s) => s.available), [false, false, true]);
  assert.equal(other.chosen, "none");
});

test("planPins marks what does not fit, in order, and never drops a pin", () => {
  const pins = [
    { id: "a", key: "k", tokens: 3000 },
    { id: "b", key: "k", tokens: 2000 },
    { id: "c", key: "k", tokens: 900 },
    { id: "d", key: "k", tokens: null },
  ];
  const r = planPins(pins, 4000);
  assert.deepEqual(r.pins.map((p) => [p.id, p.fits]), [["a", true], ["b", false], ["c", true], ["d", false]]);
  assert.equal(r.pins.length, 4);
  assert.deepEqual(r.budget, { tokens: 4000, used: 3900 });
  assert.equal(r.pins[3]!.tokens, 0);
  assert.equal(r.pins[3]!.missing, true);
  assert.equal(planPins([], PIN_BUDGET_TOKENS).budget.used, 0);
});

test("noteBytesLimit is a fixed share of the replaced context, with a floor and a fallback", () => {
  assert.equal(NOTE_SHARE, 0.15);
  assert.equal(BYTES_PER_TOKEN, 4);
  assert.equal(noteBytesLimit(100_000), 60_000);
  assert.equal(noteBytesLimit(1000), MIN_NOTE_BYTES);
  assert.equal(noteBytesLimit(null), DEFAULT_NOTE_BYTES);
});

test("notePrompt: fixed sections in order, the path, the limit, the user's words verbatim", () => {
  const p = notePrompt({ notePath: "/h/note-x.md", maxBytes: 6000, update: false, pins: [{ id: "m1", text: "Never touch the billing module.\nNot even to rename." }] });
  const headings = [...p.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(headings, ["Goal", "The user's constraints (verbatim)", "Done", "In progress", "Blocked", "Decisions", "Files", "Pins", "What must not be lost"]);
  assert.ok(p.includes("/h/note-x.md"));
  assert.ok(p.includes("6000"));
  assert.ok(p.includes("Never touch the billing module.\nNot even to rename."));
  assert.doesNotMatch(p, /UPDATE/);
});

test("notePrompt: an earlier note asks for an update of that file, not a new note", () => {
  const p = notePrompt({ notePath: "/h/note-x.md", maxBytes: 6000, update: true, pins: [] });
  assert.match(p, /UPDATE/);
  assert.match(p, /earlier/);
  assert.ok(p.includes("/h/note-x.md"));
});

function ctx(dir: string, over: Partial<CarryContext> = {}): CarryContext {
  return { key: "claude/work/tip-0001", root: "claude/work/root-0001", provider: "claude", account: "work", sessionId: "tip-0001", cwd: "/work/app", contextTokens: 50_000, handoffDir: dir, env: { EVENT4U_CONFIG_HOME: "/own" }, ...over };
}

test("prepare handoff: runs the generator for the tip in its folder, prints the carry, reads nothing back", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
  const calls: any[] = [];
  const run: CarryRunner = (bin, args, o) => (calls.push({ bin, args, o }), { status: 0, stderr: "" });
  const out = prepareCarry("handoff", ctx(dir), [], { run, agentConfigBin: "/bin/agent-config" });
  assert.deepEqual(out, { kind: "handoff" });
  assert.deepEqual(calls, [{ bin: "/bin/agent-config", args: ["handoff", "--session", "tip-0001"], o: { cwd: "/work/app", env: { EVENT4U_CONFIG_HOME: "/own" } } }]);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("prepare handoff: pins ride in the first prompt prefix, verbatim, and are counted", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
  const run: CarryRunner = () => ({ status: 0, stderr: "" });
  const out = prepareCarry("handoff", ctx(dir), [{ id: "m1", text: "Use pnpm, never npm." }], { run, agentConfigBin: "/bin/agent-config" });
  assert.equal(out.kind, "handoff");
  assert.equal(out.pins, 1);
  assert.ok(out.firstPromptPrefix!.includes("Use pnpm, never npm."));
});

test("prepare handoff: a failing generator, a missing binary and a missing folder stop with a plain error", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
  const bad: CarryRunner = () => ({ status: 1, stderr: "no sessions found\n" });
  assert.throws(() => prepareCarry("handoff", ctx(dir), [], { run: bad, agentConfigBin: "/bin/agent-config" }), /agent-config handoff failed.*no sessions found/s);
  assert.throws(() => prepareCarry("handoff", ctx(dir), [], { run: () => null, agentConfigBin: "/bin/agent-config" }), /did not run/);
  assert.throws(() => prepareCarry("handoff", ctx(dir), [], { run: bad, agentConfigBin: null }), /agent-config is not installed/);
  assert.throws(() => prepareCarry("handoff", ctx(dir, { sessionId: "x; rm -rf ~" }), [], { run: bad, agentConfigBin: "/bin/agent-config" }), /session id/);
  assert.throws(() => prepareCarry("handoff", ctx(dir, { cwd: null }), [], { run: bad, agentConfigBin: "/bin/agent-config" }), /folder/);
});

test("prepare note: creates the 0600 file in the 0700 folder, prompt references it, limit from the context", () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-")), "handoff");
  const out = prepareCarry("note", ctx(dir), [{ id: "m1", text: "Keep the API stable." }], {});
  assert.equal(out.kind, "note");
  assert.equal(out.notePath, path.join(dir, "note-root-0001.md"));
  assert.ok(fs.existsSync(out.notePath!));
  assert.equal(fs.statSync(out.notePath!).size, 0);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(out.notePath!).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  }
  assert.equal(out.maxNoteBytes, noteBytesLimit(50_000));
  assert.equal(out.pins, 1);
  assert.ok(out.notePrompt!.includes(out.notePath!));
  assert.ok(out.notePrompt!.includes("Keep the API stable."));
  assert.doesNotMatch(out.notePrompt!, /UPDATE/);
  assert.ok(out.firstPromptPrefix!.includes(out.notePath!));
});

test("prepare note: the note of an earlier clear of this conversation is updated, not replaced", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
  const first = prepareCarry("note", ctx(dir), [], {});
  fs.writeFileSync(first.notePath!, "# earlier note\n");
  const again = prepareCarry("note", ctx(dir, { key: "claude/work/tip-0002", sessionId: "tip-0002" }), [], {});
  assert.equal(again.notePath, first.notePath);
  assert.match(again.notePrompt!, /UPDATE/);
  assert.equal(fs.readFileSync(first.notePath!, "utf8"), "# earlier note\n");
});

test("prepare note: an unknown context size falls back to the default limit", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
  assert.equal(prepareCarry("note", ctx(dir, { contextTokens: null }), [], {}).maxNoteBytes, DEFAULT_NOTE_BYTES);
});

test("prepare none: carries nothing, not even pins", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
  assert.deepEqual(prepareCarry("none", ctx(dir), [{ id: "m1", text: "x" }], {}), { kind: "none" });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("ladder: every step carries a machine code for the window to translate", () => {
  const code = (f: Parameters<typeof carryLadder>[0]) => carryLadder(f).ladder.map((s) => s.code);
  assert.deepEqual(code(facts), ["handoff.available", "note.available", "none.available"]);
  assert.deepEqual(code({ ...facts, agentConfig: false }), ["handoff.no-agent-config", "note.available", "none.available"]);
  assert.deepEqual(code({ provider: "antigravity", agentConfig: true, cwd: "/x" }), ["handoff.not-claude", "note.not-claude", "none.available"]);
  assert.equal(code({ ...facts, cwd: null })[0], "handoff.no-folder");
});

const posix = process.platform !== "win32";

test("prepare note: a note file that is a link is refused and its target is left alone", { skip: !posix }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
  const dir = path.join(base, "handoff");
  fs.mkdirSync(dir);
  const victim = path.join(base, "victim.txt");
  fs.writeFileSync(victim, "keep me", { mode: 0o644 });
  fs.symlinkSync(victim, path.join(dir, "note-root-0001.md"));
  assert.throws(() => prepareCarry("note", ctx(dir), [], {}), /link/);
  assert.equal(fs.statSync(victim).mode & 0o777, 0o644);
  assert.equal(fs.readFileSync(victim, "utf8"), "keep me");
});

test("prepare note: a handoff folder that is a link is refused", { skip: !posix }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
  const elsewhere = path.join(base, "elsewhere");
  fs.mkdirSync(elsewhere, { mode: 0o755 });
  const dir = path.join(base, "handoff");
  fs.symlinkSync(elsewhere, dir);
  assert.throws(() => prepareCarry("note", ctx(dir), [], {}), /link/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.equal(fs.statSync(elsewhere).mode & 0o777, 0o755);
});

test("prepare note: when the private modes cannot be set on POSIX, no carry is returned", () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-")), "handoff");
  const deny = () => {
    throw new Error("EPERM");
  };
  assert.throws(() => prepareCarry("note", ctx(dir), [], { platform: "linux", setMode: deny }), /private/);
});

test("prepare note: on Windows the modes are not checked, but a link is still refused", { skip: !posix }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
  const dir = path.join(base, "handoff");
  const calls: number[] = [];
  const out = prepareCarry("note", ctx(dir), [], { platform: "win32", setMode: (_p, _fd, m) => void calls.push(m) });
  assert.equal(out.kind, "note");
  assert.deepEqual(calls, []);
  const linked = path.join(base, "linked");
  fs.symlinkSync(dir, linked);
  assert.throws(() => prepareCarry("note", ctx(linked), [], { platform: "win32" }), /link/);
});
