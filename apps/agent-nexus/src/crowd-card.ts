/**
 * The question card of a crowd run (road-to-a-crowd-that-asks-before-it-arrives
 * 2.3): what the person answers before anything arrives at a site. Answered by
 * the person only — never by a seat — and only while the run is asked and the
 * crowd is on. Pure.
 */

import { CROWD_HTTPS_WRITES_NOTE, writesCheckedFor } from "./crowd-proxy.js";
import type { CrowdRun } from "./crowd-runs.js";
import type { TargetNotSeen } from "./crowd-target-machine-record.js";
import { CROWD_SETTINGS_DEFAULTS, type CrowdSettings } from "./crowd-settings.js";
import { crowdSupported } from "./crowd-supervise.js";

export type CardStop = "error-share" | "slow" | "too-many" | "planned-end" | "stop-button" | "crowd-off";

export interface CrowdCard {
  id: string;
  /** origin + path. */
  target: string;
  host: string;
  targetClass: CrowdRun["targetClass"];
  entry?: string;
  /** The environment file that declared the host and when it was confirmed: what vouches for "staging" or "development". */
  environment?: { file: string; confirmedAt: string | null };
  shares: string[] | null;
  visitors: number;
  seconds: number;
  estimatedRequests: number;
  writes: false;
  stops: CardStop[];
  visit: { file: string; sha: string };
  hosts: string[];
  answerableBy: "person";
  canAnswer: boolean;
  /** Why the card cannot be answered here even though it is asked (Windows: no crowd runs), absent otherwise. */
  answerBlocked?: string;
  verdict: CrowdRun["verdict"];
  /** What the host blocking does not cover (threat model 7): the visit is code. */
  honesty: string;
  /** Whether the gate proxy sees every request's method and rate: false for an https target (it sees tunnels only). */
  writesChecked: boolean;
  /** For an https target: what cannot be checked inside https. Absent for plain http. */
  httpsHonesty?: string;
  /** When the run has extra hosts (--allow-host): they are reached over plain http only. Absent otherwise. */
  extraHostsHonesty?: string;
  /** The machine the crowd is sent from, and whether its room was seen (capacity roadmap 1.1, 1.3). */
  generator: CardGenerator;
  /** The target machine's room over the owner's SSH login (capacity 2.1); absent when the run did not read it (crowd setting `targetRoom` off). */
  targetMachine?: CardTargetMachine;
  /**
   * The run's visit timings, absent when it recorded none. `held`: the generator was short
   * of room (a `hold` sample) during the run; then the numbers are shown only with the
   * `heldTimings` setting on (`shown`), marked. Such a run never counts as a capacity.
   */
  timings?: CardTimings;
  /** The crowd ramp this run is a step of (capacity roadmap 3.1); absent for a run asked on its own. */
  ramp?: CardRamp;
}

/** A ramp child's place: the ramp, its step (visitors), which of the two repetitions, and every step of the ramp. */
export interface CardRamp {
  id: string;
  step: number;
  rep: number;
  steps: number[];
}

export type CardTimings = { visits: number; held: boolean } & ({ shown: true; p50Ms: number; p95Ms: number } | { shown: false });

/** The card's timings under `settings`. Pure. */
export function timingsOfCard(run: Pick<CrowdRun, "timings" | "generator">, settings: Pick<CrowdSettings, "heldTimings">): CardTimings | undefined {
  const t = run.timings;
  if (!t) return undefined;
  const held = !!run.generator?.samples.some((s) => s.verdict === "hold");
  return held && !settings.heldTimings ? { visits: t.visits, held, shown: false } : { visits: t.visits, p50Ms: t.p50Ms, p95Ms: t.p95Ms, held, shown: true };
}

/**
 * `pending`: the run has not ended, its room is read while it goes; `seen`: at least two
 * readings, each with a verdict and the CPU known; `not-fully-seen`: fewer, or one whose
 * verdict or CPU is unknown (Windows reads memory only); `not-recorded`: a run that ended
 * without one (written before the field existed, or never started).
 */
export type GeneratorRoom = "pending" | "seen" | "not-fully-seen" | "not-recorded";

export interface CardGenerator {
  /** Version 1 sends every crowd from this machine (CA2). */
  machine: "this";
  room: GeneratorRoom;
  /** Readings where the machine was short of room (`hold`). */
  holds: number;
  samples: number;
  /** Readings missed during the run (absent when none): the room was not fully seen. */
  missed?: number;
}

/** The card's generator line from the record. Pure. */
export function generatorOfCard(run: Pick<CrowdRun, "state" | "generator">): CardGenerator {
  const g = run.generator;
  if (!g) return { machine: "this", room: run.state === "ended" || run.state === "declined" ? "not-recorded" : "pending", holds: 0, samples: 0 };
  const full = g.samples.length >= 2 && !g.missed && g.samples.every((s) => s.verdict !== "unknown" && s.cpu === "known");
  return { machine: "this", room: full ? "seen" : "not-fully-seen", holds: g.samples.filter((s) => s.verdict === "hold").length, samples: g.samples.length, ...(g.missed ? { missed: g.missed } : {}) };
}

/**
 * `local`: the target is this machine, nothing is dialled; `not-seen`: no reading answered;
 * `seen`: at least two readings, one of them while the run went, none missed, each with a verdict and the CPU known;
 * `not-fully-seen`: otherwise.
 */
export type TargetRoom = "local" | "not-seen" | "seen" | "not-fully-seen";

export interface CardTargetMachine {
  room: TargetRoom;
  holds: number;
  samples: number;
  missed?: number;
  /** The last reason a reading saw nothing. */
  notSeen?: TargetNotSeen;
}

/** The card's target-machine line from the record; undefined when the run did not read it. Pure. */
export function targetMachineOfCard(run: Pick<CrowdRun, "targetMachine" | "startedAt" | "endedAt">): CardTargetMachine | undefined {
  const t = run.targetMachine;
  if (!t) return undefined;
  const n = t.samples.length;
  // A reading taken while the run went (by this machine's clock, like startedAt and endedAt): before and after alone can miss a hold during the load.
  const from = run.startedAt ? Date.parse(run.startedAt) : NaN;
  const to = run.endedAt ? Date.parse(run.endedAt) : NaN;
  const during = t.samples.some((s) => s.readAt >= from && s.readAt <= to);
  const full = n >= 2 && during && !t.missed && t.samples.every((s) => s.verdict !== "unknown" && s.cpu === "known");
  const room: TargetRoom = t.notSeen === "local" && !n ? "local" : !n ? "not-seen" : full ? "seen" : "not-fully-seen";
  return { room, holds: t.samples.filter((s) => s.verdict === "hold").length, samples: n, ...(t.missed ? { missed: t.missed } : {}), ...(t.notSeen ? { notSeen: t.notSeen } : {}) };
}

/** Why a reading of the target machine saw nothing, in words. */
export const NOT_SEEN_WORDS: Record<TargetNotSeen, string> = {
  local: "the target is this machine (loopback)",
  "bad-host": "the target's host name is not one ssh is given",
  "no-ssh": "ssh was not found on PATH",
  "ssh-failed": "the SSH login failed",
  timeout: "the SSH login did not answer in time",
  "too-large": "the answer was larger than this side reads",
  "no-nexus": "agent-nexus is not on that machine's PATH",
  off: "remote rpc is off there (agent-nexus remote ssh on, on that machine)",
  "not-answered": "it did not answer capacity.status",
  "bad-reply": "its answer was not readable",
};

/** The target-machine line in words. */
export function targetMachineText(t: CardTargetMachine): string {
  if (t.room === "local") return "this machine (loopback); nothing is read over SSH";
  if (t.room === "not-seen") return `not seen — ${NOT_SEEN_WORDS[t.notSeen ?? "bad-reply"]}`;
  const missed = t.missed ? `; ${t.missed} reading${t.missed === 1 ? "" : "s"} missed${t.notSeen ? ` (last: ${NOT_SEEN_WORDS[t.notSeen]})` : ""}` : "";
  return `over your SSH login; room ${t.room === "seen" ? "seen" : "not fully seen"} (${t.samples} reading${t.samples === 1 ? "" : "s"})${missed}${t.holds ? `; short of room in ${t.holds} of ${t.samples} (hold)` : ""}`;
}

export const CARD_STOPS: readonly CardStop[] = ["error-share", "slow", "too-many", "planned-end", "stop-button", "crowd-off"];

export const HONESTY =
  "The visit is code: a browser spec runs in Node and could open its own sockets. Keeping the crowd to the hosts listed here covers the browser only.";

/** The card's https line: what the gate proxy cannot see inside a tunnel. */
export const HTTPS_HONESTY = `Writes and per-request rate cannot be checked inside https (${CROWD_HTTPS_WRITES_NOTE}).`;

/** The card's line on extra hosts: the gate proxy lets them through over plain http only. */
export const EXTRA_HOSTS_HONESTY = "Extra hosts (--allow-host) are reached over plain http only; on an https target an extra host on port 443 is blocked.";

/** The card of `run`; `platform` decides whether a start is possible here (tests pass one). Pure apart from the default platform. */
export function cardOf(run: CrowdRun, off: boolean, platform: string = process.platform, settings: Pick<CrowdSettings, "heldTimings"> = CROWD_SETTINGS_DEFAULTS): CrowdCard {
  const blocked = run.state === "asked" ? crowdSupported(platform) : null;
  const answerable = run.state === "asked" && !off && !blocked && run.targetClass !== "production" && run.targetClass !== "unknown";
  const writesChecked = writesCheckedFor(run.origin);
  return {
    id: run.id,
    target: `${run.origin}${run.path}`,
    host: run.host,
    targetClass: run.targetClass,
    ...(run.entry !== undefined ? { entry: run.entry } : {}),
    ...(run.environment ? { environment: { ...run.environment } } : {}),
    shares: run.shares === null ? null : [...run.shares],
    visitors: run.load.planned.visitors,
    seconds: run.load.planned.seconds,
    estimatedRequests: run.load.planned.estimatedRequests,
    writes: false,
    stops: [...CARD_STOPS],
    visit: { ...run.visit },
    hosts: [...run.hosts],
    answerableBy: "person",
    canAnswer: answerable,
    ...(blocked ? { answerBlocked: blocked } : {}),
    verdict: { ...run.verdict },
    honesty: HONESTY,
    writesChecked,
    ...(writesChecked ? {} : { httpsHonesty: HTTPS_HONESTY }),
    ...(run.hosts.length > 1 ? { extraHostsHonesty: EXTRA_HOSTS_HONESTY } : {}),
    generator: generatorOfCard(run),
    ...(run.targetMachine ? { targetMachine: targetMachineOfCard(run)! } : {}),
    ...(run.timings ? { timings: timingsOfCard(run, settings)! } : {}),
  };
}

/** The timings line in words. */
export function timingsText(t: CardTimings): string {
  if (!t.shown) return "not shown: the generator was short of room (hold) during this run (crowd settings set heldTimings on shows them, marked)";
  const line = `${t.visits} visit${t.visits === 1 ? "" : "s"}; p50 ${t.p50Ms} ms, p95 ${t.p95Ms} ms`;
  return t.held ? `${line} — measured while the generator was short of room (hold); not a capacity` : line;
}

/** The generator line in words. */
export function generatorText(g: CardGenerator): string {
  const room =
    g.room === "pending"
      ? "its room is read before, during and after the run"
      : g.room === "not-recorded"
        ? "its room was not recorded"
        : `room ${g.room === "seen" ? "seen" : "not fully seen"} (${g.samples} reading${g.samples === 1 ? "" : "s"})`;
  const missed = g.missed ? `; ${g.missed} reading${g.missed === 1 ? "" : "s"} missed` : "";
  return `this machine; ${room}${missed}${g.holds ? `; short of room in ${g.holds} of ${g.samples} (hold)` : ""}`;
}

const STOP_WORDS: Record<CardStop, string> = {
  "error-share": "too many failed requests",
  slow: "the site gets slow",
  "too-many": "the site answers HTTP 429 or 503 (too many requests)",
  "planned-end": "the planned time is up",
  "stop-button": "you press stop (crowd stop)",
  "crowd-off": "crowd off",
};

/** The card in words, for a terminal (CLI text stays English). */
export function cardText(c: CrowdCard): string[] {
  const shares = c.shares === null ? "not recorded — counts as sharing something with production" : c.shares.length ? c.shares.join(", ") : "shares nothing with production";
  return [
    `Crowd run ${c.id}`,
    `  Target:    ${c.target} (${c.targetClass}${c.entry ? `, entry ${c.entry}` : ""})`,
    ...(c.environment ? [`  Declared:  in ${c.environment.file}, confirmed ${c.environment.confirmedAt ?? "never"}`] : []),
    `  Shares:    ${shares}`,
    `  Size:      ${c.visitors} visitors at once for ${c.seconds} s, about ${c.estimatedRequests} requests (closed crowd)`,
    c.writesChecked ? `  Writes:    none — the visit reads only; the gate proxy refuses any other method` : `  Writes:    none offered — the visit reads only, but on https this is not checked`,
    `  Visit:     ${c.visit.file} (sha-256 ${c.visit.sha.slice(0, 12)}…)`,
    `  Hosts:     ${c.hosts.join(", ")}`,
    ...(c.extraHostsHonesty ? [`  Extra:     ${c.extraHostsHonesty}`] : []),
    `  Stops on:  ${c.stops.map((s) => STOP_WORDS[s]).join("; ")}`,
    `  Verdict:   ${c.verdict.verdict} — ${c.verdict.reason}`,
    `  Note:      ${c.honesty}`,
    ...(c.httpsHonesty ? [`  https:     ${c.httpsHonesty}`] : []),
    `  Generator: ${generatorText(c.generator)}`,
    ...(c.targetMachine ? [`  Target machine: ${targetMachineText(c.targetMachine)}`] : []),
    ...(c.timings ? [`  Timings:   ${timingsText(c.timings)}`] : []),
    ...(c.ramp ? [`  Ramp:      ${c.ramp.id}, step ${c.ramp.step} visitors (of ${c.ramp.steps.join(", ")}), run ${c.ramp.rep} of 2; you confirm this run on its own`] : []),
    ...(c.answerBlocked ? [`  Cannot start here: ${c.answerBlocked}`] : []),
  ];
}
