import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { cmdSwarm, runSelf, type Self } from "../src/commands/swarm.js";
import { modelWeight } from "../src/swarm-plan.js";
import { addSwarm, findSwarm, readSwarms, SWARMS_FILE } from "../src/swarms.js";

/** What the command printed; it must not end the process. */
async function output(run: () => unknown): Promise<string> {
  const said: string[] = [];
  const { log, error } = console;
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  try {
    await run();
  } finally {
    Object.assign(console, { log, error });
  }
  return said.join("\n");
}

/** A command that ends in die(): process.exit throws instead, and what it said is returned. */
async function refused(run: () => unknown): Promise<string> {
  const said: string[] = [];
  const { log, error } = console;
  const exit = process.exit;
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit;
  try {
    await assert.rejects(async () => run(), /exit 1/);
  } finally {
    Object.assign(console, { log, error });
    process.exit = exit;
  }
  return said.join("\n");
}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-folder-"));
const fresh = () => fs.rmSync(SWARMS_FILE, { force: true });
const started = () =>
  addSwarm({
    folder,
    prompt: "Plan the cache",
    worktree: false,
    members: [
      { tool: "claude", model: "opus", effort: "high", account: "work", state: "started", key: "claude/work/1" },
      { tool: "codex", model: "", effort: "", account: null, state: "failed", error: "no codex account to start on" },
    ],
  });
const answers: Self = (args) => (args[0] === "timeline" ? { ok: true, out: JSON.stringify({ events: [{ t: "message", role: "assistant", text: "Use a write-through cache" }, { t: "turn.end" }] }), err: "" } : { ok: false, out: "", err: "unexpected" });

test("runSelf: runs this CLI again and names the first error line when it fails", () => {
  // A stand-in for the running CLI: argv[1] is the script runSelf runs again.
  const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "swarm-self-")), "cli.mjs");
  fs.writeFileSync(script, 'const [a] = process.argv.slice(2); if (a === "ok") console.log("{}"); else { console.error("error: no swarm sw-none\\nmore"); process.exit(1); }');
  const argv1 = process.argv[1];
  process.argv[1] = script;
  try {
    assert.deepEqual(runSelf(["ok"]), { ok: true, out: "{}\n", err: "exit 0" });
    const bad = runSelf(["fail"]);
    assert.equal(bad.ok, false);
    assert.equal(bad.err, "no swarm sw-none");
  } finally {
    process.argv[1] = argv1;
  }
});

test("modelWeight: a tool without model tiers weighs the same for every model", () => {
  assert.equal(modelWeight("antigravity", "anything"), 1);
});

test("swarm list: says when there are none, and lists the stored ones with --json", async () => {
  fresh();
  assert.equal(await output(() => cmdSwarm("list", undefined, {})), "No swarms yet.");
  const s = started();
  assert.match(await output(() => cmdSwarm("list", undefined, {})), new RegExp(`^${s.id} .* 2 member\\(s\\) .*Plan the cache`));
  const json = JSON.parse(await output(() => cmdSwarm("list", undefined, { json: true })));
  assert.equal(typeof json.hostable, "boolean");
  assert.equal(json.swarms[0].id, s.id);
});

test("swarm start: refuses without a message, without members, with an unknown tool, or in a folder that is not there", async () => {
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: folder, members: "claude" })), /needs --prompt/);
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go" })), /usage: agent-nexus swarm start/);
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go", members: "gemini" })), /unknown tool "gemini"/);
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: path.join(folder, "gone"), prompt: "go", members: "claude" })), /no such folder/);
});

test("swarm start --dry-run: prints the placement and starts nothing", async () => {
  fresh();
  const out = JSON.parse(await output(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go", members: "claude:opus@high,codex", "dry-run": true })));
  assert.deepEqual(out.members.map((m: { tool: string; model: string; effort: string }) => [m.tool, m.model, m.effort]), [["claude", "opus", "high"], ["codex", "", ""]]);
  // This test state has no accounts, so each member says why it would not start.
  assert.match(out.members[0].error, /no claude account/);
  assert.equal(readSwarms().length, 0);
});

test("swarm start: without tmux it is refused; with it every member starts and the swarm is printed", async () => {
  fresh();
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go", members: "claude" }, answers, () => false)), /needs tmux/);
  const self: Self = () => ({ ok: true, out: "{}", err: "" });
  // No account in this test state: each member is recorded with the reason, none is started.
  const s = JSON.parse(await output(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go", members: "claude,codex", json: true }, self, () => true)));
  assert.deepEqual(s.members.map((m: { state: string }) => m.state), ["failed", "failed"]);
  assert.equal(readSwarms()[0]!.id, s.id);
  assert.match(await output(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go", members: "codex" }, self, () => true)), /^codex on —: no codex account/m);
});

test("swarm results: Markdown by default, JSON with --json, and an unknown swarm is refused", async () => {
  fresh();
  const s = started();
  const md = await output(() => cmdSwarm("results", s.id, {}, answers));
  assert.match(md, /Use a write-through cache/);
  assert.match(md, /did not start: no codex account to start on/);
  const json = JSON.parse(await output(() => cmdSwarm("results", s.id, { json: true }, answers)));
  assert.equal(json.results[0].answer, "Use a write-through cache");
  assert.match(await refused(() => cmdSwarm("results", "sw-nope", {}, answers)), /no swarm sw-nope/);
  assert.match(await refused(() => cmdSwarm("results", undefined, {}, answers)), /usage/);
});

test("swarm evaluate: starts one hosted session with the comparison prompt and records it", async () => {
  fresh();
  const s = started();
  const asked: string[][] = [];
  const self: Self = (args) => (asked.push(args), { ok: true, out: JSON.stringify({ key: "claude/work/eval" }), err: "" });
  const out = JSON.parse(await output(() => cmdSwarm("evaluate", s.id, { mode: "panel", message: "cheapest first", provider: "claude", json: true }, self)));
  assert.equal(out.key, "claude/work/eval");
  const [args] = asked;
  assert.deepEqual(args!.slice(0, 6), ["host", "start", "--provider", "claude", "--cwd", folder]);
  const prompt = args![args!.indexOf("--prompt") + 1]!;
  assert.match(prompt, /panel/);
  assert.match(prompt, new RegExp(`swarm results ${s.id}`));
  assert.match(prompt, /cheapest first/);
  assert.deepEqual(findSwarm(s.id)!.evaluations.map((e) => [e.mode, e.note, e.key]), [["panel", "cheapest first", "claude/work/eval"]]);
});

test("swarm evaluate: a start that fails is recorded with its reason and refused", async () => {
  fresh();
  const s = started();
  const self: Self = () => ({ ok: false, out: "", err: "hosting needs tmux" });
  assert.match(await refused(() => cmdSwarm("evaluate", s.id, { mode: "council", provider: "codex" }, self)), /did not start: hosting needs tmux/);
  assert.equal(findSwarm(s.id)!.evaluations[0]!.error, "hosting needs tmux");
});

test("swarm evaluate: refuses an unknown mode, a swarm with nothing started, and a folder that is gone", async () => {
  fresh();
  const s = started();
  assert.match(await refused(() => cmdSwarm("evaluate", s.id, { mode: "vote" }, answers)), /--mode is council, arena or panel/);
  const none = addSwarm({ folder, prompt: "p", worktree: false, members: [{ tool: "codex", model: "", effort: "", account: null, state: "failed", error: "x" }] });
  assert.match(await refused(() => cmdSwarm("evaluate", none.id, { mode: "arena" }, answers)), /nothing to compare/);
  const gone = addSwarm({ folder: path.join(folder, "gone"), prompt: "p", worktree: false, members: [{ tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/2" }] });
  assert.match(await refused(() => cmdSwarm("evaluate", gone.id, { mode: "arena" }, answers)), /folder is gone/);
});

test("swarm remove: off the list, and an unknown one is refused; an unknown subcommand prints the usage", async () => {
  fresh();
  const s = started();
  assert.match(await output(() => cmdSwarm("remove", s.id, {})), /sessions and worktrees stay/);
  assert.equal(findSwarm(s.id), null);
  assert.match(await refused(() => cmdSwarm("remove", s.id, {})), /no swarm/);
  assert.match(await refused(() => cmdSwarm("nope", undefined, {})), /usage: agent-nexus swarm/);
});
