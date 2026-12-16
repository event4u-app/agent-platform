/**
 * `agent-nexus crowd` — replayed visits sent at a site by several visitors at
 * once, asked before they arrive (road-to-a-crowd-that-asks-before-it-arrives,
 * Phase 2).
 *
 *   crowd ask --url U --visitors N --seconds S --visit FILE [--allow-host HOST:PORT]… [--project DIR] [--json]
 *   crowd list [--json]
 *   crowd show <id> [--json]
 *   crowd answer <id> --start|--decline [--from-window]
 *   crowd stop <id>
 *   crowd remove <id>
 *   crowd off
 *   crowd on [--from-window]
 *   crowd settings [--json] | settings set heldTimings|targetRoom on|off | settings set rampSteps 1,5,10 | settings reset
 *   crowd ramp ask --url U --seconds S --visit FILE [--steps 1,5,10] [--allow-host HOST:PORT]… [--project DIR] [--json]
 *   crowd ramp list [--json] | ramp show <id> [--json] | ramp decline <id> [--from-window] | ramp on | ramp off
 *   crowd supervise <id>        (internal: spawned by `answer --start`; not in the help)
 *
 * `ask` records a run as asked with its card and starts nothing. Only
 * `answer --start` starts one, and only for the person: on a terminal (stdin and
 * stdout both TTYs) where the person types the target host back exactly, or
 * from the Agent Nexus window (`--from-window`, an allowlisted GUI call).
 *
 * `--start --from-window` also needs the window's proof (src/crowd-confirm.ts):
 * the app's Rust side shows the run's facts in a native dialog and, on Confirm,
 * writes `crowd-confirm/<id>.json` and passes a one-time token in
 * AGENT_NEXUS_CROWD_CONFIRM. Without a matching, fresh, unused proof the start
 * is refused and the run stays asked. The window's script cannot write one.
 *
 * The terminal path (the host typed back, and `crowd on` from a terminal) is
 * refused when this process runs below an agent or inside the app
 * (src/crowd-answerer.ts): a `claude`, `codex` or `agy` process among its
 * parents, an Agent Nexus pane, an agent's marker or AGENT_SWITCH_ORIGIN=pty in
 * the environment, or a process table that cannot be read. An agent in the app's
 * embedded terminal therefore cannot type the host back itself.
 *
 * The window path is refused below an agent too (windowRefusal), and that check
 * comes before the proof is consumed, so an agent's call cannot burn the
 * person's confirmation. `--decline` stays open on every path.
 *
 * The crowd seam (src/crowd-seam.ts, roadmap 3.5) is a PreToolUse hook in every
 * Claude profile with Agent Nexus's hooks: before an agent's tool call runs it
 * refuses a write into the proof folder or the crowd store, a command naming
 * them or the token, `crowd on` / `answer --start` / `--from-window`, and a load
 * runner aimed past this machine or its local ceiling.
 *
 * Residual, stated rather than hidden: the seam cannot see what a script file
 * does when it runs later, a command whose names are encoded or built so they
 * never appear, a symlink made earlier without naming the crowd files and written
 * through later by a Bash command (symlinks are followed for the write tools
 * only), Codex sessions (no seam installed there, though Codex 0.172's PreToolUse
 * hook could hold the call), agy sessions (no hook there holds a tool call), a Claude
 * profile without Agent Nexus's hooks, or a session whose hook cannot run the
 * seam (not on PATH, an older CLI: the call goes through); and a same-user process that
 * strips its environment and re-parents away from every agent can pass for the
 * person on a terminal and can write a proof file. Closing that needs an OS
 * identity (the signed app's code signature), an owner question. No MCP tool
 * and no `remote rpc` method reaches this command.
 *
 * A crowd ramp (capacity roadmap 3.1, src/crowd-ramp.ts) asks its child runs one at
 * a time through the same gate as `ask`; each is started only by `answer --start`
 * like any run. Ramps are off until the person runs `crowd ramp on` on their own
 * terminal (refused below an agent, by the seam, and from the window). After a run
 * is supervised, answered, stopped or removed, and on every `list` / `show`, the
 * ramp it belongs to is moved on: the next child is asked, or the ramp ends (CA7).
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

import { die } from "../profiles.js";
import { answererFactsHere, terminalRefusal, windowRefusal, type AnswererFacts } from "../crowd-answerer.js";
import { consumeProof, removeProof, takeConfirmToken } from "../crowd-confirm.js";
import { cardOf, cardText, type CrowdCard } from "../crowd-card.js";
import { advanceRampOfRun, advanceRamps, askRamp, declineRamp, endRampsOnCrowdOff, RAMP_ID, RampStoreInvalid, rampRunIndex, readRamps, setRampsOn, type CrowdRamp } from "../crowd-ramp.js";
import { rampCardOf, rampCardText } from "../crowd-ramp-card.js";
import { CROWD_SETTING_KEYS, CROWD_SETTINGS_DEFAULTS, isDefault, readCrowdSettings, resetCrowdSettings, setCrowdSetting, settingText, type CrowdSettings } from "../crowd-settings.js";
import { addRun, claimHost, CROWD_FILE, CrowdEvidenceOutside, CrowdEvidenceUsed, CrowdLockLost, CrowdNotSaved, CrowdStoreInvalid, CrowdStoreUnreadable, findRun, processStart, readCrowd, removeRun, setOff, updateRun, type CrowdRun } from "../crowd-runs.js";
import { findPlaywright, runnerFor } from "../crowd-runner.js";
import { awaitStart, crowdOff, crowdSupported, reapLost, stopRun, superviseRun, visitRefusal } from "../crowd-supervise.js";
import { askDecision, checkStart } from "../crowd-target.js";
import { checkVisit } from "../crowd-visit.js";

const USAGE =
  "usage: agent-nexus crowd ask --url <url> --visitors <n> --seconds <s> --visit <file> [--allow-host <host:port>]... [--project <dir>] [--json] | list [--json] | show <id> [--json] | answer <id> --start|--decline [--from-window] | stop <id> | remove <id> | off | on [--from-window] | settings [--json] | settings set heldTimings|targetRoom on|off | settings set rampSteps <n,n,…> | settings reset | ramp ask --url <url> --seconds <s> --visit <file> [--steps <n,n,…>] [--allow-host <host:port>]... [--project <dir>] [--json] | ramp list [--json] | ramp show <id> [--json] | ramp decline <id> | ramp on | ramp off";

/** Every `--allow-host` value, in order (the flag repeats; the general parser keeps only the last). A flag without a value is refused. */
export function allowHosts(argv: readonly string[]): { hosts: string[] } | { refused: string } {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== "--allow-host") continue;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) return { refused: "--allow-host needs a host:port after it" };
    out.push(v);
    i++;
  }
  return { hosts: out };
}

/** Who is answering: the window flag, a terminal, or nobody the crowd may start for. */
function answerer(flags: Record<string, string | boolean>, facts: () => AnswererFacts): "window" | "terminal" | null {
  if (flags["from-window"] === true) return "window";
  return facts().tty ? "terminal" : null;
}

/** Facts read at most once per command, and only when a decision needs them. */
function once(read: () => AnswererFacts): () => AnswererFacts {
  let f: AnswererFacts | undefined;
  return () => (f ??= read());
}

/** Refuses either path below an agent or inside the app (src/crowd-answerer.ts): the terminal's typed answer, or the window's call made by an agent. */
function refuseBelowAgent(via: "window" | "terminal", what: string, facts: () => AnswererFacts, after = ""): void {
  const why = via === "window" ? windowRefusal(facts()) : terminalRefusal(facts());
  if (why) die(`${what}: ${why}${after}`);
}

async function typedBack(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer: string = await new Promise((resolve) => rl.question(question, resolve));
  rl.close();
  return answer.trim();
}

function guarded<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof RampStoreInvalid || e instanceof CrowdNotSaved || e instanceof CrowdStoreUnreadable || e instanceof CrowdStoreInvalid || e instanceof CrowdEvidenceOutside || e instanceof CrowdEvidenceUsed || e instanceof CrowdLockLost) die(e.message);
    throw e;
  }
}

async function guardedAsync<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    return guarded(() => {
      throw e;
    });
  }
}

function one(id: string | undefined, file: string = CROWD_FILE): CrowdRun {
  if (!id) die(USAGE);
  return findRun(id, file) ?? die(`no crowd run ${id}`);
}

/**
 * What `answerRun` uses beyond the flags. Tests pass a fixture runner and a
 * launch through this parameter only — never an env var, flag or file, which
 * would be a way in for anyone who can set one.
 */
export interface AnswerDeps {
  file?: string;
  /** Why the project cannot run the runner (no Playwright), or null. */
  runnerCheck?: (run: CrowdRun) => string | null;
  launch?: (run: CrowdRun) => void;
  /** How long `--start` waits for the supervisor to accept or refuse. */
  waitMs?: number;
  /** Where the window's proofs are (default `<state root>/crowd-confirm`). */
  confirmDir?: string;
  /** Terminal, environment and process facts (default: this process's). */
  answererFacts?: () => AnswererFacts;
  /** Asks the person to type the host back (default: readline on the terminal). */
  typed?: (question: string) => Promise<string>;
}

const MISSING_RUNNER = "Playwright is not installed in this project";

/** Starts the supervisor for a claimed run, detached, and records its pid and its start time (its identity). */
function startSupervisor(run: CrowdRun, file: string = CROWD_FILE): void {
  const child = spawn(process.execPath, [process.argv[1]!, "crowd", "supervise", run.id], { detached: true, stdio: "ignore", windowsHide: true });
  child.once("error", () => undefined);
  if (child.pid === undefined) {
    guarded(() => updateRun(run.id, (r) => ({ ...r, state: "ended", stopReason: "runner-failed", note: "not started: the supervisor could not be started", endedAt: new Date().toISOString() }), file));
    die(`${run.id}: the supervisor could not be started; the run is ended`);
  }
  child.unref();
  const pid = child.pid;
  const pidStart = processStart(pid) ?? undefined;
  guarded(() => updateRun(run.id, (r) => (r.pid === undefined && r.state === "starting" ? { ...r, pid, ...(pidStart ? { pidStart } : {}) } : r), file));
}

/**
 * `confirmToken` is the window's one-time token (AGENT_NEXUS_CROWD_CONFIRM, read
 * and deleted by cmdCrowd before anything is spawned); it is a parameter, like
 * every other dependency here, never read from the environment in this function.
 */
export async function answerRun(id: string | undefined, flags: Record<string, string | boolean>, deps: AnswerDeps = {}, confirmToken?: string): Promise<void> {
  const file = deps.file ?? CROWD_FILE;
  const run = one(id, file);
  const off = !!readCrowd(file).off;
  const facts = once(deps.answererFacts ?? answererFactsHere);
  if (flags.decline === true) {
    if (run.state !== "asked") die(`${run.id} is ${run.state}; only an asked run can be declined`);
    const via = answerer(flags, facts);
    guarded(() => updateRun(run.id, (r) => (r.state === "asked" ? { ...r, state: "declined", answeredAt: new Date().toISOString(), ...(via ? { answeredVia: via } : {}) } : r), file));
    return void console.log(`${run.id} declined; it cannot be started later (a new ask is a new run).`);
  }
  if (flags.start !== true) die(USAGE);
  const via = answerer(flags, facts);
  if (!via) die("crowd answer --start needs the person: run it on a terminal, or answer from the Agent Nexus window");
  // First, before the proof is consumed: an agent's call must not burn the person's confirmation.
  refuseBelowAgent(via, `${run.id} not started`, facts, "; it stays asked");
  if (off) die("crowd is off (crowd off): starts are refused until `agent-nexus crowd on` from a terminal or the Agent Nexus window");
  if (run.state !== "asked") die(`${run.id} is ${run.state}; only an asked run can be started, and a new ask is a new run`);
  const unsupported = crowdSupported();
  if (unsupported) die(`${run.id} not started: ${unsupported}; it stays asked`);
  if (via === "window") {
    // Before every slower check, so a matching proof is used up even when a later gate refuses: it never lingers to be used again.
    const proof = consumeProof(run, confirmToken, { dir: deps.confirmDir });
    if ("refused" in proof) die(`${run.id} not started: ${proof.refused}; it stays asked`);
  }
  const changed = checkStart(run);
  if (changed) die(`${run.id} not started: ${changed}; it stays asked (ask again for a new card)`);
  const visit = visitRefusal(run);
  if ("refused" in visit) die(`${run.id} not started: ${visit.refused}; it stays asked (ask again for a new card)`);
  const missing = (deps.runnerCheck ?? ((r: CrowdRun) => (findPlaywright(r.project) ? null : MISSING_RUNNER)))(run);
  if (missing) die(`${run.id} not started: ${missing}; it stays asked`);
  if (via === "terminal") {
    for (const line of cardText(cardOf(run, off))) console.log(line);
    const typed = await (deps.typed ?? typedBack)(`Type the target host (${run.host}) to start this crowd, anything else to leave it asked: `);
    if (typed !== run.host) return void console.log(`Not started; ${run.id} stays asked.`);
  }
  // Runs whose supervisor is gone are ended first, and their runner groups verified gone; one that is not keeps its host.
  await guardedAsync(() => reapLost({ file }));
  const claim = guarded(() => claimHost(run.id, { via, file, expect: run }));
  if ("refused" in claim) die(claim.refused);
  (deps.launch ?? ((r: CrowdRun) => startSupervisor(r, file)))(claim.run);
  // Only what the supervisor recorded is said: running, or the reason it did not start.
  const out = await awaitStart(run.id, { file, waitMs: deps.waitMs ?? 15_000 });
  if ("refused" in out) die(`${run.id} not started: ${out.refused}`);
  if ("pending" in out) die(`${run.id} was handed to its supervisor but has not started yet (${out.pending}); stop it with: agent-nexus crowd stop ${run.id}`);
  console.log(`${run.id} started on ${run.host}; stop it with: agent-nexus crowd stop ${run.id}`);
}

/** `crowd on`: from the window, or from a terminal the person types in (neither below an agent). */
export function crowdOn(flags: Record<string, string | boolean>, deps: Pick<AnswerDeps, "file" | "answererFacts"> = {}): void {
  const facts = once(deps.answererFacts ?? answererFactsHere);
  const via = answerer(flags, facts);
  if (!via) die("crowd on needs the person: run it on a terminal, or from the Agent Nexus window");
  refuseBelowAgent(via, "crowd stays off", facts);
  guarded(() => setOff(false, deps.file ?? CROWD_FILE));
  console.log("Crowd is on: runs can be asked again; each still needs your answer to start.");
}

/** The visit check at ask time: the file the ask read, by its own bytes. */
function askVisitRefusal(run: CrowdRun): string | null {
  let source: string;
  try {
    source = fs.readFileSync(path.join(run.project, ...run.visit.file.split("/")), "utf8");
  } catch (e) {
    return `--visit ${run.visit.file} could not be read (${(e as NodeJS.ErrnoException).code ?? String(e)})`;
  }
  const v = checkVisit(source);
  return "refused" in v ? `--visit ${run.visit.file} is refused: ${v.refused}` : null;
}

/** The run as `--json` prints it: a held run's timings stay out while the card does not show them (heldTimings off). */
function runForJson(run: CrowdRun, card: CrowdCard): CrowdRun {
  if (!run.timings || card.timings?.shown !== false) return run;
  const { timings: _hidden, ...rest } = run;
  return rest;
}

/** `crowd settings [--json]`, `crowd settings set <key> on|off`, `crowd settings reset` (capacity roadmap 1.2). */
function crowdSettings(action: string | undefined, argv: readonly string[], flags: Record<string, string | boolean>): void {
  const said = (fn: () => CrowdSettings): CrowdSettings => {
    try {
      return fn();
    } catch (e) {
      return die((e instanceof Error ? e.message : String(e)).replace(/^crowd: /, ""));
    }
  };
  const show = (s: CrowdSettings) => {
    if (flags.json) return void console.log(JSON.stringify({ settings: s, defaults: CROWD_SETTINGS_DEFAULTS }));
    for (const k of CROWD_SETTING_KEYS) console.log(`${k.padEnd(12)}  ${settingText(k, s)}${isDefault(k, s) ? " (default)" : ""}`);
  };
  if (action === undefined) return show(readCrowdSettings());
  if (action === "reset") return show(said(() => resetCrowdSettings()));
  if (action === "set") {
    const words = argv.filter((a) => !a.startsWith("--"));
    const at = words.indexOf("set");
    const key = words[at + 1];
    const value = words[at + 2];
    if (!key || value === undefined) die("usage: agent-nexus crowd settings set heldTimings|targetRoom on|off | settings set rampSteps <n,n,…>");
    return show(said(() => setCrowdSetting(key!, value!)));
  }
  die("usage: agent-nexus crowd settings [--json] | settings set heldTimings|targetRoom on|off | settings set rampSteps <n,n,…> | settings reset");
}

// ---- ramps (capacity roadmap 3.1) ------------------------------------------------------------

/** Flags of `crowd ramp …` that take a value: their value is not a positional word. */
const VALUE_FLAGS = new Set(["--url", "--seconds", "--visit", "--steps", "--project", "--allow-host"]);

/** The positional words after `ramp` (its action first). */
function rampWords(argv: readonly string[]): string[] {
  const at = argv.indexOf("ramp");
  const out: string[] = [];
  for (let i = at + 1; at >= 0 && i < argv.length; i++) {
    const w = argv[i]!;
    if (VALUE_FLAGS.has(w)) i++;
    else if (!w.startsWith("--")) out.push(w);
  }
  return out;
}

/** Every open ramp moved on by what its runs' records say now; a failure is said, never fatal for a read. */
function movedOn(): CrowdRamp[] {
  try {
    return advanceRamps();
  } catch (e) {
    console.error(`crowd: ramps were not moved on (${e instanceof Error ? e.message : String(e)})`);
    return readRamps().ramps;
  }
}

/** Cards with the ramp each run is a step of. */
function withRamps(cards: CrowdCard[], ramps: readonly CrowdRamp[]): CrowdCard[] {
  const idx = rampRunIndex(ramps);
  return cards.map((c) => {
    const r = idx.get(c.id);
    return r ? { ...c, ramp: { id: r.ramp, step: r.step, rep: r.rep, steps: r.steps } } : c;
  });
}

/** `crowd ramp on`: the person, on their own terminal; never from the window and never below an agent. */
export function rampOn(flags: Record<string, string | boolean>, deps: Pick<AnswerDeps, "answererFacts"> & { rampFile?: string } = {}): void {
  if (flags["from-window"] === true) die("ramps are turned on from your own terminal (agent-nexus crowd ramp on); the window can turn them off");
  const facts = once(deps.answererFacts ?? answererFactsHere);
  if (!facts().tty) die("crowd ramp on needs the person: run it on your own terminal");
  refuseBelowAgent("terminal", "ramps stay off", facts);
  guarded(() => setRampsOn(true, deps.rampFile ? { rampFile: deps.rampFile } : {}));
  console.log("Ramps are on: a ramp can be asked; each of its runs still needs your answer to start (crowd ramp off turns them off).");
}

async function crowdRamp(argv: readonly string[], flags: Record<string, string | boolean>): Promise<void> {
  const [action, id] = rampWords(argv);
  const byId = () => {
    if (!id || !RAMP_ID.test(id)) die(USAGE);
    return id!;
  };
  const runsById = () => new Map(readCrowd().runs.map((r) => [r.id, r]));
  switch (action) {
    case "ask": {
      const hosts = allowHosts(argv);
      if ("refused" in hosts) die(hosts.refused);
      const out = guarded(() =>
        askRamp(
          {
            url: flags.url,
            seconds: flags.seconds,
            visit: flags.visit,
            steps: typeof flags.steps === "string" ? flags.steps : flags.steps === true ? "" : undefined,
            allowHosts: hosts.hosts,
            project: path.resolve(typeof flags.project === "string" ? flags.project : process.cwd()),
            cwd: process.cwd(),
          },
          readCrowdSettings().rampSteps,
        ),
      );
      if ("refused" in out) die(out.refused);
      const card = rampCardOf(out.ramp, runsById(), !!readRamps().on);
      if (flags.json) return void console.log(JSON.stringify({ ramp: out.ramp, card }));
      for (const line of rampCardText(card)) console.log(line);
      const first = out.ramp.children[0]!.run;
      console.log(card.answerBlocked ? `\nRecorded; nothing has started. Its first run ${first} cannot start here: ${card.answerBlocked}.` : `\nRecorded; nothing has started. Its first run ${first} waits for your answer: agent-nexus crowd answer ${first} --start (on a terminal) or the Agent Nexus window.`);
      return;
    }
    case "list": {
      await guardedAsync(() => reapLost());
      const ramps = movedOn();
      const on = !!readRamps().on;
      const runs = runsById();
      const cards = ramps.map((r) => rampCardOf(r, runs, on));
      if (flags.json) return void console.log(JSON.stringify({ on, ramps, cards }));
      console.log(on ? "Ramps are on." : "Ramps are off (the default; crowd ramp on, from your own terminal).");
      if (!ramps.length) return void console.log("No crowd ramps yet.");
      for (const c of cards) console.log(`${c.id}  ${c.state}${c.result ? ` (${c.result.kind} at ${c.result.step})` : c.current ? ` (step ${c.current.step}, run ${c.current.rep}: ${c.current.state})` : ""}  ${c.target}  steps ${c.steps.join(",")}  ${c.targetClass}`);
      return;
    }
    case "show": {
      const rid = byId();
      await guardedAsync(() => reapLost());
      const ramp = movedOn().find((r) => r.id === rid) ?? die(`no crowd ramp ${rid}`);
      const card = rampCardOf(ramp, runsById(), !!readRamps().on);
      if (flags.json) return void console.log(JSON.stringify({ ramp, card }));
      for (const line of rampCardText(card)) console.log(line);
      return;
    }
    case "decline": {
      const out = guarded(() => declineRamp(byId()));
      if ("refused" in out) die(out.refused);
      return void console.log(`${out.ramp.id} declined: it asks no more runs${out.ramp.children.some((c) => c.reason === "ramp-declined") ? `, and its waiting run ${out.ramp.children[out.ramp.children.length - 1]!.run} was declined` : ""}.`);
    }
    case "on":
      return rampOn(flags);
    case "off": {
      const ramps = guarded(() => setRampsOn(false));
      const ended = ramps.filter((r) => r.result?.reason === "ramps-off");
      console.log(`Ramps are off: new ramps are refused${ended.length ? `; ended ${ended.map((r) => r.id).join(", ")}` : ""}.`);
      const runs = runsById();
      for (const r of ended) {
        const c = r.children[r.children.length - 1];
        const run = c ? runs.get(c.run) : undefined;
        if (run && ["starting", "running", "stopping"].includes(run.state)) console.log(`  ${r.id} asks nothing more; its run ${run.id} is still going (stop it now with: agent-nexus crowd stop ${run.id}).`);
      }
      return;
    }
    default:
      die(USAGE);
  }
}

export async function cmdCrowd(sub: string | undefined, arg: string | undefined, flags: Record<string, string | boolean>, argv: readonly string[] = []): Promise<void> {
  // First, for every subcommand: the token never reaches a process this one starts (the supervisor above all).
  const confirmToken = takeConfirmToken();
  switch (sub) {
    case "ask": {
      const hosts = allowHosts(argv);
      if ("refused" in hosts) die(hosts.refused);
      const decision = askDecision(
        {
          url: flags.url,
          visitors: flags.visitors,
          seconds: flags.seconds,
          visit: flags.visit,
          allowHosts: hosts.hosts,
          project: path.resolve(typeof flags.project === "string" ? flags.project : process.cwd()),
          cwd: process.cwd(),
        },
        { now: new Date() },
      );
      if ("refused" in decision) die(decision.refused);
      const visitWhy = askVisitRefusal(decision.run);
      if (visitWhy) die(visitWhy);
      const added = guarded(() => addRun(decision.run));
      if ("refused" in added) die(added.refused);
      // What the store kept (cleaned), not what was handed to it.
      const card = cardOf(added.run, false);
      if (flags.json) return void console.log(JSON.stringify({ run: added.run, card }));
      for (const line of cardText(card)) console.log(line);
      console.log(card.answerBlocked ? `\nRecorded as asked; nothing has started. It cannot start here: ${card.answerBlocked}.` : `\nRecorded as asked; nothing has started. The person starts it with: agent-nexus crowd answer ${added.run.id} --start (on a terminal) or from the Agent Nexus window.`);
      return;
    }
    case "list": {
      await guardedAsync(() => reapLost());
      const ramps = movedOn();
      const doc = readCrowd();
      const off = !!doc.off;
      const settings = readCrowdSettings();
      if (flags.json) {
        const cards = withRamps(doc.runs.map((r) => cardOf(r, off, undefined, settings)), ramps);
        return void console.log(JSON.stringify({ off, runs: doc.runs.map((r, i) => runForJson(r, cards[i]!)), cards }));
      }
      if (off) console.log("Crowd is off (crowd off).");
      if (!doc.runs.length) return void console.log("No crowd runs yet.");
      for (const r of doc.runs) console.log(`${r.id}  ${r.state}${r.stopReason ? ` (${r.stopReason})` : ""}  ${r.origin}${r.path}  ${r.load.planned.visitors} visitors × ${r.load.planned.seconds} s  ${r.targetClass}`);
      return;
    }
    case "show": {
      await guardedAsync(() => reapLost());
      const ramps = movedOn();
      const run = one(arg);
      const card = withRamps([cardOf(run, !!readCrowd().off, undefined, readCrowdSettings())], ramps)[0]!;
      if (flags.json) return void console.log(JSON.stringify({ run: runForJson(run, card), card }));
      for (const line of cardText(card)) console.log(line);
      console.log(`  State:     ${run.state}${run.stopReason ? ` (${run.stopReason})` : ""}`);
      return;
    }
    case "answer":
      try {
        return await answerRun(arg, flags, {}, confirmToken);
      } finally {
        // A declined child ends its ramp at once; a started one moves it on when it ends.
        if (arg && flags.decline === true) advanceRampOfRun(arg);
      }
    case "stop": {
      one(arg);
      const r = await stopRun(arg!);
      advanceRampOfRun(arg!);
      if (!r.stopped) die(r.message);
      return void console.log(r.message);
    }
    case "remove": {
      const out = guarded(() => removeRun(one(arg).id));
      if (out === "active") die(`${arg} is still running; stop it first (crowd stop ${arg})`);
      advanceRampOfRun(arg!);
      removeProof(arg!);
      return void console.log(`${arg} removed, with its evidence.`);
    }
    case "off": {
      const off = await crowdOff();
      // The kill switch ends every ramp: a child waiting for an answer is declined, nothing more is asked.
      try {
        endRampsOnCrowdOff();
      } catch (e) {
        off.failed.push(`ramps were not ended: ${e instanceof Error ? e.message : String(e)}`);
      }
      const stopped = off.stopped.length ? `; stopped ${off.stopped.join(", ")}` : "";
      if (off.error || off.failed.length)
        die([`crowd off did not finish${stopped}:`, ...(off.error ? [`  the off flag was not saved: ${off.error}`] : []), ...off.failed.map((m) => `  ${m}`)].join("\n"));
      return void console.log(`Crowd is off: asks and starts are refused${stopped}.`);
    }
    case "on":
      return crowdOn(flags);
    case "settings":
      return crowdSettings(arg, argv, flags);
    case "ramp":
      return crowdRamp(argv, flags);
    case "supervise": {
      const run = one(arg);
      // The runner is built once the gate proxy's port and the evidence folder are known.
      try {
        await superviseRun(run.id, runnerFor);
      } finally {
        // The run ended (or never started): the ramp it is a step of decides the step and asks the next run.
        advanceRampOfRun(run.id);
      }
      return;
    }
    default:
      die(USAGE);
  }
}
