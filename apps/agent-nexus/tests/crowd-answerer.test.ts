// road-to-a-crowd-that-asks-before-it-arrives 2.4, review amendment (H1): the
// terminal path of `crowd answer --start` and `crowd on` (the host typed back)
// is refused when the CLI runs below an agent or inside the app, so an agent in
// the app's embedded terminal cannot type the host back itself. The facts are
// injected; no real agent session, process table or state is touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { answerRun, crowdOn, rampOn } from "../src/commands/crowd.js";
import { crowdHostFacts, terminalRefusal, windowRefusal, type AnswererFacts } from "../src/crowd-answerer.js";
import { readRamps } from "../src/crowd-ramp.js";
import { addRun, findRun, readCrowd, setOff, updateRun, type CrowdRun } from "../src/crowd-runs.js";
import { NO_FACTS, parsePs, processFacts } from "../src/start-mode.js";

const WIN = process.platform === "win32";
const posix = WIN ? "crowd runs never start on Windows" : false;
const tmp = (p: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));

const plain: AnswererFacts = { tty: true, env: {}, host: NO_FACTS };
const with_ = (over: Partial<AnswererFacts>): AnswererFacts => ({ ...plain, ...over });

// ---- the process table → facts ------------------------------------------------------

const table = (rows: string) => parsePs(rows.replace(/^\s+/gm, ""));

test("crowdHostFacts: a claude, codex or agy ancestor (program or npm package) is below an agent", () => {
  for (const agent of ["/usr/local/bin/claude --resume x", "node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", "codex exec", "node /opt/lib/node_modules/@openai/codex/bin/codex.js", "/usr/local/bin/agy --print", "/Applications/Antigravity.app/Contents/MacOS/Electron"]) {
    const t = table(`10 1 /bin/zsh -l\n20 10 ${agent}\n30 20 /bin/zsh\n40 30 node agent-nexus crowd answer cr-1 --start\n`);
    assert.equal(crowdHostFacts(t, 40)?.underAgent, true, agent);
  }
});

test("crowdHostFacts: inside an Agent Nexus tmux pane", () => {
  const t = table("5 1 tmux -L as-main new-session -d\n20 5 /bin/zsh\n40 20 node agent-nexus crowd answer cr-1 --start\n");
  const f = crowdHostFacts(t, 40);
  assert.equal(f?.inPane, true);
  assert.equal(f?.underAgent, false);
});

test("crowdHostFacts: a plain terminal has no agent ancestor; an unreadable table is null", () => {
  const t = table("10 1 /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal\n20 10 -zsh\n40 20 node agent-nexus crowd answer cr-1 --start\n");
  assert.deepEqual(crowdHostFacts(t, 40), { hostedKey: null, inPane: false, underAgent: false });
  assert.equal(crowdHostFacts(null, 40), null);
});

test("start-mode's own facts are unchanged: agy is not one of its agent programs", () => {
  const t = table("20 1 /usr/local/bin/agy --print\n40 20 node agent-nexus host start\n");
  assert.equal(processFacts(t, 40, () => null).underAgent, false);
  const c = table("20 1 /usr/local/bin/claude\n40 20 node agent-nexus host start\n");
  assert.equal(processFacts(c, 40, () => null).underAgent, true);
});

// ---- the refusal ------------------------------------------------------------------------

test("terminalRefusal: below an agent, in a pane, each env marker, or an unreadable table is refused", () => {
  const cases: [AnswererFacts, RegExp][] = [
    [with_({ host: { ...NO_FACTS, underAgent: true } }), /below an agent/],
    [with_({ host: { ...NO_FACTS, inPane: true } }), /Agent Nexus pane/],
    [with_({ env: { CLAUDECODE: "1" } }), /CLAUDECODE/],
    [with_({ env: { CODEX_THREAD_ID: "t" } }), /CODEX_THREAD_ID/],
    [with_({ env: { CODEX_SANDBOX: "seatbelt" } }), /CODEX_SANDBOX/],
    [with_({ env: { AGENT_SWITCH_ORIGIN: "pty" } }), /app's own terminal/],
    [with_({ host: null }), /process table/],
  ];
  for (const [f, why] of cases) {
    const r = terminalRefusal(f);
    assert.ok(r, JSON.stringify(f));
    assert.match(r!, why);
    assert.match(r!, /your own terminal or in the Agent Nexus window/);
  }
});

test("terminalRefusal: a plain terminal passes; an empty marker or another origin is not a marker", () => {
  assert.equal(terminalRefusal(plain), null);
  assert.equal(terminalRefusal(with_({ env: { CLAUDECODE: "", AGENT_SWITCH_ORIGIN: "terminal" } })), null);
});

// ---- answerRun: the terminal path ---------------------------------------------------------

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

async function quiet<T>(run: () => Promise<T>): Promise<T> {
  const { log } = console;
  console.log = () => undefined;
  try {
    return await run();
  } finally {
    console.log = log;
  }
}

let n = 0;
function asked(): { file: string; run: CrowdRun } {
  const d = tmp("crowd-answerer-");
  const file = path.join(d, "crowd-runs.json");
  const visitText = "test('v', async () => {});\n";
  fs.writeFileSync(path.join(d, "v.spec.ts"), visitText);
  const run: CrowdRun = {
    id: `cr-20261208-${(0xd00000 + n++).toString(16)}`,
    host: "127.0.0.1:4998",
    origin: "http://127.0.0.1:4998",
    path: "/",
    targetClass: "local",
    shares: null,
    hosts: ["127.0.0.1:4998"],
    visit: { file: "v.spec.ts", sha: createHash("sha256").update(visitText).digest("hex") },
    project: d,
    commit: null,
    runner: { name: "fixture", version: null },
    load: { planned: { visitors: 1, model: "closed", seconds: 1, estimatedRequests: 1, writes: false } },
    state: "asked",
    verdict: { verdict: "run", reason: "fixture" },
    askedAt: new Date().toISOString(),
  };
  const added = addRun(run, file);
  assert.ok("run" in added, JSON.stringify(added));
  return { file, run: added.run };
}

for (const [name, f] of [
  ["under claude", with_({ host: { ...NO_FACTS, underAgent: true } })],
  ["under codex (marker)", with_({ env: { CODEX_THREAD_ID: "t" } })],
  ["under agy", with_({ host: crowdHostFacts(table("20 1 /usr/local/bin/agy\n40 20 node agent-nexus\n"), 40) })],
  ["in a Nexus pane", with_({ host: { ...NO_FACTS, inPane: true } })],
  ["CLAUDECODE", with_({ env: { CLAUDECODE: "1" } })],
  ["CODEX_SANDBOX", with_({ env: { CODEX_SANDBOX: "seatbelt" } })],
  ["AGENT_SWITCH_ORIGIN=pty", with_({ env: { AGENT_SWITCH_ORIGIN: "pty" } })],
  ["unreadable process table", with_({ host: null })],
] as const) {
  test(`answerRun --start on a terminal ${name} is refused before the host is asked; the run stays asked`, { skip: posix }, async () => {
    const { file, run } = asked();
    let typedAsked = 0;
    let launched = 0;
    const said = await refused(() =>
      answerRun(run.id, { start: true }, { file, runnerCheck: () => null, answererFacts: () => f, typed: async () => (typedAsked++, run.host), launch: () => void launched++, waitMs: 200 }),
    );
    assert.match(said, /your own terminal or in the Agent Nexus window/);
    assert.equal(typedAsked, 0);
    assert.equal(launched, 0);
    assert.equal(findRun(run.id, file)!.state, "asked");
  });
}

test("answerRun --start on a plain terminal still asks for the typed host; a wrong answer leaves it asked", { skip: posix }, async () => {
  const { file, run } = asked();
  const questions: string[] = [];
  let launched = 0;
  await quiet(() => answerRun(run.id, { start: true }, { file, runnerCheck: () => null, answererFacts: () => plain, typed: async (q) => (questions.push(q), "nope"), launch: () => void launched++ }));
  assert.equal(questions.length, 1);
  assert.match(questions[0]!, /127\.0\.0\.1:4998/);
  assert.equal(launched, 0);
  assert.equal(findRun(run.id, file)!.state, "asked");
});

test("answerRun --start on a plain terminal with the host typed back starts the run", { skip: posix }, async () => {
  const { file, run } = asked();
  let launched = 0;
  await quiet(() =>
    answerRun(run.id, { start: true }, {
      file,
      runnerCheck: () => null,
      answererFacts: () => plain,
      typed: async () => run.host,
      launch: (r) => {
        launched++;
        updateRun(r.id, (x) => ({ ...x, state: "running", startedAt: new Date().toISOString(), pgid: 2_147_000_001 }), file);
      },
      waitMs: 2000,
    }),
  );
  assert.equal(launched, 1);
  assert.equal(findRun(run.id, file)!.answeredVia, "terminal");
});

test("answerRun --start without a terminal and without the window flag is refused as before", async () => {
  const { file, run } = asked();
  const said = await refused(() => answerRun(run.id, { start: true }, { file, answererFacts: () => with_({ tty: false }) }));
  assert.match(said, /needs the person: run it on a terminal/);
});

test("answerRun --decline below an agent still declines (declining starts nothing)", async () => {
  const { file, run } = asked();
  await quiet(() => answerRun(run.id, { decline: true }, { file, answererFacts: () => with_({ env: { CLAUDECODE: "1" } }) }));
  assert.equal(findRun(run.id, file)!.state, "declined");
});

// ---- crowd on: the terminal path ---------------------------------------------------------

test("crowd on from a terminal below an agent is refused and crowd stays off; a plain terminal or the window turns it on", async () => {
  const file = path.join(tmp("crowd-on-"), "crowd-runs.json");
  setOff(true, file);
  for (const f of [with_({ host: { ...NO_FACTS, underAgent: true } }), with_({ env: { AGENT_SWITCH_ORIGIN: "pty" } }), with_({ host: null })]) {
    const said = await refused(() => crowdOn({}, { file, answererFacts: () => f }));
    assert.match(said, /your own terminal or in the Agent Nexus window/);
    assert.equal(!!readCrowd(file).off, true);
  }
  await quiet(async () => crowdOn({}, { file, answererFacts: () => plain }));
  assert.equal(!!readCrowd(file).off, false);
  setOff(true, file);
  await quiet(async () => crowdOn({ "from-window": true }, { file, answererFacts: () => with_({ tty: false, host: null }) }));
  assert.equal(!!readCrowd(file).off, false);
});

test("crowd ramp on (capacity 3.1): a plain terminal turns ramps on; below an agent, without a terminal or from the window they stay off", async () => {
  const rampFile = path.join(tmp("ramp-on-"), "crowd-ramps.json");
  for (const f of [with_({ host: { ...NO_FACTS, underAgent: true } }), with_({ env: { AGENT_SWITCH_ORIGIN: "pty" } }), with_({ host: null })]) {
    const said = await refused(() => rampOn({}, { rampFile, answererFacts: () => f }));
    assert.match(said, /ramps stay off/);
    assert.equal(readRamps(rampFile).on, undefined);
  }
  assert.match(await refused(() => rampOn({}, { rampFile, answererFacts: () => with_({ tty: false }) })), /needs the person/);
  assert.match(await refused(() => rampOn({ "from-window": true }, { rampFile, answererFacts: () => plain })), /from your own terminal/);
  assert.equal(readRamps(rampFile).on, undefined);
  await quiet(async () => rampOn({}, { rampFile, answererFacts: () => plain }));
  assert.ok(readRamps(rampFile).on);
});

// ---- the window path below an agent (roadmap 3.5) -------------------------------------------

test("windowRefusal: below an agent, in a pane, each marker or the app's own terminal is refused; tty does not matter", () => {
  const cases: [AnswererFacts, RegExp][] = [
    [with_({ tty: false, host: { ...NO_FACTS, underAgent: true } }), /below an agent/],
    [with_({ tty: false, host: { ...NO_FACTS, inPane: true } }), /Agent Nexus pane/],
    [with_({ tty: false, env: { CLAUDECODE: "1" } }), /CLAUDECODE/],
    [with_({ tty: false, env: { CODEX_THREAD_ID: "t" } }), /CODEX_THREAD_ID/],
    [with_({ tty: false, env: { CODEX_SANDBOX: "seatbelt" } }), /CODEX_SANDBOX/],
    [with_({ tty: false, env: { AGENT_SWITCH_ORIGIN: "pty" } }), /app's own terminal/],
    [with_({ tty: true, host: { ...NO_FACTS, underAgent: true } }), /below an agent/],
  ];
  for (const [f, why] of cases) {
    const r = windowRefusal(f);
    assert.ok(r, JSON.stringify(f));
    assert.match(r!, /the window's start is refused here/);
    assert.match(r!, why);
  }
  assert.equal(windowRefusal(with_({ tty: false })), null, "the app's own call, off a terminal");
  assert.equal(windowRefusal(with_({ tty: false, host: null })), null, "an unreadable table alone does not shut the window (Windows has none)");
});

test("answerRun --start --from-window below an agent is refused before the proof is used; the proof file stays", { skip: posix }, async () => {
  const { file, run } = asked();
  const dir = path.join(path.dirname(file), "crowd-confirm");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const proofFile = path.join(dir, `${run.id}.json`);
  fs.writeFileSync(proofFile, JSON.stringify({ schema: 1, run: run.id }), { mode: 0o600 });
  let launched = 0;
  const said = await refused(() =>
    answerRun(
      run.id,
      { start: true, "from-window": true },
      { file, confirmDir: dir, runnerCheck: () => null, answererFacts: () => with_({ tty: false, env: { CLAUDECODE: "1" } }), launch: () => void launched++, waitMs: 200 },
      "a".repeat(64),
    ),
  );
  assert.match(said, new RegExp(`${run.id} not started: the window's start is refused here: this process runs below an agent \\(CLAUDECODE is set\\); it stays asked`));
  assert.equal(launched, 0);
  assert.equal(fs.existsSync(proofFile), true, "the person's proof is not burnt by the agent's call");
  assert.equal(findRun(run.id, file)!.state, "asked");
});

test("answerRun --decline --from-window below an agent still declines", async () => {
  const { file, run } = asked();
  await quiet(() => answerRun(run.id, { decline: true, "from-window": true }, { file, answererFacts: () => with_({ tty: false, host: { ...NO_FACTS, underAgent: true } }) }));
  assert.equal(findRun(run.id, file)!.state, "declined");
});

test("crowd on --from-window below an agent is refused and crowd stays off", async () => {
  const file = path.join(tmp("crowd-on-window-"), "crowd-runs.json");
  setOff(true, file);
  for (const f of [with_({ tty: false, host: { ...NO_FACTS, underAgent: true } }), with_({ tty: false, env: { AGENT_SWITCH_ORIGIN: "pty" } })]) {
    const said = await refused(() => crowdOn({ "from-window": true }, { file, answererFacts: () => f }));
    assert.match(said, /crowd stays off: the window's start is refused here/);
    assert.equal(!!readCrowd(file).off, true);
  }
});
