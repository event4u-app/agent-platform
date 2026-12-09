/**
 * "Open in…" for a session (road-to-agent-switch-v3-central Phase 5, spec §7.7).
 *
 * Every target opens the session's worktree root (or one file in it) with the
 * tool's own launcher — never a URL scheme. Only the executables named below
 * are ever started, always with an argv, and only on a path that resolves
 * (symlinks included) inside the session's known folder. Targets that are not
 * installed are left out of the menu.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { openDirPlan, pickTerminal, terminalName, TERMINAL_IDS, type TerminalId } from "./terminals.js";

export type TargetId = "vscode" | "cursor" | "phpstorm" | "idea" | "finder" | "terminal";
export const TARGET_IDS: readonly TargetId[] = ["vscode", "cursor", "phpstorm", "idea", "finder", "terminal"];

interface Launcher {
  /** A launcher on PATH, tried first. */
  cli?: string;
  /** macOS app bundle names, tried with `open -a` when no CLI is on PATH. */
  macApps?: string[];
  label: string;
  kind: "editor" | "files" | "terminal";
}

const LAUNCHERS: Record<TargetId, Launcher> = {
  vscode: { cli: "code", macApps: ["Visual Studio Code"], label: "VS Code", kind: "editor" },
  cursor: { cli: "cursor", macApps: ["Cursor"], label: "Cursor", kind: "editor" },
  phpstorm: { cli: "phpstorm", macApps: ["PhpStorm"], label: "PhpStorm", kind: "editor" },
  idea: { cli: "idea", macApps: ["IntelliJ IDEA", "IntelliJ IDEA CE", "IntelliJ IDEA Ultimate"], label: "IntelliJ IDEA", kind: "editor" },
  finder: { label: process.platform === "darwin" ? "Finder" : process.platform === "win32" ? "Explorer" : "Files", kind: "files" },
  terminal: { macApps: ["Terminal"], label: "Terminal", kind: "terminal" },
};

export interface Env {
  platform: NodeJS.Platform;
  onPath(cmd: string): string | null;
  macApp(name: string): string | null;
}

export const realEnv: Env = {
  platform: process.platform,
  onPath(cmd) {
    const r = spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.split("\n")[0].trim() || null : null;
  },
  macApp(name) {
    for (const dir of ["/Applications", path.join(os.homedir(), "Applications"), "/Applications/JetBrains Toolbox"]) {
      const p = path.join(dir, `${name}.app`);
      if (fs.existsSync(p)) return p;
    }
    return null;
  },
};

export interface Plan {
  target: TargetId;
  program: string;
  args: string[];
}

export class OpenRefused extends Error {}

/**
 * The folder a target may open: the canonical path, which must sit inside `root`.
 * `wanted` is resolved as the file system resolves it: on POSIX `link/..` is the
 * parent of where the link points, so it is never collapsed by name first;
 * Windows collapses `..` by name itself (and knows drive-relative paths), so
 * there the lexical resolve is what the editor will open.
 */
export function confine(root: string, wanted: string = root, platform: NodeJS.Platform = process.platform): string {
  const r = fs.realpathSync.native(root);
  const asked = platform === "win32" ? path.resolve(r, wanted) : path.isAbsolute(wanted) ? wanted : `${r}${path.sep}${wanted}`;
  const w = fs.realpathSync.native(asked);
  const prefix = r.endsWith(path.sep) ? r : r + path.sep;
  if (w !== r && !w.startsWith(prefix)) throw new OpenRefused(`${wanted} is outside the session's folder`);
  return w;
}

/**
 * How to open `dir` (optionally `file` at `line`) with `target`, or null when
 * that target is not installed. Pure given `env`.
 */
export function plan(target: TargetId, dir: string, env: Env, file?: string, line?: number, terminal?: TerminalId | null): Plan | null {
  const l = LAUNCHERS[target];
  const at = file ? (line ? `${file}:${line}` : file) : null;
  if (target === "finder") {
    if (env.platform === "darwin") return { target, program: "open", args: file ? ["-R", file] : [dir] };
    if (env.platform === "win32") return { target, program: "explorer.exe", args: [file ? `/select,${file}` : dir] };
    return env.onPath("xdg-open") ? { target, program: "xdg-open", args: [dir] } : null;
  }
  if (target === "terminal") {
    // The terminal chosen in Settings › Open in, else the platform's first installed one.
    const id = pickTerminal(terminal, env);
    const p = id ? openDirPlan(id, dir, env) : null;
    return p ? { target, ...p } : null;
  }
  const cli = l.cli ? env.onPath(l.cli) : null;
  if (cli) {
    if (target === "vscode" || target === "cursor") return { target, program: cli, args: at ? [dir, "-g", at] : [dir] };
    return { target, program: cli, args: file && line ? [dir, "--line", String(line), file] : file ? [dir, file] : [dir] };
  }
  if (env.platform === "darwin") {
    const vsLike = target === "vscode" || target === "cursor";
    // VS Code and Cursor take `dir -g file:line` after --args, as their CLI does; the JetBrains apps `--line N file`.
    const tail = vsLike ? (at ? [dir, "-g", at] : [dir]) : file && line ? ["--line", String(line), file] : [dir];
    for (const name of l.macApps ?? []) {
      if (env.macApp(name)) return { target, program: "open", args: ["-na", name, "--args", ...tail] };
    }
  }
  return null;
}

export interface MenuEntry {
  target: TargetId;
  label: string;
  kind: Launcher["kind"];
  installed: boolean;
  /** The app bundle found for it (macOS), or null. */
  app: string | null;
  /** Its launcher on PATH, or null. */
  launcher: string | null;
}

/** Where a target was found: its app bundle and its launcher. System targets name nothing. Pure given `env`. */
export function locate(target: TargetId, env: Env): { app: string | null; launcher: string | null } {
  const l = LAUNCHERS[target];
  if (target === "finder" || target === "terminal") return { app: null, launcher: null };
  const launcher = l.cli ? env.onPath(l.cli) : null;
  let app: string | null = null;
  if (env.platform === "darwin") for (const name of l.macApps ?? []) if ((app = env.macApp(name))) break;
  return { app, launcher };
}

/** Every target with whether it can open here, and where it was found. The
 *  terminal entry carries the name of the terminal it opens. Pure given `env`. */
export function menu(env: Env, dir = "/", terminal?: TerminalId | null): MenuEntry[] {
  return TARGET_IDS.map((t) => {
    const installed = plan(t, dir, env, undefined, undefined, terminal) !== null;
    const picked = t === "terminal" ? pickTerminal(terminal, env) : null;
    const label = picked ? terminalName(picked) : LAUNCHERS[t].label;
    return { target: t, label, kind: LAUNCHERS[t].kind, installed, ...(installed ? locate(t, env) : { app: null, launcher: null }) };
  });
}

// ---------- default and last used ----------

export interface OpenSettings {
  /** The global default target. */
  default: TargetId | null;
  /** Per repository (main checkout path) overrides. */
  perRepo: Record<string, TargetId>;
  lastUsed: TargetId | null;
  /** The terminal app "Terminal" opens (and a takeover's new window uses); null = the platform's first installed one. */
  terminal: TerminalId | null;
}

export const openSettingsFile = (root: string) => path.join(root, "open-in.json");

export function readOpenSettings(file: string): OpenSettings {
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8"));
    const ok = (t: unknown): t is TargetId => typeof t === "string" && (TARGET_IDS as readonly string[]).includes(t);
    return {
      default: ok(o.default) ? o.default : null,
      perRepo: Object.fromEntries(Object.entries(o.perRepo ?? {}).filter(([, v]) => ok(v))) as Record<string, TargetId>,
      lastUsed: ok(o.lastUsed) ? o.lastUsed : null,
      terminal: typeof o.terminal === "string" && (TERMINAL_IDS as readonly string[]).includes(o.terminal) ? (o.terminal as TerminalId) : null,
    };
  } catch {
    return { default: null, perRepo: {}, lastUsed: null, terminal: null };
  }
}

export function writeOpenSettings(file: string, s: OpenSettings): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
}

/** The target ⌘O opens: the repo's own default, else the global one, else the first installed editor. Pure. */
export function defaultTarget(s: OpenSettings, repo: string | null, installed: readonly MenuEntry[]): TargetId | null {
  const usable = (t: TargetId | null | undefined) => !!t && installed.some((e) => e.target === t && e.installed);
  if (repo && usable(s.perRepo[repo])) return s.perRepo[repo];
  if (usable(s.default)) return s.default;
  return installed.find((e) => e.kind === "editor" && e.installed)?.target ?? null;
}
