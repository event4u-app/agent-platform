/**
 * Stop conditions of a crowd run (road-to-a-crowd-that-asks-before-it-arrives,
 * CD7), read from the JSONL the runner's reporter appends to the run's evidence
 * folder while the run is live. The supervisor evaluates them; a stop is
 * executed through its one stop path (`crowd-supervise.ts`), never here.
 *
 * Results: one record per finished visit (a test), and one per finished step
 * (`test.step`). A visit cut by the end of the run is `interrupted` (or
 * `skipped`): neither pass nor fail, and not counted. A visit counts as failed
 * when it failed or timed out.
 *
 * The file is written by a process that runs the visit, which is code: a visit
 * could write records of its own. That can only stop a run early or skew its
 * counts; it cannot start, lengthen or widen one. Every line is read with only
 * its known fields, so nothing else (a body, a URL, a header) passes through.
 */

import * as fs from "node:fs";

import type { Load } from "./vendor/harness/index.js";
import type { StopReason } from "./crowd-runs.js";

/** Error share over this, among the results of the last {@link CROWD_ERROR_WINDOW_MS}, stops the run. */
export const CROWD_ERROR_SHARE = 0.2;
export const CROWD_ERROR_WINDOW_MS = 30_000;
/** The error share is judged only with at least this many results in the window. */
export const CROWD_ERROR_MIN_RESULTS = 10;
/** A step over this many ms is slow… */
export const CROWD_SLOW_STEP_MS = 10_000;
/** …and the site has been slow this long (no step under the limit finished since) → stop. */
export const CROWD_SLOW_FOR_MS = 15_000;
/** The site says "too many": any of these statuses stops the run at once. */
export const CROWD_TOO_MANY_STATUSES: readonly number[] = Object.freeze([429, 503]);
/** The reporter's output, in the run's evidence folder. */
export const VISITS_FILE = "visits.jsonl";
/** A longer line is not a record. */
export const MAX_RECORD_CHARS = 4096;

export type CrowdRecord =
  | { t: "begin"; tests: number; at: number }
  | { t: "step"; i: number; ms: number; status: "passed" | "failed"; at: number }
  | { t: "test"; ms: number; status: string; http?: number[]; runner?: boolean; at: number }
  | { t: "refused"; why: string; at: number }
  | { t: "end"; status: string; at: number };

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const text = (v: unknown): string => (typeof v === "string" ? v.slice(0, 200) : "");
/**
 * Review round 3, finding 12: step and visit titles come from the visit, which
 * is code, and can carry tokens however they are reduced — so no title is kept.
 * A step is its index within its visit, its duration and its status.
 */
const index = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000 ? (v as number) : 0);

/** What the gate proxy counted so far, as far as the stop conditions and asRun read it (`CrowdProxy.stats()`). */
export interface ProxyCounts {
  requests: number;
  tooMany: number;
  statuses?: Record<string, number>;
}
const STATUSES = ["passed", "failed", "timedOut", "skipped", "interrupted"];

/** One JSONL line as a record with only its known fields, or null. Pure. */
export function parseRecord(line: string): CrowdRecord | null {
  if (line.length > MAX_RECORD_CHARS) return null;
  let v: any;
  try {
    v = JSON.parse(line);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || !num(v.at)) return null;
  const at = v.at as number;
  switch (v.t) {
    case "begin":
      return num(v.tests) ? { t: "begin", tests: v.tests, at } : null;
    case "step":
      return num(v.ms) && (v.status === "passed" || v.status === "failed") ? { t: "step", i: index(v.i), ms: v.ms, status: v.status, at } : null;
    case "test": {
      if (!num(v.ms) || !STATUSES.includes(v.status)) return null;
      const http = Array.isArray(v.http) ? v.http.filter((s: unknown) => Number.isInteger(s) && (s as number) >= 100 && (s as number) <= 599).slice(0, 20) : [];
      return { t: "test", ms: v.ms, status: v.status, ...(http.length ? { http } : {}), ...(v.runner === true ? { runner: true } : {}), at };
    }
    case "refused":
      return { t: "refused", why: text(v.why), at };
    case "end":
      return { t: "end", status: text(v.status), at };
    default:
      return null;
  }
}

const counted = (r: CrowdRecord): r is Extract<CrowdRecord, { t: "test" }> => r.t === "test" && (r.status === "passed" || r.status === "failed" || r.status === "timedOut");
const failed = (r: Extract<CrowdRecord, { t: "test" }>) => r.status !== "passed";

/**
 * Whether a stop condition holds at `now`, given the records so far (in the
 * order written) and, when the run has a gate proxy, what it counted. Pure.
 * Order of the checks: a runner failure, "too many" (the proxy's count of 429
 * and 503 answers on any request, sub-requests of passing visits included,
 * then the reporter's), the error share, slow.
 */
export function evaluateStops(records: readonly CrowdRecord[], now: number, proxy?: ProxyCounts): { reason: StopReason; detail: string } | null {
  for (const r of records) {
    if (r.t === "refused") return { reason: "runner-failed", detail: `the runner refused the visit (${r.why})` };
    if (r.t === "test" && r.runner) return { reason: "runner-failed", detail: "the browser or a worker of the runner failed" };
  }
  if (proxy && proxy.tooMany > 0) {
    const seen = CROWD_TOO_MANY_STATUSES.filter((s) => (proxy.statuses?.[String(s)] ?? 0) > 0);
    return { reason: "too-many", detail: `the site answered HTTP ${seen.length ? seen.join(" or ") : CROWD_TOO_MANY_STATUSES.join(" or ")} to ${proxy.tooMany} request${proxy.tooMany === 1 ? "" : "s"}` };
  }
  for (const r of records) {
    const hit = r.t === "test" ? r.http?.find((s) => CROWD_TOO_MANY_STATUSES.includes(s)) : undefined;
    if (hit !== undefined) return { reason: "too-many", detail: `the site answered HTTP ${hit}` };
  }
  const recent = records.filter(counted).filter((r) => r.at >= now - CROWD_ERROR_WINDOW_MS && r.at <= now);
  if (recent.length >= CROWD_ERROR_MIN_RESULTS) {
    const bad = recent.filter(failed).length;
    if (bad / recent.length > CROWD_ERROR_SHARE) return { reason: "error-share", detail: `${bad} of the last ${recent.length} visits failed` };
  }
  // The unbroken run of slow steps at the end; the site has been slow since the first of them crossed the limit.
  const steps = records.filter((r): r is Extract<CrowdRecord, { t: "step" }> => r.t === "step" && r.at <= now);
  let first: Extract<CrowdRecord, { t: "step" }> | undefined;
  for (const s of steps) first = s.ms > CROWD_SLOW_STEP_MS ? (first ?? s) : undefined;
  if (first) {
    const since = first.at - first.ms + CROWD_SLOW_STEP_MS;
    if (now - since >= CROWD_SLOW_FOR_MS) return { reason: "slow", detail: `steps over ${CROWD_SLOW_STEP_MS / 1000} s for ${Math.round((now - since) / 1000)} s` };
  }
  return null;
}

/** What the run did before `until` (the moment it was ended): visits passed and failed, and steps. Pure. */
export function tally(records: readonly CrowdRecord[], until: number): { visits: number; passed: number; failed: number; steps: number } {
  let passed = 0;
  let bad = 0;
  let steps = 0;
  for (const r of records) {
    if (r.at >= until) continue;
    if (counted(r)) failed(r) ? bad++ : passed++;
    else if (r.t === "step") steps++;
  }
  return { visits: passed + bad, passed, failed: bad, steps };
}

/**
 * The load as run: the plan's visitors, the seconds actually run (one
 * decimal), and as requests what the gate proxy forwarded (plain requests and
 * tunnels; requests inside an https tunnel are not seen one by one). Pure.
 */
export function asRunOf(planned: Load, seconds: number, proxy: Pick<ProxyCounts, "requests">): Load {
  return { visitors: planned.visitors, model: "closed", seconds: Math.max(0.1, Math.round(seconds * 10) / 10), estimatedRequests: Math.max(0, Math.floor(proxy.requests)), writes: false };
}

/** Visit timings of one run: how many visits the runner recorded, and their p50 and p95 (nearest rank), in ms. */
export interface CrowdTimings {
  visits: number;
  p50Ms: number;
  p95Ms: number;
}

/** The timings of the visits in `records` (every finished visit, passed or not); undefined without one. Pure. */
export function timingsOf(records: readonly CrowdRecord[]): CrowdTimings | undefined {
  const ms = records.filter((r): r is Extract<CrowdRecord, { t: "test" }> => r.t === "test").map((r) => r.ms).sort((a, b) => a - b);
  if (!ms.length) return undefined;
  const rank = (p: number) => ms[Math.max(0, Math.ceil(p * ms.length) - 1)]!;
  return { visits: ms.length, p50Ms: Math.round(rank(0.5)), p95Ms: Math.round(rank(0.95)) };
}

/**
 * Reads the records appended to a JSONL file since the last call: complete
 * lines only, at most `maxBytes` per call, a missing file is no records.
 */
export class RecordTail {
  private offset = 0;
  private rest = "";
  /** Set when the record file is there but is not a regular file (a FIFO or device swapped in); the supervisor ends the run on it. */
  trouble: string | null = null;
  constructor(readonly file: string) {}

  read(maxBytes = 1 << 20): CrowdRecord[] {
    let fd: number;
    try {
      // Never block on a FIFO, never follow a link swapped in for the file.
      fd = fs.openSync(this.file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
    } catch {
      return [];
    }
    try {
      if (!fs.fstatSync(fd).isFile()) {
        this.trouble = "not a regular file";
        return [];
      }
      const buf = Buffer.alloc(maxBytes);
      const n = fs.readSync(fd, buf, 0, maxBytes, this.offset);
      this.offset += n;
      const text = this.rest + buf.subarray(0, n).toString("utf8");
      const lines = text.split("\n");
      this.rest = lines.pop() ?? "";
      if (this.rest.length > MAX_RECORD_CHARS) this.rest = "";
      return lines.map((l) => parseRecord(l.replace(/\r$/, ""))).filter((r): r is CrowdRecord => r !== null);
    } catch {
      return [];
    } finally {
      fs.closeSync(fd);
    }
  }
}
