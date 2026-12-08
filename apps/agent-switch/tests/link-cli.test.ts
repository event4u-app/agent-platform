import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// The built CLI, as agent-config calls it: `limits --json`, `switch … --json`.
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

function home(): string {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "asw-linkcli-"));
  const account = (provider: string, name: string, fills: number[]) => {
    const dir = path.join(h, provider, name, "config");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, provider === "claude" ? ".claude.json" : "auth.json"), "{}");
    const windows = fills.map((u, k) => ({ key: k ? "seven_day" : "five_hour", label: "", utilization: u, resetsAt: new Date(Date.now() + (k ? 72 : 2) * 3_600_000).toISOString() }));
    fs.writeFileSync(path.join(h, provider, name, "usage-latest.json"), JSON.stringify({ windows, routines: null, capturedAt: new Date().toISOString() }));
  };
  account("claude", "work", [93, 40]);
  account("claude", "home", [10, 20]);
  account("codex", "cx", [5, 5]);
  return h;
}

const run = (h: string, args: string[]) =>
  JSON.parse(execFileSync("node", [CLI, ...args, "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: h }, encoding: "utf8" }));
const fail = (h: string, args: string[]) => spawnSync("node", [CLI, ...args], { env: { ...process.env, AGENT_SWITCH_HOME: h }, encoding: "utf8" });

test("limits --json reports every account with schema 1", gate, () => {
  const h = home();
  const r = run(h, ["limits"]);
  assert.equal(r.v, 1);
  assert.deepEqual(r.accounts.map((a: { id: string; usable: boolean }) => [a.id, a.usable]), [["claude/home", true], ["claude/work", true], ["codex/cx", true]]);
});

test("switch request → decide in one front door → the other reads the decision", gate, () => {
  const h = home();
  const raised = run(h, ["switch", "request", "--session", "claude/work/sid-1", "--by", "ac"]);
  assert.equal(raised.created, true);
  assert.equal(raised.request.raisedBy, "ac");
  assert.equal(raised.request.reason.fill, 93);
  assert.deepEqual(raised.request.candidates.map((c: { target: string }) => c.target), ["claude/home", "codex/cx"]);
  const id = raised.request.id;

  assert.equal(run(h, ["switch", "request", "--session", "claude/work/sid-1"]).created, false, "raising again returns the same request");
  assert.equal(run(h, ["switch", "list"]).length, 1);

  const first = run(h, ["switch", "decide", id, "approve", "--by", "ac:claude"]);
  assert.equal(first.applied, true);
  assert.equal(first.request.decision.target, "claude/home");
  assert.equal(first.request.decision.how, "after-turn");

  const second = run(h, ["switch", "decide", id, "decline", "--by", "as-gui"]);
  assert.equal(second.applied, false);
  assert.equal(second.request.state, "approved");
  assert.equal(run(h, ["switch", "show", id]).decision.by, "ac:claude");
});

test("bad input fails with one sentence and a non-zero exit", gate, () => {
  const h = home();
  const r1 = fail(h, ["switch", "request", "--account", "claude/nobody"]);
  assert.notEqual(r1.status, 0);
  assert.match(r1.stderr, /no such account/);
  const r2 = fail(h, ["switch", "request", "--session", "claude/work"]);
  assert.match(r2.stderr, /not a session key/);
  const r3 = fail(h, ["switch", "decide", "nope", "maybe"]);
  assert.match(r3.stderr, /usage: agent-switch switch/);
});

test("pace on|off|status --json: default on, persists off", gate, () => {
  const h = home();
  assert.deepEqual(run(h, ["pace", "status"]), { enabled: true });
  assert.deepEqual(run(h, ["pace", "off"]), { enabled: false });
  assert.deepEqual(run(h, ["pace"]), { enabled: false });
  assert.deepEqual(run(h, ["pace", "on"]), { enabled: true });
  assert.notEqual(fail(h, ["pace", "sideways"]).status, 0);
});

test("switch decide … --claim takes the move for the caller; switch finish closes it", gate, () => {
  const h = home();
  const id = run(h, ["switch", "request", "--session", "claude/work/sid-1", "--by", "ac"]).request.id;

  const claimed = run(h, ["switch", "decide", id, "approve", "--to", "claude/home", "--how", "now", "--claim", "--by", "as-gui"]);
  assert.equal(claimed.applied, true);
  assert.equal(claimed.request.state, "executing");
  assert.equal(claimed.request.decision.by, "as-gui");

  // A second deciding tool now reads the claim back, with a zero exit.
  const again = spawnSync("node", [CLI, "switch", "decide", id, "approve", "--claim", "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: h }, encoding: "utf8" });
  assert.equal(again.status, 0);
  assert.equal(JSON.parse(again.stdout).applied, false);
  assert.equal(JSON.parse(again.stdout).request.state, "executing");

  const done = run(h, ["switch", "finish", id, "--ok", "--by", "as-gui", "--detail", "rebound in the app"]);
  assert.equal(done.request.state, "done");
  assert.equal(done.request.outcome.ok, true);
  assert.equal(done.request.outcome.detail, "rebound in the app");
  assert.equal(run(h, ["switch", "show", id]).state, "done");
});

test("switch finish --failed records the failure; finish is refused unless the request is executing", gate, () => {
  const h = home();
  const id = run(h, ["switch", "request", "--session", "claude/work/sid-2", "--by", "ac"]).request.id;
  const early = fail(h, ["switch", "finish", id, "--ok"]);
  assert.notEqual(early.status, 0);
  assert.match(early.stderr, /not executing|is open/);

  run(h, ["switch", "decide", id, "approve", "--claim", "--by", "as-gui"]);
  const failed = run(h, ["switch", "finish", id, "--failed", "--by", "as-gui", "--detail", "rebind refused: busy"]);
  assert.equal(failed.request.state, "failed");
  assert.equal(failed.request.outcome.ok, false);
  assert.match(failed.request.outcome.detail, /busy/);

  assert.notEqual(fail(h, ["switch", "finish", id, "--ok", "--by", "as-gui"]).status, 0, "a finished request is not finished twice");
  assert.match(fail(h, ["switch", "finish", id]).stderr, /--ok or --failed/);
  assert.match(fail(h, ["switch", "decide", id, "decline", "--claim"]).stderr, /--claim/);
  assert.match(fail(h, ["switch", "decide", id, "approve", "--claim", "--executed", "x"]).stderr, /--claim/);
});

test("switch finish closes only a move its caller claimed: a daemon-claimed request or another --by is refused", gate, () => {
  const h = home();
  const id = run(h, ["switch", "request", "--session", "claude/work/sid-3", "--by", "ac"]).request.id;
  run(h, ["switch", "decide", id, "approve", "--claim", "--by", "as-gui"]);
  const other = fail(h, ["switch", "finish", id, "--ok", "--by", "as-cli"]);
  assert.notEqual(other.status, 0);
  assert.match(other.stderr, /claimed by as-gui/);
  assert.equal(run(h, ["switch", "show", id]).state, "executing");
  assert.equal(run(h, ["switch", "finish", id, "--ok", "--by", "as-gui"]).request.state, "done");

  // Approved in agent-config, then taken by the service: the CLI cannot report its outcome.
  const id2 = run(h, ["switch", "request", "--session", "claude/work/sid-4", "--by", "ac"]).request.id;
  run(h, ["switch", "decide", id2, "approve", "--by", "ac:claude"]);
  const file = path.join(h, "switch-requests", `${id2}.json`);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...raw, state: "executing", claimedAt: new Date().toISOString(), rev: raw.rev + 1 }));
  const daemon = fail(h, ["switch", "finish", id2, "--ok"]);
  assert.notEqual(daemon.status, 0);
  assert.match(daemon.stderr, /the service/);
  assert.equal(run(h, ["switch", "show", id2]).state, "executing");
});

test("switch finish defaults --by to the same caller as switch decide --claim, so the documented pair works as written", gate, () => {
  const h = home();
  const id = run(h, ["switch", "request", "--session", "claude/work/sid-5", "--by", "ac"]).request.id;
  assert.equal(run(h, ["switch", "decide", id, "approve", "--to", "claude/home", "--claim"]).request.claimedBy, "as-cli");
  assert.equal(run(h, ["switch", "finish", id, "--ok", "--detail", "moved"]).request.state, "done");
});
