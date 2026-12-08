import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { executeApproved, planMove, type MoveContext, type Runner } from "../src/link/execute.js";
import { RequestStore, type Candidate, type MoveHow } from "../src/link/requests.js";

const T0 = Date.parse("2026-11-05T12:00:00Z");

function setup(source: string, session: string | null, cand: Candidate) {
  const s = new RequestStore(fs.mkdtempSync(path.join(os.tmpdir(), "asw-exec-")), () => T0);
  const { request } = s.raise({
    account: source,
    session,
    reason: { window: "five_hour", fill: 92, resetsAt: new Date(T0 + 3_600_000).toISOString() },
    raisedBy: "ac",
    candidates: [cand],
  });
  return { s, id: request.id };
}

const claudeB: Candidate = { target: "claude/b", provider: "claude", fill: 10, resetsAt: null, how: ["after-turn", "now", "handoff"] };
const codexX: Candidate = { target: "codex/x", provider: "codex", fill: 5, resetsAt: null, how: ["now", "handoff"] };

function approve(s: RequestStore, id: string, target: string, how: MoveHow) {
  s.decide(id, { kind: "approve", target, how, by: "as-gui" });
  return s.get(id)!;
}

test("plans: rebind after the turn, rebind now, Codex takeover, handoff", () => {
  const a = setup("claude/work", "claude/work/sid-1", claudeB);
  assert.deepEqual(planMove(approve(a.s, a.id, "claude/b", "after-turn")).argv, ["rebind", "b", "--when-idle", "--profile", "work", "--session", "sid-1"]);
  const b = setup("claude/work", null, claudeB);
  assert.deepEqual(planMove(approve(b.s, b.id, "claude/b", "now")).argv, ["rebind", "b", "--profile", "work"]);
  const b2 = setup("claude/work", "claude/work/sid-4", claudeB);
  assert.deepEqual(planMove(approve(b2.s, b2.id, "claude/b", "now")).argv, ["rebind", "b", "--profile", "work", "--session", "sid-4"]);
  const c = setup("codex/one", "codex/one/sid-2", { ...codexX, target: "codex/two" });
  assert.deepEqual(planMove(approve(c.s, c.id, "codex/two", "now")).argv, ["takeover", "sid-2", "--to", "two", "--provider", "codex", "--from", "one", "--json"]);
  const d = setup("claude/work", "claude/work/sid-3", codexX);
  assert.deepEqual(planMove(approve(d.s, d.id, "codex/x", "handoff")).argv, ["handoff", "extract", "sid-3", "--from", "work", "--to", "codex", "--provider", "claude", "--json"]);
});

test("a move that needs a session id refuses a request without one", () => {
  const a = setup("claude/work", null, codexX);
  const p = planMove(approve(a.s, a.id, "codex/x", "handoff"));
  assert.equal(p.argv, null);
  assert.match(p.error ?? "", /session/);
});

test("an approved request runs once and records the outcome; a second pass runs nothing", () => {
  const a = setup("claude/work", "claude/work/sid-1", claudeB);
  approve(a.s, a.id, "claude/b", "now");
  const calls: string[][] = [];
  const run: Runner = (argv) => (calls.push(argv), { status: 0, stdout: "now serves b's account\n", stderr: "" });
  const done = executeApproved(a.s, run);
  assert.equal(done.length, 1);
  assert.equal(done[0].state, "done");
  assert.match(done[0].outcome?.detail ?? "", /serves b/);
  assert.equal(executeApproved(a.s, run).length, 0);
  assert.equal(calls.length, 1);
});

test("a failed step records failed with the error, never retries", () => {
  const a = setup("claude/work", "claude/work/sid-1", claudeB);
  approve(a.s, a.id, "claude/b", "now");
  let n = 0;
  const run: Runner = () => (n++, { status: 1, stdout: "", stderr: "agent-nexus: rebind refused: busy\n" });
  const [r] = executeApproved(a.s, run);
  assert.equal(r.state, "failed");
  assert.match(r.outcome?.detail ?? "", /refused: busy/);
  executeApproved(a.s, run);
  assert.equal(n, 1);
});

test("a handoff records the seed command to resume with; a takeover its resume command", () => {
  const a = setup("claude/work", "claude/work/sid-3", codexX);
  approve(a.s, a.id, "codex/x", "handoff");
  const [h] = executeApproved(a.s, () => ({ status: 0, stdout: JSON.stringify({ briefPath: "/tmp/brief.md" }), stderr: "" }));
  assert.equal(h.outcome?.resume, "agent-nexus handoff seed --to x --provider codex --brief /tmp/brief.md");

  const b = setup("codex/one", "codex/one/sid-2", { ...codexX, target: "codex/two" });
  approve(b.s, b.id, "codex/two", "now");
  const [t] = executeApproved(b.s, () => ({ status: 0, stdout: JSON.stringify({ resumeCommand: "agent-nexus run two --provider codex -- resume sid-2" }), stderr: "" }));
  assert.equal(t.outcome?.resume, "agent-nexus run two --provider codex -- resume sid-2");
  assert.equal(t.outcome?.newSession, "codex/two/sid-2");
});

test("open, declined and executing requests are left alone", () => {
  const a = setup("claude/work", null, claudeB);
  let n = 0;
  assert.equal(executeApproved(a.s, () => (n++, { status: 0, stdout: "", stderr: "" })).length, 0);
  a.s.decide(a.id, { kind: "decline", by: "ac:claude" });
  assert.equal(executeApproved(a.s, () => (n++, { status: 0, stdout: "", stderr: "" })).length, 0);
  assert.equal(n, 0);
});

const CONT = "Continue where you left off.";
const ctx = (over: Partial<MoveContext> = {}): MoveContext => ({ busy: () => false, hosted: () => false, ...over });

test("2.1: a Claude move onto an account that runs a session of its own is a takeover, never a rebind", () => {
  const busyB = ctx({ busy: (a) => a === "claude/b" });
  for (const how of ["now", "after-turn"] as const) {
    const a = setup("claude/work", "claude/work/sid-1", claudeB);
    const p = planMove(approve(a.s, a.id, "claude/b", how), busyB);
    assert.deepEqual(p.argv, ["takeover", "sid-1", "--to", "b", "--provider", "claude", "--from", "work", "--stop-source", "--prompt", CONT, "--json"]);
  }
  // Not busy → still the plain rebind.
  const c = setup("claude/work", "claude/work/sid-1", claudeB);
  assert.equal(planMove(approve(c.s, c.id, "claude/b", "now"), ctx({ busy: (a) => a === "claude/other" })).argv?.[0], "rebind");
  // A whole-account request cannot be moved by session: refused, nothing signed out.
  const d = setup("claude/work", null, claudeB);
  const refused = planMove(approve(d.s, d.id, "claude/b", "now"), busyB);
  assert.equal(refused.argv, null);
  assert.match(refused.error ?? "", /runs a session of its own/);
});

test("2.1: the busy takeover records its resume command and the session's new key", () => {
  const a = setup("claude/work", "claude/work/sid-1", claudeB);
  approve(a.s, a.id, "claude/b", "now");
  const [t] = executeApproved(a.s, () => ({ status: 0, stdout: JSON.stringify({ resumeCommand: "agent-nexus run b -- --resume sid-1" }), stderr: "" }), ctx({ busy: (x) => x === "claude/b" }));
  assert.equal(t.state, "done");
  assert.equal(t.outcome?.resume, "agent-nexus run b -- --resume sid-1");
  assert.equal(t.outcome?.newSession, "claude/b/sid-1");
});

test("3.1: a hosted Claude session switched now moves by takeover in its window — no rebind, nothing typed after", () => {
  const a = setup("claude/work", "claude/work/sid-1", claudeB);
  approve(a.s, a.id, "claude/b", "now");
  const typed: string[] = [];
  const calls: string[][] = [];
  const hosted = ctx({ hosted: (k) => k === "claude/work/sid-1" });
  const [r] = executeApproved(a.s, (argv) => (calls.push(argv), { status: 0, stdout: "handed over\n", stderr: "" }), hosted, (k) => (typed.push(k), true));
  assert.deepEqual(calls, [["takeover", "sid-1", "--to", "b", "--provider", "claude", "--from", "work", "--in-place", "--hosted", "claude/work/sid-1", "--prompt", CONT]]);
  assert.equal(calls.some((c) => c[0] === "rebind"), false);
  assert.equal(typed.length, 0); // the takeover carries the continuation as its prompt
  assert.equal(r.state, "done");
  assert.equal(r.outcome?.newSession, "claude/b/sid-1");

  // Not hosted → still the rebind; nothing typed.
  const c = setup("claude/work", "claude/work/sid-1", claudeB);
  approve(c.s, c.id, "claude/b", "now");
  const [n] = executeApproved(c.s, (argv) => (calls.push(argv), { status: 0, stdout: "", stderr: "" }), ctx(), (k) => (typed.push(k), true));
  assert.equal(calls.at(-1)?.[0], "rebind");
  assert.equal(n.state, "done");

  // After the turn: no takeover arm exists, so it stays the armed rebind the watcher fires.
  const d = setup("claude/work", "claude/work/sid-1", claudeB);
  assert.deepEqual(planMove(approve(d.s, d.id, "claude/b", "after-turn"), hosted).argv, ["rebind", "b", "--when-idle", "--profile", "work", "--session", "sid-1"]);
  assert.equal(typed.length, 0);
});

test("2.3: a hosted session moves in its own window — Codex, and Claude onto a busy account", () => {
  const hosted = (key: string) => ctx({ hosted: (k) => k === key, busy: (a) => a === "claude/b" });
  for (const how of ["now", "after-turn"] as const) {
    const a = setup("codex/one", "codex/one/sid-2", { ...codexX, target: "codex/two", how: ["now", "after-turn", "handoff"] });
    const p = planMove(approve(a.s, a.id, "codex/two", how), hosted("codex/one/sid-2"));
    assert.deepEqual(p.argv, ["takeover", "sid-2", "--to", "two", "--provider", "codex", "--from", "one", "--in-place", "--hosted", "codex/one/sid-2", "--prompt", CONT]);
  }
  const b = setup("claude/work", "claude/work/sid-1", claudeB);
  assert.deepEqual(planMove(approve(b.s, b.id, "claude/b", "now"), hosted("claude/work/sid-1")).argv, ["takeover", "sid-1", "--to", "b", "--provider", "claude", "--from", "work", "--in-place", "--hosted", "claude/work/sid-1", "--prompt", CONT]);

  const c = setup("codex/one", "codex/one/sid-2", { ...codexX, target: "codex/two" });
  approve(c.s, c.id, "codex/two", "now");
  const [r] = executeApproved(c.s, () => ({ status: 0, stdout: 'Handed the session over to "two" in its hosted window (codex/two/sid-2).\n', stderr: "" }), hosted("codex/one/sid-2"));
  assert.equal(r.state, "done");
  assert.equal(r.outcome?.resume, undefined); // it runs already; nothing to offer
  assert.equal(r.outcome?.newSession, "codex/two/sid-2");
});

test("a Codex move after the turn, should one be approved, is the same takeover as now (Codex has no live switch)", () => {
  // Raised Codex candidates offer `now` only; the plan does not depend on that.
  const a = setup("codex/one", "codex/one/sid-2", { ...codexX, target: "codex/two", how: ["now", "after-turn"] });
  assert.deepEqual(planMove(approve(a.s, a.id, "codex/two", "after-turn")).argv, ["takeover", "sid-2", "--to", "two", "--provider", "codex", "--from", "one", "--json"]);
});

test("a session id that reads as a flag is refused, never passed to takeover", () => {
  const a = setup("codex/one", "codex/one/--force", { ...codexX, target: "codex/two" });
  const p = planMove(approve(a.s, a.id, "codex/two", "now"));
  assert.equal(p.argv, null);
  assert.match(p.error ?? "", /session id/);
});

test("a hosted Codex named by its rollout key moves in the window that runs it, never a second process", () => {
  const win = ctx({ hosted: () => false, window: (k) => (k === "codex/one/sid-2" ? "codex/one/host-9" : null) });
  const a = setup("codex/one", "codex/one/sid-2", { ...codexX, target: "codex/two", how: ["now", "after-turn", "handoff"] });
  assert.deepEqual(planMove(approve(a.s, a.id, "codex/two", "now"), win).argv, ["takeover", "sid-2", "--to", "two", "--provider", "codex", "--from", "one", "--in-place", "--hosted", "codex/one/host-9", "--prompt", CONT]);
});

test("every takeover the executor plans names its approved source account (--from): never a scan of other accounts", () => {
  const contexts: MoveContext[] = [
    ctx(),
    ctx({ busy: () => true }),
    ctx({ hosted: () => true }),
    ctx({ busy: () => true, hosted: () => true }),
    ctx({ window: () => "codex/one/host-9" }),
  ];
  const cases = [
    { source: "claude/work", session: "claude/work/sid-1", cand: claudeB, target: "claude/b", hows: ["now", "after-turn"] as MoveHow[] },
    { source: "codex/one", session: "codex/one/sid-2", cand: { ...codexX, target: "codex/two", how: ["now", "after-turn"] as MoveHow[] }, target: "codex/two", hows: ["now", "after-turn"] as MoveHow[] },
  ];
  let seen = 0;
  for (const c of cases) {
    for (const how of c.hows) {
      for (const x of contexts) {
        const a = setup(c.source, c.session, c.cand);
        const argv = planMove(approve(a.s, a.id, c.target, how), x).argv;
        if (argv?.[0] !== "takeover") continue;
        seen++;
        const at = argv.indexOf("--from");
        assert.ok(at > 0 && argv[at + 1] === c.source.split("/")[1], `${c.source} ${how}: ${JSON.stringify(argv)}`);
      }
    }
  }
  assert.ok(seen >= 8, `takeovers planned: ${seen}`);
});

test("an approval recorded under --scope is judged again when it runs: a session that left the scope is not moved", () => {
  const scope = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-exec-scope-")));
  const inside = path.join(scope, "app");
  const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-exec-out-")));
  fs.mkdirSync(inside);
  const runOne = (folder: string | null, scoped: boolean) => {
    const a = setup("codex/one", "codex/one/sid-2", { ...codexX, target: "codex/two" });
    a.s.decide(a.id, { kind: "approve", target: "codex/two", how: "handoff", by: "ac:test", ...(scoped ? { scope } : {}) });
    const ran: string[][] = [];
    const run: Runner = (argv) => (ran.push(argv), { status: 0, stdout: '{"briefPath":"/b.md"}', stderr: "" });
    const [r] = executeApproved(a.s, run, undefined, undefined, () => folder);
    return { r, ran };
  };
  const moved = runOne(inside, true);
  assert.equal(moved.r.state, "done");
  assert.equal(moved.ran.length, 1);
  for (const folder of [outside, null]) {
    const left = runOne(folder, true);
    assert.equal(left.r.state, "failed", String(folder));
    assert.equal(left.ran.length, 0, "nothing ran");
    assert.match(left.r.outcome!.detail, /--scope/);
  }
  const free = runOne(outside, false);
  assert.equal(free.r.state, "done", "an approval without a scope runs as before");
});
