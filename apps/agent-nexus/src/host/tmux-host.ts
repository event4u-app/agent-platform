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
}

export interface HostedRow extends HostedSession {
  /** The program in the window has exited (pane dead) or the window is gone. */
  alive: boolean;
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
}

/** Sources the env file, removes it, then becomes the program (no extra process stays). */
const WITH_ENV_FILE = '. "$1" && rm -f "$1" && shift && exec "$@"';

// Antigravity reads its account from HOME (src/providers.ts).
const ENV_FOR: Record<string, string> = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME", antigravity: "HOME" };

export class HostUnavailable extends Error {}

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

  constructor(readonly root: string, opts: { socket?: string; tmux?: string } = {}) {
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

  private readRegistry(): Record<string, HostedSession> {
    try {
      const o = JSON.parse(fs.readFileSync(this.registryFile, "utf8"));
      return o && typeof o === "object" ? o : {};
    } catch {
      return {};
    }
  }

  /**
   * Read, change and write the registry under its file lock (swarm roadmap 1.2):
   * concurrent starts (a swarm's members) each land, none overwrites another.
   */
  private changeRegistry<T>(change: (reg: Record<string, HostedSession>) => T): T {
    fs.mkdirSync(path.dirname(this.registryFile), { recursive: true, mode: 0o700 });
    return withFileLockSync(this.registryFile, () => {
      const reg = this.readRegistry();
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

  /** The `--settings` file that carries AS's hooks into hosted Claude sessions. */
  ensureHookSettings(bin = "agent-nexus"): string {
    const hooks = Object.fromEntries(HOOK_EVENTS.map((ev) => [ev, [buildHookEntry(bin, relayPath(this.root))]]));
    const permissions = { deny: TmuxHost.clipsDenyRules(path.join(this.root, "clips")) };
    fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true, mode: 0o700 });
    // A temp file and a rename: a session starting meanwhile reads the old file or the new one, never half of one.
    const tmp = `${this.settingsFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ hooks, permissions }, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, this.settingsFile);
    return this.settingsFile;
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
    const program = [...argv, ...(o.args ?? [])].map(tmuxArg);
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
    const envArgs = TmuxHost.envArgs(o, key);
    const settings = o.provider === "claude" ? this.ensureHookSettings(hookBin) : null;
    const argv = TmuxHost.programArgv(o, sessionId, settings);
    const name = `${o.account}:${sessionId.slice(0, 8)}`;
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
    };
    const pinned = TmuxHost.pinnedMode(o.provider, o.args ?? []);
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
    const settings = cur.provider === "claude" ? this.ensureHookSettings(hookBin) : null;
    // The session's own browser tool file (src/agent-seat-session.ts), if it has one, comes back
    // with every restart (a chat handing the window back, a model change, a takeover).
    const browser = cur.provider === "claude" && !(o.args ?? []).some((a) => a.startsWith("--mcp-config")) ? existingSessionBrowserArgs(this.root, cur.sessionId) : [];
    const argv = TmuxHost.programArgv({ ...o, provider: cur.provider, args: [...browser, ...(o.args ?? [])] }, cur.sessionId, settings);
    const r = this.tmux(["respawn-pane", "-k", "-t", cur.window, "-c", tmuxDir(o.cwd), ...TmuxHost.envArgs({ ...o, provider: cur.provider }, nextKey), "--", ...argv]);
    if (!r.ok) throw new Error(`tmux could not restart the session: ${r.err}`);
    this.pipeProgramStatus(cur.provider, cur.window, cur.sessionId, hookBin);
    const next: HostedSession = { ...cur, key: nextKey, account: o.account, cwd: o.cwd };
    // What this restart pinned is what it runs in now; pinned nothing, it runs under the account.
    const pinned = TmuxHost.pinnedMode(cur.provider, o.args ?? []);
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

  /** For callers that need the raw window target (the input lease). */
  windowOf(key: string): string | null {
    return this.readRegistry()[key]?.window ?? null;
  }

  /** Exposed for the lease: run one tmux command on the private server; `input` goes to its stdin. */
  run(args: string[], input?: string): { ok: boolean; out: string; err: string } {
    return this.tmux(args, input);
  }
}
