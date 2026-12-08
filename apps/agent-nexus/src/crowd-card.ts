/**
 * The question card of a crowd run (road-to-a-crowd-that-asks-before-it-arrives
 * 2.3): what the person answers before anything arrives at a site. Answered by
 * the person only — never by a seat — and only while the run is asked and the
 * crowd is on. Pure.
 */

import { CROWD_HTTPS_WRITES_NOTE, writesCheckedFor } from "./crowd-proxy.js";
import type { CrowdRun } from "./crowd-runs.js";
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
}

export const CARD_STOPS: readonly CardStop[] = ["error-share", "slow", "too-many", "planned-end", "stop-button", "crowd-off"];

export const HONESTY =
  "The visit is code: a browser spec runs in Node and could open its own sockets. Keeping the crowd to the hosts listed here covers the browser only.";

/** The card's https line: what the gate proxy cannot see inside a tunnel. */
export const HTTPS_HONESTY = `Writes and per-request rate cannot be checked inside https (${CROWD_HTTPS_WRITES_NOTE}).`;

/** The card's line on extra hosts: the gate proxy lets them through over plain http only. */
export const EXTRA_HOSTS_HONESTY = "Extra hosts (--allow-host) are reached over plain http only; on an https target an extra host on port 443 is blocked.";

/** The card of `run`; `platform` decides whether a start is possible here (tests pass one). Pure apart from the default platform. */
export function cardOf(run: CrowdRun, off: boolean, platform: string = process.platform): CrowdCard {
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
  };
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
    ...(c.answerBlocked ? [`  Cannot start here: ${c.answerBlocked}`] : []),
  ];
}
