// road-to-a-capacity-measured-from-another-machine 3.1 through the built CLI: `crowd ramp`.
// Every call runs with a temporary state root and without a terminal; nothing is started
// and nothing is sent anywhere (the target is the local fixture address, never reached).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";


const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const WIN = process.platform === "win32";
const gate = { skip:fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const VISIT = `import { test } from "@playwright/test";\ntest("shop", async ({ page }) => { await page.goto("/shop"); });\n`;

function home(): { home: string; project: string } {
  const h = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-ramp-cli-")));
  const project = path.join(h, "proj");
  fs.mkdirSync(path.join(project, "visits"), { recursive: true });
  fs.writeFileSync(path.join(project, "visits", "shop.spec.ts"), VISIT);
  return { home: h, project };
}

function cli(h: string, args: string[], cwd?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h, NO_COLOR: "1" };
  delete env.AGENT_NEXUS_CROWD_CONFIRM;
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env, stdio: ["pipe", "pipe", "pipe"] });
  return { out: r.stdout, err: r.stderr, status: r.status };
}

/** Ramps on, as the person's `crowd ramp on` leaves the store (the test is not an agent). */
const turnOn = (h: string) => fs.writeFileSync(path.join(h, "crowd-ramps.json"), JSON.stringify({ schema: 1, on: { at: new Date().toISOString() }, ramps: [] }));

const askArgs = (h: { project: string }, extra: string[] = []) => ["crowd", "ramp", "ask", "--url", "http://127.0.0.1:4173/shop", "--seconds", "30", "--visit", "visits/shop.spec.ts", "--project", h.project, ...extra, "--json"];

const store = (h: string) => JSON.parse(fs.readFileSync(path.join(h, "crowd-runs.json"), "utf8"));

test("crowd ramp ask is refused while ramps are off (the default)", gate, () => {
  const h = home();
  const r = cli(h.home, askArgs(h), h.project);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /ramps are off/);
  assert.equal(fs.existsSync(path.join(h.home, "crowd-runs.json")), false, "nothing asked");
  const list = JSON.parse(cli(h.home, ["crowd", "ramp", "list", "--json"]).out);
  assert.deepEqual(list, { on: false, ramps: [], cards: [] });
});

test("crowd ramp on is refused without a terminal, and from the window", gate, () => {
  const h = home();
  const r = cli(h.home, ["crowd", "ramp", "on"]);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /needs the person/);
  const w = cli(h.home, ["crowd", "ramp", "on", "--from-window"]);
  assert.notEqual(w.status, 0);
  assert.match(w.err, /from your own terminal/);
  assert.equal(fs.existsSync(path.join(h.home, "crowd-ramps.json")), false);
});

test("crowd ramp ask above the ceiling is refused with the number", gate, () => {
  const h = home();
  turnOn(h.home);
  const r = cli(h.home, askArgs(h, ["--steps", "1,10,25"]), h.project);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /25 is above the crowd ceiling of 20/);
  assert.equal(fs.existsSync(path.join(h.home, "crowd-runs.json")), false);
});

test("crowd ramp ask: the ramp card and one asked child; crowd list marks the child as a ramp step", gate, () => {
  const h = home();
  turnOn(h.home);
  const r = cli(h.home, askArgs(h, ["--steps", "1,5"]), h.project);
  assert.equal(r.status, 0, r.err);
  const { ramp, card } = JSON.parse(r.out);
  assert.match(ramp.id, /^rp-[0-9]{8}-[0-9a-f]{6}$/);
  assert.deepEqual(card.steps, [1, 5]);
  assert.equal(card.repetitions, 2);
  assert.equal(card.totalSeconds, 120);
  assert.deepEqual(card.ceiling, { maxVisitors: 20, maxSeconds: 300 });
  assert.match(card.hash, /^[0-9a-f]{64}$/);
  assert.equal(card.confirmedBy, "each-run");
  assert.equal(card.current.state, "asked");
  if (WIN) assert.match(card.answerBlocked, /not supported on Windows/);
  else assert.equal(card.answerBlocked, undefined);
  const listed = JSON.parse(cli(h.home, ["crowd", "ramp", "list", "--json"]).out).cards[0];
  assert.equal(listed.answerBlocked, card.answerBlocked, "the window's data source carries the same reason");
  const runs = store(h.home).runs;
  assert.equal(runs.length, 1);
  assert.equal(runs[0].state, "asked");
  assert.equal(runs[0].pid, undefined, "nothing started");
  const list = JSON.parse(cli(h.home, ["crowd", "list", "--json"]).out);
  assert.deepEqual(list.cards[0].ramp, { id: ramp.id, step: 1, rep: 1, steps: [1, 5] });
  // The child is answered like any crowd run: where crowd runs cannot start (Windows), no crowd run can be answered.
  assert.equal(list.cards[0].canAnswer, !WIN, "the child is answered like any crowd run");
  if (WIN) assert.match(list.cards[0].answerBlocked, /not supported on Windows/);
  else assert.equal(list.cards[0].answerBlocked, undefined);
  const shown = cli(h.home, ["crowd", "show", runs[0].id]);
  assert.match(shown.out, new RegExp(`Ramp: +${ramp.id}, step 1 visitors \\(of 1, 5\\), run 1 of 2`));
  const text = cli(h.home, ["crowd", "ramp", "show", ramp.id]);
  assert.equal(text.status, 0, text.err);
  assert.match(text.out, /Steps: +1, 5 visitors, each run 2 times, 30 s per run/);
  if (WIN) {
    assert.match(text.out, /Cannot start here: crowd runs are not supported on Windows/);
    assert.doesNotMatch(text.out, /--start/);
  } else assert.match(text.out, /waits for your answer/);
});

test("crowd ramp ask in words: the first child's next step is the answer, or on Windows why it cannot start", gate, () => {
  const h = home();
  turnOn(h.home);
  const r = cli(h.home, askArgs(h, ["--steps", "1,5"]).filter((a) => a !== "--json"), h.project);
  assert.equal(r.status, 0, r.err);
  if (WIN) {
    assert.match(r.out, /cannot start here: crowd runs are not supported on Windows/);
    assert.doesNotMatch(r.out, /--start/);
  } else assert.match(r.out, /waits for your answer: agent-nexus crowd answer cr-\S+ --start/);
});

test("a declined child ends its ramp void; crowd ramp decline ends one; an ended ramp asks nothing more", gate, () => {
  const h = home();
  turnOn(h.home);
  const a = JSON.parse(cli(h.home, askArgs(h, ["--steps", "1,5"]), h.project).out);
  const child = a.ramp.children[0].run;
  assert.equal(cli(h.home, ["crowd", "answer", child, "--decline"]).status, 0);
  const after = JSON.parse(cli(h.home, ["crowd", "ramp", "show", a.ramp.id, "--json"]).out);
  assert.deepEqual(after.ramp.result, { kind: "void", step: 1, reason: "declined" });
  assert.equal(store(h.home).runs.length, 1, "no further child asked");

  const b = JSON.parse(cli(h.home, askArgs(h, ["--steps", "1,5"]), h.project).out);
  const d = cli(h.home, ["crowd", "ramp", "decline", b.ramp.id, "--from-window"]);
  assert.equal(d.status, 0, d.err);
  assert.match(d.out, /declined/);
  const shown = JSON.parse(cli(h.home, ["crowd", "ramp", "show", b.ramp.id, "--json"]).out);
  assert.equal(shown.ramp.result.reason, "ramp-declined");
  assert.equal(store(h.home).runs.find((r: any) => r.id === b.ramp.children[0].run).state, "declined");
});

test("crowd ramp off refuses a new ramp and ends the open one; crowd off ends ramps too", gate, () => {
  const h = home();
  turnOn(h.home);
  const a = JSON.parse(cli(h.home, askArgs(h), h.project).out);
  const off = cli(h.home, ["crowd", "ramp", "off"]);
  assert.equal(off.status, 0, off.err);
  assert.match(off.out, new RegExp(`ended ${a.ramp.id}`));
  assert.match(cli(h.home, askArgs(h), h.project).err, /ramps are off/);

  turnOn(h.home);
  const b = JSON.parse(cli(h.home, askArgs(h), h.project).out);
  assert.equal(cli(h.home, ["crowd", "off"]).status, 0);
  const shown = JSON.parse(cli(h.home, ["crowd", "ramp", "show", b.ramp.id, "--json"]).out);
  assert.deepEqual(shown.ramp.result, { kind: "void", step: 1, reason: "crowd-off" });
});

test("crowd settings set rampSteps is the default for a ramp; above the ceiling is refused", gate, () => {
  const h = home();
  assert.equal(cli(h.home, ["crowd", "settings", "set", "rampSteps", "2,4"]).status, 0);
  assert.deepEqual(JSON.parse(cli(h.home, ["crowd", "settings", "--json"]).out).settings.rampSteps, [2, 4]);
  const bad = cli(h.home, ["crowd", "settings", "set", "rampSteps", "5,21"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.err, /21 is above the crowd ceiling of 20/);
  assert.match(cli(h.home, ["crowd", "settings", "set", "ramps", "on"]).err, /crowd ramp on/);
  turnOn(h.home);
  const r = JSON.parse(cli(h.home, askArgs(h), h.project).out);
  assert.deepEqual(r.ramp.steps, [2, 4]);
  assert.equal(cli(h.home, ["crowd", "settings", "reset"]).status, 0);
  assert.deepEqual(JSON.parse(cli(h.home, ["crowd", "settings", "--json"]).out).settings.rampSteps, [1, 5, 10, 15, 20]);
});
