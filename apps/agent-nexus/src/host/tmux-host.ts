/**
 * The v3 session host on tmux (ADR-006; spike S5 in
 * agents/evidence/v3-phase0-spikes-2026-11.md).
 *
 * - One private tmux server per user: `tmux -L as-<uid> -f /dev/null`. The
 *   user's own tmux server and tmux.conf are never touched.
 * - Every hosted session is one window of the session `host`, so any number of
 *   sessions can run on the same account.
 * - Programs start by argv (`new-window … -- <bin> <args…>`): nothing is ever
 *   typed into a shell.
 * - Claude starts with a session id chosen here (`--session-id`), so AS knows
 *   the id before the first hook fires, and with AS's hooks added through
 *   `--settings` (S3: added next to the user's own, never replacing them).
 * - The registry (`<root>/host/sessions.json`, 0600) and the tmux server both
 *   outlive the app; a new Host instance finds every session again.
 * - Sessions in the 2.x per-profile names (`asw-<provider>-<profile>` on the
 *   user's default server, src/tmux.ts) are listed read-only for one release.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { buildHookEntry, HOOK_EVENTS, relayPath } from "../hooks.js";
import { withFileLockSync } from "../locks.js";
import { programStatusFile } from "../program-status.js";
import { existingSessionBrowserArgs, removeSessionBrowser } from "../agent-seat-session.js";
import { readTmuxRegistry, tmuxArg, tmuxDir, type TmuxRegistry } from "../tmux.js";
import { SESSION_ENV_ID, tmuxEnvironmentOverlay } from "../environment-session.js";
import { codexMcpOffArgs } from "./codex-mcp.js";
import { reachArgs } from "../reach-args.js";

export const HOST_SESSION = "host";

const executable = (file: string): boolean => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return path.isAbsolute(file);
  } catch {
    return false;
  }
};

/** A program tmux accepts as default-shell that exits at once: `true`, at its usual
 *  places (macOS, most Linux systems), else on the search path (NixOS). */
function quietShell(): string | undefined {
  const onPath = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, "true"));
  return ["/usr/bin/true", "/bin/true", ...onPath].find(executable);
}

export interface HostedSession {
  /** ADR-007 session key: provider/account/sessionId. */
  key: string;
  provider: string;
  account: string;
  sessionId: string;
  /** tmux window id (`@12`), stable for the window's lifetime. */
  window: string;
  cwd: string;
  startedAt: string;
  /** The conversation is open in the chat view; the window shows a notice instead of the program. */
  parked?: boolean;
  /** Started with Claude Remote Control under this name (v3.2 R1); a respawn keeps it. */
  remoteControl?: string;
  /** Its launch record's project and reach (projects 2.3, J5): written at the start, kept by a respawn (handoff in place). */
  reach?: { projectId: string | null; projectRevision: number | null; reach: string[] };
  /**
   * The permission mode its own command line pinned at its last (re)start
   * (road-to-one-harness 4.8, {@link TmuxHost.pinnedMode}); absent when the
   * start pinned none and it runs under its account's settings. Read as the
   * session's mode until its transcript records one (src/start-mode.ts).
   */
  startMode?: string;
  /**
   * Started read-only (swarm 4.5, a judge): Claude on its own settings file
   * ({@link TmuxHost.readOnlySettings}) with `--strict-mcp-config` and plan, Codex
   * in its read-only sandbox. A restart keeps it.
   */
  readOnly?: true;
}

export interface HostedRow extends HostedSession {
  /** The program in the window has exited (pane dead) or the window is gone. */
  alive: boolean;
}

interface TmuxWindow {
  /** tmux window id (`@12`). */
  window: string;
  alive: boolean;
  name: string;
  /** Where its program started. */
  cwd: string;
  /** Its start command, as tmux quotes it. */
  command: string;
}

/** A window on the private server the registry does not know, and the command that ends it. */
export interface UnregisteredWindow extends TmuxWindow {
  end: string;
}

/** How many kept-aside copies of an unreadable registry stay. */
export const KEEP_UNREADABLE = 3;

/** What tmux says when there is no server or no host session: no window runs, which is an answer. */
const NO_WINDOWS = /no server running|error connecting to|can't find session|session not found/i;

/** The name a window gets at its start and after a respawn onto another account (rebuildRegistry reads it). */
export function windowName(account: string, sessionId: string): string {
  return `${account}:${sessionId.slice(0, 8)}`;
}

/**
 * One field per window from `list-windows -F "#{window_id}\t<field>"`. The field is free text
 * (a folder, a start command): a tab or a line feed in it stays in it, since a record starts
 * only where a line starts with a window id and a tab. Pure.
 */
export function parseWindowField(out: string): Map<string, string> {
  const fields = new Map<string, string>();
  const starts = [...out.matchAll(/(?:^|\n)(@\d+)\t/g)];
  starts.forEach((m, i) => {
    const from = m.index! + m[0].length;
    const to = i + 1 < starts.length ? starts[i + 1]!.index! : out.length;
    fields.set(m[1]!, out.slice(from, to).replace(/\n$/, ""));
  });
  return fields;
}

/** A registry entry as written by a start, a respawn or a rebuild; anything else makes the file unreadable. */
function isSession(v: unknown): v is HostedSession {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return ["key", "provider", "account", "sessionId", "window", "cwd"].every((k) => typeof o[k] === "string");
}

/**
 * The registry entries a set of windows names on its own (G4): a Claude window
 * started here is named `<account>:<first 8 of the id>` and its argv carries the
 * id (`--session-id`, or `--resume` after a respawn), so its key is
 * `claude/<account>/<id>`. Codex and Antigravity argv name no session: those
 * windows are left out (and listed as unregistered) — except a read-only Codex
 * session, whose marker names its id. `readOnly` maps the ids of read-only
 * sessions (their files under `host/read-only/`) to their tool: such an entry
 * comes back read-only in plan, so no later restart reopens a judge (swarm 4.5). Pure.
 */
export function rebuildRegistry(windows: readonly Pick<TmuxWindow, "window" | "name" | "cwd" | "command">[], now = new Date(), readOnly: ReadonlyMap<string, string> = new Map()): Record<string, HostedSession> {
  const out: Record<string, HostedSession> = {};
  const judge = { readOnly: true as const, startMode: "plan" };
  for (const w of windows) {
    const named = /^([^/:\s]+):([0-9a-f]{8})$/i.exec(w.name);
    if (!named) continue;
    const id = /(?:^|\s)--(?:session-id|resume)\s+([0-9a-f][0-9a-f-]{7,63})(?=\s|$)/i.exec(w.command)?.[1];
    if (!id || !id.toLowerCase().startsWith(named[2]!.toLowerCase())) {
      const codex = [...readOnly].filter(([rid, tool]) => tool === "codex" && rid.toLowerCase().startsWith(named[2]!.toLowerCase())).map(([rid]) => rid);
      if (codex.length !== 1) continue;
      const key = `codex/${named[1]}/${codex[0]}`;
      out[key] = { key, provider: "codex", account: named[1]!, sessionId: codex[0]!, window: w.window, cwd: w.cwd, startedAt: now.toISOString(), ...judge };
      continue;
    }
    const key = `claude/${named[1]}/${id}`;
    out[key] = { key, provider: "claude", account: named[1]!, sessionId: id, window: w.window, cwd: w.cwd, startedAt: now.toISOString(), ...(readOnly.has(id) ? judge : {}) };
  }
  return out;
}

export interface LegacyRow {
  name: string;
  provider: string;
  profile: string;
  legacy: true;
}

export interface StartOptions {
  provider: "claude" | "codex" | string;
  account: string;
  /** The account's config dir: becomes CLAUDE_CONFIG_DIR / CODEX_HOME. */
  configDir: string;
  cwd: string;
  /** The provider binary; tests pass a stub. */
  bin: string;
  /** Extra argv after the ones the host adds (e.g. `--model`, `--resume`). */
  args?: string[];
  /** Extra environment (e.g. the lineage contract's AGENT_SWITCH_PARENT_*). */
  env?: Record<string, string>;
  /** Claude only: a session id to use instead of a fresh one. */
  sessionId?: string;
  /** The start's project and reach (projects 2.3); recorded with the session, never read from the environment. */
  reach?: HostedSession["reach"];
  /** A 0600 sh file of `export` lines the window sources and deletes before the program starts:
   *  the environment of the shell a terminal start came from, kept out of tmux's argv. */
  envFile?: string;
  /**
   * Swarm 4.5: the session must not be able to write (a judge). Claude gets a
   * per-session settings file that denies its write tools and closes Bash in a
   * sandbox that denies writing the folder; Codex must pin plan (its read-only
   * sandbox, approval never) in `args`. Any other tool is refused. Fails closed:
   * no settings file, no start.
   */
  readOnly?: boolean;
}

/** The settings Agent Nexus hands a hosted Claude session: its hooks and the clips deny rules. */
export interface HookSettings {
  hooks: Record<string, unknown>;
  permissions: { deny: string[] };
}

/** {@link HookSettings} for a read-only (judge) session: one file, since two `--settings` do not merge. */
export interface ReadOnlySettings extends HookSettings {
  sandbox: { enabled: true; failIfUnavailable: true; autoAllowBashIfSandboxed: true; allowUnsandboxedCommands: false; filesystem: { denyWrite: string[] } };
}

/** The tools a read-only start can hold: Claude through its settings, Codex through its sandbox. */
const READ_ONLY_TOOLS = new Set(["claude", "codex"]);

/** A read-only settings file this young may belong to a start that has not reached the registry yet. */
export const STALE_READ_ONLY_MS = 10 * 60_000;

/** Sources the env file, removes it, then becomes the program (no extra process stays). */
const WITH_ENV_FILE = '. "$1" && rm -f "$1" && shift && exec "$@"';

// Antigravity reads its account from HOME (src/providers.ts).
const ENV_FOR: Record<string, string> = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME", antigravity: "HOME" };

export class HostUnavailable extends Error {}

/** The registry file exists but cannot be opened: never read as empty by a write. */
export class RegistryUnreadable extends Error {}

/** A start that failed after its window was up: the program runs, so what it works in must stay. */
export class ProgramStarted extends Error {
  readonly started = true;
  constructor(readonly key: string, readonly window: string, cause: unknown) {
    super(`${key} started in window ${window}, but it could not be recorded: ${(cause as Error)?.message ?? String(cause)}`, { cause });
  }
}

/**
 * What "Host in Agent Nexus" can promise on this machine. `persistent`: tmux
 * keeps the session when the window closes. `ephemeral`: no tmux (Windows, until
 * a native host exists) — a session started in the app lives in the app's own
 * terminal and ends with it, and every surface must say so. Pure.
 */
export function hostingMode(platform: NodeJS.Platform, tmuxPresent: boolean): "persistent" | "ephemeral" {
  return platform !== "win32" && tmuxPresent ? "persistent" : "ephemeral";
}

/**
 * A tmux version as major/minor: the server's `#{version}` (`3.7b`) or `tmux -V` (`tmux 3.7b`).
 * Only a release or a `next-` build reads; anything else (`master`, `openbsd-7.5`, whose
 * number is the OS release) is unknown. Pure.
 */
export function parseTmuxVersion(out: string): { major: number; minor: number } | null {
  const m = /^(?:tmux )?(?:next-)?(\d+)\.(\d+)[a-z]?$/.exec(out.trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

/**
 * A Codex sandbox and approval policy on Nexus's permission order (src/start-mode.ts),
 * or null when the pair says nothing sure (a value missing or unknown). Pure.
 */
export function codexPairMode(sandbox: string | null | undefined, approval: string | null | undefined): string | null {
  if (sandbox === "danger-full-access") return "bypassPermissions";
  if (approval == null || !["never", "on-request", "untrusted", "on-failure"].includes(approval)) return null;
  if (sandbox === "read-only") return approval === "never" ? "plan" : "default";
  if (sandbox === "workspace-write") return approval === "never" ? "dontAsk" : "auto";
  return null;
}

export class TmuxHost {
  readonly socket: string;
  private readonly registryFile: string;
  readonly settingsFile: string;

  /** Says a recovered registry once (stderr unless a caller listens). */
  private readonly notice: (line: string) => void;

  /** The variables naming the environment of a session's folder (road-to-environments-started-from-nexus 5.1). */
  private readonly sessionEnvironment: (cwd: string) => Record<string, string>;

  constructor(readonly root: string, opts: { socket?: string; tmux?: string; notice?: (line: string) => void; sessionEnvironment?: (cwd: string) => Record<string, string> } = {}) {
    this.notice = opts.notice ?? ((line) => void process.stderr.write(`${line}\n`));
    this.sessionEnvironment = opts.sessionEnvironment ?? ((cwd) => tmuxEnvironmentOverlay(cwd));
    // AGENT_SWITCH_HOST_SOCKET: tests and side-by-side installs use their own server.
    this.socket = opts.socket ?? process.env.AGENT_SWITCH_HOST_SOCKET ?? `as-${typeof process.getuid === "function" ? process.getuid() : "user"}`;
    this.tmuxBin = opts.tmux ?? "tmux";
    this.registryFile = path.join(root, "host", "sessions.json");
    this.settingsFile = path.join(root, "host", "hooks-settings.json");
  }

  private readonly tmuxBin: string;

  private tmux(args: string[], input?: string): { ok: boolean; out: string; err: string } {
    const r = spawnSync(this.tmuxBin, ["-L", this.socket, "-f", "/dev/null", ...args], { encoding: "utf8", input });
    if (r.error) throw new HostUnavailable(`tmux is not available (${(r.error as NodeJS.ErrnoException).code ?? r.error.message})`);
    return { ok: r.status === 0, out: r.stdout ?? "", err: (r.stderr ?? "").trim() };
  }

  static available(tmux = "tmux"): boolean {
    if (process.platform === "win32") return false;
    return spawnSync(tmux, ["-V"], { stdio: "ignore" }).status === 0;
  }

  /**
   * The registry as written; `{}` when there is none yet; null when its bytes are
   * not a registry (recovered by {@link recoverRegistry}). A file that cannot be
   * opened at all (a folder in its place, no permission) throws {@link RegistryUnreadable}:
   * there are no bytes to keep, and nothing may be written over it.
   */
  private loadRegistry(): Record<string, HostedSession> | null {
    let raw: string;
    try {
      raw = fs.readFileSync(this.registryFile, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new RegistryUnreadable(`${this.registryFile} cannot be opened (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}); nothing is written over it`);
    }
    try {
      const o = JSON.parse(raw);
      // A parseable file with one entry that is not a session (null, no window) is not a registry either.
      return o && typeof o === "object" && !Array.isArray(o) && Object.values(o).every(isSession) ? o : null;
    } catch {
      return null;
    }
  }

  /**
   * The registry. An unreadable one is never read as empty (defect G4: the next
   * write would forget every window still running): it is recovered first,
   * under the registry's lock.
   */
  private readRegistry(): Record<string, HostedSession> {
    let reg: Record<string, HostedSession> | null;
    try {
      reg = this.loadRegistry();
    } catch (err) {
      // Reading only: as before, nothing is known. A write refuses (changeRegistry).
      if (err instanceof RegistryUnreadable) return {};
      throw err;
    }
    if (reg) return reg;
    fs.mkdirSync(path.dirname(this.registryFile), { recursive: true, mode: 0o700 });
    // Not recovered (the windows could not be listed): nothing is known, and the file stays for a later call.
    return withFileLockSync(this.registryFile, () => this.loadRegistry() ?? this.recoverRegistry()) ?? {};
  }

  /** Said once per host: the registry could not be recovered yet. */
  private saidUnlisted = false;

  /**
   * Under the lock: list the windows on the tmux server first; only if that worked, keep a
   * copy of the unreadable file's bytes as `sessions.json.unreadable-<time>` (0600, the
   * {@link KEEP_UNREADABLE} newest), rebuild the registry from the windows, write it over the
   * file (a temp file and a rename, so there is no moment without either), and say so once.
   * Null when the windows cannot be listed: the file is left as it is, so a later call
   * retries, and a write refuses. A window whose own argv does not name its session stays out
   * of the registry and shows as unregistered ({@link unregistered}).
   */
  private recoverRegistry(): Record<string, HostedSession> | null {
    const windows = this.listWindows();
    if (!windows) {
      if (!this.saidUnlisted)
        this.notice(
          `Agent Nexus: ${this.registryFile} could not be read, and the tmux server could not be read either, so the file is left as it is; ` +
            "hosted sessions are not shown and none is started until the windows can be listed again (agent-nexus host list).",
        );
      this.saidUnlisted = true;
      return null;
    }
    const dir = path.dirname(this.registryFile);
    const kept = `${path.basename(this.registryFile)}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.copyFileSync(this.registryFile, path.join(dir, kept));
    try {
      fs.chmodSync(path.join(dir, kept), 0o600);
    } catch {
      /* Windows: no mode bits to set */
    }
    const prefix = `${path.basename(this.registryFile)}.unreadable-`;
    const old = fs.readdirSync(dir).filter((n) => n.startsWith(prefix)).sort();
    for (const n of old.slice(0, Math.max(0, old.length - KEEP_UNREADABLE))) fs.rmSync(path.join(dir, n), { force: true });
    const reg = rebuildRegistry(windows, new Date(), this.readOnlyMarks());
    this.writeRegistry(reg);
    const left = windows.length - Object.keys(reg).length;
    this.notice(
      `Agent Nexus: ${this.registryFile} could not be read; it is kept as ${path.join(dir, kept)}. ` +
        `Rebuilt from the tmux server: ${Object.keys(reg).length} session(s) found again${left ? `, ${left} window(s) listed as unregistered (agent-nexus host list)` : ""}.`,
    );
    return reg;
  }

  /** Every window in the host session, as tmux reports it; [] where none can be read. */
  private windows(): TmuxWindow[] {
    try {
      return this.listWindows() ?? [];
    } catch (err) {
      if (err instanceof HostUnavailable) return [];
      throw err;
    }
  }

  /**
   * Every window in the host session; [] when no server or no host session runs; null when
   * tmux could not be asked or answered with another error. One call per free-text field, so
   * a tab or a line feed in a folder or a command never shifts another field.
   */
  private listWindows(): TmuxWindow[] | null {
    const field = (format: string): Map<string, string> | null => {
      let r: ReturnType<TmuxHost["tmux"]>;
      try {
        r = this.tmux(["list-windows", "-t", `=${HOST_SESSION}`, "-F", `#{window_id}\t${format}`]);
      } catch (err) {
        if (err instanceof HostUnavailable) return null;
        throw err;
      }
      if (!r.ok) return NO_WINDOWS.test(r.err) ? new Map() : null;
      return parseWindowField(r.out);
    };
    const dead = field("#{pane_dead}");
    if (!dead || dead.size === 0) return dead ? [] : null;
    const names = field("#{window_name}");
    const cwds = field("#{pane_start_path}");
    const commands = field("#{pane_start_command}");
    if (!names || !cwds || !commands) return null;
    // A window that closed between the calls is left out; one that opened is not in `dead`.
    return [...dead].flatMap(([window, d]) =>
      names.has(window) && cwds.has(window) && commands.has(window) ? [{ window, alive: d !== "1", name: names.get(window)!, cwd: cwds.get(window)!, command: commands.get(window)! }] : [],
    );
  }

  /**
   * Read, change and write the registry under its file lock (swarm roadmap 1.2):
   * concurrent starts (a swarm's members) each land, none overwrites another.
   */
  private changeRegistry<T>(change: (reg: Record<string, HostedSession>) => T): T {
    fs.mkdirSync(path.dirname(this.registryFile), { recursive: true, mode: 0o700 });
    return withFileLockSync(this.registryFile, () => {
      const reg = this.loadRegistry() ?? this.recoverRegistry();
      if (!reg) throw new RegistryUnreadable(`${this.registryFile} could not be read and the tmux server could not be listed; nothing is written over it`);
      const out = change(reg);
      this.writeRegistry(reg);
      return out;
    });
  }

  private writeRegistry(reg: Record<string, HostedSession>): void {
    fs.mkdirSync(path.dirname(this.registryFile), { recursive: true, mode: 0o700 });
    const tmp = `${this.registryFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(reg, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, this.registryFile);
  }

  /** What the shared hooks file holds: AS's hooks and the clips deny rules (C8). */
  hookSettings(bin = "agent-nexus"): HookSettings {
    const hooks = Object.fromEntries(HOOK_EVENTS.map((ev) => [ev, [buildHookEntry(bin, relayPath(this.root))]]));
    return { hooks, permissions: { deny: TmuxHost.clipsDenyRules(path.join(this.root, "clips")) } };
  }

  /** The `--settings` file that carries AS's hooks into hosted Claude sessions. */
  ensureHookSettings(bin = "agent-nexus"): string {
    fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true, mode: 0o700 });
    // A temp file and a rename: a session starting meanwhile reads the old file or the new one, never half of one.
    const tmp = `${this.settingsFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.hookSettings(bin), null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, this.settingsFile);
    return this.settingsFile;
  }

  /**
   * A read-only (judge) session's settings (swarm 4.5; spike 0.2b): the hooks
   * settings unchanged, plus Claude's write tools denied and Bash kept in a
   * sandbox that may not write the folder (its path and its real path) and never
   * runs a command outside it, and that refuses to start at all without a
   * working sandbox (review H3). Plan mode alone does not stop a Bash write. Pure.
   */
  static readOnlySettings(base: HookSettings, cwd: string, realCwd: string): ReadOnlySettings {
    return {
      hooks: base.hooks,
      permissions: { deny: [...new Set([...base.permissions.deny, "Write", "Edit", "NotebookEdit"])] },
      sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: [...new Set([cwd, realCwd])] } },
    };
  }

  /** The folder of the read-only sessions' settings files. */
  private readOnlyDir(): string {
    return path.join(this.root, "host", "read-only");
  }

  /** A read-only session's own settings file; null for an id that is no file name. */
  readOnlySettingsFile(sessionId: string): string | null {
    return /^[0-9a-f-]{8,64}$/i.test(sessionId) ? path.join(this.readOnlyDir(), `${sessionId}.json`) : null;
  }

  /** Writes a read-only session's file (temp file and rename, 0600 in a 0700 folder); throws when it cannot. */
  private writeReadOnlyFile(sessionId: string, body: unknown): string {
    const file = this.readOnlySettingsFile(sessionId);
    if (!file) throw new Error("bad session id");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    return file;
  }

  /** Writes a read-only Claude session's settings file; throws when it cannot. */
  private writeReadOnlySettings(sessionId: string, cwd: string, bin: string): string {
    let real = cwd;
    try {
      real = fs.realpathSync.native(cwd);
    } catch {
      /* the folder is checked by the caller; its own path is fenced either way */
    }
    return this.writeReadOnlyFile(sessionId, TmuxHost.readOnlySettings(this.hookSettings(bin), cwd, real));
  }

  /**
   * The ids of the read-only sessions with a file under `host/read-only/`, with their tool:
   * a Codex marker says `"provider": "codex"`, anything else (a Claude settings file, one that
   * cannot be read) counts as Claude — read-only either way. Only regular files; never a link.
   */
  private readOnlyMarks(): Map<string, string> {
    const dir = this.readOnlyDir();
    const out = new Map<string, string>();
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return out;
    }
    for (const n of names) {
      const id = /^([0-9a-f-]{8,64})\.json$/i.exec(n)?.[1];
      if (!id) continue;
      try {
        if (!fs.lstatSync(path.join(dir, n)).isFile()) continue;
        const body = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8"));
        out.set(id, body && body.provider === "codex" ? "codex" : "claude");
      } catch {
        out.set(id, "claude");
      }
    }
    return out;
  }

  /** Removes a read-only session's settings file or marker (host end). */
  removeReadOnlySettings(sessionId: string): void {
    const file = this.readOnlySettingsFile(sessionId);
    if (file) fs.rmSync(file, { force: true });
  }

  /**
   * Removes the read-only settings files of sessions not in `live` (ids) and
   * older than `olderThanMs` (a younger one may belong to a start not yet
   * recorded); returns the removed file names. The next `host start` runs it.
   */
  sweepReadOnlySettings(live: ReadonlySet<string>, olderThanMs = STALE_READ_ONLY_MS, now = Date.now()): string[] {
    const dir = this.readOnlyDir();
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const keep = new Set([...live].map((id) => `${id}.json`));
    // Only regular files, never followed through a link; an entry that cannot be read or removed is
    // left: the sweep runs before every hosted start and must never stop one (review M5).
    return names.filter((n) => {
      if (keep.has(n)) return false;
      try {
        const st = fs.lstatSync(path.join(dir, n));
        if (!st.isFile() || now - st.mtimeMs < olderThanMs) return false;
        fs.rmSync(path.join(dir, n), { force: true });
        return true;
      } catch {
        return false;
      }
    });
  }

  /**
   * The settings file a Claude (re)start runs on: a read-only session's own one
   * (written now; throws when it cannot be, never the shared file instead), else
   * the shared hooks file; null for other tools. A read-only Codex (re)start
   * leaves its marker under the same name, so a rebuilt registry still knows it
   * is a judge (review H6); throws when it cannot be written.
   */
  private settingsFor(provider: string, readOnly: boolean, sessionId: string, cwd: string, bin: string): string | null {
    if (provider === "codex" && readOnly) {
      this.writeReadOnlyFile(sessionId, { readOnly: true, provider: "codex" });
      return null;
    }
    if (provider !== "claude") return null;
    return readOnly ? this.writeReadOnlySettings(sessionId, cwd, bin) : this.ensureHookSettings(bin);
  }

  /**
   * A read-only Codex (re)start's MCP servers turned off (review H5), and its plugins and apps, whose tools are
   * in neither config file (second review); [] for anything else. Throws to refuse it.
   */
  private static readOnlyExtraArgs(provider: string, readOnly: boolean, configDir: string, cwd: string): string[] {
    return provider === "codex" && readOnly ? ["--disable", "plugins", "--disable", "apps", ...codexMcpOffArgs(configDir, cwd)] : [];
  }

  /** Refuses a read-only start a tool cannot hold: anything but Claude, or Codex not pinned at plan. */
  private static checkReadOnly(provider: string, args: readonly string[]): void {
    if (!READ_ONLY_TOOLS.has(provider)) throw new Error(`${provider} cannot be started read-only: nothing keeps it from writing`);
    if (provider === "codex" && TmuxHost.pinnedMode("codex", args) !== "plan") throw new Error("a read-only Codex start must run in its read-only sandbox (--sandbox read-only --ask-for-approval never)");
  }

  /**
   * C8: Read and Edit deny rules for the clips folder, written whether clips
   * are on or not (the folder may appear while a session runs). Claude's own
   * file tools only — a shell, an MCP server or another provider still reaches
   * the folder (docs/contracts/clips.md § Agents). The real path is fenced too
   * when the root is reached through a link. Pure apart from the realpath.
   */
  static clipsDenyRules(clipsDir: string): string[] {
    let real = clipsDir;
    try {
      real = path.join(fs.realpathSync.native(path.dirname(clipsDir)), path.basename(clipsDir));
    } catch {
      /* the root does not exist yet: the given path is all there is */
    }
    const paths = [...new Set([clipsDir, real].map((p) => TmuxHost.clipsRulePath(p)).filter((p): p is string => p !== null))];
    return paths.flatMap((p) => [`Read(${p}/**)`, `Edit(${p}/**)`]);
  }

  /**
   * An absolute folder in Claude's permission-rule form: `//` marks a path from
   * the file-system root (`/x` would be relative to the settings file); a
   * Windows drive path becomes `//c/…`. Null for a relative path or one with a
   * character that would end the rule or act as a pattern.
   */
  static clipsRulePath(dir: string): string | null {
    let p = dir;
    // Only a drive path is a Windows path; on POSIX a backslash is part of a name.
    const drive = /^([A-Za-z]):[\\/]/.exec(p);
    if (drive) p = `/${drive[1]!.toLowerCase()}/${p.slice(3).replace(/\\/g, "/")}`;
    // A backslash left over escapes the next character in the rule, so it is refused too.
    if (!p.startsWith("/") || /[()*?[\]!\\\r\n\u0000]/.test(p)) return null;
    p = p.replace(/\/+$/, "");
    return p === "" ? null : `/${p}`;
  }

  /** `-e NAME=value` pairs for a window: the account's config dir, the
   *  session's own key as AGENT_SWITCH_HOST_PANE (so any provider's process can
   *  tell it runs in an AS-hosted window), and the caller's extras. Pure. */
  /**
   * The options with the variables naming the environment of `o.cwd`, read once, unless the caller named them already
   * (a terminal start names them so its outer shell's are not carried). Every start and restart of a window passes here,
   * so none keeps another session's environment. Pure over `read`.
   */
  static withSessionEnvironment<T extends Pick<StartOptions, "cwd" | "env">>(o: T, read: (cwd: string) => Record<string, string>): T {
    if (o.env && Object.hasOwn(o.env, SESSION_ENV_ID)) return o;
    return { ...o, env: { ...read(o.cwd), ...(o.env ?? {}) } };
  }

  static envArgs(o: Pick<StartOptions, "provider" | "configDir" | "env">, key: string): string[] {
    const envVar = ENV_FOR[o.provider];
    const env: Record<string, string> = { ...(envVar ? { [envVar]: o.configDir } : {}), AGENT_SWITCH_HOST_PANE: key, ...(o.env ?? {}) };
    for (const k of Object.keys(env)) if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) throw new Error(`bad env name ${k}`);
    return Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  }

  /**
   * The permission mode a start's own arguments pin, on Nexus's order
   * (src/start-mode.ts): Claude's `--permission-mode`, Codex's `--sandbox` with
   * `--ask-for-approval` (or its bypass flag). Text after `--` is a prompt, not
   * a flag. Null when nothing pins it, or not surely. Pure.
   */
  static pinnedMode(provider: string, args: readonly string[]): string | null {
    const end = args.indexOf("--");
    const flags = end < 0 ? args : args.slice(0, end);
    const after = (flag: string) => {
      const i = flags.lastIndexOf(flag);
      return i >= 0 ? (flags[i + 1] ?? null) : null;
    };
    if (provider === "claude") return after("--permission-mode");
    if (provider !== "codex") return null;
    if (flags.includes("--dangerously-bypass-approvals-and-sandbox")) return "bypassPermissions";
    return codexPairMode(after("--sandbox"), after("--ask-for-approval"));
  }

  /**
   * `--add-dir` for each folder the recorded reach names beyond `cwd` (projects 2.3, probe 0.2), for a
   * tool whose `addDir` is true: at the start, and again at every respawn, since Claude drops added
   * folders when it resumes. A folder gone by now, or one `args` already names, is left out.
   */
  static reachFlags(provider: string, reach: HostedSession["reach"] | undefined, cwd: string, args: readonly string[]): string[] {
    if (!reach) return [];
    return reachArgs(provider, reach.reach.filter((d) => fs.existsSync(d)), cwd, args);
  }

  /** The argv the window runs. Pure. */
  static programArgv(o: StartOptions, sessionId: string, settingsFile: string | null): string[] {
    const argv = [o.bin];
    if (o.provider === "claude") {
      // Only a flag counts: text after `--` (a first prompt) may read "--resume" too.
      const args = o.args ?? [];
      const end = args.indexOf("--");
      const resuming = (end < 0 ? args : args.slice(0, end)).includes("--resume");
      if (!resuming) argv.push("--session-id", sessionId);
      if (settingsFile) argv.push("--settings", settingsFile);
    }
    let rest = o.args ?? [];
    if (o.readOnly && o.provider === "claude") {
      // A judge (swarm 4.5): no MCP server but the ones named here, no account, project or local settings
      // (their allow rules, sandbox exclusions and hooks; review H4), and plan; no other mode in front of the prompt.
      const end = rest.indexOf("--");
      const flags = end < 0 ? rest : rest.slice(0, end);
      // A later --settings replaces this one (two never merge), an MCP file adds tools, a skip flag lifts every check.
      const valued = ["--permission-mode", "--settings", "--mcp-config", "--setting-sources"];
      const bare = ["--dangerously-skip-permissions", "--allow-dangerously-skip-permissions"];
      const dropped = (a: string) => bare.includes(a) || valued.some((f) => a === f || a.startsWith(`${f}=`));
      const kept = flags.filter((a, i) => !dropped(a) && !(i > 0 && valued.includes(flags[i - 1]!)));
      rest = [...kept, ...(end < 0 ? [] : rest.slice(end))];
      argv.push("--strict-mcp-config", "--setting-sources", "", "--permission-mode", "plan");
    }
    const program = [...argv, ...rest].map(tmuxArg);
    return o.envFile ? ["/bin/sh", "-c", WITH_ENV_FILE, "sh", o.envFile, ...program] : program;
  }

  /**
   * `pipe-pane -O`: the window's output, never its input, goes to this CLI's
   * `__program-status` reader, which writes the program's own OSC 7501 state.
   * Only Codex sends it unasked; nothing ever answers a probe. Pure.
   */
  static programStatusPipe(window: string, cliPrefix: string, file: string): string[] {
    return ["pipe-pane", "-O", "-t", window, `${cliPrefix} __program-status '${file.replace(/'/g, "'\\''")}'`];
  }

  private pipeProgramStatus(provider: string, window: string, sessionId: string, cliPrefix: string): void {
    if (provider !== "codex") return;
    const file = programStatusFile(this.root, sessionId);
    // A report from an earlier program in this window must not stand for the new one.
    fs.rmSync(file, { force: true });
    // Best effort: without the pipe the row falls back to the transcript.
    this.tmux(TmuxHost.programStatusPipe(window, cliPrefix, file));
  }

  start(o: StartOptions, hookBin = "agent-nexus"): HostedSession {
    if (!/^[a-z][a-z0-9-]*$/.test(o.provider)) throw new Error(`bad provider ${o.provider}`);
    if (!o.account || o.account.includes("/")) throw new Error(`bad account ${o.account}`);
    if (o.sessionId !== undefined && !/^[0-9a-f-]{8,64}$/i.test(o.sessionId)) throw new Error("bad session id");
    const sessionId = o.sessionId ?? crypto.randomUUID();
    const key = `${o.provider}/${o.account}/${sessionId}`;
    const envArgs = TmuxHost.envArgs(TmuxHost.withSessionEnvironment(o, this.sessionEnvironment), key);
    if (o.readOnly) TmuxHost.checkReadOnly(o.provider, o.args ?? []);
    // Fails closed: an MCP config that cannot be read, or a read-only file that cannot be written, stops the start here, before any window.
    const extra = TmuxHost.readOnlyExtraArgs(o.provider, o.readOnly === true, o.configDir, o.cwd);
    const settings = this.settingsFor(o.provider, o.readOnly === true, sessionId, o.cwd, hookBin);
    // The recorded reach, as the tool's own flags (projects 2.3): Claude and Antigravity, never Codex.
    const reached = TmuxHost.reachFlags(o.provider, o.reach, o.cwd, o.args ?? []);
    const argv = TmuxHost.programArgv(extra.length || reached.length ? { ...o, args: [...extra, ...reached, ...(o.args ?? [])] } : o, sessionId, settings);
    const name = windowName(o.account, sessionId);
    // Stamped before the window exists, so its first report is never older than its start.
    const startedAt = new Date().toISOString();
    const exists = this.tmux(["has-session", "-t", `=${HOST_SESSION}`]).ok;
    // Keep a finished program's window, so its last screen can still be read. Set
    // server-wide before the window exists: set on the window afterwards, a program
    // that ends at once is gone (window and all) before the option arrives. The
    // server is AS's own, so every window on it wants this.
    const keep = ["set-option", "-g", "-w", "remain-on-exit", "on", ";"];
    const r = exists
      ? this.tmux([...keep, "new-window", "-d", "-P", "-F", "#{window_id}", "-t", `=${HOST_SESSION}:`, "-n", name, "-c", tmuxDir(o.cwd), ...envArgs, "--", ...argv])
      : this.tmux(["start-server", ";", ...keep, "new-session", "-d", "-P", "-F", "#{window_id}", "-s", HOST_SESSION, "-n", name, "-x", "200", "-y", "50", "-c", tmuxDir(o.cwd), ...envArgs, "--", ...argv]);
    if (!r.ok) throw new Error(`tmux could not start the session: ${r.err}`);
    try {
      return this.recordStart(o, key, sessionId, r.out.trim(), startedAt, hookBin);
    } catch (e) {
      throw new ProgramStarted(key, r.out.trim(), e);
    }
  }

  private recordStart(o: StartOptions, key: string, sessionId: string, window: string, startedAt: string, hookBin: string): HostedSession {
    this.pipeProgramStatus(o.provider, window, sessionId, hookBin);
    const hosted: HostedSession = {
      key,
      provider: o.provider,
      account: o.account,
      sessionId,
      window,
      cwd: o.cwd,
      startedAt,
      ...(o.args?.includes("--remote-control") ? { remoteControl: o.args[o.args.indexOf("--remote-control") + 1] } : {}),
      ...(o.reach ? { reach: o.reach } : {}),
      ...(o.readOnly ? { readOnly: true as const } : {}),
    };
    const pinned = o.readOnly && o.provider === "claude" ? "plan" : TmuxHost.pinnedMode(o.provider, o.args ?? []);
    if (pinned !== null) hosted.startMode = pinned;
    this.changeRegistry((reg) => {
      reg[hosted.key] = hosted;
    });
    return hosted;
  }

  /** Every hosted session the registry knows, with whether its window still runs. */
  list(): HostedRow[] {
    const reg = this.readRegistry();
    const live = new Map<string, boolean>();
    const r = this.tmux(["list-windows", "-t", `=${HOST_SESSION}`, "-F", "#{window_id} #{pane_dead}"]);
    if (r.ok) for (const line of r.out.split("\n").filter(Boolean)) {
      const [id, dead] = line.split(" ");
      live.set(id, dead !== "1");
    }
    return Object.values(reg).map((s) => ({ ...s, alive: live.get(s.window) ?? false }));
  }

  /** 2.x managed sessions on the user's default server, read-only. */
  legacy(registry: TmuxRegistry = readTmuxRegistry()): LegacyRow[] {
    return Object.entries(registry).map(([name, s]) => ({ name, provider: s.provider, profile: s.profile, legacy: true as const }));
  }

  /** The visible text of a hosted session's window. */
  capture(key: string, lines = 50): string | null {
    const s = this.readRegistry()[key];
    if (!s) return null;
    const r = this.tmux(["capture-pane", "-p", "-J", "-t", s.window, "-S", `-${Math.max(1, Math.min(lines, 5000))}`]);
    return r.ok ? r.out : null;
  }

  /**
   * Replace the program in a hosted session's window, keeping the window: the
   * in-place takeover (another account) and a next-turn model change both use
   * it, between turns. The session keeps its id; its key follows the account.
   */
  respawn(key: string, o: StartOptions, hookBin = "agent-nexus"): HostedSession {
    const reg = this.readRegistry();
    const cur = reg[key];
    if (!cur) throw new Error(`no hosted session ${key}`);
    if (!o.account || o.account.includes("/")) throw new Error(`bad account ${o.account}`);
    const nextKey = `${cur.provider}/${o.account}/${cur.sessionId}`;
    // A read-only session stays read-only through every restart (swarm 4.5), whatever the caller passes.
    const readOnly = cur.readOnly === true || o.readOnly === true;
    if (readOnly) TmuxHost.checkReadOnly(cur.provider, cur.provider === "codex" ? (o.args ?? []) : []);
    const extra = TmuxHost.readOnlyExtraArgs(cur.provider, readOnly, o.configDir, o.cwd);
    const settings = this.settingsFor(cur.provider, readOnly, cur.sessionId, o.cwd, hookBin);
    // The session's own browser tool file (src/agent-seat-session.ts), if it has one, comes back
    // with every restart (a chat handing the window back, a model change, a takeover). Never to a read-only one.
    const browser = cur.provider === "claude" && !readOnly && !(o.args ?? []).some((a) => a.startsWith("--mcp-config")) ? existingSessionBrowserArgs(this.root, cur.sessionId) : [];
    // Claude drops added folders on resume (probe 0.2): the session's recorded reach is passed again at every restart.
    const reached = TmuxHost.reachFlags(cur.provider, cur.reach, o.cwd, o.args ?? []);
    const argv = TmuxHost.programArgv({ ...o, provider: cur.provider, readOnly, args: [...extra, ...browser, ...reached, ...(o.args ?? [])] }, cur.sessionId, settings);
    const r = this.tmux(["respawn-pane", "-k", "-t", cur.window, "-c", tmuxDir(o.cwd), ...TmuxHost.envArgs(TmuxHost.withSessionEnvironment({ ...o, provider: cur.provider }, this.sessionEnvironment), nextKey), "--", ...argv]);
    if (!r.ok) throw new Error(`tmux could not restart the session: ${r.err}`);
    // The window's name says its account: a rebuilt registry reads it, and must not file this window under the old one.
    if (o.account !== cur.account) {
      const renamed = this.tmux(["rename-window", "-t", cur.window, windowName(o.account, cur.sessionId)]);
      if (!renamed.ok) this.notice(`Agent Nexus: the window of ${nextKey} keeps its old name (${renamed.err || "tmux refused"}); a rebuilt registry would not find it under ${o.account}.`);
    }
    this.pipeProgramStatus(cur.provider, cur.window, cur.sessionId, hookBin);
    const next: HostedSession = { ...cur, key: nextKey, account: o.account, cwd: o.cwd, ...(readOnly ? { readOnly: true as const } : {}) };
    // What this restart pinned is what it runs in now; pinned nothing, it runs under the account.
    const pinned = readOnly && cur.provider === "claude" ? "plan" : TmuxHost.pinnedMode(cur.provider, o.args ?? []);
    if (pinned !== null) next.startMode = pinned;
    else delete next.startMode;
    this.changeRegistry((now) => {
      delete now[key];
      now[nextKey] = next;
    });
    return next;
  }

  /**
   * Park a hosted session for the chat view (road-to-agent-switch-v3-client
   * Phase 4): the program in its window is replaced by `argv` (a notice that
   * waits), so the chat's bridge is the conversation's only writer. The window,
   * the key and the registry entry stay; `respawn` brings the program back.
   */
  park(key: string, argv: string[]): HostedSession {
    const reg = this.readRegistry();
    const cur = reg[key];
    if (!cur) throw new Error(`no hosted session ${key}`);
    const r = this.tmux(["respawn-pane", "-k", "-t", cur.window, "-c", tmuxDir(cur.cwd), "-e", `AGENT_SWITCH_HOST_PANE=${key}`, "--", ...argv]);
    if (!r.ok) throw new Error(`tmux could not park the session: ${r.err}`);
    // The program is gone from the window; its last report no longer describes anything.
    fs.rmSync(programStatusFile(this.root, cur.sessionId), { force: true });
    return this.changeRegistry((now) => {
      now[key] = { ...(now[key] ?? cur), parked: true };
      return now[key]!;
    });
  }

  /** Mark a hosted session as no longer parked (after `respawn` restored its program). */
  unparked(key: string): void {
    if (!this.readRegistry()[key]) return;
    this.changeRegistry((reg) => {
      if (reg[key]) delete reg[key].parked;
    });
  }

  /**
   * A view of one hosted session for one viewer: a session linked to `host`
   * (so each viewer can show its own window) that tmux destroys when the viewer
   * detaches. Closing a view never ends the hosted session. Returns the argv
   * that attaches a terminal to it.
   */
  view(key: string, viewerId: string): string[] {
    const s = this.readRegistry()[key];
    if (!s) throw new Error(`no hosted session ${key}`);
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(viewerId)) throw new Error("bad viewer id");
    const name = `view-${viewerId}`;
    if (!this.tmux(["has-session", "-t", `=${name}`]).ok) {
      // tmux spawns a first window even for a grouped session (and refuses a command with -t), then drops it.
      // That window runs default-shell as a login shell, which on macOS hangs opening its closed pty and keeps
      // a tty for good. For this one call the default "shell" is a program that exits. It is taken back at
      // once: tmux hands default-shell to every later pane as SHELL, and an agent's `$SHELL -c` must work.
      const quiet = quietShell();
      const r = this.tmux([...(quiet ? ["set-option", "-g", "default-shell", quiet, ";"] : []), "new-session", "-d", "-s", name, "-t", `=${HOST_SESSION}`]);
      if (quiet) this.tmux(["set-option", "-gu", "default-shell"]);
      if (!r.ok) throw new Error(`tmux could not open a view: ${r.err}`);
    }
    // A view shows one session. tmux's status line would list every hosted window (other accounts'
    // too), and its prefix would take Ctrl-B, Claude Code's own key, and let C-b n move the view to
    // another agent while the tab names this one. Set on every view, also one a viewer already has.
    // set-option takes a pane target: `=name` alone is refused as "no such session", the colon makes it the session.
    const view = (opt: string, value: string) => ["set-option", "-t", `=${name}:`, opt, value];
    this.tmux([...view("status", "off"), ";", ...view("prefix", "None"), ";", ...view("prefix2", "None")]);
    // Two views of one window (the app and the user's terminal) differ in size: the larger one showed rows of
    // dots past the window, and a view of another window still sized this one. Each in its own call: a tmux
    // older than 3.3 refuses fill-character, and that must not cost the view.
    this.tmux(["set-option", "-g", "-w", "fill-character", " "]);
    this.tmux(["set-option", "-g", "-w", "aggressive-resize", "on"]);
    this.tmux(["select-window", "-t", `=${name}:${s.window}`]);
    // destroy-unattached ends a session with no client at once, so it is set only once the viewer is in.
    return [this.tmuxBin, "-L", this.socket, "-f", "/dev/null", "attach-session", "-t", `=${name}`, ";", ...view("destroy-unattached", "on")];
  }

  /** Whether the program in a hosted window has ended, and its exit status; null when the window is gone. */
  paneState(key: string): { dead: boolean; status: number | null } | null {
    const s = this.readRegistry()[key];
    if (!s) return null;
    const r = this.tmux(["display-message", "-p", "-t", s.window, "#{pane_dead} #{pane_dead_status}"]);
    if (!r.ok) return null;
    const [dead, status] = r.out.trim().split(" ");
    const n = Number(status);
    return { dead: dead === "1", status: status !== "" && Number.isFinite(n) ? n : null };
  }

  /** Close one viewer's view (its terminal returns); the hosted session is not touched. */
  closeView(viewerId: string): void {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(viewerId)) throw new Error("bad viewer id");
    this.tmux(["kill-session", "-t", `=view-${viewerId}`]);
  }

  /** End a hosted session: kill its window and forget it. Explicit, never a side effect of closing a view. */
  end(key: string): boolean {
    const reg = this.readRegistry();
    const s = reg[key];
    if (!s) return false;
    this.tmux(["kill-window", "-t", s.window]);
    fs.rmSync(programStatusFile(this.root, s.sessionId), { force: true });
    // The session's browser tool file and temporary browser folder (src/agent-seat-session.ts), if any.
    removeSessionBrowser(this.root, s.sessionId);
    // A read-only session's own settings file (swarm 4.5), if any.
    this.removeReadOnlySettings(s.sessionId);
    this.changeRegistry((now) => {
      delete now[key];
    });
    return true;
  }

  /** Stop the whole private server (tests, uninstall). */
  killServer(): void {
    this.tmux(["kill-server"]);
  }

  /** The registry's record of a hosted session, or null; reads the file only, never tmux. */
  record(key: string): HostedSession | null {
    return this.readRegistry()[key] ?? null;
  }

  /** Every record in the registry, whether its window runs or not; reads the file only, never tmux (an unreadable one is recovered first). */
  records(): HostedSession[] {
    return Object.values(this.readRegistry());
  }

  /**
   * Windows of the host session the registry does not know (one started behind its
   * back, or one a rebuilt registry could not name): listed, never dropped, with the
   * command that ends them.
   */
  unregistered(): UnregisteredWindow[] {
    const known = new Set(Object.values(this.readRegistry()).map((s) => s.window));
    return this.windows()
      .filter((w) => !known.has(w.window))
      .map((w) => ({ ...w, end: `agent-nexus host end ${w.window}` }));
  }

  /** End a window the registry does not know; false when it is a registered one or gone. */
  endUnregistered(window: string): boolean {
    if (!/^@\d+$/.test(window) || !this.unregistered().some((w) => w.window === window)) return false;
    return this.tmux(["kill-window", "-t", window]).ok;
  }

  /** For callers that need the raw window target (the input lease). */
  windowOf(key: string): string | null {
    return this.readRegistry()[key]?.window ?? null;
  }

  /** Exposed for the lease: run one tmux command on the private server; `input` goes to its stdin. */
  run(args: string[], input?: string): { ok: boolean; out: string; err: string } {
    return this.tmux(args, input);
  }
}
