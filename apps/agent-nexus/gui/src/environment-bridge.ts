/**
 * The window side of the environment bridge (road-to-environments-started-from-nexus 2.1, 2.4, 2.6). The calls are
 * ipc.ts's `environment*` (one `agent-nexus environment … --json` each); the views are packages/environment-ui's
 * (product D15). This module only reads answers: Nexus keeps nothing about an environment, every value on screen
 * comes from the last `status --json`.
 */

import { envKey, isRemote, readsContract, RUNNING_STATES, setEnvironmentUiLanguage, type ClockName, type EnvironmentRecord } from "@event4u/environment-ui";
import type { EnvironmentAnswer } from "./ipc.js";
import { getLang, subscribeLang, t } from "./i18n/index.js";

/** How far one Extend moves a running deadline: an hour, as the product's own window (AE gui `EXTEND_BY`). */
export const EXTEND_STEP = "1h";

/** One warning of `status --json` (AE contract § Warnings): a running clock close to its deadline. */
export interface StatusWarning {
  env: string;
  /** With `status --all-machines` (road-to-environments-wherever-they-run 1.4): the machine it runs on; absent or `local` is this one. */
  machine?: string;
  clock: ClockName;
  deadline: string;
  minutes: number;
  message: string;
}

export type EnvironmentView =
  | { kind: "loading" }
  /** Agent Environment is not installed: the window shows the install hint and nothing else. */
  | { kind: "absent" }
  /** This Agent Nexus is older than its `environment` command (older-cli.ts). */
  | { kind: "lacking" }
  | { kind: "unavailable"; message: string }
  | { kind: "ok"; environments: EnvironmentRecord[]; warnings: StatusWarning[] };

const CLOCKS: readonly ClockName[] = ["lifetime", "retention", "share"];

function warningsOf(raw: unknown): StatusWarning[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((w): StatusWarning[] => {
    const o = (w ?? {}) as Record<string, unknown>;
    if (typeof o.env !== "string" || typeof o.deadline !== "string" || !CLOCKS.includes(o.clock as ClockName)) return [];
    return [{ env: o.env, ...(typeof o.machine === "string" ? { machine: o.machine } : {}), clock: o.clock as ClockName, deadline: o.deadline, minutes: typeof o.minutes === "number" ? o.minutes : 0, message: typeof o.message === "string" ? o.message : "" }];
  });
}

/** What one `environment status --json` answer means for the window. Pure. */
export function viewOf(answer: EnvironmentAnswer): EnvironmentView {
  if (!answer.ok) {
    if (answer.reason === "not-installed") return { kind: "absent" };
    if (answer.reason === "lacking") return { kind: "lacking" };
    return { kind: "unavailable", message: answer.message || answer.reason };
  }
  const v = answer.value;
  // Nexus answers `status` without the product as a success: `installed: false`, no environments.
  if (v.installed === false) return { kind: "absent" };
  if (!readsContract(v.contract)) return { kind: "unavailable", message: t("environments.error.contract") };
  if (!Array.isArray(v.environments)) return { kind: "unavailable", message: t("environments.error.unreadable") };
  const warnings = warningsOf(v.warnings);
  const environments = (v.environments as (EnvironmentRecord & { share?: { by?: unknown } | null })[]).map((e) => ({
    ...e,
    // Who shared is the record's `share.by` (AE contract § Sharing); the views read `bind.sharedBy`.
    bind: { ...e.bind, sharedBy: e.bind?.sharedBy ?? (typeof e.share?.by === "string" ? e.share.by : null) },
    // The same id may run on two machines: a warning belongs to the environment of its own machine.
    warnings: warnings.filter((w) => envKey({ id: w.env, machine: w.machine }) === envKey(e)).map((w) => ({ clock: w.clock, deadline: w.deadline })),
  }));
  return { kind: "ok", environments, warnings };
}

/** A folder as a comparable key, no trailing slash. A Windows-shaped path (a drive, or a UNC `\\\\server`) gets
 *  forward slashes and no case; any other path is kept as written, where a backslash is part of a name. Pure. */
export function pathKey(dir: string): string {
  const windows = /^[A-Za-z]:[\\/]/.test(dir) || /^[\\/]{2}[^\\/]/.test(dir);
  if (!windows) return dir.length > 1 ? dir.replace(/\/+$/, "") : dir;
  return dir.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** The folders of an environment on this machine; one on another machine has its trees there, never a folder here. */
function dirsOf(e: EnvironmentRecord): string[] {
  if (isRemote(e)) return [];
  return Object.values(e.trees ?? {}).map((t) => pathKey(t.dir));
}

/** The environment with a part in exactly this folder; a running one before a stopped one. Pure. */
export function envForDir(envs: readonly EnvironmentRecord[], dir: string | null | undefined): EnvironmentRecord | null {
  if (!dir) return null;
  const key = pathKey(dir);
  const hits = envs.filter((e) => dirsOf(e).includes(key));
  return hits.find((e) => RUNNING_STATES.includes(e.state)) ?? hits[0] ?? null;
}

/** The environment with a part in this folder or holding it (a session runs in a folder of a tree); running first. Pure. */
export function envForPlace(envs: readonly EnvironmentRecord[], cwd: string | null | undefined): EnvironmentRecord | null {
  if (!cwd) return null;
  const key = pathKey(cwd);
  const hits = envs.filter((e) => dirsOf(e).some((d) => key === d || key.startsWith(`${d}/`)));
  return hits.find((e) => RUNNING_STATES.includes(e.state)) ?? hits[0] ?? null;
}

/** The environments with a part in or under one of these folders (a project's members). Pure. */
export function envsInFolders(envs: readonly EnvironmentRecord[], folders: readonly string[]): EnvironmentRecord[] {
  // A member's trees live under it (`.worktrees/`, `.claude/worktrees/`) or beside it (`<main>.worktrees/`, Nexus before
  // ADR-012; src/worktrees.ts).
  const roots = folders.map(pathKey);
  return envs.filter((e) => dirsOf(e).some((d) => roots.some((r) => d === r || d.startsWith(`${r}/`) || d.startsWith(`${r}.worktrees/`))));
}

export const warningKey = (w: Pick<StatusWarning, "env" | "machine" | "clock" | "deadline">): string => `${envKey({ id: w.env, machine: w.machine })}\u0000${w.clock}\u0000${w.deadline}`;

/** The warnings not shown yet, each once per environment, clock and deadline; marks them as shown. */
export function freshWarnings(warnings: readonly StatusWarning[], seen: Set<string>): StatusWarning[] {
  const out: StatusWarning[] = [];
  for (const w of warnings) {
    const k = warningKey(w);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(w);
  }
  return out;
}

/** The environment views speak the window's language and follow it when it changes; returns the unsubscribe. */
export function followNexusLanguage(): () => void {
  setEnvironmentUiLanguage(getLang());
  return subscribeLang(() => setEnvironmentUiLanguage(getLang()));
}
