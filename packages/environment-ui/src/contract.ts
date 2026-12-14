// The shapes agent-environment prints with --json (contract 2,
// apps/agent-environment/docs/contracts/environment.md), mirrored as types so
// this package needs none of the CLI's code. Fields a later phase of the
// product adds are optional here; a window reads what is there.

/** The contract this package speaks; 2 adds `sources`, `reachable` and `verified` to a record. */
export const CONTRACT = 2;
/** The answers a window reads: 1 lacks the three statements, every other field is the same. */
export const CONTRACTS_READ: readonly number[] = [1, 2];
/** Whether a window reads an answer of this contract. */
export const readsContract = (contract: unknown): boolean => CONTRACTS_READ.includes(contract as number);

export type ClockName = "lifetime" | "retention" | "share";
export type ClockSource = "flag" | "manifest" | "setting" | "built-in";

export interface Clock {
  /** A duration (30m, 8h, 7d), never, or an ISO time. */
  value: string;
  source: ClockSource;
  deadline: string | null;
}

export type EnvState = "starting" | "ready" | "degraded" | "failed" | "stopped" | "parked";
export const RUNNING_STATES: readonly EnvState[] = ["starting", "ready", "degraded"];

export interface LinkResult {
  from: string;
  to: string;
  ok: boolean | null;
  detail: string;
}

/** Where a repository's tree came from: given at start, its own tree, or the main checkout. */
export type TreeOrigin = "flag" | "tree" | "main";

/** One repository of the source record (road-to-an-environment-that-says-what-it-runs 1.2). */
export interface RepositorySource {
  repository: string;
  path: string;
  origin: TreeOrigin;
  /** null: not a Git tree, or Git could not read it. */
  head: string | null;
  dirty: boolean | null;
  role: "required" | "dependency";
}

/** One built service: what its image was built from and the image the container runs (1.3). */
export interface BuildSource {
  service: string;
  dockerfile?: string;
  dockerfileDigest: string | null;
  lockfiles: Record<string, string>;
  image: string | null;
}

/** What an environment runs: the trees asked for, the folders mapped in, what was built. */
export interface SourceRecord {
  repositories: RepositorySource[];
  mounts?: unknown[];
  builds?: BuildSource[];
  plannedAt: string;
}

/** One statement with when it was made and why (2.2). */
export interface Statement {
  ok: boolean;
  at: string;
  detail: string;
}

/** One check the project names, as the last reading found it. */
export interface CheckResult {
  path: string;
  required: boolean;
  ok: boolean;
  status: number | null;
  detail: string;
}

/** Every required check passed, with each check's result. */
export interface Verified extends Statement {
  checks: CheckResult[];
}

/** A warning before a clock strikes (roadmap 3.5). */
export interface EnvWarning {
  clock: ClockName;
  deadline: string;
}

export interface EnvironmentRecord {
  schema: 1;
  id: string;
  project: string;
  tree: string;
  slot: number;
  port: number;
  composeProject: string;
  manifest: string;
  url: string;
  state: EnvState;
  reason: string | null;
  trees: Record<string, { dir: string; source: "flag" | "tree" | "main" }>;
  clocks: Record<ClockName, Clock>;
  databases: { name: string; database: string; engine: string; server: string }[];
  secretKeys: string[];
  links: LinkResult[];
  /** Each switch with its state: `on`/`off`, or a named one (`watch`, `shared`). */
  switches: Record<string, string>;
  /** Where the gateway listens; `sharedBy` arrives with sharing (roadmap 8.5). */
  bind: { address: string; shared: boolean; sharedBy?: string | null };
  op: string | null;
  created: string;
  updated: string;
  /** The values each switch takes, with `status --services` (null when not live). */
  switchValues?: Record<string, string[]> | null;
  /** With `status --services`. */
  services?: { service: string; state: string; health: string | null }[];
  warnings?: EnvWarning[];
  /** The expected memory of a running environment, when the product reports it. */
  weight?: { memoryMiB: number } | null;
  /** Where it runs, from `status --all-machines` (road-to-environments-wherever-they-run 1.4); `local` is this machine. */
  machine?: string;
  /** Contract 2: the trees, folders and builds it runs; absent in a record of contract 1. */
  sources?: SourceRecord;
  /** Contract 2: whether every link and the gateway answered at the last reading. */
  reachable?: Statement;
  /** Contract 2: the project's own checks; null when the manifest names none ("not checked"), absent in an older record. */
  verified?: Verified | null;
}

/** Where a machine stands (wherever-they-run 1.1). */
export type MachineTier = "own-site" | "own-remote" | "rented";
export const MACHINE_TIERS: readonly MachineTier[] = ["own-site", "own-remote", "rented"];
/** The name the CLI takes for this machine itself. */
export const LOCAL_MACHINE = "local";

/** One machine of `machine list --json` (with `--reach`, also whether it answered). */
export interface MachineRecord {
  name: string;
  tier: MachineTier;
  ssh: string;
  installed: { version: string; home: string } | null;
  simulated: { on: string; memory: string | null; cpus: string | null } | null;
  reachable?: boolean;
  memoryMiB?: number | null;
  reason?: string | null;
}

/** One machine read by `status --all-machines`. */
export interface MachineReading {
  machine: string;
  tier: string;
  answered: boolean;
  reason: string | null;
}

/** A key that tells environments apart across machines: the same id may run on two of them. */
export function envKey(e: Pick<EnvironmentRecord, "id" | "machine">): string {
  return e.machine && e.machine !== LOCAL_MACHINE ? `${e.machine}/${e.id}` : e.id;
}

/** Whether an environment runs on another machine than this one. */
export const isRemote = (e: Pick<EnvironmentRecord, "machine">): boolean => !!e.machine && e.machine !== LOCAL_MACHINE;

export type SettingKey = ClockName | "warning";
export const SETTING_KEYS: readonly SettingKey[] = ["lifetime", "retention", "share", "warning"];

/** The global defaults (roadmap 3.2): each value with where it came from. */
export type EnvironmentSettings = Record<SettingKey, { value: string; source: "setting" | "built-in" }>;

export const BUILT_IN_SETTINGS: EnvironmentSettings = {
  lifetime: { value: "8h", source: "built-in" },
  retention: { value: "7d", source: "built-in" },
  share: { value: "2h", source: "built-in" },
  warning: { value: "15m", source: "built-in" },
};

export class ContractError extends Error {}

function answerOf(text: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ContractError("not a JSON answer");
  }
  if (typeof data !== "object" || data === null) throw new ContractError("not a JSON object");
  const o = data as Record<string, unknown>;
  if (!readsContract(o.contract)) throw new ContractError(`contract ${String(o.contract)}, this window reads ${CONTRACTS_READ.join(" and ")}`);
  return o;
}

/** The environments of `status --json`; an error answer or another contract throws. */
export function parseStatus(text: string): EnvironmentRecord[] {
  const o = answerOf(text);
  if (o.error) throw new ContractError(String((o.error as { message?: unknown }).message ?? "error"));
  if (Array.isArray(o.environments)) return o.environments as EnvironmentRecord[];
  if (o.environment && typeof o.environment === "object") return [o.environment as EnvironmentRecord];
  throw new ContractError("no environments in the answer");
}

/** The machines of `machine list --json`; fields the answer lacks read as absent. */
export function parseMachines(text: string): MachineRecord[] {
  const o = answerOf(text);
  if (o.error) throw new ContractError(String((o.error as { message?: unknown }).message ?? "error"));
  if (!Array.isArray(o.machines)) throw new ContractError("no machines in the answer");
  return (o.machines as Record<string, unknown>[]).map((m) => {
    const inst = m.installed as { version?: unknown; home?: unknown } | null | undefined;
    const sim = m.simulated as { on?: unknown; memory?: unknown; cpus?: unknown } | null | undefined;
    return {
      name: String(m.name),
      tier: (MACHINE_TIERS as readonly string[]).includes(m.tier as string) ? (m.tier as MachineTier) : "rented",
      ssh: String(m.ssh ?? ""),
      installed: inst ? { version: String(inst.version ?? ""), home: String(inst.home ?? "") } : null,
      simulated: sim ? { on: String(sim.on ?? ""), memory: typeof sim.memory === "string" ? sim.memory : null, cpus: typeof sim.cpus === "string" ? sim.cpus : null } : null,
      ...(typeof m.reachable === "boolean" ? { reachable: m.reachable } : {}),
      ...(m.memoryMiB !== undefined ? { memoryMiB: typeof m.memoryMiB === "number" ? m.memoryMiB : null } : {}),
      ...(m.reason !== undefined ? { reason: typeof m.reason === "string" ? m.reason : null } : {}),
    };
  });
}

/** `status --all-machines --json`: every machine's environments, each with its machine, and which machines answered. */
export function parseAllStatus(text: string): { environments: EnvironmentRecord[]; machines: MachineReading[] } {
  const o = answerOf(text);
  if (o.error) throw new ContractError(String((o.error as { message?: unknown }).message ?? "error"));
  if (!Array.isArray(o.environments)) throw new ContractError("no environments in the answer");
  const machines = Array.isArray(o.machines) ? (o.machines as MachineReading[]) : [];
  return { environments: o.environments as EnvironmentRecord[], machines };
}

/** The `machine.default` row of `settings --json`; `local` when it is not there. */
export function defaultMachineOf(text: string): string {
  const o = answerOf(text);
  const row = Array.isArray(o.settings) ? (o.settings as { key?: unknown; value?: unknown }[]).find((r) => r?.key === "machine.default") : undefined;
  return typeof row?.value === "string" && row.value !== "" ? row.value : LOCAL_MACHINE;
}

/** The settings of `settings --json`; a key the answer lacks keeps its built-in value. */
export function parseSettings(text: string): EnvironmentSettings {
  const o = answerOf(text);
  if (o.error) throw new ContractError(String((o.error as { message?: unknown }).message ?? "error"));
  // The CLI answers a row per key (`{key: "clock.lifetime", value, source}`); an
  // object keyed by name is read too.
  const raw: Record<string, unknown> = Array.isArray(o.settings)
    ? Object.fromEntries((o.settings as { key?: unknown }[]).filter((r) => typeof r?.key === "string" && (r.key as string).startsWith("clock.")).map((r) => [(r.key as string).slice("clock.".length), r]))
    : ((o.settings ?? {}) as Record<string, unknown>);
  const out: EnvironmentSettings = { ...BUILT_IN_SETTINGS };
  for (const k of SETTING_KEYS) {
    const v = raw[k];
    if (typeof v === "string") out[k] = { value: v, source: "setting" };
    else if (v && typeof v === "object" && typeof (v as { value?: unknown }).value === "string") {
      const s = v as { value: string; source?: unknown };
      out[k] = { value: s.value, source: s.source === "setting" ? "setting" : "built-in" };
    }
  }
  return out;
}

/** The message of an error answer (`{error: {exit, message}}`), or null. */
export function errorOf(text: string): string | null {
  try {
    const o = JSON.parse(text) as { error?: { message?: unknown } };
    return o.error && typeof o.error.message === "string" ? o.error.message : null;
  } catch {
    return null;
  }
}

/** What a new share hands out, once: the address, the sign-in and when it ends (`share --json`). */
export interface ShareCredential {
  url: string;
  user: string;
  password: string;
  until: string;
}

/** The credential in a successful `share` answer; null when the answer carries none (a lengthening, or an older product). */
export function shareCredentialOf(value: Record<string, unknown>): ShareCredential | null {
  const { url, user, password, until } = value;
  if (typeof url !== "string" || typeof user !== "string" || typeof password !== "string" || typeof until !== "string") return null;
  return { url, user, password, until };
}

/**
 * One service alias that more than one Compose project (or a container started by hand) answers to on one network
 * (road-to-environments-that-leave-the-project-untouched 3.3, U-D2). Engine names only, never a folder or a detail text.
 */
export interface AliasCollision {
  alias: string;
  network: string;
  /** The holders: Compose project names, `container <name>` for one outside every Compose project. */
  projects: string[];
  services: string[];
}

/** What a window knows of the collision check for one environment: still reading, could not read, or read (on or off). */
export type CollisionReading = { kind: "reading" } | { kind: "failed" } | { kind: "read"; check: "on" | "off"; collisions: AliasCollision[] };

/** An engine name (network, alias, Compose project, container, service), with the `container ` prefix the product writes. */
const ENGINE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,199}$/;
const MAX_COLLISIONS = 50;
const engineNames = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && ENGINE_NAME.test(x)) : []);

/**
 * The reading of a `doctor --collisions --json` answer for `envId`: the `alias-collision` findings it is among. Doctor
 * exits 1 on a finding, so the caller passes the parsed answer whatever the exit; an answer without the check's state,
 * or one naming an engine it could not read, is a failed reading, never a clean one. Pure.
 */
export function collisionReadingOf(json: unknown, envId: string): CollisionReading {
  if (!json || typeof json !== "object" || Array.isArray(json)) return { kind: "failed" };
  const o = json as { collisions?: unknown; engine?: unknown; findings?: unknown };
  if ((o.collisions !== "on" && o.collisions !== "off") || (o.engine !== null && o.engine !== undefined)) return { kind: "failed" };
  if (o.collisions === "off") return { kind: "read", check: "off", collisions: [] };
  // A check that was on answers with its findings; without the list it is no clean result.
  if (!Array.isArray(o.findings)) return { kind: "failed" };
  const out: AliasCollision[] = [];
  for (const raw of o.findings) {
    if (!raw || typeof raw !== "object") continue;
    const f = raw as Record<string, unknown>;
    if (f.check !== "alias-collision" || !Array.isArray(f.environments) || !f.environments.includes(envId)) continue;
    if (typeof f.alias !== "string" || !ENGINE_NAME.test(f.alias) || typeof f.network !== "string" || !ENGINE_NAME.test(f.network)) continue;
    out.push({ alias: f.alias, network: f.network, projects: engineNames(f.projects), services: engineNames(f.services) });
    if (out.length >= MAX_COLLISIONS) break;
  }
  return { kind: "read", check: "on", collisions: out };
}

/** The parts at either end of a link that did not answer at the last reading, once each, sorted: what `repair` is offered for. */
export function brokenLinkParts(env: Pick<EnvironmentRecord, "links">): string[] {
  const parts = new Set<string>();
  for (const l of env.links ?? []) if (l.ok === false) for (const p of [l.from, l.to]) if (p) parts.add(p);
  return [...parts].sort();
}
