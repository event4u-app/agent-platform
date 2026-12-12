// road-to-a-crowd-that-asks-before-it-arrives 2.1-2.4 through the built CLI
// (abuse case 3: a run started without the person). Every call runs with a
// temporary state root and without a terminal; nothing is sent anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";

import { ACT_VERBS } from "../src/link/act.js";
import { RPC_METHODS } from "../src/remote.js";
import { runnerFor } from "../src/crowd-runner.js";
import { crowdHostFacts, windowRefusal } from "../src/crowd-answerer.js";
import { readProcessTable } from "../src/start-mode.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const WIN = process.platform === "win32";
const WINDOWS_REFUSAL = /crowd runs are not supported on Windows yet/;
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

/** The built CLI's window path is refused when this suite itself runs below an agent (roadmap 3.5); null otherwise. */
const BELOW = windowRefusal({ tty: false, env: process.env, host: crowdHostFacts(readProcessTable(), process.pid) });
const REFUSED_BELOW = /the window's start is refused here/;

function home(): { home: string; project: string } {
  const h = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-cli-")));
  const project = path.join(h, "proj");
  fs.mkdirSync(path.join(project, "visits"), { recursive: true });
  fs.writeFileSync(path.join(project, "visits", "shop.spec.ts"), "test('shop', async () => {});\n");
  return { home: h, project };
}

function cli(h: string, args: string[], cwd?: string, extra: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h, NO_COLOR: "1" };
  delete env.AGENT_NEXUS_CROWD_CONFIRM;
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env: { ...env, ...extra }, stdio: ["pipe", "pipe", "pipe"] });
  return { out: r.stdout, err: r.stderr, status: r.status };
}

/** The window's proof for an asked run, as the app's Rust side writes it after its dialog (crowd-confirm.ts); returns the env carrying its token. */
function windowProof(h: string, id: string): NodeJS.ProcessEnv {
  const run = JSON.parse(fs.readFileSync(path.join(h, "crowd-runs.json"), "utf8")).runs.find((r: any) => r.id === id);
  const token = randomBytes(32).toString("hex");
  const now = Date.now();
  const dir = path.join(h, "crowd-confirm");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const doc = { schema: 1, run: id, sha256: createHash("sha256").update(token).digest("hex"), created: now, expires: now + 60_000, origin: run.origin, path: run.path, visitors: run.load.planned.visitors, seconds: run.load.planned.seconds, visitSha: run.visit.sha, hosts: run.hosts };
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(doc), { mode: 0o600 });
  return { AGENT_NEXUS_CROWD_CONFIRM: token };
}

function ask(h: { home: string; project: string }, extra: string[] = []): string {
  const r = cli(h.home, ["crowd", "ask", "--url", "http://127.0.0.1:4173/shop?token=x", "--visitors", "5", "--seconds", "30", "--visit", "visits/shop.spec.ts", "--project", h.project, ...extra, "--json"], h.project);
  assert.equal(r.status, 0, r.err);
  return JSON.parse(r.out).run.id;
}

const store = (h: string) => JSON.parse(fs.readFileSync(path.join(h, "crowd-runs.json"), "utf8"));

test("crowd ask records an asked run and starts nothing", gate, () => {
  const h = home();
  const id = ask(h);
  const run = store(h.home).runs.find((r: any) => r.id === id);
  assert.equal(run.state, "asked");
  assert.equal(run.pid, undefined);
  assert.equal(run.pgid, undefined);
  assert.equal(run.path, "/shop");
  assert.doesNotMatch(fs.readFileSync(path.join(h.home, "crowd-runs.json"), "utf8"), /token/);
  assert.equal(fs.existsSync(path.join(h.home, "crowd-runs", id)), false, "no evidence folder: nothing ran");
});

test("crowd ask in words: how the person starts it, or on Windows why it cannot start here", gate, () => {
  const h = home();
  const r = cli(h.home, ["crowd", "ask", "--url", "http://127.0.0.1:4173/shop", "--visitors", "5", "--seconds", "30", "--visit", "visits/shop.spec.ts", "--project", h.project], h.project);
  assert.equal(r.status, 0, r.err);
  if (WIN) {
    assert.match(r.out, /cannot start here: crowd runs are not supported on Windows/);
    assert.doesNotMatch(r.out, /--start/);
  } else assert.match(r.out, /The person starts it with: agent-nexus crowd answer cr-\S+ --start/);
});

test("crowd ask: --allow-host is repeatable and lands on the record", gate, () => {
  const h = home();
  const id = ask(h, ["--allow-host", "localhost:9000", "--allow-host", "127.0.0.2:8080"]);
  assert.deepEqual(store(h.home).runs.find((r: any) => r.id === id).hosts, ["127.0.0.1:4173", "localhost:9000", "127.0.0.2:8080"]);
});

test("crowd ask refuses a missing url, a foreign host and a size over the ceiling", gate, () => {
  const h = home();
  const base = ["crowd", "ask", "--visit", "visits/shop.spec.ts", "--project", h.project];
  for (const [args, why] of [
    [["--visitors", "5", "--seconds", "30"], /--url is required/],
    [["--url", "https://example.com/", "--visitors", "5", "--seconds", "30"], /unknown.*CQ8/],
    [["--url", "http://127.0.0.1/", "--visitors", "21", "--seconds", "30"], /21/],
    [["--url", "http://127.0.0.1/", "--visitors", "5", "--seconds", "1e3"], /seconds/],
  ] as const) {
    const r = cli(h.home, [...base, ...args], h.project);
    assert.equal(r.status, 1, r.out);
    assert.match(r.err, why);
  }
  assert.equal(fs.existsSync(path.join(h.home, "crowd-runs.json")), false, "a refusal writes nothing");
});

test("crowd answer --start off a terminal without --from-window is refused; the run stays asked", gate, () => {
  const h = home();
  const id = ask(h);
  const r = cli(h.home, ["crowd", "answer", id, "--start"]);
  assert.equal(r.status, 1);
  assert.match(r.err, /terminal|window/);
  assert.equal(store(h.home).runs[0].state, "asked");
});

test("crowd answer --start from the window is refused by the runner seam when the project has no Playwright; the run stays asked", gate, () => {
  const h = home();
  const id = ask(h);
  const r = cli(h.home, ["crowd", "answer", id, "--start", "--from-window"], undefined, windowProof(h.home, id));
  assert.equal(r.status, 1);
  // Windows refuses every start before the runner seam (descendants cannot be tracked there).
  assert.match(r.err, BELOW ? REFUSED_BELOW : WIN ? WINDOWS_REFUSAL : /Playwright is not installed in this project/);
  assert.equal(store(h.home).runs[0].state, "asked");
  assert.equal(store(h.home).runs[0].pid, undefined);
});

test("a declined run cannot be started later", gate, () => {
  const h = home();
  const id = ask(h);
  assert.equal(cli(h.home, ["crowd", "answer", id, "--decline"]).status, 0);
  assert.equal(store(h.home).runs[0].state, "declined");
  const r = cli(h.home, ["crowd", "answer", id, "--start", "--from-window"]);
  assert.equal(r.status, 1);
  assert.match(r.err, BELOW ? REFUSED_BELOW : /declined/);
});

test("crowd off refuses asks and starts; crowd on needs a terminal or the window", gate, () => {
  const h = home();
  const id = ask(h);
  assert.equal(cli(h.home, ["crowd", "off"]).status, 0);
  const a = cli(h.home, ["crowd", "ask", "--url", "http://127.0.0.1/", "--visitors", "1", "--seconds", "1", "--visit", "visits/shop.spec.ts", "--project", h.project], h.project);
  assert.equal(a.status, 1);
  assert.match(a.err, /crowd off/);
  const s = cli(h.home, ["crowd", "answer", id, "--start", "--from-window"]);
  assert.equal(s.status, 1);
  assert.match(s.err, BELOW ? REFUSED_BELOW : /crowd off/);
  const on = cli(h.home, ["crowd", "on"]);
  assert.equal(on.status, 1);
  assert.match(on.err, /terminal|window/);
  const fromWindow = cli(h.home, ["crowd", "on", "--from-window"]);
  assert.equal(fromWindow.status, BELOW ? 1 : 0, fromWindow.err);
  const list = JSON.parse(cli(h.home, ["crowd", "list", "--json"]).out);
  assert.equal(list.off, !!BELOW, "below an agent crowd stays off");
});

test("crowd list --json and show --json carry runs with their cards", gate, () => {
  const h = home();
  const id = ask(h);
  const list = JSON.parse(cli(h.home, ["crowd", "list", "--json"]).out);
  assert.deepEqual(Object.keys(list).sort(), ["cards", "off", "runs"]);
  assert.equal(list.runs[0].id, id);
  assert.equal(list.cards[0].id, id);
  // Windows cannot run a crowd, so its card is never answerable there (crowd-card.ts).
  assert.equal(list.cards[0].canAnswer, process.platform !== "win32");
  assert.equal(list.cards[0].answerableBy, "person");
  const show = JSON.parse(cli(h.home, ["crowd", "show", id, "--json"]).out);
  assert.deepEqual(Object.keys(show).sort(), ["card", "run"]);
  assert.equal(show.card.target, "http://127.0.0.1:4173/shop");
  assert.equal(cli(h.home, ["crowd", "show", "cr-20990101-ffffff"]).status, 1);
});

test("crowd remove takes an ended run off with its evidence; stop on an asked run says so", gate, () => {
  const h = home();
  const id = ask(h);
  const stop = cli(h.home, ["crowd", "stop", id]);
  assert.equal(stop.status, 1);
  assert.match(stop.err, /not running|asked/);
  fs.mkdirSync(path.join(h.home, "crowd-runs", id), { recursive: true });
  assert.equal(cli(h.home, ["crowd", "remove", id]).status, 0);
  assert.equal(fs.existsSync(path.join(h.home, "crowd-runs", id)), false);
  assert.deepEqual(store(h.home).runs, []);
});

test("F1-16: a trailing bare --allow-host is refused, not dropped", gate, () => {
  const h = home();
  for (const tail of [["--allow-host"], ["--allow-host", "--json"]]) {
    const r = cli(h.home, ["crowd", "ask", "--url", "http://127.0.0.1:4173/", "--visitors", "1", "--seconds", "1", "--visit", "visits/shop.spec.ts", "--project", h.project, ...tail], h.project);
    assert.equal(r.status, 1, r.out);
    assert.match(r.err, /--allow-host/);
  }
  assert.equal(fs.existsSync(path.join(h.home, "crowd-runs.json")), false);
});

test("F1-14: ask --json prints the run and card the store kept", gate, () => {
  const h = home();
  const CORPUS = path.resolve(HERE, "../../../../tests/fixtures/secrets");
  const token = /gh[p]_\w+/.exec(fs.readFileSync(path.join(CORPUS, "found", "github-pat.txt"), "utf8").split("{{cut}}").join(""))![0];
  const r = cli(h.home, ["crowd", "ask", "--url", `http://127.0.0.1:4173/shop/${token}`, "--visitors", "1", "--seconds", "1", "--visit", "visits/shop.spec.ts", "--project", h.project, "--json"], h.project);
  assert.equal(r.status, 0, r.err);
  assert.doesNotMatch(r.out, new RegExp(token));
  const out = JSON.parse(r.out);
  assert.deepEqual(out.run, store(h.home).runs[0]);
});

test("F1-5: a run whose visit changed since the ask is not started; it stays asked and says why", gate, () => {
  const h = home();
  const id = ask(h);
  fs.writeFileSync(path.join(h.project, "visits", "shop.spec.ts"), "test('changed', async () => {});\n");
  const r = cli(h.home, ["crowd", "answer", id, "--start", "--from-window"], undefined, windowProof(h.home, id));
  assert.equal(r.status, 1);
  assert.match(r.err, BELOW ? REFUSED_BELOW : WIN ? WINDOWS_REFUSAL : /visit/);
  assert.doesNotMatch(r.err, /Playwright is not installed/);
  assert.equal(store(h.home).runs[0].state, "asked");
});

test("crowd supervise is not in the help; crowd is", gate, () => {
  const help = cli(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-help-")), ["--help"]).out;
  assert.match(help, /agent-nexus crowd /);
  assert.doesNotMatch(help, /supervise/);
});

test("the runner seam refuses a project without Playwright (CQ5 = R1: nothing is bundled or installed)", () => {
  const project = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-nopw-")));
  assert.deepEqual(runnerFor({ project, visit: { file: "v.spec.ts", sha: "" }, hosts: ["127.0.0.1:4173"], origin: "http://127.0.0.1:4173", load: { planned: { visitors: 1, model: "closed", seconds: 1, estimatedRequests: 1, writes: false } } } as any, { proxyPort: 1, evidence: project }), {
    refused: "Playwright is not installed in this project",
  });
});

// ---- abuse case 3: no door but the person's ------------------------------------

test("no MCP tool and no remote rpc method reaches crowd", () => {
  assert.equal(Object.keys(RPC_METHODS).some((m) => /crowd/i.test(m)), false);
  for (const [name, verb] of ACT_VERBS) {
    assert.doesNotMatch(name, /crowd/i);
    assert.notEqual(verb.argv("x")[0], "crowd", name);
  }
  // The door's source names no crowd tool or command anywhere.
  const src = path.resolve(HERE, "../../src");
  for (const f of [...fs.readdirSync(path.join(src, "link")).map((x) => path.join("link", x)), "remote.ts", path.join("commands", "remote.ts")]) {
    if (!f.endsWith(".ts")) continue;
    assert.doesNotMatch(fs.readFileSync(path.join(src, f), "utf8"), /crowd/i, f);
  }
});

test("F2: crowd ask refuses a visit the visit check refuses, and records nothing", gate, () => {
  const h = home();
  fs.writeFileSync(path.join(h.project, "visits", "bad.spec.ts"), "test.use({ launchOptions: {} });\ntest('x', async () => {});\n");
  const r = cli(h.home, ["crowd", "ask", "--url", "http://127.0.0.1:4173/", "--visitors", "1", "--seconds", "1", "--visit", "visits/bad.spec.ts", "--project", h.project], h.project);
  assert.equal(r.status, 1, r.out);
  assert.match(r.err, /visit/);
  assert.equal(fs.existsSync(path.join(h.home, "crowd-runs.json")), false);
});

test("capacity 1.2: crowd settings shows, sets and resets heldTimings (default off)", gate, () => {
  const h = home();
  const file = path.join(h.home, "crowd-settings.json");
  const show = cli(h.home, ["crowd", "settings", "--json"]);
  assert.equal(show.status, 0, show.err);
  assert.deepEqual(JSON.parse(show.out), { settings: { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] }, defaults: { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] } });
  assert.match(cli(h.home, ["crowd", "settings"]).out, /heldTimings\s+off \(default\)/);
  assert.match(cli(h.home, ["crowd", "settings"]).out, /rampSteps\s+1,5,10,15,20 \(default\)/);
  const on = cli(h.home, ["crowd", "settings", "set", "heldTimings", "on"]);
  assert.equal(on.status, 0, on.err);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).heldTimings, true);
  assert.deepEqual(JSON.parse(cli(h.home, ["crowd", "settings", "--json"]).out).settings, { heldTimings: true, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  assert.match(cli(h.home, ["crowd", "settings"]).out, /heldTimings\s+on/);
  assert.equal(cli(h.home, ["crowd", "settings", "set", "heldTimings", "maybe"]).status, 1);
  assert.equal(cli(h.home, ["crowd", "settings", "set", "nope", "on"]).status, 1);
  const reset = cli(h.home, ["crowd", "settings", "reset"]);
  assert.equal(reset.status, 0, reset.err);
  assert.equal(fs.existsSync(file), false, "reset with nothing else in it leaves no file");
  assert.deepEqual(JSON.parse(cli(h.home, ["crowd", "settings", "--json"]).out).settings, { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
});

test("capacity 1.1-1.3 (review): list/show --json carry the generator; heldTimings off keeps a held run's numbers out of the JSON too", gate, () => {
  const h = home();
  const sample = (verdict: string, at: number) => ({ sampledAt: at, verdict, reason: verdict === "hold" ? "memory-low" : "ok", source: "live", cpu: "known" });
  const run = {
    id: "cr-20261212-0a0b0c",
    host: "127.0.0.1:4173",
    origin: "http://127.0.0.1:4173",
    path: "/shop",
    targetClass: "local",
    shares: [],
    hosts: ["127.0.0.1:4173"],
    visit: { file: "visits/shop.spec.ts", sha: "d".repeat(64) },
    project: h.project,
    commit: null,
    runner: { name: "playwright", version: null },
    load: { planned: { visitors: 2, model: "closed", seconds: 5, estimatedRequests: 10, writes: false } },
    state: "ended",
    stopReason: "planned-end",
    verdict: { verdict: "run", reason: "local" },
    askedAt: "2026-12-12T10:00:00.000Z",
    generator: { os: "linux", cores: 4, memoryMiB: 4096, addresses: ["10.0.0.2"], target: ["127.0.0.1"], samples: [sample("go", 1), sample("hold", 2), sample("go", 3)] },
    timings: { visits: 12, p50Ms: 150, p95Ms: 900 },
  };
  fs.writeFileSync(path.join(h.home, "crowd-runs.json"), JSON.stringify({ schema: 1, runs: [run] }));
  const list = JSON.parse(cli(h.home, ["crowd", "list", "--json"]).out);
  assert.deepEqual(list.runs[0].generator, run.generator);
  assert.deepEqual(list.cards[0].generator, { machine: "this", room: "seen", holds: 1, samples: 3 });
  assert.equal(list.runs[0].timings, undefined, "off: the raw numbers are not in the run either");
  assert.deepEqual(list.cards[0].timings, { visits: 12, held: true, shown: false });
  const show = JSON.parse(cli(h.home, ["crowd", "show", run.id, "--json"]).out);
  assert.equal(show.run.timings, undefined);
  assert.doesNotMatch(cli(h.home, ["crowd", "show", run.id]).out, /900 ms/);
  assert.equal(cli(h.home, ["crowd", "settings", "set", "heldTimings", "on"]).status, 0);
  const on = JSON.parse(cli(h.home, ["crowd", "list", "--json"]).out);
  assert.deepEqual(on.runs[0].timings, run.timings);
  assert.equal(on.cards[0].timings.shown, true);
  assert.match(cli(h.home, ["crowd", "show", run.id]).out, /p95 900 ms — measured while the generator was short of room/);
});
