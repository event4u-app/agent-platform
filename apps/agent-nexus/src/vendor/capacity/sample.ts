// Generated from packages/capacity by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * One reading of the machine (road-to-a-spawn-the-machine-can-carry 1.2,
 * docs/contracts/machine-capacity.md). Parsing is pure; everything the readers
 * touch — files, probe commands, `os` — comes in through {@link ReaderSources},
 * so a test feeds fixtures and nothing here reads the person's machine.
 *
 * A reading it cannot take stays null: an empty field is "not known", never a
 * guess, and the verdict reads a sample without a usable signal as `unknown`.
 */

import * as os from "node:os";
import * as fs from "node:fs";
import { Prober } from "./probe.js";

export type HostKind = "linux" | "wsl" | "darwin" | "win32" | "other";
export type PressureLevel = "normal" | "warn" | "critical";

export interface MemoryReading {
  availableBytes: number;
  totalBytes: number;
  /** Where the numbers came from; `cgroup`: the quota bounds both. */
  source: "meminfo" | "vm_stat" | "os" | "cgroup";
}

export interface CgroupReading {
  /** The binding `memory.max` from this group up to the root (least room); null: no memory limit anywhere. */
  memoryMaxBytes: number | null;
  memoryCurrentBytes: number | null;
  /** The tightest `cpu.max` from this group up to the root, as fractional cores (quota / period, at least 0.01); null: no CPU limit. */
  cpuQuotaCores: number | null;
  path: string;
}

export interface Sample {
  /** Epoch ms. */
  sampledAt: number;
  host: HostKind;
  memory: MemoryReading | null;
  cgroup: CgroupReading | null;
  /** Linux PSI `some avg10`, in percent. `source`: where the memory figure came from. */
  psi: { memorySome10: number | null; cpuSome10: number | null; source: "host" | "cgroup" } | null;
  /** macOS memory pressure level (`kern.memorystatus_vm_pressure_level`). */
  macPressure: PressureLevel | null;
  /** null where the load average does not say what it says elsewhere (WSL, Windows). */
  load: { avg1: number; cores: number; perCore: number } | null;
  cpu: "known" | "unknown";
}

export interface ReaderSources {
  platform: NodeJS.Platform;
  /** A file's text, or null when it is absent or unreadable. */
  readFile: (p: string) => string | null;
  /** A probe command's stdout, or null when it failed, hung or is backing off. */
  run: (cmd: string, args: readonly string[]) => Promise<string | null>;
  totalmem: () => number;
  freemem: () => number;
  loadavg: () => number[];
  cores: () => number;
  now: () => number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);
const numOrNull = (v: unknown): boolean => v === null || num(v);
const oneOf = (v: unknown, list: readonly unknown[]): boolean => list.includes(v);

/**
 * Whether `v` is a whole {@link Sample}: every field present, each of its kind or
 * null where the reading allows it. A record from another writer is read only
 * when it passes; anything less is no reading, never part of one.
 */
export function isSample(v: unknown): v is Sample {
  if (!isObj(v) || !num(v.sampledAt) || !oneOf(v.host, ["linux", "wsl", "darwin", "win32", "other"]) || !oneOf(v.cpu, ["known", "unknown"])) return false;
  const { memory, cgroup, psi, macPressure, load } = v;
  if (memory !== null && !(isObj(memory) && num(memory.availableBytes) && num(memory.totalBytes) && oneOf(memory.source, ["meminfo", "vm_stat", "os", "cgroup"]))) return false;
  if (cgroup !== null && !(isObj(cgroup) && numOrNull(cgroup.memoryMaxBytes) && numOrNull(cgroup.memoryCurrentBytes) && numOrNull(cgroup.cpuQuotaCores) && typeof cgroup.path === "string")) return false;
  if (psi !== null && !(isObj(psi) && numOrNull(psi.memorySome10) && numOrNull(psi.cpuSome10) && oneOf(psi.source, ["host", "cgroup"]))) return false;
  if (macPressure !== null && !oneOf(macPressure, ["normal", "warn", "critical"])) return false;
  if (load !== null && !(isObj(load) && num(load.avg1) && num(load.cores) && num(load.perCore))) return false;
  return true;
}

const lines = (text: string): string[] => text.split(/\r?\n/);

/** `some avg10=…` of a PSI file, in percent; null when there is none. Pure. */
export function parsePsi(text: string): { some10: number } | null {
  for (const l of lines(text)) {
    const m = /^some\s+avg10=(\d+(?:\.\d+)?)\b/.exec(l.trim());
    if (m) return { some10: Number(m[1]) };
  }
  return null;
}

/** MemTotal and MemAvailable of /proc/meminfo, in bytes; null without both. Pure. */
export function parseMeminfo(text: string): { totalBytes: number; availableBytes: number } | null {
  const kb = (key: string): number | null => {
    for (const l of lines(text)) {
      const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB\\s*$`).exec(l.trim());
      if (m) return Number(m[1]) * 1024;
    }
    return null;
  };
  const totalBytes = kb("MemTotal");
  const availableBytes = kb("MemAvailable");
  return totalBytes !== null && availableBytes !== null ? { totalBytes, availableBytes } : null;
}

/** A cgroup v2 byte file (`memory.max`, `memory.current`): bytes, or null for `max` or anything else. Pure. */
export function parseCgroupBytes(text: string | null): number | null {
  const t = text?.trim();
  return t && /^\d+$/.test(t) ? Number(t) : null;
}

/** `cpu.max` as cores: `200000 100000` → 2; `max …` or malformed → null. Pure. */
export function parseCpuMax(text: string | null): number | null {
  const m = /^(\d+)\s+(\d+)$/.exec(text?.trim() ?? "");
  return m && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : null;
}

/** The cgroup v2 path of `/proc/self/cgroup` (`0::/path`); null on v1 or without one. Pure. */
export function parseProcSelfCgroup(text: string | null): string | null {
  for (const l of lines(text ?? "")) {
    const m = /^0::(\/.*)$/.exec(l.trim());
    if (m) return m[1]!;
  }
  return null;
}

/** `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical. Pure. */
export function parsePressureLevel(text: string | null): PressureLevel | null {
  switch (text?.trim()) {
    case "1":
      return "normal";
    case "2":
      return "warn";
    case "4":
      return "critical";
    default:
      return null;
  }
}

/** Available bytes from `vm_stat`: free + speculative + inactive pages × the header's page size. Pure. */
export function parseVmStat(text: string): number | null {
  const size = /page size of (\d+) bytes/.exec(text);
  if (!size) return null;
  let pages = 0;
  let seen = 0;
  for (const l of lines(text)) {
    const m = /^Pages (free|speculative|inactive):\s+(\d+)\.?\s*$/.exec(l.trim());
    if (m) {
      pages += Number(m[2]);
      seen++;
    }
  }
  return seen ? pages * Number(size[1]) : null;
}

const isWsl = (version: string | null): boolean => !!version && /microsoft/i.test(version);

const CG = "/sys/fs/cgroup";
const join = (...p: string[]): string => p.join("/").replace(/\/+/g, "/");

/** Smallest quota as cores: a group with no CPU of its own still answers 0 for this one. */
const MIN_CORES = 0.01;

/**
 * The cgroup v2 limits that bind this process: walks from its own group up to the
 * mount's root, since a limit set on an ancestor binds every group below it.
 * Memory: the group with the least room (`memory.max` − its own `memory.current`).
 * CPU: the smallest `cpu.max` quota, as a fractional number of cores.
 */
function readCgroup(src: ReaderSources): { reading: CgroupReading; memDir: string | null; leafDir: string } | null {
  const rel = parseProcSelfCgroup(src.readFile("/proc/self/cgroup"));
  if (rel === null) return null;
  const parts = rel.split("/").filter(Boolean);
  // Inside a container the cgroup namespace makes its own group the mount's root, so the walk ends there too.
  const dirs: string[] = [];
  for (let i = parts.length; i >= 0; i--) dirs.push(join(CG, ...parts.slice(0, i)).replace(/\/$/, "") || CG);
  let mem: { max: number; current: number | null; room: number; dir: string } | null = null;
  let cpu: number | null = null;
  let leafDir: string | null = null;
  for (const dir of dirs) {
    const max = src.readFile(join(dir, "memory.max"));
    const cpuText = src.readFile(join(dir, "cpu.max"));
    if (max === null && cpuText === null) continue;
    leafDir ??= dir;
    const limit = parseCgroupBytes(max);
    if (limit !== null) {
      const current = parseCgroupBytes(src.readFile(join(dir, "memory.current")));
      const room = Math.max(0, limit - (current ?? 0));
      if (!mem || room < mem.room || (room === mem.room && limit < mem.max)) mem = { max: limit, current, room, dir };
    }
    const quota = parseCpuMax(cpuText);
    if (quota !== null && (cpu === null || quota < cpu)) cpu = quota;
  }
  if (leafDir === null || (mem === null && cpu === null)) return null;
  return {
    leafDir,
    memDir: mem?.dir ?? null,
    reading: { memoryMaxBytes: mem?.max ?? null, memoryCurrentBytes: mem?.current ?? null, cpuQuotaCores: cpu === null ? null : Math.max(MIN_CORES, cpu), path: rel },
  };
}

function readLinux(src: ReaderSources, wsl: boolean): Omit<Sample, "sampledAt"> {
  const mem = parseMeminfo(src.readFile("/proc/meminfo") ?? "");
  const cg = readCgroup(src);
  let memory: MemoryReading | null = mem ? { ...mem, source: "meminfo" } : null;
  const limit = cg?.reading.memoryMaxBytes ?? null;
  const used = cg?.reading.memoryCurrentBytes ?? null;
  if (limit !== null && used !== null) {
    const room = Math.max(0, limit - used);
    // The quota binds when it leaves less than the host does.
    if (!memory || room < memory.availableBytes) memory = { availableBytes: room, totalBytes: Math.min(limit, memory?.totalBytes ?? limit), source: "cgroup" };
  }
  // Confined by a memory limit, the group's own pressure is the one that matters.
  const cgMemPsi = cg?.memDir ? parsePsi(src.readFile(join(cg.memDir, "memory.pressure")) ?? "") : null;
  const hostMemPsi = parsePsi(src.readFile("/proc/pressure/memory") ?? "");
  const cpuPsi = (cg ? parsePsi(src.readFile(join(cg.leafDir, "cpu.pressure")) ?? "") : null) ?? parsePsi(src.readFile("/proc/pressure/cpu") ?? "");
  const memPsi = cgMemPsi ?? hostMemPsi;
  const psi = memPsi || cpuPsi ? { memorySome10: memPsi?.some10 ?? null, cpuSome10: cpuPsi?.some10 ?? null, source: cgMemPsi ? ("cgroup" as const) : ("host" as const) } : null;
  const quota = cg?.reading.cpuQuotaCores ?? null;
  // A quota of half a core is half a core: rounding it up would understate the load per core.
  const cores = quota !== null ? Math.max(MIN_CORES, Math.min(src.cores(), quota)) : Math.max(1, src.cores());
  // WSL's load average counts waits on the Windows side and says nothing about room here.
  const avg1 = src.loadavg()[0];
  const load = wsl || typeof avg1 !== "number" ? null : { avg1, cores, perCore: avg1 / cores };
  return { host: wsl ? "wsl" : "linux", memory, cgroup: cg?.reading ?? null, psi, macPressure: null, load, cpu: psi?.cpuSome10 != null || load ? "known" : "unknown" };
}

async function readMac(src: ReaderSources): Promise<Omit<Sample, "sampledAt">> {
  // `kern.memorystatus_vm_pressure_level` is the kernel's own level; `memory_pressure -Q` prints only a free percentage.
  const level = parsePressureLevel(await src.run("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]));
  const vm = await src.run("vm_stat", []);
  const available = vm === null ? null : parseVmStat(vm);
  const total = src.totalmem();
  const cores = Math.max(1, src.cores());
  const avg1 = src.loadavg()[0];
  return {
    host: "darwin",
    memory: available !== null && total > 0 ? { availableBytes: Math.min(available, total), totalBytes: total, source: "vm_stat" } : null,
    cgroup: null,
    psi: null,
    macPressure: level,
    load: typeof avg1 === "number" ? { avg1, cores, perCore: avg1 / cores } : null,
    cpu: typeof avg1 === "number" ? "known" : "unknown",
  };
}

function readOs(src: ReaderSources, host: HostKind, withLoad: boolean): Omit<Sample, "sampledAt"> {
  const total = src.totalmem();
  const cores = Math.max(1, src.cores());
  const avg1 = src.loadavg()[0];
  const load = withLoad && typeof avg1 === "number" ? { avg1, cores, perCore: avg1 / cores } : null;
  return { host, memory: total > 0 ? { availableBytes: src.freemem(), totalBytes: total, source: "os" } : null, cgroup: null, psi: null, macPressure: null, load, cpu: load ? "known" : "unknown" };
}

/** One reading through `src`. Never throws: what it cannot read stays null. */
export async function readSample(src: ReaderSources): Promise<Sample> {
  const sampledAt = src.now();
  let body: Omit<Sample, "sampledAt">;
  try {
    if (src.platform === "linux") body = readLinux(src, isWsl(src.readFile("/proc/version")));
    else if (src.platform === "darwin") body = await readMac(src);
    // Windows: available memory; the load average is always 0 there, so CPU is unknown.
    else if (src.platform === "win32") body = readOs(src, "win32", false);
    else body = readOs(src, "other", true);
  } catch {
    body = { host: "other", memory: null, cgroup: null, psi: null, macPressure: null, load: null, cpu: "unknown" };
  }
  return { sampledAt, ...body };
}

/** This machine's sources, with probe commands through one {@link Prober}. */
export function hostSources(prober: Prober = new Prober()): ReaderSources {
  return {
    platform: process.platform,
    readFile: (p) => {
      try {
        return fs.readFileSync(p, "utf8");
      } catch {
        return null;
      }
    },
    run: (cmd, args) => prober.run(cmd, args),
    totalmem: () => os.totalmem(),
    freemem: () => os.freemem(),
    loadavg: () => os.loadavg(),
    cores: () => (typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length),
    now: () => Date.now(),
  };
}
