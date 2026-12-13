// Capacity before a start (roadmap § How it works, "Capacity"; spawn 1.5): the
// machine verdict Nexus writes, read only at the place
// docs/contracts/machine-capacity.md § Readers outside Nexus names, and this
// product's own reading of the container engine, whose memory limit binds
// before the machine's (finding S8). Unknown never holds; a stale or partial
// verdict file is no verdict. Nothing here writes, and no other Nexus file is read.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { L, listContainers } from "./compose.js";
import type { Engine } from "./engine.js";
import type { Env } from "./home.js";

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
}

export interface Capacity {
  verdict: Verdict;
  reasons: string[];
  machine: MachineReading;
  engine: EngineReading;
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

/** The engine's memory and the measured weight of this product's running environments. */
export async function readEngine(engine: Engine, limit: () => number | null = cgroupMemoryLimit): Promise<EngineReading> {
  const none = (reason: string): EngineReading => ({ verdict: "unknown", reason, totalBytes: null, usedBytes: null, estimateBytes: null, running: 0 });
  try {
    const info = await engine.run(["info", "--format", "{{json .MemTotal}}"], { timeoutMs: 10_000 });
    const reported = info.code === 0 ? Number(info.stdout.trim()) : NaN;
    const cap = limit();
    const total = cap !== null && Number.isFinite(reported) && cap < reported ? cap : reported;
    if (!Number.isFinite(total) || total <= 0) return none("the engine's memory could not be read");
    const running = (await listContainers(engine, { owned: true })).filter((c) => c.state === "running");
    const envs = new Set(running.map((c) => c.labels[L.id]));
    if (!running.length) return { verdict: "go", reason: "no environment runs", totalBytes: total, usedBytes: 0, estimateBytes: null, running: 0 };
    const stats = await engine.run(["stats", "--no-stream", "--format", "{{json .}}", ...running.map((c) => c.id)], { timeoutMs: 20_000 });
    if (stats.code !== 0) return { ...none("the running environments could not be measured"), totalBytes: total };
    let used = 0;
    for (const l of stats.stdout.split("\n").filter(Boolean)) {
      const b = bytesOf(String((JSON.parse(l) as { MemUsage?: string }).MemUsage ?? "").split("/")[0] ?? "");
      if (b === null) return { ...none("a container's memory could not be read"), totalBytes: total };
      used += b;
    }
    const estimate = used / envs.size;
    const fits = used + estimate <= total * (1 - ENGINE_RESERVE);
    const mib = (n: number): string => `${Math.round(n / 1024 ** 2)} MiB`;
    return {
      verdict: fits ? "go" : "hold",
      reason: fits ? "fits" : `the engine has ${mib(total)}; ${envs.size} environment(s) use ${mib(used)} and one more needs about ${mib(estimate)}, past the ${ENGINE_RESERVE * 100} % it keeps free`,
      totalBytes: total,
      usedBytes: used,
      estimateBytes: estimate,
      running: envs.size,
    };
  } catch {
    return none("the engine does not answer");
  }
}

/** Both readings together: hold when either holds (a shadow verdict file never holds), else go when one says go. */
export async function capacityBeforeStart(env: Env, engine: Engine, now: Date): Promise<Capacity> {
  const machine = readMachine(env, now);
  const eng = await readEngine(engine);
  const reasons: string[] = [];
  if (machine.verdict === "hold" && machine.holds) reasons.push(`the machine holds new starts (${machine.reason})`);
  if (eng.verdict === "hold") reasons.push(eng.reason);
  const verdict: Verdict = reasons.length ? "hold" : machine.verdict === "go" || eng.verdict === "go" ? "go" : "unknown";
  return { verdict, reasons, machine, engine: eng };
}
