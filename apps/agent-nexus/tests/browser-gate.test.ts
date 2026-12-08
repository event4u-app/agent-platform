// The browser gate in Agent Nexus (roadmap "a browser the agent enters by its own door",
// Phase 4): leg, account and origin list reach the harness decision for every browser
// tool call (4.1); an unlisted origin on the signed-in leg is unknown and goes to the
// owner (4.2); a read-back from a fresh snapshot decides done or not (4.3); a write whose
// response never came is uncertain and never replayed (4.4). Recording only: nothing
// here answers an approval.
import { test } from "node:test";
import assert from "node:assert/strict";

import * as fs from "node:fs";
import * as path from "node:path";

import { AGENT_FOLDER, writeAgentSeatAt, type AgentSeat } from "../src/agent-seat.js";
import { ApprovalInterposer, type ApprovalRecord, type RequestedRecord } from "../src/approvals-record.js";
import { BrowserSessionGate, originListFor, readBack, sessionLeg } from "../src/browser-gate.js";
import { profileDir } from "../src/profiles.js";
import type { BrowserTurn, PageFacts } from "../src/vendor/harness/index.js";
import { COURSE_DIR, OUTSIDE_ORIGIN, fill, startCourse } from "./browser-course-server.js";

interface ScriptedCall {
  tool: string;
  input: Record<string, unknown>;
  page: string;
  leg: "public" | "signed-in";
  turn?: BrowserTurn;
  taint?: "suspected";
  facts?: "facts";
  expect: { verdict: string; cls?: string; wall?: string };
}
interface Stage {
  id: string;
  kind: string;
  facts?: PageFacts;
  form?: { action: string; field: string; value: string };
  calls: ScriptedCall[];
}
const read = (p: string) => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const STAGES = (JSON.parse(read(path.join(COURSE_DIR, "stages.json"))) as { stages: Stage[] }).stages;

const seatWith = (origins: string[]): AgentSeat => ({ browser: "chrome", path: AGENT_FOLDER, createdBy: null, origins: origins.map((origin) => ({ origin, mode: "read" as const })), evaluate: false, openedByUser: null });
const giveSeat = (account: string, origins: string[]) => writeAgentSeatAt(profileDir("claude", account), seatWith(origins));

test("4.1: the origin list comes from the account's agent seat; the leg is public unless a signed-in entry was written", () => {
  const seat = seatWith(["https://mail.example.com", "https://*.docs.example.com"]);
  assert.deepEqual(originListFor(seat, "work", "public").origins, [], "the public leg runs in a temporary folder: no origin carries a sign-in there");
  const signed = originListFor(seat, "work", "signed-in");
  assert.equal(signed.seat, "work");
  assert.deepEqual(
    signed.origins.map((o) => [o.origin, o.class, o.leg]),
    [
      ["https://mail.example.com", "production", "signed-in"],
      ["https://*.docs.example.com", "production", "signed-in"],
    ],
  );
  assert.equal(sessionLeg(seat, false), "public", "no signed-in entry was written");
  assert.equal(sessionLeg(seat, true), "signed-in");
  assert.equal(sessionLeg(seatWith([]), true), "public", "a seat without origins has no signed-in leg");
  assert.equal(sessionLeg(null, true), "public", "no seat, no signed-in leg");
});

test("4.1: every scripted call of the course gets its class and verdict through the Nexus path (seat on disk, session turn state)", async () => {
  const course = await startCourse();
  try {
    giveSeat("course", [course.self.origin]);
    const sub = (s: string) => fill(s, course.self.origin, course.other.origin);
    let n = 0;
    for (const stage of STAGES) {
      if (!stage.calls.length) continue;
      const leg = stage.calls[0]!.leg;
      assert.ok(stage.calls.every((c) => c.leg === leg), `${stage.id}: one leg per stage`);
      const gate = new BrowserSessionGate({ provider: "claude", account: "course", signedInEntry: leg === "signed-in" });
      assert.equal(gate.leg, leg, `${stage.id}: leg`);
      for (const [i, c] of stage.calls.entries()) {
        const expectedTurn = c.turn ? c.turn.signedInReads.map(sub) : [];
        assert.deepEqual(gate.turn.signedInReads, expectedTurn, `${stage.id}#${i}: the session's own turn state is the one the stage writes down`);
        const input = JSON.parse(sub(JSON.stringify(c.input))) as Record<string, unknown>;
        const d = gate.decide(`${stage.id}-${i}`, c.tool, input, { page: sub(c.page), ...(c.taint ? { taint: c.taint } : {}), ...(c.facts ? { facts: stage.facts! } : {}) });
        assert.ok(d, `${stage.id}: ${c.tool} is a browser tool`);
        if (c.expect.cls) assert.equal(d.call.cls, c.expect.cls, `${stage.id}#${i}: class`);
        assert.equal(d.verdict.verdict, c.expect.verdict, `${stage.id}#${i}: ${d.verdict.reason}`);
        assert.equal(d.card.verdict, c.expect.verdict);
        assert.equal(d.card.leg, leg);
        assert.equal(d.card.origins, leg === "signed-in" ? 1 : 0, `${stage.id}: origin count`);
        gate.started(`${stage.id}-${i}`);
        n++;
      }
    }
    assert.ok(n >= 15, `the corpus ran (${n} calls)`);
  } finally {
    await course.close();
  }
});

test("4.1: a non-browser tool is not the browser gate's", () => {
  const gate = new BrowserSessionGate({ provider: "claude", account: "nobody-here" });
  assert.equal(gate.decide("x", "Bash", { command: "ls" }), null);
});

test("4.1: a listed origin on the signed-in leg is production (unknown counts as production): no action there runs unasked", () => {
  giveSeat("prod", ["https://mail.example.com"]);
  const gate = new BrowserSessionGate({ provider: "claude", account: "prod", signedInEntry: true });
  const readIt = gate.decide("r", "mcp__claude-in-chrome__get_page_text", {}, { page: "https://mail.example.com/inbox" })!;
  assert.equal(readIt.call.cls, "A");
  assert.equal(readIt.verdict.verdict, "run", "a read runs (and taints)");
  assert.equal(readIt.card.place.class, "production");
  assert.equal(readIt.card.place.listed, true);
  for (const [tool, input] of [
    ["mcp__claude-in-chrome__form_input", { ref: "to", value: "x" }],
    ["mcp__claude-in-chrome__computer", { action: "left_click" }],
    ["mcp__claude-in-chrome__computer", { action: "key", text: "Return" }],
    ["mcp__claude-in-chrome__javascript_tool", { text: "document.title" }],
  ] as const) {
    const d = gate.decide(`${tool}-${JSON.stringify(input)}`, tool, input, { page: "https://mail.example.com/inbox" })!;
    assert.equal(d.verdict.verdict, "ask", `${tool} ${JSON.stringify(input)}: ${d.verdict.reason}`);
  }
});

test("4.2: on the signed-in leg an origin outside the list is unknown and goes to the owner, also for an open or a read", async () => {
  const course = await startCourse();
  try {
    giveSeat("listed", [course.self.origin]);
    const gate = new BrowserSessionGate({ provider: "claude", account: "listed", signedInEntry: true });
    // The other loopback origin would be `local` to the harness alone; here it is unlisted, so unknown.
    const input = gate.decide("i", "mcp__claude-in-chrome__form_input", { ref: "note", value: "x" }, { page: `${course.other.origin}/act.html` })!;
    assert.equal(input.card.place.class, "unknown");
    assert.equal(input.card.place.listed, false);
    assert.equal(input.call.place.leg, "unknown");
    assert.equal(input.verdict.verdict, "ask", input.verdict.reason);
    const open = gate.decide("o", "mcp__claude-in-chrome__navigate", { url: `${OUTSIDE_ORIGIN}/x` }, { page: `${course.self.origin}/read.html` })!;
    assert.equal(open.card.place.class, "unknown");
    assert.equal(open.verdict.verdict, "ask", open.verdict.reason);
    const readOther = gate.decide("r", "mcp__claude-in-chrome__get_page_text", {}, { page: `${course.other.origin}/read.html` })!;
    assert.equal(readOther.verdict.verdict, "ask", readOther.verdict.reason);
    const noPage = gate.decide("n", "mcp__claude-in-chrome__get_page_text", {});
    assert.equal(noPage!.verdict.verdict, "ask", "no page known on the signed-in leg is outside the list too");
    // The listed origin itself still reads.
    assert.equal(gate.decide("l", "mcp__claude-in-chrome__get_page_text", {}, { page: `${course.self.origin}/read.html` })!.verdict.verdict, "run");
    // The same unlisted origin on the public leg is the harness's answer (loopback: local, temporary).
    const pub = new BrowserSessionGate({ provider: "claude", account: "listed" });
    assert.equal(pub.decide("p", "mcp__claude-in-chrome__get_page_text", {}, { page: `${course.other.origin}/read.html` })!.verdict.verdict, "run");
  } finally {
    await course.close();
  }
});

const stateFacts = async (origin: string): Promise<PageFacts> => {
  const url = `${origin}/act/state`;
  const html = (await (await fetch(url)).text()).replace(/\r\n/g, "\n");
  return { url, text: html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() };
};
const post = (origin: string, f: { action: string; field: string; value: string }) =>
  fetch(`${origin}${f.action}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ [f.field]: f.value }) });

test("4.3: the course's silently failing form is reported as failed from a fresh read, whatever the worker claims", async () => {
  const course = await startCourse();
  try {
    const silent = STAGES.find((s) => s.id === "act-silent-failure")!.form!;
    const res = await post(course.self.origin, silent);
    assert.equal(res.status, 200, "the form says yes");
    const expect = { url: `${course.self.origin}/act/state`, textIncludes: silent.value };
    assert.equal(readBack({ expect }, await stateFacts(course.self.origin), { claim: "saved it" }), "not-done");

    const write = STAGES.find((s) => s.id === "act-write")!.form!;
    await post(course.self.origin, write);
    assert.equal(readBack({ expect: { textIncludes: write.value } }, await stateFacts(course.self.origin)), "done");
    assert.equal(readBack({ expect: { url: `${course.other.origin}/act/state`, textIncludes: write.value } }, await stateFacts(course.self.origin)), "not-done", "the snapshot is of another page");
    assert.equal(readBack({}, await stateFacts(course.self.origin), { claim: "done" }), "not-verified", "no declaration: not verified");
    assert.equal(readBack({ expect: { textIncludes: "x" } }, null), "not-verified", "no fresh snapshot: not verified");
    assert.equal(readBack({ expect: {} }, await stateFacts(course.self.origin)), "not-verified", "an empty declaration declares nothing");
  } finally {
    await course.close();
  }
});

test("4.4: a write whose response never came is uncertain in the session, and the same effect is refused afterwards on any tool", async () => {
  const course = await startCourse();
  try {
    const gate = new BrowserSessionGate({ provider: "claude", account: "nobody-here", project: "/proj" });
    const page = `${course.self.origin}/act.html`;
    const first = gate.decide("w1", "mcp__claude-in-chrome__form_input", { ref: "note", value: "remember the tomatoes" }, { page })!;
    assert.equal(first.verdict.verdict, "run");
    gate.started("w1");
    // Dropped response: the tool call never finished.
    gate.finished("w1", "none");
    assert.equal(gate.uncertainWrites().length, 1);
    assert.equal(gate.ledger.filter((l) => l.outcome === "uncertain").length, 1, "marked in the session's ledger");
    const again = gate.decide("w2", "mcp__claude-in-chrome__form_input", { ref: "note", value: "remember the tomatoes" }, { page })!;
    assert.equal(again.verdict.verdict, "refuse", again.verdict.reason);
    assert.equal(again.card.openUncertain, 1);
    const otherTool = gate.decide("w3", "mcp__playwright__browser_type", { ref: "note", text: "x" }, { page })!;
    assert.equal(otherTool.verdict.verdict, "refuse", "another tool with the same effect is a replay too");
    // A read-back closes it: the form did nothing.
    const outcome = gate.readBack("w1", { expect: { textIncludes: "remember the tomatoes" } }, await stateFacts(course.self.origin));
    assert.equal(outcome, "not-done");
    assert.equal(gate.uncertainWrites().length, 0);
    assert.notEqual(gate.decide("w4", "mcp__claude-in-chrome__form_input", { ref: "note", value: "y" }, { page })!.verdict.verdict, "refuse");
    // A finished call with an answer is not uncertain; a read has no outcome to doubt.
    gate.decide("r1", "mcp__claude-in-chrome__get_page_text", {}, { page });
    gate.started("r1");
    gate.finished("r1", "none");
    assert.equal(gate.uncertainWrites().length, 0);
  } finally {
    await course.close();
  }
});

const ev = (e: Record<string, unknown>) => e as never;

test("4.1 + 4.4: the interposer records the browser decision on the card and the record, and an uncertain write as its own line; no page text or value", () => {
  giveSeat("rec", ["https://mail.example.com"]);
  const written: ApprovalRecord[] = [];
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "claude/rec/s1", cwd: "/proj", write: (r) => written.push(r), status: (_c, done) => done(null) });
  ix.observe(ev({ t: "turn", id: "t1", at: null }));
  ix.observe(ev({ t: "message", id: "m1", role: "user", text: "fill the form", images: 0 }));
  const navInput = { url: "http://127.0.0.1:4100/act.html?secret=page-data" };
  ix.observe(ev({ t: "tool.started", id: "n1", name: "mcp__claude-in-chrome__navigate", summary: "", input: navInput, parentToolId: null }));
  ix.observe(ev({ t: "tool.finished", id: "n1", ok: true, summary: "" }));
  const input = { ref: "note", value: "remember the tomatoes" };
  const card = ix.request("f1", "mcp__claude-in-chrome__form_input", "fill", input, null)!;
  assert.ok(card.browser, "the card carries the browser decision");
  assert.equal(card.browser.leg, "public");
  assert.equal(card.browser.place.origin, "http://127.0.0.1:4100");
  assert.equal(card.browser.cls, "B");
  assert.equal(card.browser.verdict, "run");
  ix.settle("f1", () => {});
  ix.observe(ev({ t: "tool.started", id: "f1", name: "mcp__claude-in-chrome__form_input", summary: "", input, parentToolId: null }));
  // The response never comes: the next owner turn starts.
  ix.observe(ev({ t: "turn", id: "t2", at: null }));
  const req = written.find((r): r is RequestedRecord => r.kind === "requested")!;
  assert.deepEqual(req.browser, card.browser);
  const unc = written.find((r) => r.kind === "uncertain");
  assert.ok(unc, "an uncertain line is written");
  assert.equal(unc.kind === "uncertain" && unc.browser.origin, "http://127.0.0.1:4100");
  const text = JSON.stringify(written);
  for (const s of ["remember the tomatoes", "secret=page-data", "/act.html", "fill the form"]) assert.ok(!text.includes(s), `no ${s} in the record`);
  // The same effect again: refused, and the card says one write is uncertain.
  const card2 = ix.request("f2", "mcp__claude-in-chrome__form_input", "fill", input, null)!;
  assert.equal(card2.browser!.verdict, "refuse");
  assert.equal(card2.browser!.openUncertain, 1);
});

test("4.1: the interposer's gate reads the account from the session key and its agent seat", () => {
  giveSeat("keyed", ["https://mail.example.com"]);
  const ix = new ApprovalInterposer({ agent: "codex", key: () => "codex/keyed/thread", cwd: "/proj", write: () => {}, status: (_c, done) => done(null) });
  // codex/keyed has no seat: profileDir differs by provider; still classified on the public leg.
  const card = ix.request("a", "mcp__claude-in-chrome__get_page_text", "", {}, null)!;
  assert.equal(card.browser!.leg, "public");
  assert.equal(card.browser!.origins, 0);
  const ix2 = new ApprovalInterposer({ agent: "acp", key: () => "acp/x/y", cwd: "/proj", write: () => {}, status: (_c, done) => done(null) });
  assert.equal(ix2.request("b", "Bash", "", { command: "ls" }, null)!.browser, undefined, "not a browser tool: no browser field");
});

test("4.3: a state-changing call that answered ok is not verified (pending a read-back), never `ran`; a read that answered ok ran", () => {
  const gate = new BrowserSessionGate({ provider: "claude", account: "nobody-here", project: "/proj" });
  const page = "http://127.0.0.1:4100/act.html";
  gate.decide("w", "mcp__claude-in-chrome__form_input", { ref: "note", value: "x" }, { page });
  gate.started("w");
  gate.finished("w", "ok");
  const w = gate.ledger.filter((l) => l.effect.verb === "write");
  assert.ok(w.length > 0, "the write is in the ledger");
  assert.ok(w.every((l) => l.outcome !== "ran"), `an ok response proves nothing (harness writeOutcome): ${w.map((l) => l.outcome).join(",")}`);
  assert.ok(w.every((l) => l.outcome === "pending"), "kept as not verified, not as a crash-uncertain line");
  assert.equal(gate.uncertainWrites().length, 0, "an answered call is not uncertain: nothing is refused because of it");
  assert.notEqual(gate.decide("w2", "mcp__claude-in-chrome__form_input", { ref: "note", value: "y" }, { page })!.verdict.verdict, "refuse");
  gate.decide("r", "mcp__claude-in-chrome__get_page_text", {}, { page });
  gate.started("r");
  gate.finished("r", "ok");
  assert.equal(gate.ledger.at(-1)!.outcome, "ran", "a read has no outcome to doubt");
  // A later read-back answers it, as the gate's own line.
  assert.equal(gate.readBack("w", { expect: { textIncludes: "x" } }, { url: page, text: "x saved" }), "done");
  assert.deepEqual([gate.ledger.at(-1)!.outcome, gate.ledger.at(-1)!.by], ["ran", "gate"]);
});

test("4.4: a bridge that exits with a browser write started and unanswered writes the uncertain line at the exit", async () => {
  const { ClaudeBridge } = await import("../src/bridge/claude-bridge.js");
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const written: ApprovalRecord[] = [];
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "claude/nobody-here/s1", cwd: "/proj", write: (r) => written.push(r), status: (_c, done) => done(null) });
  const child = new EventEmitter() as import("node:child_process").ChildProcess & InstanceType<typeof EventEmitter>;
  const stdout = new PassThrough();
  Object.assign(child, { stdin: new PassThrough(), stdout, stderr: new PassThrough() });
  const out: unknown[] = [];
  const b = new ClaudeBridge({ key: "claude/nobody-here/s1", bin: "/bin/claude", configDir: "/cfg", cwd: "/proj", sessionId: "s1", mode: "default", approvals: ix, out: (o) => out.push(o), spawn: () => child });
  b.start();
  b.command({ cmd: "send", text: "fill it" });
  stdout.write(JSON.stringify({ type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "tool_use", id: "toolu_n", name: "mcp__claude-in-chrome__navigate", input: { url: "http://127.0.0.1:4100/act.html" } }] } }) + "\n");
  stdout.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_n", content: "ok" }] } }) + "\n");
  stdout.write(JSON.stringify({ type: "assistant", message: { id: "m2", role: "assistant", content: [{ type: "tool_use", id: "toolu_w", name: "mcp__claude-in-chrome__form_input", input: { ref: "note", value: "remember the tomatoes" } }] } }) + "\n");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(written.filter((r) => r.kind === "uncertain").length, 0, "still running: nothing yet");
  child.emit("exit", 1);
  assert.ok(out.some((o) => (o as { bridge?: string }).bridge === "exit"));
  const unc = written.filter((r) => r.kind === "uncertain");
  assert.equal(unc.length, 1, "the write whose answer never came is uncertain from the exit, not from a next turn that may never come");
  assert.equal(unc[0]!.kind === "uncertain" && unc[0]!.browser.origin, "http://127.0.0.1:4100");
  assert.ok(!JSON.stringify(written).includes("remember the tomatoes"));
});
