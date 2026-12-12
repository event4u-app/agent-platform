/**
 * The card of a crowd ramp (road-to-a-capacity-measured-from-another-machine 3.1): every
 * step, the repetitions, the total time of traffic, the crowd ceiling, the ramp hash
 * (CA1), what each decided step came to (CA7) and whether the records show the
 * generator and the target apart (CA8). The card starts nothing and confirms nothing:
 * each child run has its own card and is confirmed by the person like any crowd run.
 * Pure.
 */

import { RAMP_REPETITIONS, stepResult, type CrowdRamp, type RampReason, type RampResult } from "./crowd-ramp.js";
import type { CrowdRun, RunState } from "./crowd-runs.js";
import { crowdSupported } from "./crowd-supervise.js";
import { isLoopback } from "./crowd-target.js";

/** What a step of the ramp shows: decided (CA7), or where it is. */
export type StepShown = "held" | "failed" | "unsettled" | "void" | "waiting" | "running" | "not-run";

/** CA8: `apart` only when every child's record shows the target's addresses and none of them is the generator's or loopback. */
export type Separation = "same-machine" | "not-proven" | "apart";

export interface RampCardStep {
  step: number;
  result: StepShown;
  /** The step's children in order, each with what it counted for once decided. */
  runs: { run: string; rep: number; hash: string; outcome?: "held" | "failed" | "void"; reason?: RampReason }[];
  reason?: RampReason;
}

export interface RampCard {
  id: string;
  /** origin + path. */
  target: string;
  host: string;
  targetClass: CrowdRamp["targetClass"];
  entry?: string;
  visit: { file: string; sha: string };
  seconds: number;
  steps: number[];
  repetitions: number;
  /** Every child run of the ramp, if no step ends it early. */
  runs: number;
  /** Seconds of traffic over every child run (waiting for answers not counted). */
  totalSeconds: number;
  ceiling: { maxVisitors: number; maxSeconds: number };
  hash: string;
  state: "open" | "ended";
  /** Ramps switch on: new ramps can be asked. */
  on: boolean;
  /** Each child run is confirmed by the person on its own card; never the ramp. */
  confirmedBy: "each-run";
  /** The child waiting for an answer or running now. */
  current?: { run: string; step: number; rep: number; state: RunState };
  /** Why the waiting child cannot be started on this machine (as its own crowd card says). */
  answerBlocked?: string;
  stepResults: RampCardStep[];
  result?: RampResult;
  separation: Separation;
  /** An open ramp whose child is not starting or running can be ended here. */
  canDecline: boolean;
  honesty: string;
}

export const RAMP_HONESTY =
  "Each step is its own crowd run, run twice: you confirm every one on its own card (the host typed back, or the window's own confirmation). This card starts nothing.";

/** An address in one spelling: a v4-mapped v6 (`::ffff:10.0.0.1`) as its v4, lower case. */
const plain = (a: string): string => a.toLowerCase().replace(/^::ffff:(\d{1,3}(\.\d{1,3}){3})$/, "$1");

/** Whether an address is this machine: loopback, or the unspecified address (which reaches this machine). */
const here = (a: string): boolean => a === "0.0.0.0" || a === "::" || isLoopback(a.includes(":") ? `[${a}]` : a);

/** CA8 over the children's records. Pure. */
export function separationOf(runs: readonly Pick<CrowdRun, "generator">[]): Separation {
  const gens = runs.map((r) => r.generator).filter((g) => g !== undefined);
  if (!gens.length) return "not-proven";
  let proven = true;
  for (const g of gens) {
    const own = new Set(g.addresses.map(plain));
    if (g.target.map(plain).some((a) => here(a) || own.has(a))) return "same-machine";
    if (!g.target.length || g.addressesCut || !g.addresses.length) proven = false;
  }
  return proven && gens.length === runs.length ? "apart" : "not-proven";
}

const ACTIVE: readonly RunState[] = ["starting", "running", "stopping"];

/** The card of `ramp`, reading its children from `runs` (id → record); `platform` as in `cardOf`. Pure apart from the default platform. */
export function rampCardOf(ramp: CrowdRamp, runs: ReadonlyMap<string, CrowdRun>, on: boolean, platform: string = process.platform): RampCard {
  const last = ramp.children[ramp.children.length - 1];
  const lastRun = last && !last.outcome ? runs.get(last.run) : undefined;
  const current = last && !last.outcome && lastRun && (lastRun.state === "asked" || ACTIVE.includes(lastRun.state)) ? { run: last.run, step: last.step, rep: last.rep, state: lastRun.state } : undefined;
  const blocked = current?.state === "asked" ? crowdSupported(platform) : null;
  const stepResults: RampCardStep[] = ramp.steps.map((step) => {
    const mine = ramp.children.filter((c) => c.step === step);
    const list = mine.map((c) => ({ run: c.run, rep: c.rep, hash: c.hash, ...(c.outcome ? { outcome: c.outcome, ...(c.reason ? { reason: c.reason } : {}) } : {}) }));
    const decided = stepResult(mine);
    if (decided) return { step, result: decided.kind, runs: list, ...(decided.reason ? { reason: decided.reason } : {}) };
    if (current && current.step === step) return { step, result: current.state === "asked" ? "waiting" : "running", runs: list };
    // A step the ramp ended at before it was decided (the ramps switch, a refused ask) is said by the ramp's result.
    if (ramp.result && ramp.result.step === step && ramp.result.kind === "void") return { step, result: "void", runs: list, ...(ramp.result.reason ? { reason: ramp.result.reason } : {}) };
    return { step, result: "not-run", runs: list };
  });
  // Review 6: a child that never ran (declined) says nothing; one that may have run but whose record is gone, or
  // that ran without a generator record, leaves separation unproven — evidence that disappeared never proves "apart".
  const NEVER_RAN = new Set(["declined", "ramp-declined", "ramps-off", "crowd-off", "ask-refused"]);
  let gap = false;
  const childRuns: CrowdRun[] = [];
  for (const c of ramp.children) {
    const r = runs.get(c.run);
    if (r?.state === "asked" || r?.state === "declined") continue;
    if (!r) {
      if (!(c.outcome === "void" && c.reason && NEVER_RAN.has(c.reason))) gap = true;
      continue;
    }
    if (r.generator) childRuns.push(r);
    else if (r.state === "ended") gap = true;
  }
  return {
    id: ramp.id,
    target: `${ramp.origin}${ramp.path}`,
    host: ramp.host,
    targetClass: ramp.targetClass,
    ...(ramp.entry !== undefined ? { entry: ramp.entry } : {}),
    visit: { ...ramp.visit },
    seconds: ramp.seconds,
    steps: [...ramp.steps],
    repetitions: RAMP_REPETITIONS,
    runs: ramp.steps.length * RAMP_REPETITIONS,
    totalSeconds: ramp.steps.length * RAMP_REPETITIONS * ramp.seconds,
    ceiling: { ...ramp.ceiling },
    hash: ramp.hash,
    state: ramp.state,
    on,
    confirmedBy: "each-run",
    ...(current ? { current } : {}),
    ...(blocked ? { answerBlocked: blocked } : {}),
    stepResults,
    ...(ramp.result ? { result: { ...ramp.result } } : {}),
    separation: ((sep) => (gap && sep === "apart" ? "not-proven" : sep))(separationOf(childRuns)),
    canDecline: ramp.state === "open" && !(current && current.state !== "asked"),
    honesty: RAMP_HONESTY,
  };
}

const REASON_WORDS: Record<RampReason, string> = {
  "error-share": "too many failed requests",
  slow: "the site got slow",
  "too-many": "the site answered 429 or 503",
  stopped: "stopped by you",
  "crowd-off": "crowd off",
  "supervisor-lost": "the run was lost",
  "runner-failed": "the runner failed",
  ceiling: "the runner outlived its time",
  "generator-hold": "this machine was short of room (hold)",
  declined: "its run was declined",
  missing: "its run was removed",
  "ramps-off": "ramps turned off",
  "ramp-declined": "the ramp was declined",
  "ask-refused": "the next run could not be asked",
  unknown: "unknown",
};

export const rampReasonText = (r: RampReason): string => REASON_WORDS[r];

const SEPARATION_WORDS: Record<Separation, string> = {
  "same-machine": "same machine: the generator and the target are one machine, so no capacity statement comes from this ramp",
  "not-proven": "not proven: the records do not show the generator and the target apart, so no capacity statement comes from this ramp",
  apart: "the records show the generator and the target on different machines",
};

function stepLine(s: RampCardStep): string {
  const runs = s.runs.map((r) => (r.outcome ? `${r.outcome}${r.reason ? ` (${REASON_WORDS[r.reason]})` : ""}` : r.run)).join(", ");
  const why = s.reason && (s.result === "void" || s.result === "failed" || s.result === "unsettled") ? ` — ${REASON_WORDS[s.reason]}` : "";
  const label = s.result === "not-run" ? "not run" : s.result;
  return `  Step ${s.step}:${" ".repeat(Math.max(1, 5 - String(s.step).length))}${label}${why}${runs ? ` [${runs}]` : ""}`;
}

/** The ramp card in words, for a terminal (CLI text stays English). */
export function rampCardText(c: RampCard): string[] {
  const minutes = c.totalSeconds % 60 === 0 ? `${c.totalSeconds / 60} min` : `${c.totalSeconds} s`;
  const end = c.result
    ? c.result.kind === "held"
      ? `every step held, the largest ${c.result.step} visitors`
      : `${c.result.kind} at ${c.result.step} visitors${c.result.reason ? ` (${REASON_WORDS[c.result.reason]})` : ""}${c.result.note ? `: ${c.result.note}` : ""}`
    : null;
  return [
    `Crowd ramp ${c.id}`,
    `  Target:     ${c.target} (${c.targetClass}${c.entry ? `, entry ${c.entry}` : ""})`,
    `  Steps:      ${c.steps.join(", ")} visitors, each run ${c.repetitions} times, ${c.seconds} s per run`,
    `  Total:      ${c.runs} runs, ${minutes} of traffic if no step ends the ramp early`,
    `  Ceiling:    ${c.ceiling.maxVisitors} visitors, ${c.ceiling.maxSeconds} s per run; no step goes above it`,
    `  Visit:      ${c.visit.file} (sha-256 ${c.visit.sha.slice(0, 12)}…)`,
    `  Ramp hash:  ${c.hash.slice(0, 16)}… (steps compare only within one ramp hash)`,
    `  Separation: ${SEPARATION_WORDS[c.separation]}`,
    `  Note:       ${c.honesty}`,
    ...c.stepResults.map(stepLine),
    ...(c.current
      ? [
          c.current.state === "asked" && c.answerBlocked
            ? `  Now:        step ${c.current.step}, run ${c.current.rep} of ${c.repetitions}: ${c.current.run} is asked. Cannot start here: ${c.answerBlocked}`
            : c.current.state === "asked"
            ? `  Now:        step ${c.current.step}, run ${c.current.rep} of ${c.repetitions}: ${c.current.run} waits for your answer (agent-nexus crowd answer ${c.current.run} --start, or the Agent Nexus window)`
            : `  Now:        step ${c.current.step}, run ${c.current.rep} of ${c.repetitions}: ${c.current.run} is ${c.current.state} (stop it with: agent-nexus crowd stop ${c.current.run})`,
        ]
      : []),
    `  State:      ${c.state}${end ? ` — ${end}` : ""}`,
  ];
}
