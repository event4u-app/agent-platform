/** Shapes of the v3 CLI reads (`--json`), as the adapter consumes them. Every
 *  parser here takes unknown input and returns a safe value: an unknown field
 *  is ignored, a missing one becomes empty. */

import type { DoneItem } from "../overlays.js";
import { CAPABILITIES, parseCapabilities, supports, type Capabilities, type Capability } from "../../../../src/protocol/messages.js";

export interface EngineHealth {
  running: boolean;
  reason: string | null;
  hostedRunning: number;
  /** The background service runs another Agent Nexus or Agent Switch install, so a restart there cannot start this engine. */
  elsewhere?: true;
  /** The running engine's protocol, as the CLI printed it. */
  protocol?: number;
  /** What the running engine says it can do; null from an engine that predates the map.
   *  Absent when the CLI did not print the field (a CLI from before it, older-cli.ts). */
  capabilities?: Capabilities | null;
}

export interface HostedRow {
  key: string;
  provider: string;
  account: string;
  sessionId: string;
  cwd: string;
  startedAt: string;
  alive: boolean;
  /** Its window waits for a chat (the program is stopped until the terminal view is back). */
  parked: boolean;
}

export interface HostList {
  mode: "persistent" | "ephemeral";
  hosted: HostedRow[];
}

export interface PrFacts {
  number: number;
  url: string;
  lifecycle: string;
  mergeable: string;
  review: string;
  ci: string;
  failingChecks: string[];
}

export interface PrStatus {
  problem: { message: string; fix: string } | null;
  /** By session key. */
  byKey: Record<string, PrFacts[]>;
}

export interface OpenTargetsGlobal {
  default: string | null;
  perRepo: Record<string, string>;
  lastUsed: string | null;
  targets: { target: string; label: string; kind: "editor" | "files" | "terminal"; installed: boolean; app?: string | null; launcher?: string | null }[];
  /** The terminal app "Terminal" opens; null when none is installed. */
  terminal: string | null;
  /** Every terminal this platform knows. */
  terminals: { id: string; name: string; installed: boolean }[];
}

export type KeptState = { state: "kept"; bytes: number } | { state: "at-risk"; daysLeft: number } | { state: "lost" };

export interface LibraryEntryRow {
  key: string;
  name: string | null;
  tags: string[];
  pinned: boolean;
  archived: boolean;
  autoKept: boolean;
  summary: string | null;
  cwd: string | null;
  branch: string | null;
  pr: { number: number; lifecycle: string } | null;
  lastMs: number;
  kept: KeptState;
  canResume: boolean;
}

export interface LibraryList {
  autoKeep: boolean;
  vaultBytes: number;
  entries: LibraryEntryRow[];
}

export interface HistoryRow extends DoneItem {
  kind: string;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

export function parseEngine(v: unknown): EngineHealth {
  const o = obj(v);
  return {
    running: o.running === true,
    reason: str(o.reason),
    hostedRunning: num(o.hostedRunning),
    ...(o.service === "other-cli" ? { elsewhere: true as const } : {}),
    ...(typeof o.protocol === "number" ? { protocol: o.protocol } : {}),
    ...("capabilities" in o ? { capabilities: parseCapabilities(o) } : {}),
  };
}

/** What the running engine cannot do of what this app's CLI expects, as `capabilityNote` says
 *  it in the CLI: `missing: null` when the engine predates the map, the missing keys in catalog
 *  order otherwise; null when it can do all of it or is not running. A CLI that did not print
 *  `capabilities` is older than the map itself, so its own engine is the one it expects and the
 *  window cannot tell more: no shortfall (what such a CLI lacks is older-cli.ts's to say). Pure. */
export function engineShortfall(e: EngineHealth): { missing: Capability[] | null } | null {
  if (!e.running || e.capabilities === undefined) return null;
  if (e.capabilities === null) return { missing: null };
  const missing = (Object.keys(CAPABILITIES) as Capability[]).filter((k) => supports(e.capabilities, k) !== "supported");
  return missing.length ? { missing } : null;
}

export function parseHostList(v: unknown): HostList {
  const o = obj(v);
  const hosted = arr(o.hosted)
    .map(obj)
    .filter((h) => typeof h.key === "string")
    .map((h) => ({
      key: h.key as string,
      provider: str(h.provider) ?? "",
      account: str(h.account) ?? "",
      sessionId: str(h.sessionId) ?? "",
      cwd: str(h.cwd) ?? "",
      startedAt: str(h.startedAt) ?? "",
      alive: h.alive === true,
      parked: h.parked === true,
    }));
  return { mode: o.mode === "persistent" ? "persistent" : "ephemeral", hosted };
}

export function parsePr(v: unknown): PrFacts | null {
  const p = obj(v);
  if (typeof p.number !== "number") return null;
  return {
    number: p.number,
    url: str(p.url) ?? "",
    lifecycle: str(p.lifecycle) ?? "UNKNOWN",
    mergeable: str(p.mergeable) ?? "UNKNOWN",
    review: str(p.review) ?? "NONE",
    ci: str(p.ci) ?? "UNKNOWN",
    failingChecks: arr(p.failingChecks).filter((c): c is string => typeof c === "string"),
  };
}

export function parsePrStatus(v: unknown): PrStatus {
  const o = obj(v);
  const pb = obj(o.problem);
  const byKey: Record<string, PrFacts[]> = {};
  for (const s of arr(o.sessions).map(obj)) {
    if (typeof s.key !== "string") continue;
    byKey[s.key] = arr(s.prs).map(parsePr).filter((p): p is PrFacts => p !== null);
  }
  return { problem: typeof pb.message === "string" ? { message: pb.message, fix: str(pb.fix) ?? "" } : null, byKey };
}

export function parseOpenTargets(v: unknown): OpenTargetsGlobal {
  const o = obj(v);
  const kinds = new Set(["editor", "files", "terminal"]);
  const perRepo: Record<string, string> = {};
  for (const [k, t] of Object.entries(obj(o.perRepo))) if (typeof t === "string") perRepo[k] = t;
  return {
    default: str(o.default),
    perRepo,
    lastUsed: str(o.lastUsed),
    targets: arr(o.targets)
      .map(obj)
      .filter((t) => typeof t.target === "string" && kinds.has(t.kind as string))
      .map((t) => ({ target: t.target as string, label: str(t.label) ?? (t.target as string), kind: t.kind as "editor" | "files" | "terminal", installed: t.installed === true, app: str(t.app), launcher: str(t.launcher) })),
    terminal: str(o.terminal),
    terminals: arr(o.terminals)
      .map(obj)
      .filter((t) => typeof t.id === "string" && /^[a-z0-9-]+$/.test(t.id as string))
      .map((t) => ({ id: t.id as string, name: str(t.name) ?? (t.id as string), installed: t.installed === true })),
  };
}

function parseKept(v: unknown): KeptState {
  const k = obj(v);
  if (k.state === "kept") return { state: "kept", bytes: num(k.bytes) };
  if (k.state === "at-risk") return { state: "at-risk", daysLeft: num(k.daysLeft) };
  return { state: "lost" };
}

export function parseLibrary(v: unknown): LibraryList {
  const o = obj(v);
  return {
    autoKeep: o.autoKeep !== false,
    vaultBytes: num(o.vaultBytes),
    entries: arr(o.entries)
      .map(obj)
      .filter((e) => typeof e.key === "string")
      .map((e) => {
        const pr = obj(e.pr);
        return {
          key: e.key as string,
          name: str(e.name),
          tags: arr(e.tags).filter((t): t is string => typeof t === "string"),
          pinned: e.pinned === true,
          archived: e.archived === true,
          autoKept: e.autoKept === true,
          summary: str(e.summary),
          cwd: str(e.cwd),
          branch: str(e.branch),
          pr: typeof pr.number === "number" ? { number: pr.number, lifecycle: str(pr.lifecycle) ?? "UNKNOWN" } : null,
          lastMs: num(e.lastMs),
          kept: parseKept(e.kept),
          canResume: e.canResume === true,
        };
      }),
  };
}

export function parseChanges(v: unknown): { status: "A" | "M" | "D" | "R" | "?"; path: string; added: number; removed: number }[] {
  const st = new Set(["A", "M", "D", "R", "?"]);
  return arr(obj(v).files)
    .map(obj)
    .filter((f) => typeof f.path === "string" && st.has(f.status as string))
    .map((f) => ({ status: f.status as "A" | "M" | "D" | "R" | "?", path: f.path as string, added: num(f.added), removed: num(f.removed) }));
}

/** The rest of `changes <session> --json`: where the changes come from, the Shelf, the stashes. */
export interface ChangesExtra {
  source: { kind: "git" } | { kind: "local"; snapshot: number | null };
  shelves: { id: string; message: string; created: number; kind: "git" | "local"; full: boolean; files: number }[];
  stashes: { ref: string; message: string; branch: string | null; created: number; files: number }[];
}

export function parseChangesExtra(v: unknown): ChangesExtra {
  const o = obj(v);
  const src = obj(o.source);
  const source: ChangesExtra["source"] = src.kind === "local" ? { kind: "local", snapshot: typeof src.snapshot === "number" ? src.snapshot : null } : { kind: "git" };
  const shelves = arr(o.shelves)
    .map(obj)
    .filter((e) => typeof e.id === "string")
    .map((e) => ({ id: e.id as string, message: str(e.message) ?? "", created: num(e.created), kind: e.kind === "local" ? ("local" as const) : ("git" as const), full: e.full === true, files: num(e.files) }));
  const stashes = arr(o.stashes)
    .map(obj)
    .filter((e) => typeof e.ref === "string")
    .map((e) => ({ ref: e.ref as string, message: str(e.message) ?? "", branch: str(e.branch) ?? null, created: num(e.created), files: num(e.files) }));
  return { source, shelves, stashes };
}

export function parseHistory(v: unknown): HistoryRow[] {
  return arr(v)
    .map(obj)
    .filter((h) => typeof h.id === "string" && typeof h.doneAt === "string")
    .map((h) => ({ id: h.id as string, kind: str(h.kind) ?? "", who: str(h.who) ?? "", what: str(h.what) ?? "", doneAt: h.doneAt as string, ...(typeof h.session === "string" ? { session: h.session } : {}) }));
}

export interface AgentInfo {
  id: string;
  name: string;
  binary: string;
  cls: "deep" | "acp" | "terminal";
  enabled: boolean;
  builtin: boolean;
  version: string | null;
  local: { runner: string; model: string } | null;
}

export interface AgentSuggestion {
  id: string;
  name: string;
  licence: string;
  install: string[];
}

export interface AgentsList {
  agents: AgentInfo[];
  suggestions: AgentSuggestion[];
}

/** `agents --json`. A row without an id or a known class is dropped. */
export function parseAgents(v: unknown): AgentsList {
  const o = obj(v);
  const classes = new Set(["deep", "acp", "terminal"]);
  const local = (l: unknown) => {
    const x = obj(l);
    return typeof x.runner === "string" && typeof x.model === "string" ? { runner: x.runner, model: x.model } : null;
  };
  return {
    agents: arr(o.agents)
      .map(obj)
      .filter((a) => typeof a.id === "string" && classes.has(a.cls as string))
      .map((a) => ({ id: a.id as string, name: str(a.name) ?? (a.id as string), binary: str(a.binary) ?? "", cls: a.cls as AgentInfo["cls"], enabled: a.enabled !== false, builtin: a.builtin === true, version: str(a.version), local: local(a.localMarker) })),
    suggestions: arr(o.suggestions)
      .map(obj)
      .filter((x) => typeof x.id === "string")
      .map((x) => ({ id: x.id as string, name: str(x.name) ?? (x.id as string), licence: str(x.licence) ?? "", install: arr(x.install).filter((w): w is string => typeof w === "string") })),
  };
}

/** One SSH door (`remote door …`, voice roadmap 6.3): a device key forced to `remote rpc --door <name>.<id>`. */
export interface RemoteDoor {
  name: string;
  scopes: string[];
  titles: boolean;
  createdAt: string;
}

/** What a door with the `start` scope may start; every switch off until turned on (OQ-V1). */
export interface RemoteStartState {
  projects: string[];
  productionProjects: string[];
  production: boolean;
  unknown: boolean;
  elevated: boolean;
}

export interface RemoteState {
  remoteControlAccounts: string[];
  ssh: boolean;
  /** A paired machine's clip may be typed as a draft into an empty input line of a session hosted here. */
  clipDrafts: boolean;
  doors: RemoteDoor[];
  start: RemoteStartState;
  /** How many remote requests were refused since the notes were cleared. */
  refused: number;
}

const strings = (v: unknown): string[] => arr(v).filter((a): a is string => typeof a === "string");

/** `remote --json`. Anything unreadable reads as off; a readout without doors reads as none (older-cli.ts). */
export function parseRemote(v: unknown): RemoteState {
  const o = obj(v);
  const st = obj(o.start);
  const doors = arr(o.doors).flatMap((d): RemoteDoor[] => {
    const x = obj(d);
    return typeof x.name === "string" ? [{ name: x.name, scopes: strings(x.scopes), titles: x.titles === true, createdAt: typeof x.createdAt === "string" ? x.createdAt : "" }] : [];
  });
  return {
    remoteControlAccounts: strings(o.remoteControlAccounts),
    ssh: o.ssh === true,
    clipDrafts: o.clipDrafts === true,
    doors,
    start: { projects: strings(st.projects), productionProjects: strings(st.productionProjects), production: st.production === true, unknown: st.unknown === true, elevated: st.elevated === true },
    refused: arr(o.notes).length,
  };
}
