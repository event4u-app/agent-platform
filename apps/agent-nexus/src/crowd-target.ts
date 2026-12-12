/**
 * Where a crowd may go and how big it may be (road-to-a-crowd-that-asks-before-
 * it-arrives 2.1-2.3; the lane's threat model, abuse cases 1, 2, 6 and 7).
 *
 * Targets: loopback only by default — hostname exactly `localhost`, IPv4 in
 * 127.0.0.0/8, or `[::1]`, after WHATWG URL parsing (so `2130706433` and
 * `0x7f.1` count; `localhost.evil.test`, `127.0.0.1.nip.io`, a v4-mapped v6
 * like `[::ffff:7f00:1]`, `0.0.0.0` and `*.localhost` do not). Beyond loopback,
 * only a host the project's confirmed `.agent-harness/environments.json`
 * declares as `development` or `staging`. A production entry or marker wins over
 * everything; `production` and `unknown` are refused until the owner decides
 * (CQ8, Phase 5).
 *
 * Size: `--visitors` and `--seconds` match `/^[1-9][0-9]{0,5}$/` and stay within
 * {@link CROWD_CEILING} — never clamped, and no flag, setting or variable
 * raises it. Closed model only, writes never: a crowd card plans a reading
 * load; a writing visit needs the visit contract (3.1) and then CQ6's harness gate.
 *
 * Nothing here starts anything: the result is a refusal or a run in state
 * `asked`, answered later by the person. At the start, {@link checkStart}
 * checks the stored run against what it would be asked as now: a card that no
 * longer says what will run is not started.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { CrowdRun } from "./crowd-runs.js";
import { decideLoad, DEFAULT_HARNESS_SETTINGS, entriesFor, resolveTarget, validate, type EnvironmentEntry, type LoadGate, type EnvironmentFile, type Load, type TargetClass } from "./vendor/harness/index.js";

/** The longest target path an ask takes, counted after the URL is normalised (percent-encoded). */
export const MAX_TARGET_PATH = 2048;

/** CQ3 (council, provisional): the off-production ceiling, the same for every target class in this lane. */
export const CROWD_CEILING: Readonly<{ maxVisitors: number; maxSeconds: number }> = Object.freeze({ maxVisitors: 20, maxSeconds: 300 });

/** The runner a run is recorded with at the ask; the start records the one that runs (CQ5: the project's playwright). */
export const RUNNER_UNSET = { name: "unset", version: null } as const;

export interface TargetUrl {
  origin: string;
  path: string;
  /** `hostname[:port]`, lower-case; the port only when not the scheme's default. */
  host: string;
  hostname: string;
  /** `hostname:port` with the effective port always (review round 3, finding 3: WHATWG drops :443 / :80). */
  hostPort: string;
}

type Parsed<T> = { ok: true } & T;
type Refused = { ok: false; reason: string };

const UNSAFE = /[\u0000- \u007f"]/;

/** The target URL, or why not. The result keeps origin and path only. Pure. */
export function parseTargetUrl(raw: unknown): Parsed<{ url: TargetUrl }> | Refused {
  if (typeof raw !== "string" || raw === "") return { ok: false, reason: "--url is required: a crowd has no default target" };
  if (UNSAFE.test(raw)) return { ok: false, reason: "the URL holds a quote, a space or a control character" };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "--url is not a URL" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: `--url must be http or https, not ${u.protocol.replace(/:$/, "")}` };
  if (u.username || u.password) return { ok: false, reason: "--url must not carry a user name or password" };
  if (!hostSyntaxOk(u.hostname.toLowerCase())) return { ok: false, reason: HOST_SYNTAX };
  return { ok: true, url: { origin: u.origin, path: u.pathname || "/", host: u.host.toLowerCase(), hostname: u.hostname.toLowerCase(), hostPort: `${u.hostname.toLowerCase()}:${u.port || (u.protocol === "https:" ? "443" : "80")}` } };
}

/**
 * A DNS name (letters, digits, inner hyphens; no wildcard, no underscore, no
 * trailing dot), a dotted-decimal IPv4 literal, or `[::1]`. The gate proxy
 * matches `host:port` exactly, so nothing that reads as a pattern gets in
 * (review round 2, finding 2). Pure.
 */
const HOST_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const HOST_SYNTAX = "the host must be a plain name (letters, digits, inner hyphens), an IPv4 literal or [::1]; wildcards and pattern characters are refused";
export function hostSyntaxOk(hostname: string): boolean {
  return hostname === "[::1]" || HOST_NAME.test(hostname);
}

/**
 * One `--allow-host host:port`, or why not. The port is required and kept
 * exactly as given (`:80` stays `:80`, never doubled to 80 and 443), and the
 * host must already be in the form the URL parser and the proxy see
 * (`2130706433` or `0x7f.1` are refused rather than rewritten). Pure.
 */
export function parseExtraHost(raw: unknown): Parsed<{ host: string; hostname: string }> | Refused {
  const bad = { ok: false as const, reason: `--allow-host ${JSON.stringify(String(raw)).slice(0, 80)} is not a host:port with an explicit port` };
  if (typeof raw !== "string" || !raw || UNSAFE.test(raw)) return bad;
  const m = /^(\[::1\]|[^:[\]]+):([1-9][0-9]{0,4})$/.exec(raw.toLowerCase());
  if (!m || Number(m[2]) > 65535) return bad;
  const hostname = m[1]!;
  if (!hostSyntaxOk(hostname)) return { ok: false, reason: `--allow-host ${JSON.stringify(raw).slice(0, 80)}: ${HOST_SYNTAX}` };
  let canonical: string;
  try {
    canonical = new URL(`http://${hostname}/`).hostname;
  } catch {
    return bad;
  }
  if (canonical !== hostname) return { ok: false, reason: `--allow-host ${JSON.stringify(raw).slice(0, 80)}: write the host as ${canonical}` };
  return { ok: true, host: `${hostname}:${m[2]}`, hostname };
}

/** Exactly `localhost`, IPv4 in 127.0.0.0/8, or `::1` — on a WHATWG-normalised hostname. Pure. */
export function isLoopback(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (h === "localhost" || h === "::1") return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return !!m && m.slice(1).every((o) => Number(o) <= 255) && m[1] === "127";
}

/** The project's environment file, validated; missing, unreadable or invalid reads as absent. */
export function readEnvironmentFile(project: string): EnvironmentFile | undefined {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(project, ".agent-harness", "environments.json"), "utf8"));
    return validate("EnvironmentFile", v).length ? undefined : (v as EnvironmentFile);
  } catch {
    return undefined;
  }
}

/**
 * A host's class (harness `resolveTarget` for production entries and markers,
 * `entriesFor` for declared ones). Only exact loopback is local: the harness's
 * wider local set (`0.0.0.0`, `*.localhost`, `host.docker.internal`) is not a
 * crowd target. Callers pass `host` with its effective port always, so an
 * entry or marker naming `:443` / `:80` is seen; the bare host is checked too
 * and the worst class wins (review round 3, finding 3). Pure.
 */
export function classifyHost(hostname: string, host: string, file: EnvironmentFile | undefined): { targetClass: TargetClass; entry?: EnvironmentEntry } {
  const bare = hostname.replace(/^\[(.*)\]$/, "$1");
  // The host with its port too: an entry or a production marker may name the port.
  const byHarness = resolveTarget({ hosts: host !== bare ? [bare, host] : [bare] }, file);
  const entryNamed = (name?: string) => file?.environments.find((e) => e.name === name);
  if (byHarness.class === "production") return { targetClass: "production", ...(entryNamed(byHarness.entry) ? { entry: entryNamed(byHarness.entry) } : {}) };
  const withPort = host !== bare ? entriesFor(file, "host", host) : [];
  if (withPort.some((e) => e.class === "production")) return { targetClass: "production", entry: withPort.find((e) => e.class === "production") };
  if (isLoopback(bare)) return { targetClass: "local" };
  const declared = [...entriesFor(file, "host", bare), ...withPort].filter((e) => e.class === "development" || e.class === "staging");
  if (!declared.length) return { targetClass: "unknown" };
  // The stricter of two matching entries counts.
  const entry = declared.find((e) => e.class === "staging") ?? declared[0]!;
  return { targetClass: entry.class as TargetClass, entry };
}

/** `--visitors` / `--seconds`: digits only, 1 to the ceiling, never clamped. Pure. */
export function parseSize(raw: unknown, what: "visitors" | "seconds"): Parsed<{ n: number }> | Refused {
  const max = what === "visitors" ? CROWD_CEILING.maxVisitors : CROWD_CEILING.maxSeconds;
  if (typeof raw !== "string" || !/^[1-9][0-9]{0,5}$/.test(raw)) return { ok: false, reason: `--${what} must be a whole number from 1 to ${max}` };
  const n = Number(raw);
  if (n > max) return { ok: false, reason: `--${what} ${n} is over the crowd ceiling of ${max}; nothing was recorded` };
  return { ok: true, n };
}

/** A closed crowd's planned load: about one request per visitor per second (an estimate the card shows). Pure. */
export const plannedLoad = (visitors: number, seconds: number): Load => ({ visitors, model: "closed", seconds, estimatedRequests: visitors * seconds, writes: false });

/**
 * The card's verdict: the harness's `decideLoad` with the crowd ceiling as the
 * local one, then CQ7 — an entry whose `shares` is missing shares something, so
 * a `run` becomes `ask`. Production and unknown never reach this (refused).
 * `gate` is the harness's `loadGate` (crowd CQ2, CQ6, arena 2026-12-12); a
 * card verdict is advice: the person still starts every crowd run. Pure.
 */
export function cardVerdict(load: Load, targetClass: TargetClass, entry: EnvironmentEntry | undefined, gate: LoadGate = DEFAULT_HARNESS_SETTINGS.loadGate): CrowdRun["verdict"] {
  const v = decideLoad({ load, target: targetClass, entry, localCeiling: { ...CROWD_CEILING }, gate });
  if (v.verdict === "run" && entry && entry.shares === undefined) return { verdict: "ask", reason: `${entry.name} does not record what it shares with production, so it counts as sharing something (CQ7): ${v.reason.replace(/^[^:]*:\s*/, "")}` };
  const verdict = v.verdict === "run" || v.verdict === "refuse" ? v.verdict : "ask";
  return { verdict, reason: v.reason };
}

export interface AskInput {
  url: unknown;
  visitors: unknown;
  seconds: unknown;
  visit: unknown;
  allowHosts: readonly string[];
  /** The project folder (`--project`, else the working folder). */
  project: string;
  /** Where a relative `--visit` is read from. */
  cwd: string;
}

export interface AskIo {
  now: Date;
  /** The project's HEAD, or null. */
  commit?: (project: string) => string | null;
  id?: string;
}

const refuse = (refused: string) => ({ refused });

function gitHead(project: string): string | null {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd: project, encoding: "utf8", timeout: 5000, windowsHide: true });
  const sha = (r.stdout ?? "").trim();
  return r.status === 0 && /^[0-9a-f]{7,64}$/.test(sha) ? sha : null;
}

/** The visit file inside the project (no symlink escape), as a project-relative path and its sha-256. */
function visitOf(raw: unknown, project: string, cwd: string): { file: string; sha: string } | { refused: string } {
  if (typeof raw !== "string" || !raw) return refuse("--visit <file> is required: the visit the crowd replays");
  let real: string;
  try {
    real = fs.realpathSync.native(path.resolve(cwd, raw));
  } catch {
    return refuse(`--visit ${raw}: not found`);
  }
  const rel = path.relative(project, real);
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep)[0] === "..") return refuse(`--visit ${raw} must be a file inside the project folder ${project}`);
  if (!fs.statSync(real).isFile()) return refuse(`--visit ${raw} is not a file`);
  return { file: rel.split(path.sep).join("/"), sha: crypto.createHash("sha256").update(fs.readFileSync(real)).digest("hex") };
}

const envPath = (project: string) => path.join(project, ".agent-harness", "environments.json");

const refusedClass = (what: string, cls: TargetClass) =>
  `${what} is ${cls}: a crowd on a production or unknown target is refused until the owner decides (roadmap CQ8, Phase 5); a crowd goes to loopback or to a development or staging host declared in .agent-harness/environments.json`;

/**
 * The ask-time decision: a refusal with its reason, or a run in state `asked`
 * with its card verdict. Starts nothing, writes nothing.
 */
export function askDecision(input: AskInput, io: AskIo): { refused: string } | { run: CrowdRun } {
  const target = parseTargetUrl(input.url);
  if (!target.ok) return refuse(target.reason);
  if (target.url.path.length > MAX_TARGET_PATH) return refuse(`the target path is ${target.url.path.length} characters long; a crowd's target path is at most ${MAX_TARGET_PATH} (the window shows it whole before a start)`);
  const visitors = parseSize(input.visitors, "visitors");
  if (!visitors.ok) return refuse(visitors.reason);
  const seconds = parseSize(input.seconds, "seconds");
  if (!seconds.ok) return refuse(seconds.reason);
  let project: string;
  try {
    project = fs.realpathSync.native(input.project);
    if (!fs.statSync(project).isDirectory()) return refuse(`--project ${input.project} is not a folder`);
  } catch {
    return refuse(`--project ${input.project}: no such folder`);
  }
  const visit = visitOf(input.visit, project, input.cwd);
  if ("refused" in visit) return visit;

  const file = readEnvironmentFile(project);
  const { url } = target;
  const main = classifyHost(url.hostname, url.hostPort, file);
  if (main.targetClass === "production" || main.targetClass === "unknown") return refuse(refusedClass(url.origin, main.targetClass));
  const hosts = [url.host];
  for (const raw of input.allowHosts) {
    const extra = parseExtraHost(raw);
    if (!extra.ok) return refuse(extra.reason);
    const c = classifyHost(extra.hostname, extra.host, file);
    if (c.targetClass === "production" || c.targetClass === "unknown") return refuse(refusedClass(`--allow-host ${extra.host}`, c.targetClass));
    if (!hosts.includes(extra.host)) hosts.push(extra.host);
  }

  const load = plannedLoad(visitors.n, seconds.n);
  const verdict = cardVerdict(load, main.targetClass, main.entry);
  if (verdict.verdict === "refuse") return refuse(verdict.reason);
  const id = io.id ?? `cr-${io.now.toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex")}`;
  return {
    run: {
      id,
      host: url.host,
      origin: url.origin,
      path: url.path,
      targetClass: main.targetClass,
      ...(main.entry ? { entry: main.entry.name, environment: { file: envPath(project), confirmedAt: file?.confirmed?.at ?? null } } : {}),
      // Three states (CQ7): not recorded (null), recorded empty, recorded with items. Never `?? []`.
      shares: main.entry ? (main.entry.shares === undefined ? null : [...main.entry.shares]) : null,
      hosts,
      visit,
      project,
      commit: (io.commit ?? gitHead)(project),
      runner: { ...RUNNER_UNSET },
      load: { planned: load },
      state: "asked",
      verdict,
      askedAt: io.now.toISOString(),
    },
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The start-time check (review finding 5): the stored run must still be what
 * its card said. The plan is re-validated against the ceiling (closed model,
 * no writes), the target and every extra host are classified again from the
 * environment file as it is now, and the visit file is hashed again. Any
 * difference is a refusal, with its reason; the record is never trusted as is.
 * A change to the visit after this check is caught by the runner, which reads
 * the file once, checks those bytes against the card's sha-256 and runs a copy
 * of them (review round 3, finding 9).
 */
export function checkStart(run: CrowdRun): string | null {
  const p = run.load.planned;
  if (p.model !== "closed") return `the stored plan is not a closed crowd (${String(p.model)}); only closed crowds run`;
  if (p.writes !== false) return "the stored plan writes; writing visits are not offered (CQ6)";
  for (const [what, n, max] of [["visitors", p.visitors, CROWD_CEILING.maxVisitors], ["seconds", p.seconds, CROWD_CEILING.maxSeconds]] as const) {
    if (!Number.isInteger(n) || n < 1 || n > max) return `the stored plan's ${what} (${n}) is outside 1 to ${max}, the crowd ceiling`;
  }
  if (!same(p, plannedLoad(p.visitors, p.seconds))) return "the stored plan does not match its size";

  const target = parseTargetUrl(`${run.origin}${run.path}`);
  if (!target.ok || target.url.host !== run.host || target.url.origin !== run.origin) return `the stored target ${run.origin}${run.path} does not match its host ${run.host}`;
  let project: string;
  try {
    project = fs.realpathSync.native(run.project);
    if (project !== run.project || !fs.statSync(project).isDirectory()) return `the project folder ${run.project} moved or is not a folder`;
  } catch {
    return `the project folder ${run.project} is gone`;
  }
  const file = readEnvironmentFile(project);
  const main = classifyHost(target.url.hostname, target.url.hostPort, file);
  if (main.targetClass === "production" || main.targetClass === "unknown") return refusedClass(run.origin, main.targetClass);
  if (main.targetClass !== run.targetClass || main.entry?.name !== run.entry)
    return `${run.host} changed since the ask: it was ${run.targetClass}${run.entry ? ` (${run.entry})` : ""}, it is now ${main.targetClass}${main.entry ? ` (${main.entry.name})` : ""}`;
  const shares = main.entry ? (main.entry.shares === undefined ? null : [...main.entry.shares]) : null;
  if (!same(shares, run.shares)) return `what ${run.entry ?? run.host} shares with production changed since the ask`;
  const environment = main.entry ? { file: envPath(project), confirmedAt: file?.confirmed?.at ?? null } : undefined;
  if (!same(environment, run.environment)) return `the environment file's confirmation changed since the ask`;
  if (run.hosts[0] !== run.host) return "the stored hosts do not start with the target";
  for (const raw of run.hosts.slice(1)) {
    const extra = parseExtraHost(raw);
    if (!extra.ok) return extra.reason;
    const c = classifyHost(extra.hostname, extra.host, file);
    if (c.targetClass === "production" || c.targetClass === "unknown") return refusedClass(`--allow-host ${extra.host}`, c.targetClass);
  }
  const verdict = cardVerdict(p, main.targetClass, main.entry);
  if (verdict.verdict === "refuse") return verdict.reason;
  if (verdict.verdict !== run.verdict.verdict) return `the card's verdict changed since the ask (${run.verdict.verdict} → ${verdict.verdict})`;

  const visit = visitOf(run.visit.file, project, project);
  if ("refused" in visit) return `the visit file ${run.visit.file} is no longer usable: ${visit.refused}`;
  if (visit.file !== run.visit.file || visit.sha !== run.visit.sha) return `the visit file ${run.visit.file} changed since the ask (its sha-256 differs)`;
  return null;
}
