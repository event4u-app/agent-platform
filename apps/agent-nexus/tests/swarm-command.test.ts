import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { spawnSync } from "node:child_process";

import { cmdSwarm, endSwarmNow, runSelf, SwarmEndRefused, type Self } from "../src/commands/swarm.js";
import type { ModeCheck } from "../src/swarm-modes.js";
import { readLineups } from "../src/swarm-lineups.js";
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

/** Every mode offered: the probe a test uses when the mode check is not what it is about. */
const offered: (tool: string, account: string | null) => ModeCheck = (tool, account) => ({ tool: tool as ModeCheck["tool"], account, modes: { council: "advisory", arena: "advisory", panel: "advisory" }, modeReasons: {}, modeMissing: {} });
/** The probe of a profile with no agent-config. */
const bare: (tool: string, account: string | null) => ModeCheck = (tool, account) => ({ tool: tool as ModeCheck["tool"], account, modes: { council: "unavailable", arena: "unavailable", panel: "unavailable" }, modeReasons: { council: "no commands/council/default.md", arena: "no commands/arena.md", panel: "no commands/panel/review.md" }, modeMissing: {} });

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-folder-"));
const fresh = () => fs.rmSync(SWARMS_FILE, { force: true });
const started = () =>
  addSwarm({
    folder,
    task: "Plan the cache",
    worktree: false,
    members: [
      { tool: "claude", model: "opus", effort: "high", account: "work", state: "started", key: "claude/work/1" },
      { tool: "codex", model: "", effort: "", account: null, state: "failed", error: "no codex account to start on" },
    ],
  });
/** The CLI as the swarm reads it: the member's window is listed, its first prompt is the task, its turn ended. */
const transcript = [{ t: "turn", id: "t1" }, { t: "message", role: "user", text: "Plan the cache" }, { t: "message", role: "assistant", text: "Use a write-through cache" }, { t: "turn.end", ok: true }];
const answers: Self = (args) =>
  args[0] === "timeline"
    ? { ok: true, out: JSON.stringify({ events: transcript }), err: "" }
    : args[0] === "host" && args[1] === "list"
      ? { ok: true, out: JSON.stringify({ mode: "persistent", hosted: [{ key: "claude/work/1", alive: true }], legacy: [] }), err: "" }
      : { ok: false, out: "", err: "unexpected" };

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
  const line = await output(() => cmdSwarm("list", undefined, {}));
  assert.match(line, new RegExp(`^${s.id} .* 2 member\\(s\\) `));
  assert.doesNotMatch(line, /Plan the cache/, "the task is not stored, so not listed");
  const json = JSON.parse(await output(() => cmdSwarm("list", undefined, { json: true }, undefined, undefined, offered)));
  assert.equal(typeof json.hostable, "boolean");
  assert.deepEqual(json.modes, { council: "advisory", arena: "advisory", panel: "advisory" });
  assert.equal(json.swarms[0].id, s.id);
  assert.equal("prompt" in json.swarms[0], false);
});

test("swarm start: refuses without a message, without members, with an unknown tool, or in a folder that is not there", async () => {
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: folder, members: "claude" })), /needs --prompt/);
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go" })), /usage: agent-nexus swarm start/);
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go", members: "gemini" })), /unknown tool "gemini"/);
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: path.join(folder, "gone"), prompt: "go", members: "claude" })), /no such folder/);
});

test("swarm start --dry-run: prints the placement and starts nothing", async () => {
  fresh();
  // No task needed: the dialog shows the placement before one is typed (1.8).
  const out = JSON.parse(await output(() => cmdSwarm("start", undefined, { cwd: folder, members: "claude:opus@high,codex", "dry-run": true })));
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

test("swarm status: every member's state as read now, and the gate", async () => {
  fresh();
  const s = started();
  const json = JSON.parse(await output(() => cmdSwarm("status", s.id, { json: true }, answers)));
  assert.deepEqual(json.members.map((m: { state: string }) => m.state), ["done", "gone"]);
  assert.equal(json.gate.ready, true);
  assert.match(await output(() => cmdSwarm("status", s.id, {}, answers)), /ready to compare/);
  assert.match(await refused(() => cmdSwarm("status", "sw-nope", {}, answers)), /no swarm sw-nope/);
});

test("swarm results: written into a bundle first; Markdown by default, JSON with --json, blind with --blind", async () => {
  fresh();
  const s = started();
  const md = await output(() => cmdSwarm("results", s.id, {}, answers));
  assert.match(md, /Use a write-through cache/);
  assert.match(md, /did not start: no codex account to start on/);
  assert.match(md, /## Task every member was given[\s\S]*Plan the cache/);
  const json = JSON.parse(await output(() => cmdSwarm("results", s.id, { json: true }, answers)));
  assert.equal(json.results[0].answer, "Use a write-through cache\n");
  assert.equal(json.results[0].label, "A");
  assert.equal(json.results[0].facts.change, "unavailable");
  assert.ok(fs.existsSync(path.join(json.bundle.dir, "A", "claims.md")));
  const blind = JSON.parse(await output(() => cmdSwarm("results", s.id, { json: true, blind: true }, answers)));
  assert.deepEqual(blind.labels.map((l: { label: string }) => l.label), ["A"]);
  assert.equal(blind.labels[0].claims, json.results[0].answer);
  assert.doesNotMatch(JSON.stringify(blind), /claude|opus|work|codex/);
  assert.match(await refused(() => cmdSwarm("results", "sw-nope", {}, answers)), /no swarm sw-nope/);
  assert.match(await refused(() => cmdSwarm("results", undefined, {}, answers)), /usage/);
  assert.match(await output(() => cmdSwarm("remove", s.id, {})), /with its bundle/);
  assert.equal(fs.existsSync(json.bundle.dir), false, "3.5: the bundle goes with the swarm");
});

test("swarm evaluate: writes a fresh bundle, starts one hosted session with the blind comparison prompt and records it without the note", async () => {
  fresh();
  const s = started();
  const asked: string[][] = [];
  const self: Self = (args) => (args[0] === "host" && args[1] === "start" ? (asked.push(args), { ok: true, out: JSON.stringify({ key: "claude/work/eval" }), err: "" }) : answers(args));
  const out = JSON.parse(await output(() => cmdSwarm("evaluate", s.id, { mode: "panel", message: "cheapest first", provider: "claude", json: true }, self, undefined, offered)));
  assert.equal(out.key, "claude/work/eval");
  assert.deepEqual(out.labels, ["A"]);
  const [args] = asked;
  assert.deepEqual(args!.slice(0, 6), ["host", "start", "--provider", "claude", "--cwd", folder]);
  const prompt = args![args!.indexOf("--prompt") + 1]!;
  assert.match(prompt, /panel/);
  assert.match(prompt, new RegExp(`swarm results ${s.id} --blind`));
  assert.match(prompt, /cheapest first/);
  assert.doesNotMatch(prompt, /claude\/work\/1|opus/);
  const stored = findSwarm(s.id)!;
  assert.deepEqual(stored.evaluations.map((e) => [e.mode, e.key]), [["panel", "claude/work/eval"]]);
  assert.ok(!JSON.stringify(stored).includes("cheapest first"), "1.1: the note is never stored");
  assert.ok(stored.bundle && fs.existsSync(stored.bundle.dir));
});

test("swarm evaluate (2.3): refuses while a member works, naming it; --partial starts anyway and records who was missing", async () => {
  fresh();
  const s = started();
  const working: Self = (args) => (args[0] === "timeline" ? { ok: true, out: JSON.stringify({ events: [{ t: "turn", id: "t" }, { t: "message", role: "user", text: "Plan the cache" }] }), err: "" } : args[0] === "host" && args[1] === "start" ? { ok: true, out: JSON.stringify({ key: "claude/work/eval" }), err: "" } : answers(args));
  assert.match(await refused(() => cmdSwarm("evaluate", s.id, { mode: "council", provider: "claude" }, working, undefined, offered)), /not every member is done: member 1 \(working\).*--partial/);
  assert.equal(findSwarm(s.id)!.evaluations.length, 0);
  const out = JSON.parse(await output(() => cmdSwarm("evaluate", s.id, { mode: "council", provider: "claude", partial: true, json: true }, working, undefined, offered)));
  assert.deepEqual(out.missing, ["A"]);
  assert.deepEqual(findSwarm(s.id)!.evaluations[0]!.missing, [1]);
});

test("swarm evaluate: a start that fails is refused with its reason; the stored record holds a fixed word, no text of the child (M4)", async () => {
  fresh();
  const s = started();
  const marker = "SECRET-PROMPT-MARKER /Users/someone/private";
  const self: Self = (args) => (args[0] === "host" && args[1] === "start" ? { ok: false, out: "", err: `hosting needs tmux ${marker}` } : answers(args));
  assert.match(await refused(() => cmdSwarm("evaluate", s.id, { mode: "council", provider: "codex" }, self, undefined, offered)), /did not start: hosting needs tmux/);
  assert.equal(findSwarm(s.id)!.evaluations[0]!.error, "start-failed");
  const stored = fs.readFileSync(SWARMS_FILE, "utf8");
  for (const part of ["SECRET-PROMPT-MARKER", "/Users/someone", "hosting needs tmux"]) assert.ok(!stored.includes(part), `${part} stored`);
  // A record written before (with the child's text) reads as the fixed word: no reader shows that text again.
  const raw = JSON.parse(stored);
  raw.swarms[0].evaluations[0].error = `old ${marker}`;
  fs.writeFileSync(SWARMS_FILE, JSON.stringify(raw));
  assert.equal(findSwarm(s.id)!.evaluations[0]!.error, "start-failed");
});

test("swarm evaluate: refuses an unknown mode, a swarm with nothing started, and a folder that is gone", async () => {
  fresh();
  const s = started();
  assert.match(await refused(() => cmdSwarm("evaluate", s.id, { mode: "vote" }, answers)), /--mode is council, arena or panel/);
  const none = addSwarm({ folder, task: "p", worktree: false, members: [{ tool: "codex", model: "", effort: "", account: null, state: "failed", error: "x" }] });
  assert.match(await refused(() => cmdSwarm("evaluate", none.id, { mode: "arena" }, answers)), /nothing to compare/);
  const gone = addSwarm({ folder: path.join(folder, "gone"), task: "p", worktree: false, members: [{ tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/2" }] });
  assert.match(await refused(() => cmdSwarm("evaluate", gone.id, { mode: "arena" }, answers)), /folder is gone/);
});

test("swarm end: without --yes says what it would do, its bundle included; with --yes removes the bundle and marks the swarm ended", async () => {
  fresh();
  const s = started();
  await output(() => cmdSwarm("bundle", s.id, {}, answers));
  const dir = findSwarm(s.id)!.bundle!.dir;
  assert.ok(fs.existsSync(dir));
  const plan = JSON.parse(await output(() => cmdSwarm("end", s.id, { json: true }, answers, () => false)));
  assert.ok(plan.plan.some((l: string) => l === `would remove its bundle ${dir}`));
  assert.ok(fs.existsSync(dir), "nothing removed without --yes");
  const res = JSON.parse(await output(() => cmdSwarm("end", s.id, { yes: true, json: true }, answers, () => false)));
  assert.equal(res.bundleRemoved, true);
  assert.equal(fs.existsSync(dir), false);
  const after = findSwarm(s.id)!;
  assert.ok(after.endedAt);
  assert.equal(after.bundle, undefined);
});

test("swarm remove: off the list, and an unknown one is refused; an unknown subcommand prints the usage", async () => {
  fresh();
  const s = started();
  assert.match(await output(() => cmdSwarm("remove", s.id, {})), /sessions and worktrees stay/);
  assert.equal(findSwarm(s.id), null);
  assert.match(await refused(() => cmdSwarm("remove", s.id, {})), /no swarm/);
  assert.match(await refused(() => cmdSwarm("nope", undefined, {})), /usage: agent-nexus swarm/);
});

test("swarm evaluate (4.1): a mode the evaluating profile has no command for is refused with its reason and starts nothing", async () => {
  fresh();
  const s = started();
  const asked: string[][] = [];
  const self: Self = (args) => (args[0] === "host" && args[1] === "start" ? (asked.push(args), { ok: true, out: JSON.stringify({ key: "claude/work/eval" }), err: "" }) : answers(args));
  const only: typeof offered = (tool, account) => ({ ...offered(tool, account), modes: { council: "advisory", arena: "unavailable", panel: "advisory" }, modeReasons: { arena: "claude profile work has no commands/arena.md" } });
  assert.match(await refused(() => cmdSwarm("evaluate", s.id, { mode: "arena", provider: "claude", json: true }, self, undefined, only)), /claude profile work has no commands\/arena\.md/);
  assert.deepEqual(asked, [], "no session was started");
  const stored = findSwarm(s.id)!;
  assert.equal(stored.evaluations.length, 0, "no evaluation was stored");
  assert.equal(stored.bundle, undefined, "no bundle was written");
  const ok = JSON.parse(await output(() => cmdSwarm("evaluate", s.id, { mode: "council", provider: "claude", json: true }, self, undefined, only)));
  assert.equal(ok.key, "claude/work/eval", "an offered mode of the same profile still starts");
});

test("swarm evaluate (4.1): a profile without agent-config shows three unavailable modes and starts nothing", async () => {
  fresh();
  const s = started();
  const asked: string[][] = [];
  const self: Self = (args) => (args[0] === "host" && args[1] === "start" ? (asked.push(args), { ok: true, out: JSON.stringify({ key: "k" }), err: "" }) : answers(args));
  for (const mode of ["council", "arena", "panel"]) assert.match(await refused(() => cmdSwarm("evaluate", s.id, { mode, provider: "claude" }, self, undefined, bare)), /no commands\//);
  assert.deepEqual(asked, []);
  const st = JSON.parse(await output(() => cmdSwarm("status", s.id, { json: true }, answers, undefined, bare)));
  assert.deepEqual(st.modes, { council: "unavailable", arena: "unavailable", panel: "unavailable" });
  assert.deepEqual(Object.keys(st.modeReasons).sort(), ["arena", "council", "panel"]);
  const list = JSON.parse(await output(() => cmdSwarm("list", undefined, { json: true }, undefined, undefined, bare)));
  assert.deepEqual(list.modes, { council: "unavailable", arena: "unavailable", panel: "unavailable" });
  assert.equal(list.modeReasons.arena, "no commands/arena.md");
  const adv = JSON.parse(await output(() => cmdSwarm("status", s.id, { json: true }, answers, undefined, offered)));
  assert.deepEqual(adv.modes, { council: "advisory", arena: "advisory", panel: "advisory" });
  assert.deepEqual(adv.modeReasons, {});
});

test("swarm take (4.7): stores the member number and the time, nothing else, and offers ending the rest without doing it", async () => {
  fresh();
  const s = addSwarm({ folder, task: "Plan the cache", worktree: false, members: [
    { tool: "claude", model: "opus", effort: "high", account: "work", state: "started", key: "claude/work/1" },
    { tool: "claude", model: "sonnet", effort: "", account: "work", state: "started", key: "claude/work/2" },
  ] });
  const before = JSON.parse(JSON.stringify(findSwarm(s.id)));
  const out = JSON.parse(await output(() => cmdSwarm("take", s.id, { json: true }, answers, () => false, offered, ["2"])));
  assert.equal(out.id, s.id);
  assert.deepEqual(Object.keys(out.taken).sort(), ["at", "member"]);
  assert.equal(out.taken.member, 2);
  assert.ok(!Number.isNaN(Date.parse(out.taken.at)));
  assert.deepEqual(out.rest, ["would end claude/work/1"], "the plan of 2.6 for the others only");
  const after = JSON.parse(JSON.stringify(findSwarm(s.id)));
  const { taken, ...rest } = after;
  assert.deepEqual(rest, before, "nothing else changed");
  assert.deepEqual(taken, out.taken);
  assert.equal(findSwarm(s.id)!.endedAt, undefined, "offering is not ending");
  const again = JSON.parse(await output(() => cmdSwarm("take", s.id, { json: true }, answers, () => false, offered, ["1"])));
  assert.equal(findSwarm(s.id)!.taken!.member, 1, "taking again replaces it");
  assert.deepEqual(again.rest, ["would end claude/work/2"]);
  assert.match(await output(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["2"])), /swarm end .* --keep 2 --yes/);
});

test("swarm take (4.7): refuses a number that is no started member", async () => {
  fresh();
  const s = started();
  assert.match(await refused(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["2"])), /member 2 did not start/);
  assert.match(await refused(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["3"])), /no member 3/);
  assert.match(await refused(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["x"])), /member number/);
  assert.match(await refused(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, [])), /usage: agent-nexus swarm take/);
  assert.equal(findSwarm(s.id)!.taken, undefined);
});

test("swarm end --keep N (4.7): the taken member's session is not ended and its worktree is not removed", async () => {
  fresh();
  const s = addSwarm({ folder, task: "t", worktree: false, members: [
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/1" },
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/2" },
  ] });
  await output(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["1"]));
  const plan = JSON.parse(await output(() => cmdSwarm("end", s.id, { json: true, keep: "1" }, answers, () => false, offered)));
  assert.deepEqual(plan.plan, ["would end claude/work/2"]);
  const all = JSON.parse(await output(() => cmdSwarm("end", s.id, { json: true }, answers, () => false, offered)));
  assert.deepEqual(all.plan, ["would end claude/work/1", "would end claude/work/2"], "without the flag the whole swarm is ended, as before");
  const none = addSwarm({ folder, task: "t2", worktree: false, members: [{ tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/9" }] });
  assert.match(await refused(() => cmdSwarm("end", none.id, { keep: "1" }, answers, () => false, offered)), /no member was taken/);
});

test("swarm end --keep N (review 1): a member that is not the stored taken one is refused and nothing is ended — a stale confirmation cannot end the shown member", async () => {
  fresh();
  const s = addSwarm({ folder, task: "t", worktree: false, members: [
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/1" },
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/2" },
  ] });
  // The GUI shows member 1 as taken; meanwhile the CLI took member 2.
  await output(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["1"]));
  await output(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["2"]));
  const said = await refused(() => cmdSwarm("end", s.id, { keep: "1", yes: true, json: true }, answers, () => false, offered));
  assert.match(said, /member 1 is not the taken one.*member 2/);
  assert.equal(findSwarm(s.id)!.endedAt, undefined, "nothing was ended");
  assert.match(await refused(() => cmdSwarm("end", s.id, { keep: "x" }, answers, () => false, offered)), /member number/);
  assert.match(await refused(() => cmdSwarm("end", s.id, { keep: true }, answers, () => false, offered)), /member number/);
  const ok = JSON.parse(await output(() => cmdSwarm("end", s.id, { keep: "2", json: true }, answers, () => false, offered)));
  assert.deepEqual(ok.plan, ["would end claude/work/1"]);
});

test("swarm take (review 3, 9): the rest it offers is exactly what the confirmed end does, bundle included, and as structured steps", async () => {
  fresh();
  const s = addSwarm({ folder, task: "Plan the cache", worktree: false, members: [
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/1" },
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/2" },
  ] });
  await output(() => cmdSwarm("bundle", s.id, {}, answers));
  const dir = findSwarm(s.id)!.bundle!.dir;
  const took = JSON.parse(await output(() => cmdSwarm("take", s.id, { json: true }, answers, () => false, offered, ["2"])));
  const end = JSON.parse(await output(() => cmdSwarm("end", s.id, { keep: "2", json: true }, answers, () => false, offered)));
  assert.deepEqual(took.rest, end.plan, "take offers the plan of the end it points to");
  assert.ok(took.rest.includes(`would remove its bundle ${dir}`));
  assert.deepEqual(took.steps, { end: ["claude/work/1"], remove: [], bundle: dir });
  assert.deepEqual(end.steps, took.steps);
  assert.match(await output(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["2"])), new RegExp(`swarm end ${s.id} --keep 2 --yes`));
});

test("swarm evaluate (review 4): the judge starts on the account the modes were probed for", async () => {
  fresh();
  const s = started();
  const asked: string[][] = [];
  const self: Self = (args) => (args[0] === "host" && args[1] === "start" ? (asked.push(args), { ok: true, out: JSON.stringify({ key: "claude/judge/1" }), err: "" }) : answers(args));
  const on: typeof offered = (tool) => offered(tool, "judge");
  await output(() => cmdSwarm("evaluate", s.id, { mode: "council", provider: "claude", json: true }, self, undefined, on));
  assert.deepEqual(asked[0]!.slice(0, 5), ["host", "start", "judge", "--provider", "claude"]);
});

test("swarm start --compare (review 6): the comparison mode is stored on the swarm as one of three words; anything else is refused", async () => {
  fresh();
  const self: Self = () => ({ ok: true, out: "{}", err: "" });
  const s = JSON.parse(await output(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go", members: "claude", compare: "arena", json: true }, self, () => true)));
  assert.equal(s.compare, "arena");
  assert.equal(findSwarm(s.id)!.compare, "arena");
  assert.match(await refused(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go", members: "claude", compare: "vote" }, self, () => true)), /--compare is council, arena or panel/);
  const plain = JSON.parse(await output(() => cmdSwarm("start", undefined, { cwd: folder, prompt: "go", members: "claude", json: true }, self, () => true)));
  assert.equal(plain.compare, undefined);
  // A stored value that is no mode is dropped on read.
  const raw = JSON.parse(fs.readFileSync(SWARMS_FILE, "utf8"));
  raw.swarms[0].compare = "free text";
  fs.writeFileSync(SWARMS_FILE, JSON.stringify(raw));
  assert.equal(findSwarm(raw.swarms[0].id)!.compare, undefined);
});

test("swarm status and list (review 9): a structured reason per unavailable mode beside the English one", async () => {
  fresh();
  const s = started();
  const coded: typeof offered = (tool, account) => ({ ...offered(tool, account), modes: { council: "advisory", arena: "unavailable", panel: "advisory" }, modeReasons: { arena: "the claude profile work has no commands/arena.md" }, modeMissing: { arena: { code: "missing-file", tool: "claude", account: "work", file: "commands/arena.md" } } });
  const st = JSON.parse(await output(() => cmdSwarm("status", s.id, { json: true }, answers, undefined, coded)));
  assert.deepEqual(st.modeMissing, { arena: { code: "missing-file", tool: "claude", account: "work", file: "commands/arena.md" } });
  assert.equal(st.modeReasons.arena, "the claude profile work has no commands/arena.md");
  const list = JSON.parse(await output(() => cmdSwarm("list", undefined, { json: true }, undefined, undefined, coded)));
  assert.deepEqual(list.modeMissing, st.modeMissing);
});

test("swarm lineup (6.3): save, list and remove; the file holds no prompt; --json lists the members", async () => {
  fs.rmSync(path.join(path.dirname(SWARMS_FILE), "swarm-lineups.json"), { force: true });
  const saved = JSON.parse(await output(() => cmdSwarm("lineup", "save", { name: "Fast pair", members: "claude:opus@high,codex", mode: "council", json: true }, answers, () => false, offered)));
  assert.equal(saved.name, "Fast pair");
  const list = JSON.parse(await output(() => cmdSwarm("lineup", "list", { json: true }, answers, () => false, offered)));
  assert.deepEqual(list.lineups, [{ name: "Fast pair", shape: "compete", members: [{ tool: "claude", model: "opus", effort: "high" }, { tool: "codex", model: "", effort: "" }], mode: "council" }]);
  assert.match(await output(() => cmdSwarm("lineup", "list", {}, answers, () => false, offered)), /Fast pair .*council.*claude:opus@high, codex/);
  assert.match(await refused(() => cmdSwarm("lineup", "save", { name: "x".repeat(41), members: "claude", mode: "council" }, answers, () => false, offered)), /at most 40/);
  assert.match(await refused(() => cmdSwarm("lineup", "save", { name: "n", members: "claude", mode: "vote" }, answers, () => false, offered)), /council, arena or panel/);
  assert.match(await output(() => cmdSwarm("lineup", "remove", {}, answers, () => false, offered, ["Fast pair"])), /Removed line-up Fast pair/);
  assert.deepEqual(readLineups(), []);
  assert.match(await refused(() => cmdSwarm("lineup", "remove", {}, answers, () => false, offered, ["Fast pair"])), /no line-up Fast pair/);
});

// ---------- second review round ----------

/** A git checkout of its own, standing in for a member's worktree. */
const repo = () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "swarm-tree-")));
  spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
  return dir;
};
/** Runs a command that may end in die(), with process.exit throwing; says whether it was refused. */
const refusedSync = (run: () => unknown): boolean => {
  const exit = process.exit;
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit;
  try {
    run();
    return false;
  } catch (e) {
    return /exit 1/.test((e as Error).message);
  } finally {
    process.exit = exit;
    Object.assign(console, { log, error });
  }
};
const twoTrees = () => {
  const [a, b] = [repo(), repo()];
  return addSwarm({ folder, task: "t", worktree: true, members: [
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/1", cwd: a },
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/2", cwd: b },
  ] });
};
const spies = () => {
  const ended: string[] = [];
  const removed: string[] = [];
  return { ended, removed, deps: { end: (k: string) => void ended.push(k), remove: (dir: string) => (removed.push(dir), { path: dir, branch: null, removed: true, by: "git" as const }) } };
};

test("swarm end --keep N --yes (review 2.10): with worktrees, the taken member's session is not ended and its tree is not removed; the other's are", () => {
  fresh();
  const s = twoTrees();
  refusedSync(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["1"]));
  const sp = spies();
  const res = endSwarmNow(s.id, 1, sp.deps);
  assert.deepEqual(sp.ended, ["claude/work/2"]);
  assert.deepEqual(sp.removed, [s.members[1]!.cwd]);
  assert.deepEqual(res.removed, [s.members[1]!.cwd]);
  assert.ok(findSwarm(s.id)!.endedAt);
});

test("swarm end --keep N --yes (review 2.1): a take that lands after the check and before the end refuses the end; nothing is ended", () => {
  fresh();
  const s = twoTrees();
  refusedSync(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["1"]));
  const sp = spies();
  assert.throws(
    () => endSwarmNow(s.id, 1, { ...sp.deps, hook: { afterCheck: () => void refusedSync(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["2"])) } }),
    (e: unknown) => e instanceof SwarmEndRefused && e.code === "keep-stale",
  );
  assert.deepEqual(sp.ended, []);
  assert.deepEqual(sp.removed, []);
  assert.equal(findSwarm(s.id)!.endedAt, undefined);
  assert.equal(findSwarm(s.id)!.taken!.member, 2);
});

test("swarm end --keep N --yes (review 2.1): once the end has claimed the swarm, a take is refused and the shown member is the one kept", () => {
  fresh();
  const s = twoTrees();
  refusedSync(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["1"]));
  const sp = spies();
  let late = false;
  endSwarmNow(s.id, 1, { ...sp.deps, hook: { afterClaim: () => void (late = refusedSync(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["2"]))) } });
  assert.equal(late, true, "the late take was refused");
  assert.deepEqual(sp.ended, ["claude/work/2"]);
  assert.equal(findSwarm(s.id)!.taken!.member, 1);
});

test("swarm end (review 2.9): the stale-keep and not-taken refusals carry a code the app can word", async () => {
  fresh();
  const s = addSwarm({ folder, task: "t", worktree: false, members: [
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/1" },
    { tool: "claude", model: "", effort: "", account: "work", state: "started", key: "claude/work/2" },
  ] });
  assert.match(await refused(() => cmdSwarm("end", s.id, { keep: "1", yes: true }, answers, () => false, offered)), /error: not-taken: /);
  await output(() => cmdSwarm("take", s.id, {}, answers, () => false, offered, ["2"]));
  assert.match(await refused(() => cmdSwarm("end", s.id, { keep: "1", yes: true }, answers, () => false, offered)), /error: keep-stale: /);
});

test("swarms.json (review 2.5): a stored model or thinking level that is no token is read as the tool's default", () => {
  fresh();
  const s = started();
  const raw = JSON.parse(fs.readFileSync(SWARMS_FILE, "utf8"));
  raw.swarms[0].members[0].model = "Summarize the confidential memo";
  raw.swarms[0].members[0].effort = "think hard";
  fs.writeFileSync(SWARMS_FILE, JSON.stringify(raw));
  const m = findSwarm(s.id)!.members[0]!;
  assert.equal(m.model, "");
  assert.equal(m.effort, "");
});

test("swarms.json (2.5): threadBy is kept only as the word hook; any other value is dropped, so the thread is not trusted", () => {
  fresh();
  const s = started();
  const raw = JSON.parse(fs.readFileSync(SWARMS_FILE, "utf8"));
  raw.swarms[0].members[0].thread = "codex/cx/t-1";
  raw.swarms[0].members[0].threadBy = "hook";
  fs.writeFileSync(SWARMS_FILE, JSON.stringify(raw));
  assert.equal(findSwarm(s.id)!.members[0]!.threadBy, "hook");
  for (const bad of ["guess", "Hook", "hook ", 1, null, { by: "hook" }]) {
    raw.swarms[0].members[0].threadBy = bad;
    fs.writeFileSync(SWARMS_FILE, JSON.stringify(raw));
    const m = findSwarm(s.id)!.members[0]!;
    assert.equal("threadBy" in m, false, `dropped: ${JSON.stringify(bad)}`);
    assert.equal(m.thread, "codex/cx/t-1", "the thread itself is read; trusting it is the reader's call");
  }
});

// Swarm 4.5: the judge cannot write, and is not a contestant where avoidable.
test("swarm evaluate (4.5): the judge starts with --read-only for either provider, and the evaluation says whether its family competed", async () => {
  for (const [provider, family] of [["claude", "competed"], ["codex", "outside"]] as const) {
    fresh();
    const s = started();
    const asked: string[][] = [];
    const self: Self = (args) => (args[0] === "host" && args[1] === "start" ? (asked.push(args), { ok: true, out: JSON.stringify({ key: `${provider}/work/eval` }), err: "" }) : answers(args));
    await output(() => cmdSwarm("evaluate", s.id, { mode: "council", provider, json: true }, self, undefined, offered));
    const args = asked[0]!;
    // M2: in the swarm's own folder, never a fresh tree (where the ignored bundle is missing and nothing cleans up).
    assert.deepEqual(args.slice(0, args.indexOf("--prompt")), ["host", "start", "--provider", provider, "--cwd", folder, "--no-worktree", "--read-only"]);
    assert.equal(args.at(-1), "--json");
    assert.equal(findSwarm(s.id)!.evaluations[0]!.judgeFamily, family);
  }
});

test("swarm evaluate (4.5): a Claude-only swarm with a Codex account whose probe offers the mode is judged by Codex, from outside", async () => {
  fresh();
  const s = started();
  const asked: string[][] = [];
  const self: Self = (args) => (args[0] === "host" && args[1] === "start" ? (asked.push(args), { ok: true, out: JSON.stringify({ key: "codex/cx/eval" }), err: "" }) : answers(args));
  const resolve = ((tool: string) => ({ name: tool === "claude" ? "work" : "cx", why: [] })) as never;
  await output(() => cmdSwarm("evaluate", s.id, { mode: "council", json: true }, self, undefined, offered, [], undefined, undefined, resolve));
  assert.deepEqual(asked[0]!.slice(0, 7), ["host", "start", "cx", "--provider", "codex", "--cwd", folder]);
  assert.ok(asked[0]!.includes("--read-only"));
  assert.equal(findSwarm(s.id)!.evaluations[0]!.judgeFamily, "outside");
  // The Codex probe does not offer the mode: Claude judges, and it competed.
  fresh();
  const t = started();
  asked.length = 0;
  const claudeOnly: typeof offered = (tool, account) => (tool === "codex" ? bare(tool, account) : offered(tool, account));
  await output(() => cmdSwarm("evaluate", t.id, { mode: "council", json: true }, self, undefined, claudeOnly, [], undefined, undefined, resolve));
  assert.deepEqual(asked[0]!.slice(0, 5), ["host", "start", "work", "--provider", "claude"]);
  assert.equal(findSwarm(t.id)!.evaluations[0]!.judgeFamily, "competed");
});

test("swarm evaluate (4.5): a Claude+Codex swarm is judged by a family that competed; list --json says every family competed", async () => {
  fresh();
  const s = addSwarm({
    folder,
    task: "Plan the cache",
    worktree: false,
    members: [
      { tool: "claude", model: "opus", effort: "high", account: "work", state: "started", key: "claude/work/1" },
      { tool: "codex", model: "", effort: "", account: "cx", state: "started", key: "codex/cx/2" },
    ],
  });
  const self: Self = (args) =>
    args[0] === "host" && args[1] === "start"
      ? { ok: true, out: JSON.stringify({ key: "claude/work/eval" }), err: "" }
      : args[0] === "host" && args[1] === "list"
        ? { ok: true, out: JSON.stringify({ mode: "persistent", hosted: [{ key: "claude/work/1", alive: true }, { key: "codex/cx/2", alive: true }], legacy: [] }), err: "" }
        : answers(args);
  const resolve = ((tool: string) => ({ name: tool === "claude" ? "work" : "cx", why: [] })) as never;
  await output(() => cmdSwarm("evaluate", s.id, { mode: "council", partial: true, json: true }, self, undefined, offered, [], undefined, undefined, resolve));
  assert.equal(findSwarm(s.id)!.evaluations[0]!.judgeFamily, "competed");
  const listed = JSON.parse(await output(() => cmdSwarm("list", undefined, { json: true }, self, undefined, offered)));
  const row = listed.swarms.find((x: { id: string }) => x.id === s.id);
  assert.equal(row.everyFamilyCompeted, true);
  assert.equal(row.evaluations[0].judgeFamily, "competed");
  const status = JSON.parse(await output(() => cmdSwarm("status", s.id, { json: true }, self, undefined, offered)));
  assert.equal(status.everyFamilyCompeted, true);
  assert.equal(status.judgeFamily, "competed");
  // A swarm where one family did not start does not say so.
  fresh();
  const one = started();
  const again = JSON.parse(await output(() => cmdSwarm("list", undefined, { json: true }, self, undefined, offered)));
  assert.equal(again.swarms.find((x: { id: string }) => x.id === one.id).everyFamilyCompeted, false);
});

test("swarm store (4.5): judgeFamily is read back only as outside or competed; anything else is dropped", () => {
  fresh();
  const s = started();
  const raw = JSON.parse(fs.readFileSync(SWARMS_FILE, "utf8"));
  raw.swarms[0].evaluations = [
    { mode: "council", at: "2026-12-16T00:00:00.000Z", key: "k1", judgeFamily: "outside" },
    { mode: "council", at: "2026-12-16T00:00:00.000Z", key: "k2", judgeFamily: "the judge was nice" },
  ];
  fs.writeFileSync(SWARMS_FILE, JSON.stringify(raw));
  const got = findSwarm(s.id)!.evaluations;
  assert.equal(got[0]!.judgeFamily, "outside");
  assert.equal("judgeFamily" in got[1]!, false);
});
