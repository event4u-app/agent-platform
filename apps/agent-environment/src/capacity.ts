// Capacity before a start (roadmap § How it works, "Capacity"; spawn 1.5): the
// machine verdict Nexus writes, read only at the place
// docs/contracts/machine-capacity.md § Readers outside Nexus names, and this
// product's own reading of the container engine, whose memory limit binds
// before the machine's (finding S8). Unknown never holds; a stale or partial
// verdict file is no verdict. Nothing here writes, and no other Nexus file is read.
// Beside today's verdict, the one that counts everything (road-to-an-environment-
// that-says-what-it-runs 3.1–3.4) runs in shadow (S3): shown and logged, binding nobody.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { L, listContainers } from "./compose.js";
import type { Engine } from "./engine.js";
import type { Env } from "./home.js";
import { listStates } from "./state.js";
import { BASELINE_MIB, estimateOfSwitches } from "./weight.js";

export type Verdict = "go" | "hold" | "unknown";

/** The contract's resolution block (machine-capacity.md § Readers outside Nexus), as data. */
export const VERDICT_RESOLUTION = { rootEnv: "AGENT_SWITCH_HOME", homeDir: ".agent-switch", file: path.join("capacity", "verdict.json"), staleAfterMs: 10_000 } as const;

/** The engine keeps this share of its memory free: a start that would use more holds (the r10 reserve). */
export const ENGINE_RESERVE = 0.1;

export interface MachineReading {
  verdict: Verdict;
  reason: string;
  /** file: a fresh, whole record; absent, stale or invalid: no verdict (unknown). */
  source: "file" | "absent" | "stale" | "invalid";
  /** The writer holds starts on it (false: shadow, readout only). */
  holds: boolean;
}

export interface EngineReading {
  verdict: Verdict;
  reason: string;
  totalBytes: number | null;
  usedBytes: number | null;
  /** The weight one more environment is expected to have: the mean of the running ones. */
  estimateBytes: number | null;
  running: number;
  /** 3.1–3.2, in shadow: the whole engine against the smallest limit (old fields above keep today's meaning). */
  counted: CountedReading;
}

/** The three memory limits; the smallest binds. */
export interface EngineLimits {
  engine: number | null;
  host: number | null;
  /** A simulated machine's container limit (cgroup memory.max). */
  cgroup: number | null;
}

export interface CountedReading {
  verdict: Verdict;
  reason: string;
  limitBytes: number | null;
  limits: EngineLimits;
  /** Every running container's memory, this product's and everyone else's; null when the reading was incomplete. */
  usedBytes: number | null;
  /** This product's share of usedBytes; null when it cannot be told apart. */
  ownBytes: number | null;
  /** Starts of this home whose containers do not run yet, each at its estimate. */
  pendingBytes: number;
  /** What this start adds. */
  estimateBytes: number;
  /** limit × 0.90 − usedBytes − pendingBytes. */
  availableBytes: number | null;
  /** Running containers counted. */
  containers: number;
  /** A nested engine: usedBytes is the outer container's cgroup. */
  nested: boolean;
}

export interface Capacity {
  verdict: Verdict;
  reasons: string[];
  machine: MachineReading;
  engine: EngineReading;
  shadow: Shadow;
}

export function verdictFile(env: Env): string {
  // The person's home directory: the run's own HOME (USERPROFILE on Windows), else the OS's.
  const root = env[VERDICT_RESOLUTION.rootEnv] || path.join(env.HOME || env.USERPROFILE || os.homedir(), VERDICT_RESOLUTION.homeDir);
  return path.join(root, VERDICT_RESOLUTION.file);
}

const V = new Set(["go", "hold", "unknown"]);
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A record counts only when it is whole (the contract's Validity row). */
function whole(r: unknown): r is { verdict: Verdict; reason: string; sampledAt: number; hold: boolean } {
  if (!obj(r) || r.version !== 1 || !V.has(r.verdict as string) || typeof r.reason !== "string" || typeof r.sampledAt !== "number") return false;
  if (typeof r.tier !== "string" || !obj(r.writer) || typeof r.hold !== "boolean" || typeof r.wouldHold !== "boolean" || !obj(r.sample)) return false;
  const c = r.candidates;
  return obj(c) && ["r10", "r15", "r20"].every((k) => V.has(c[k] as string)) && typeof r.active === "string";
}

export function readMachine(env: Env, now: Date): MachineReading {
  let text: string;
  try {
    text = fs.readFileSync(verdictFile(env), "utf8");
  } catch {
    return { verdict: "unknown", reason: "no-reading", source: "absent", holds: false };
  }
  let r: unknown;
  try {
    r = JSON.parse(text);
  } catch {
    return { verdict: "unknown", reason: "no-reading", source: "invalid", holds: false };
  }
  if (!whole(r)) return { verdict: "unknown", reason: "no-reading", source: "invalid", holds: false };
  if (now.getTime() - r.sampledAt > VERDICT_RESOLUTION.staleAfterMs) return { verdict: "unknown", reason: "stale", source: "stale", holds: false };
  return { verdict: r.verdict, reason: r.reason, source: "file", holds: r.hold };
}

const UNITS: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };

/** `123.4MiB` → bytes; null when it does not read. */
export function bytesOf(text: string): number | null {
  const m = /^\s*([\d.]+)\s*([KMGT]?i?B)\s*$/i.exec(text);
  if (!m) return null;
  const u = UNITS[(m[2] as string).toLowerCase()];
  return u === undefined ? null : Number(m[1]) * u;
}

/**
 * The memory limit of this process's cgroup (cgroup v2 `memory.max`), or null when there is none.
 * Inside a container with a limit — a simulated machine started with `--memory`
 * (road-to-environments-wherever-they-run 2.2) — the engine reports the host's memory, but the
 * environments get only the limit.
 */
export function cgroupMemoryLimit(read: (p: string) => string = (p) => fs.readFileSync(p, "utf8")): number | null {
  try {
    const v = read("/sys/fs/cgroup/memory.max").trim();
    const n = Number(v);
    return /^\d+$/.test(v) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** The memory this process's cgroup uses now (cgroup v2 `memory.current`), or null when it cannot be read. */
export function cgroupMemoryUsed(read: (p: string) => string = (p) => fs.readFileSync(p, "utf8")): number | null {
  try {
    const v = read("/sys/fs/cgroup/memory.current").trim();
    return /^\d+$/.test(v) ? Number(v) : null;
  } catch {
    return null;
  }
}

const MiB = 1024 ** 2;
const mib = (n: number): string => `${Math.round(n / MiB)} MiB`;

/** A running container as both readings see it. */
interface Box {
  id: string;
  name: string;
  /** This product's environment it belongs to; null: someone else's. */
  env: string | null;
}

/** One stats line, matched to the container it names (null: it names none that was asked for). */
interface Line {
  box: Box | null;
  bytes: number | null;
  bad: boolean;
}

async function runningBoxes(engine: Engine): Promise<Box[]> {
  return (await listContainers(engine, { owned: false })).filter((c) => c.state === "running").map((c) => ({ id: c.id, name: c.name, env: c.labels[L.id] ?? null }));
}

/** docker stats prints a short ID and the name or ID it was given; either may be the other's prefix. */
const sameId = (a: string, b: string): boolean => a === b || (a.length >= 12 && b.length >= 12 && (a.startsWith(b) || b.startsWith(a)));

async function measure(engine: Engine, boxes: Box[]): Promise<{ ok: boolean; lines: Line[] }> {
  if (!boxes.length) return { ok: true, lines: [] };
  const r = await engine.run(["stats", "--no-stream", "--format", "{{json .}}", ...boxes.map((b) => b.id)], { timeoutMs: 20_000 });
  if (r.code !== 0) return { ok: false, lines: [] };
  const lines: Line[] = [];
  for (const l of r.stdout.split("\n").filter((x) => x.trim())) {
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(l) as Record<string, unknown>;
    } catch {
      lines.push({ box: null, bytes: null, bad: true });
      continue;
    }
    const keys = [o.ID, o.Container, o.Name].filter((k): k is string => typeof k === "string" && k !== "");
    const box = boxes.find((b) => keys.some((k) => k === b.name || sameId(k, b.id))) ?? null;
    lines.push({ box, bytes: bytesOf(String(o.MemUsage ?? "").split("/")[0] ?? ""), bad: false });
  }
  return { ok: true, lines };
}

/** What is wrong with a reading for counting everything; null: one readable line per container asked for, no other. */
function incomplete(boxes: Box[], m: { ok: boolean; lines: Line[] }): string | null {
  if (!m.ok) return "the running containers could not be measured";
  if (m.lines.some((l) => l.bad)) return "a memory line could not be read";
  if (m.lines.some((l) => !l.box)) return "a memory line names no container that was asked for";
  const unread = m.lines.find((l) => l.bytes === null);
  if (unread) return `the memory of ${unread.box?.name} could not be read`;
  for (const b of boxes) {
    const n = m.lines.filter((l) => l.box === b).length;
    if (n === 0) return `no memory line for ${b.name}`;
    if (n > 1) return `two memory lines for ${b.name}`;
  }
  return null;
}

const sameSet = (a: Box[], b: Box[]): boolean => a.length === b.length && a.every((x) => b.some((y) => y.id === x.id));

/** The host's memory, the third limit beside the engine's and the cgroup's. */
export const hostMemory = (): number | null => os.totalmem() || null;

export interface CountOptions {
  /** The host's memory; default: the OS's. */
  host?: () => number | null;
  /** The outer container's cgroup use, read when a nested engine reports 0 B per container; default memory.current. */
  used?: () => number | null;
  /** What the start adds (3.4: the selection's measured weights); default: the flat baseline. */
  estimateBytes?: number;
  /** This home's environments in `starting`; those whose containers do not run yet count at their estimate. */
  starting?: readonly { id: string; bytes: number }[];
}

/**
 * The engine's memory and the measured weight of this product's running environments. Today's verdict and the
 * counted one take separate readings: whatever happens to the counted one (a foreign container that exits, a failed
 * stats call, a retry) can only make the counted verdict unknown, never move the one agents obey (S3).
 */
export async function readEngine(engine: Engine, limit: () => number | null = cgroupMemoryLimit, opts: CountOptions = {}): Promise<EngineReading> {
  const host = (opts.host ?? hostMemory)();
  const estimate = opts.estimateBytes ?? BASELINE_MIB * MiB;
  let limits: EngineLimits = { engine: null, host, cgroup: null };
  const counted = (reason: string): CountedReading => ({ verdict: "unknown", reason, limitBytes: null, limits, usedBytes: null, ownBytes: null, pendingBytes: 0, estimateBytes: estimate, availableBytes: null, containers: 0, nested: false });
  const none = (reason: string): Omit<EngineReading, "counted"> => ({ verdict: "unknown", reason, totalBytes: null, usedBytes: null, estimateBytes: null, running: 0 });
  let total: number;
  try {
    const info = await engine.run(["info", "--format", "{{json .MemTotal}}"], { timeoutMs: 10_000 });
    const reported = info.code === 0 ? Number(info.stdout.trim()) : NaN;
    const cap = limit();
    limits = { engine: Number.isFinite(reported) && reported > 0 ? reported : null, host, cgroup: cap };
    total = cap !== null && Number.isFinite(reported) && cap < reported ? cap : reported;
  } catch {
    const reason = "the engine does not answer";
    return { ...none(reason), counted: counted(reason) };
  }
  if (!Number.isFinite(total) || total <= 0) {
    const reason = "the engine's memory could not be read";
    return { ...none(reason), counted: counted(reason) };
  }
  let today: Omit<EngineReading, "counted">;
  try {
    today = await ownOnly(engine, total);
  } catch {
    today = none("the engine does not answer");
  }
  let all: CountedReading;
  try {
    // One reading of every running container; read once more when it was incomplete or the list changed meanwhile.
    let boxes = await runningBoxes(engine);
    let m = await measure(engine, boxes);
    let after = await runningBoxes(engine);
    if (!sameSet(boxes, after) || incomplete(boxes, m)) {
      boxes = after;
      m = await measure(engine, boxes);
      after = await runningBoxes(engine);
    }
    all = sameSet(boxes, after) ? countAll(boxes, m, limits, estimate, opts) : { ...counted("the running containers changed while they were measured"), containers: boxes.length };
  } catch {
    all = counted("the engine does not answer");
  }
  return { ...today, counted: all };
}

/**
 * Today's verdict (S3: agents obey it until the pilot decides), exactly as before the counted reading existed: its own
 * list of this product's running containers and its own stats call, one more environment at the mean of the running
 * ones; a missing line is not noticed.
 */
async function ownOnly(engine: Engine, total: number): Promise<Omit<EngineReading, "counted">> {
  const unknown = (reason: string): Omit<EngineReading, "counted"> => ({ verdict: "unknown", reason, totalBytes: total, usedBytes: null, estimateBytes: null, running: 0 });
  const running = (await listContainers(engine, { owned: true })).filter((c) => c.state === "running");
  const envs = new Set(running.map((c) => c.labels[L.id]));
  if (!running.length) return { verdict: "go", reason: "no environment runs", totalBytes: total, usedBytes: 0, estimateBytes: null, running: 0 };
  const stats = await engine.run(["stats", "--no-stream", "--format", "{{json .}}", ...running.map((c) => c.id)], { timeoutMs: 20_000 });
  if (stats.code !== 0) return unknown("the running environments could not be measured");
  let used = 0;
  for (const l of stats.stdout.split("\n").filter(Boolean)) {
    const b = bytesOf(String((JSON.parse(l) as { MemUsage?: string }).MemUsage ?? "").split("/")[0] ?? "");
    if (b === null) return unknown("a container's memory could not be read");
    used += b;
  }
  const estimate = used / envs.size;
  const fits = used + estimate <= total * (1 - ENGINE_RESERVE);
  return {
    verdict: fits ? "go" : "hold",
    reason: fits ? "fits" : `the engine has ${mib(total)}; ${envs.size} environment(s) use ${mib(used)} and one more needs about ${mib(estimate)}, past the ${ENGINE_RESERVE * 100} % it keeps free`,
    totalBytes: total,
    usedBytes: used,
    estimateBytes: estimate,
    running: envs.size,
  };
}

/**
 * 3.1 and 3.2: the whole engine against the smallest limit. An incomplete reading is unknown, never a lower number; a
 * nested engine (0 B for every running container) is read at the outer container's cgroup instead of adding its
 * inner containers. Plan value: limit × 0.90 − observed total − starts not yet visible.
 */
function countAll(boxes: Box[], m: { ok: boolean; lines: Line[] }, limits: EngineLimits, estimate: number, opts: CountOptions): CountedReading {
  const known = [limits.engine, limits.host, limits.cgroup].filter((n): n is number => n !== null && Number.isFinite(n) && n > 0);
  const limit = known.length ? Math.min(...known) : null;
  const base: CountedReading = { verdict: "unknown", reason: "", limitBytes: limit, limits, usedBytes: null, ownBytes: null, pendingBytes: 0, estimateBytes: estimate, availableBytes: null, containers: boxes.length, nested: false };
  if (limit === null) return { ...base, reason: "the engine's memory could not be read" };
  const wrong = incomplete(boxes, m);
  if (wrong) return { ...base, reason: wrong };
  let used = 0;
  let mine = 0;
  for (const l of m.lines) {
    used += l.bytes as number;
    if (l.box?.env) mine += l.bytes as number;
  }
  let own: number | null = mine;
  const nested = boxes.length > 0 && used === 0;
  if (nested) {
    const outer = (opts.used ?? cgroupMemoryUsed)();
    if (outer === null) return { ...base, nested, reason: "the engine reports 0 B for every running container (a nested engine) and the outer container's memory could not be read" };
    used = outer;
    own = boxes.every((b) => b.env !== null) ? outer : null;
  }
  const pending = (opts.starting ?? []).filter((s) => !boxes.some((b) => b.env === s.id)).reduce((n, s) => n + s.bytes, 0);
  const available = limit * (1 - ENGINE_RESERVE) - used - pending;
  const fits = estimate <= available;
  const share = own === null ? "this product's share unknown" : `${mib(own)} of it this product's`;
  return {
    ...base,
    verdict: fits ? "go" : "hold",
    reason: fits ? "fits" : `the engine has ${mib(limit)}; it uses ${mib(used)} (${share})${pending ? `, starts on their way need ${mib(pending)}` : ""} and this one needs about ${mib(estimate)}, past the ${ENGINE_RESERVE * 100} % it keeps free`,
    usedBytes: used,
    ownBytes: own,
    pendingBytes: pending,
    availableBytes: available,
    nested,
  };
}

/** What agents obey today, what counting everything says, and the reasons for the latter (3.5: shadow, not binding). */
export interface Shadow {
  old: Verdict;
  new: Verdict;
  /** The new verdict holds nobody yet: S3, until the pilot decides. */
  binding: false;
  reasons: string[];
  engine: CountedReading;
}

/** A start's check: the environment it starts (excluded from the starts on their way) and what it adds. */
export interface StartCheck {
  id?: string;
  estimateBytes?: number;
  count?: CountOptions;
}

/** Both readings together: hold when either holds (a shadow verdict file never holds), else go when one says go. */
export async function capacityBeforeStart(env: Env, engine: Engine, now: Date, check: StartCheck = {}): Promise<Capacity> {
  const machine = readMachine(env, now);
  const starting = listStates(env)
    .filter((s) => s.state === "starting" && s.id !== check.id)
    .map((s) => ({ id: s.id, bytes: estimateOfSwitches(s.switches).memoryMiB * MiB }));
  const eng = await readEngine(engine, cgroupMemoryLimit, { starting, ...(check.estimateBytes === undefined ? {} : { estimateBytes: check.estimateBytes }), ...check.count });
  const reasons: string[] = [];
  const machineHolds = machine.verdict === "hold" && machine.holds;
  if (machineHolds) reasons.push(`the machine holds new starts (${machine.reason})`);
  if (eng.verdict === "hold") reasons.push(eng.reason);
  const verdict: Verdict = reasons.length ? "hold" : machine.verdict === "go" || eng.verdict === "go" ? "go" : "unknown";
  const next: string[] = machineHolds ? [`the machine holds new starts (${machine.reason})`] : [];
  if (eng.counted.verdict !== "go") next.push(eng.counted.reason);
  const nextVerdict: Verdict = machineHolds || eng.counted.verdict === "hold" ? "hold" : eng.counted.verdict;
  return { verdict, reasons, machine, engine: eng, shadow: { old: verdict, new: nextVerdict, binding: false, reasons: next, engine: eng.counted } };
}
