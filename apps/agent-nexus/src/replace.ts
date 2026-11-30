/**
 * `agent-switch replace`: this product takes over from the other one. It is run
 * from the product that is to stay (e.g. `npx @event4u/agent-switch replace`),
 * because the one being replaced loses its command half-way.
 *
 * What changes hands: the background service, the desktop app's login item,
 * the managed hooks in the Claude profiles, the global npm package and with it
 * the `agent-switch` command, `active-cli`, and finally the owner record. What
 * never moves: the state folder, every profile folder, credentials.
 *
 * An intent record (`replace.json`) is written before the first change and
 * names every step done; each step checks its own result first, so it can run
 * again. `--recover` finishes an interrupted replace, `--abort` undoes one that
 * has not reached the owner record. Copies are kept of the files a step
 * changes, never of credentials, and deleted when the replace is done.
 *
 * Every operating-system access goes through `Machine`.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { hookCommand } from "./hooks.js";
import { INTENT_FILE, OWNER_FILE, ownerRecord, parseIntent, parseOwner } from "./ownership.js";
import { OTHER, SELF, SWITCH, findProduct, machineProbeEnv, probeRoot, type Finding, type ProbeEnv, type Product } from "./other-product.js";
import { die } from "./profiles.js";
import { launchdPlist, schtasksCreateArgs, systemdUnit } from "./service.js";

/** The managed hook command as this product writes it. */
const ownHookCommand = (m: Machine): string => {
  // Where `relayPath` puts the relay, asked of the machine rather than the disk.
  const relay = P(m).join(m.stateRoot, "bin", m.platform === "win32" ? "as-hook.exe" : "as-hook");
  return hookCommand("agent-switch", m.exists(relay) ? relay : null);
};

export interface Machine extends ProbeEnv {
  /** Writes a file, creating its folder. */
  write(file: string, text: string): void;
  /** Writes a file only if it does not exist; false when it does. */
  create(file: string, text: string): boolean;
  /** Removes a file or folder; a missing one is fine. */
  remove(p: string): void;
  /** Moves an app bundle to the user's Trash. */
  trash(p: string): void;
  pidAlive(pid: number): boolean;
  kill(pid: number): void;
  wait(ms: number): void;
  /** The node that runs services. */
  node: string;
  /** This CLI: its `dist/index.js` and package version. */
  self: { index: string; version: string };
  now(): string;
}

type Step =
  | "source-service" | "source-daemon" | "autostart" | "hooks" | "source-package" | "target-package"
  | "target-service" | "active-cli" | "commit" | "retire-app" | "start" | "finish";

export const STEPS: readonly Step[] = [
  "source-service", "source-daemon", "autostart", "hooks", "source-package", "target-package",
  "target-service", "active-cli", "commit", "retire-app", "start", "finish",
];

/** What the plan found, kept in the intent record so a recovery works from the same facts. */
export interface Facts {
  platform: NodeJS.Platform;
  npmRoot: string;
  source: { dir: string | null; version: string | null; index: string | null };
  service: { files: string[]; task: boolean; launchdLoaded: boolean; manifest: boolean };
  daemon: { pid: number | null };
  autostart: { file: string | null; reg: string | null; guiPref: string | null };
  hooks: string[];
  apps: string[];
  caches: string[];
  activeBefore: string | null;
  target: { index: string; installed: boolean };
}

export interface HookEdit {
  event: string;
  group: number;
  hook: number;
  from: string;
}

export interface Intent {
  v: 1;
  id: string;
  from: string;
  to: string;
  startedAt: string;
  done: Step[];
  /** The step started but not yet recorded as done; an abort undoes it too. */
  current?: Step;
  facts: Facts;
  /** File → its copy, made before the first change. */
  copies: Record<string, string>;
  /** File → the text this replace wrote, so an undo never overwrites someone else's edit. */
  wrote: Record<string, string>;
  reg?: string;
  /** Settings file → each managed hook the replace changed and its old command. */
  hookEdits?: Record<string, HookEdit[]>;
  /** The generation the commit writes, so a repeated commit does not raise it twice. */
  ownerGeneration?: number;
  error?: string;
}

export interface Plan {
  refusals: string[];
  facts: Facts | null;
  actions: string[];
  nothing?: string;
}

const P = (m: { platform: NodeJS.Platform }) => (m.platform === "win32" ? path.win32 : path.posix);
const readOwner = (m: Machine) => parseOwner(() => m.read(P(m).join(m.stateRoot, OWNER_FILE)));
const readIntent = (m: Machine) => parseIntent(() => m.read(P(m).join(m.stateRoot, INTENT_FILE)));
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

// ---------- plan: read only ----------

function readJson(m: Machine, file: string): any {
  try {
    const t = m.read(file);
    return t === null ? null : JSON.parse(t);
  } catch {
    return undefined;
  }
}

/** Schema versions both products write today; a newer one is a format neither understands. */
const KNOWN_SCHEMA: Record<string, number> = { "mappings.json": 2, "pools.json": 1, "protection.json": 1, "rebind-arms.json": 1, "follow.json": 1 };

function profiles(m: Machine): { provider: string; name: string; dir: string }[] {
  const p = P(m);
  const out: { provider: string; name: string; dir: string }[] = [];
  for (const provider of ["claude", "codex", "antigravity"]) {
    for (const name of m.list(p.join(m.stateRoot, provider))) out.push({ provider, name, dir: p.join(m.stateRoot, provider, name) });
  }
  return out;
}

/** Formats this product would not keep working with the same result. */
export function compatProblems(m: Machine): string[] {
  const p = P(m);
  const out: string[] = [];
  for (const [file, known] of Object.entries(KNOWN_SCHEMA)) {
    const d = readJson(m, p.join(m.stateRoot, file));
    if (d && typeof d.schema === "number" && d.schema > known) out.push(`${file} has schema ${d.schema}; ${SELF.name} reads up to ${known}. Install a compatible ${SELF.name} version or keep using ${OTHER.name}.`);
  }
  if (SELF.npm !== SWITCH.npm) return out;
  // Rules Agent Switch keeps but does not act on: routing and protection would change silently.
  const remotes = readJson(m, p.join(m.stateRoot, "mappings.json"))?.remotes;
  if (remotes && typeof remotes === "object" && Object.keys(remotes).length) out.push(`remote routing rules (${Object.keys(remotes).join(", ")}) route by git remote, which ${SELF.name} does not do. Remove them in ${OTHER.name} (\`agent-switch unmap --remote …\`) or keep using it.`);
  const defaults = readJson(m, p.join(m.stateRoot, "protection.json"))?.defaults;
  if (defaults && typeof defaults === "object" && Object.keys(defaults).length) out.push(`protection defaults for all profiles are set; ${SELF.name} applies protection per profile only. Set them per profile, or keep using ${OTHER.name}.`);
  for (const pr of profiles(m)) if (m.exists(p.join(pr.dir, "account.json"))) out.push(`${pr.provider}/${pr.name} is pinned to one account; ${SELF.name} does not check the pin at sign-in. Remove the pin in ${OTHER.name}, or keep using it.`);
  return out;
}

/** Sessions, sign-ins and account moves that a replace must not cut off. */
export function busyWith(m: Machine): string[] {
  const p = P(m);
  const out: string[] = [];
  for (const entry of m.list(p.join(m.stateRoot, "staging"))) {
    const pid = Number(/-(\d+)$/.exec(entry)?.[1]);
    if (pid && m.pidAlive(pid)) out.push(`a sign-in is running (${entry})`);
  }
  for (const f of m.list(p.join(m.stateRoot, "switch-requests")).filter((f) => f.endsWith(".json"))) {
    const r = readJson(m, p.join(m.stateRoot, "switch-requests", f));
    if (r?.state === "approved" || r?.state === "executing") out.push(`an account move is ${r.state} (request ${r.id ?? f})`);
  }
  const arms = readJson(m, p.join(m.stateRoot, "rebind-arms.json"))?.arms;
  if (arms && typeof arms === "object" && Object.keys(arms).length) out.push(`an account move is armed (${Object.keys(arms).join(", ")})`);
  const tmux = readJson(m, p.join(m.stateRoot, "tmux-sessions.json"));
  for (const name of tmux && typeof tmux === "object" ? Object.keys(tmux) : []) {
    if (m.run("tmux", ["has-session", "-t", `=${name}`])?.status === 0) out.push(`a session is running in tmux (${name})`);
  }
  const hosted = readJson(m, p.join(m.stateRoot, "host", "sessions.json"));
  const rows = hosted && typeof hosted === "object" ? Object.values(hosted as Record<string, { window?: string; key?: string }>) : [];
  if (rows.length) {
    const socket = m.env.AGENT_SWITCH_HOST_SOCKET ?? `as-${typeof process.getuid === "function" ? process.getuid() : "user"}`;
    const r = m.run("tmux", ["-L", socket, "-f", "/dev/null", "list-windows", "-a", "-F", "#{window_id}"]);
    const live = new Set(r?.status === 0 ? r.stdout.split(/\s+/).filter(Boolean) : []);
    for (const s of rows) if (s?.window && live.has(s.window)) out.push(`a hosted session is running (${s.key ?? s.window})`);
  }
  return out;
}

function appRunning(m: Machine, p = OTHER): boolean | null {
  if (m.platform === "win32") {
    const r = m.run("tasklist", ["/fi", `IMAGENAME eq ${p.app}.exe`, "/nh", "/fo", "csv"]);
    return r && r.status === 0 ? r.stdout.toLowerCase().includes(`"${p.app}.exe"`) : null;
  }
  const r = m.run("pgrep", ["-x", p.app]);
  return r === null ? null : r.status === 0;
}

function plistArgs(text: string): string[] {
  const m = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text);
  return m ? [...m[1].matchAll(/<string>([^<]*)<\/string>/g)].map((x) => x[1]) : [];
}

/** The desktop app's login item, when it is proven to start the other app. */
function loginItem(m: Machine): { file: string | null; reg: string | null } {
  const p = P(m);
  const app = OTHER.app;
  if (m.platform === "darwin") {
    const file = p.join(m.home, "Library", "LaunchAgents", `${app}.plist`);
    const t = m.read(file);
    return { file: t !== null && plistArgs(t)[0]?.endsWith(`/${app}.app/Contents/MacOS/${app}`) ? file : null, reg: null };
  }
  if (m.platform === "linux") {
    for (const config of [m.env.XDG_CONFIG_HOME, p.join(m.home, ".config")]) {
      if (!config) continue;
      const file = p.join(config, "autostart", `${app}.desktop`);
      const exec = /^Exec=("?)([^\s"]+)\1/m.exec(m.read(file) ?? "")?.[2];
      if (exec && [app, `${app}.AppImage`].includes(p.basename(exec))) return { file, reg: null };
    }
    return { file: null, reg: null };
  }
  if (m.platform === "win32") {
    const q = m.run("reg", ["query", RUN_KEY, "/v", app]);
    const data = q?.status === 0 ? new RegExp(`${app}\\s+REG_SZ\\s+(.+)`).exec(q.stdout)?.[1].trim() : undefined;
    const exe = data?.replace(/^"([^"]*)".*$/, "$1");
    return { file: null, reg: exe && path.win32.basename(exe).toLowerCase() === `${app}.exe` ? data! : null };
  }
  return { file: null, reg: null };
}

/** Claude profile settings with a managed hook that does not run this product's command yet. */
function hookFiles(m: Machine): string[] {
  const p = P(m);
  const target = ownHookCommand(m);
  return profiles(m)
    .filter((pr) => pr.provider === "claude")
    .map((pr) => p.join(pr.dir, "config", "settings.json"))
    .filter((f) => {
      const d = readJson(m, f);
      return d && managedCommands(d).some((c) => c !== target);
    });
}

function managedCommands(settings: any): string[] {
  const out: string[] = [];
  for (const groups of Object.values(settings?.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) for (const h of Array.isArray(g?.hooks) ? g.hooks : []) if (h?.asw_managed === true && typeof h.command === "string") out.push(h.command);
  }
  return out;
}

function npmRootOf(m: Machine): string | null {
  const r = m.run("npm", ["root", "-g"]);
  return r && r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** Reads the machine and says whether a replace can run, and what it would do. Changes nothing. */
export function planReplace(m: Machine): Plan {
  const p = P(m);
  const refusals: string[] = [];
  if (readIntent(m)) {
    return { refusals: [`Another replace is in progress (${p.join(m.stateRoot, INTENT_FILE)}). Run \`agent-switch replace --recover\` to finish it, or \`agent-switch replace --abort\` to undo it.`], facts: null, actions: [] };
  }
  const owner = readOwner(m);
  if (owner === "unreadable") return { refusals: [`Cannot verify ownership of ${p.join(m.stateRoot, OWNER_FILE)}. No changes were made. Resolve the conflict and retry.`], facts: null, actions: [] };

  const found = findProduct(m, OTHER);
  const live = found.filter((f) => f.state !== "stale");
  if (owner?.product === SELF.npm && live.filter((f) => !f.cache).length === 0) {
    return { refusals: [], facts: null, actions: [], nothing: `${SELF.name} already owns this state folder; there is no ${OTHER.name} to replace.` };
  }
  if (!owner && found.length === 0) {
    return { refusals: [], facts: null, actions: [], nothing: `No ${OTHER.name} was found for this user; nothing to replace. Install ${SELF.name} as usual.` };
  }

  for (const f of found.filter((f) => f.state === "unreadable")) refusals.push(`Cannot verify ownership of ${f.what} (${f.where}). No changes were made. Resolve the conflict and retry.`);
  const npmRoot = npmRootOf(m);
  if (!npmRoot) refusals.push(`npm did not answer (\`npm root -g\`). The replace installs ${SELF.npm} with npm; make npm available and retry.`);

  const isNpm = (f: Finding) => f.what.startsWith("npm package");
  const sourceDir = live.find((f) => isNpm(f) && npmRoot && p.resolve(f.where) === p.join(npmRoot, ...OTHER.npm.split("/")))?.where ?? null;
  for (const f of live.filter((f) => isNpm(f) && f.where !== sourceDir)) {
    refusals.push(`This installation is managed outside npm's global folder: ${f.what} at ${f.where}. Remove it with the package manager that installed it (${f.remove}), then retry.`);
  }
  const apps = live.filter((f) => f.what.startsWith("desktop app") && !f.cache);
  for (const f of apps) {
    if (m.platform !== "darwin") refusals.push(`This installation is managed outside your user account: ${f.what} at ${f.where}. Remove it with its installer (${f.remove}), then retry.`);
  }
  const running = appRunning(m);
  if (running !== false) refusals.push(running ? `The ${OTHER.name} desktop app is running. Quit it (window and menu-bar icon), then retry.` : `Could not check whether the ${OTHER.name} desktop app is running. Quit it if it is, then retry.`);
  for (const b of busyWith(m)) refusals.push(`A live session, login or account move is using this state: ${b}. Finish it, then retry.`);
  refusals.push(...compatProblems(m));

  const manifest = readJson(m, p.join(m.stateRoot, "service-manifest.json"));
  const services = found.filter((f) => f.what.startsWith("background service") && f.state !== "unreadable");
  const ownManifest = manifest && manifest.label === SELF.label;
  const sourceVersion = sourceDir ? (readJson(m, p.join(sourceDir, "package.json"))?.version ?? null) : null;
  const sourceIndex = sourceDir ? p.join(sourceDir, "dist", "index.js") : null;
  const pidText = m.read(p.join(m.stateRoot, "daemon.pid"));
  const pid = pidText ? Number(pidText.trim()) || null : null;
  const item = loginItem(m);
  const gui = readJson(m, p.join(m.stateRoot, "gui-settings.json"));
  const targetDir = npmRoot ? p.join(npmRoot, ...SELF.npm.split("/")) : "";
  const targetPkg = npmRoot ? readJson(m, p.join(targetDir, "package.json")) : null;
  let active: string | null = null;
  try {
    active = m.read(p.join(m.stateRoot, "active-cli"))?.trim() || null;
  } catch {
    /* unreadable: nothing to restore */
  }

  const facts: Facts = {
    platform: m.platform,
    npmRoot: npmRoot ?? "",
    source: { dir: sourceDir, version: sourceVersion, index: sourceIndex },
    service: {
      files: services.filter((f) => f.where !== "Task Scheduler" && !f.where.startsWith("launchd")).map((f) => f.where),
      task: services.some((f) => f.where === "Task Scheduler"),
      launchdLoaded: services.some((f) => f.where.startsWith("launchd")),
      manifest: !!manifest && !ownManifest,
    },
    daemon: { pid },
    autostart: { ...item, guiPref: typeof gui?.autostart?.state === "string" ? gui.autostart.state : null },
    hooks: hookFiles(m),
    apps: apps.filter(() => m.platform === "darwin").map((f) => f.where),
    caches: found.filter((f) => f.cache).map((f) => p.dirname(f.where)),
    activeBefore: active,
    target: { index: p.join(targetDir, "dist", "index.js"), installed: targetPkg?.name === SELF.npm },
  };
  const hadService = facts.service.files.length > 0 || facts.service.task || facts.service.launchdLoaded;
  const actions = [
    ...(hadService ? [`stop and remove the ${OTHER.name} background service; register ${SELF.name}'s (${SELF.label})`] : []),
    ...(pid ? [`stop the running daemon (pid ${pid})`] : []),
    ...(item.file || item.reg ? [`remove the ${OTHER.name} app's login item (${item.file ?? `${RUN_KEY}\\${OTHER.app}`}); ${SELF.name}'s app adds its own on first start`] : []),
    ...(facts.hooks.length ? [`point the managed hooks of ${facts.hooks.length} Claude profile(s) at ${SELF.name}`] : []),
    ...(sourceDir ? [`npm uninstall -g ${OTHER.npm}`] : []),
    ...(facts.target.installed ? [] : [`npm install -g ${SELF.npm}@${m.self.version}`]),
    `make ${SELF.name} the owner of ${m.stateRoot} and of the \`agent-switch\` command`,
    ...facts.apps.map((a) => `move ${a} to the Trash`),
    ...facts.caches.map((c) => `delete the cached ${OTHER.name} app ${c}`),
  ];
  return { refusals, facts, actions };
}

// ---------- run ----------

interface Ctx {
  m: Machine;
  intent: Intent;
  notes: string[];
}

const intentFile = (m: Machine) => P(m).join(m.stateRoot, INTENT_FILE);
const copiesDir = (c: Ctx) => P(c.m).join(c.m.stateRoot, "replace-copies", c.intent.id);

function save(c: Ctx): void {
  c.m.write(intentFile(c.m), JSON.stringify(c.intent, null, 2) + "\n");
}

/** Only a digest of what was written is kept: the file may hold a secret. */
const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Keeps the file's text before the first change; a second call keeps the first copy. */
function keep(c: Ctx, file: string, text: string | null = c.m.read(file)): void {
  if (file in c.intent.copies || text === null) return;
  const copy = P(c.m).join(copiesDir(c), `${Object.keys(c.intent.copies).length}-${P(c.m).basename(file)}`);
  c.m.write(copy, text);
  c.intent.copies[file] = copy;
  save(c);
}

function writeOwned(c: Ctx, file: string, text: string): void {
  c.intent.wrote[file] = digest(text);
  save(c);
  c.m.write(file, text);
}

/** Whether the file still holds what this replace wrote (or was never written by it). */
function untouched(c: Ctx, file: string): boolean {
  const now = c.m.read(file);
  return !(file in c.intent.wrote) || now === null || digest(now) === c.intent.wrote[file];
}

/** Puts the copy back, unless someone else changed the file since this replace wrote it. */
function restore(c: Ctx, file: string): void {
  const copy = c.intent.copies[file];
  if (!copy) return;
  if (!untouched(c, file)) {
    c.notes.push(`kept ${file}: it was changed after the replace wrote it; the earlier version is in ${copy}`);
    return;
  }
  const text = c.m.read(copy);
  if (text !== null) c.m.write(file, text);
}

/** The daemon in `daemon.pid`, if that process is still one: a pid can be reused. */
function liveDaemon(c: Ctx, pid: number | null): number | null {
  if (!pid || !c.m.pidAlive(pid)) return null;
  if (c.m.platform === "win32") {
    const r = tool(c, "tasklist", ["/fi", `PID eq ${pid}`, "/fo", "csv", "/nh"]);
    if (!r || r.status !== 0) throw new Error(`cannot verify that pid ${pid} is the daemon; stop it, then run \`agent-switch replace --recover\``);
    return /"node(\.exe)?"/i.test(r.stdout) ? pid : null;
  }
  const r = tool(c, "ps", ["-o", "args=", "-p", String(pid)]);
  if (!r) throw new Error(`cannot verify that pid ${pid} is the daemon; stop it, then run \`agent-switch replace --recover\``);
  return r.status === 0 && /index\.js\s+service\s+run\b/.test(r.stdout) ? pid : null;
}

/** Starts `p`'s registered service again, or its daemon when it ran without one. */
function startService(c: Ctx, p: Product, files: string[], task: boolean, index: string | null, daemonRan: boolean): void {
  const { m } = c;
  if (m.platform === "darwin" && files.length) {
    for (const f of files) {
      tool(c, "launchctl", ["unload", f]);
      tool(c, "launchctl", ["load", f]);
    }
  } else if (m.platform === "linux" && files.length) tool(c, "systemctl", ["--user", "restart", p.unit]);
  else if (m.platform === "win32" && task) tool(c, "schtasks", ["/run", "/tn", p.label]);
  else if (daemonRan && index && m.exists(index)) {
    if (tool(c, m.node, [index, "service", "start"])?.status !== 0) c.notes.push("start the background daemon with `agent-switch service start`");
  }
}

function tool(c: Ctx, cmd: string, args: string[], vars?: Record<string, string>): { status: number; stdout: string } | null {
  return c.m.run(cmd, args, vars);
}

function must(c: Ctx, what: string, r: { status: number; stdout: string } | null): void {
  if (!r || r.status !== 0) throw new Error(`${what} failed${r ? ` (exit ${r.status})` : " (no answer)"}`);
}

const serviceFileFor = (m: Machine): string =>
  m.platform === "darwin" ? P(m).join(m.home, "Library", "LaunchAgents", `${SELF.label}.plist`) : P(m).join(m.home, ".config", "systemd", "user", SELF.unit);

type Action = { do(c: Ctx): void; undo?(c: Ctx): void };

const ACTIONS: Record<Step, Action> = {
  "source-service": {
    do(c) {
      const { m } = c;
      const f = c.intent.facts;
      for (const file of f.service.files) {
        keep(c, file);
        if (m.platform === "darwin") tool(c, "launchctl", ["unload", file]);
        else tool(c, "systemctl", ["--user", "disable", "--now", OTHER.unit]);
        m.remove(file);
      }
      if (m.platform === "linux" && f.service.files.length) tool(c, "systemctl", ["--user", "daemon-reload"]);
      if (f.service.launchdLoaded) tool(c, "launchctl", ["remove", OTHER.label]);
      if (f.service.task) {
        const q = tool(c, "schtasks", ["/query", "/tn", OTHER.label, "/xml"]);
        if (q?.status === 0) {
          keep(c, P(m).join(copiesDir(c), "task.xml"), q.stdout);
          must(c, `schtasks /delete /tn ${OTHER.label}`, tool(c, "schtasks", ["/delete", "/tn", OTHER.label, "/f"]));
        }
      }
      const manifest = P(m).join(m.stateRoot, "service-manifest.json");
      if (f.service.manifest && m.exists(manifest)) {
        keep(c, manifest);
        m.remove(manifest);
      }
    },
    undo(c) {
      const { m } = c;
      const f = c.intent.facts;
      for (const file of f.service.files) {
        if (!m.exists(file)) restore(c, file);
        if (m.platform === "darwin") tool(c, "launchctl", ["load", file]);
      }
      if (m.platform === "linux" && f.service.files.length) {
        tool(c, "systemctl", ["--user", "daemon-reload"]);
        tool(c, "systemctl", ["--user", "enable", "--now", OTHER.unit]);
      }
      const xml = c.intent.copies[P(m).join(copiesDir(c), "task.xml")];
      if (f.service.task && xml && tool(c, "schtasks", ["/query", "/tn", OTHER.label])?.status !== 0) {
        must(c, `schtasks /create /tn ${OTHER.label}`, tool(c, "schtasks", ["/create", "/tn", OTHER.label, "/xml", xml, "/f"]));
      }
      const manifest = P(m).join(m.stateRoot, "service-manifest.json");
      if (f.service.manifest && !m.exists(manifest)) restore(c, manifest);
    },
  },
  "source-daemon": {
    do(c) {
      const pid = liveDaemon(c, c.intent.facts.daemon.pid);
      if (!pid) return;
      c.m.kill(pid);
      for (let i = 0; i < 50 && c.m.pidAlive(pid); i++) c.m.wait(200);
      if (c.m.pidAlive(pid)) throw new Error(`the daemon (pid ${pid}) did not stop`);
    },
    // Started again after the abort, once the intent record no longer fences it.
  },
  autostart: {
    do(c) {
      const { m } = c;
      const a = c.intent.facts.autostart;
      if (a.file) {
        keep(c, a.file);
        m.remove(a.file);
      }
      if (a.reg) {
        c.intent.reg = a.reg;
        save(c);
        tool(c, "reg", ["delete", RUN_KEY, "/v", OTHER.app, "/f"]);
      }
      // A stored "on" makes the next app check for its own login item, which does
      // not exist yet; unset lets the new app add it as on a first start.
      if (a.guiPref === "enabled") {
        const file = P(m).join(m.stateRoot, "gui-settings.json");
        const d = readJson(m, file);
        if (d && d.autostart?.state === "enabled") {
          keep(c, file);
          writeOwned(c, file, JSON.stringify({ ...d, autostart: { state: "unset" } }, null, 2) + "\n");
        }
      }
    },
    undo(c) {
      const a = c.intent.facts.autostart;
      if (a.file && !c.m.exists(a.file)) restore(c, a.file);
      if (c.intent.reg) tool(c, "reg", ["add", RUN_KEY, "/v", OTHER.app, "/t", "REG_SZ", "/d", c.intent.reg, "/f"]);
      restore(c, P(c.m).join(c.m.stateRoot, "gui-settings.json"));
    },
  },
  // A settings file can hold an API key, so no copy of it is kept: the intent
  // record names each changed hook and its old command, nothing else.
  hooks: {
    do(c) {
      const target = ownHookCommand(c.m);
      c.intent.hookEdits ??= {};
      for (const file of c.intent.facts.hooks) {
        const text = c.m.read(file);
        const d = text === null ? null : JSON.parse(text);
        if (!d || !managedCommands(d).some((x) => x !== target)) continue;
        const edits: HookEdit[] = c.intent.hookEdits[file] ?? [];
        for (const [event, groups] of Object.entries(d.hooks ?? {})) {
          if (!Array.isArray(groups)) continue;
          groups.forEach((g: any, gi: number) =>
            (Array.isArray(g?.hooks) ? g.hooks : []).forEach((h: any, hi: number) => {
              if (h?.asw_managed !== true || h.command === target) return;
              if (!edits.some((e) => e.event === event && e.group === gi && e.hook === hi)) edits.push({ event, group: gi, hook: hi, from: h.command });
              h.command = target;
            }),
          );
        }
        c.intent.hookEdits[file] = edits;
        writeOwned(c, file, JSON.stringify(d, null, 2) + "\n");
      }
    },
    undo(c) {
      for (const [file, edits] of Object.entries(c.intent.hookEdits ?? {})) {
        if (!untouched(c, file)) {
          c.notes.push(`kept ${file}: it was changed after the replace wrote it; its managed hooks still run ${SELF.name}`);
          continue;
        }
        const text = c.m.read(file);
        if (text === null) continue;
        const d = JSON.parse(text);
        for (const e of edits) {
          const h = d.hooks?.[e.event]?.[e.group]?.hooks?.[e.hook];
          if (h?.asw_managed === true) h.command = e.from;
        }
        c.m.write(file, JSON.stringify(d, null, 2) + "\n");
      }
    },
  },
  "source-package": {
    do(c) {
      const { dir } = c.intent.facts.source;
      if (!dir || !c.m.exists(dir)) return;
      must(c, `npm uninstall -g ${OTHER.npm}`, tool(c, "npm", ["uninstall", "-g", OTHER.npm], { AGENT_PLATFORM_REPLACE: c.intent.id }));
      if (c.m.exists(P(c.m).join(dir, "package.json"))) throw new Error(`${OTHER.npm} is still installed at ${dir}`);
    },
    undo(c) {
      const { dir, version } = c.intent.facts.source;
      if (!dir || c.m.exists(P(c.m).join(dir, "package.json"))) return;
      must(c, `npm install -g ${OTHER.npm}`, tool(c, "npm", ["install", "-g", `${OTHER.npm}@${version ?? "latest"}`], { AGENT_PLATFORM_REPLACE: c.intent.id }));
    },
  },
  "target-package": {
    do(c) {
      const t = c.intent.facts.target;
      if (t.installed || c.m.exists(t.index)) return;
      must(c, `npm install -g ${SELF.npm}`, tool(c, "npm", ["install", "-g", `${SELF.npm}@${c.m.self.version}`], { AGENT_PLATFORM_REPLACE: c.intent.id }));
      if (readJson(c.m, P(c.m).join(P(c.m).dirname(P(c.m).dirname(t.index)), "package.json"))?.name !== SELF.npm) throw new Error(`${SELF.npm} is not in ${c.intent.facts.npmRoot} after npm install`);
    },
    undo(c) {
      const t = c.intent.facts.target;
      if (!t.installed && c.m.exists(t.index)) tool(c, "npm", ["uninstall", "-g", SELF.npm], { AGENT_PLATFORM_REPLACE: c.intent.id });
    },
  },
  "target-service": {
    do(c) {
      const { m } = c;
      const f = c.intent.facts;
      if (!(f.service.files.length || f.service.task || f.service.launchdLoaded)) return;
      const args = [f.target.index, "service", "run"];
      const log = P(m).join(m.stateRoot, "daemon.log");
      let files: string[];
      // A registration of this product that exists already is kept as a copy, so an abort puts it back.
      if (m.platform === "win32") {
        const q = tool(c, "schtasks", ["/query", "/tn", SELF.label, "/xml"]);
        if (q?.status === 0) keep(c, P(m).join(copiesDir(c), "task-target.xml"), q.stdout);
      } else keep(c, serviceFileFor(m));
      if (m.platform === "darwin") {
        const plist = serviceFileFor(m);
        writeOwned(c, plist, launchdPlist(m.node, args, log, SELF.label));
        tool(c, "launchctl", ["unload", plist]);
        must(c, "launchctl load", tool(c, "launchctl", ["load", plist]));
        files = [plist];
      } else if (m.platform === "linux") {
        const unit = serviceFileFor(m);
        writeOwned(c, unit, systemdUnit(m.node, args));
        tool(c, "systemctl", ["--user", "daemon-reload"]);
        must(c, `systemctl --user enable --now ${SELF.unit}`, tool(c, "systemctl", ["--user", "enable", "--now", SELF.unit]));
        files = [unit];
      } else {
        must(c, "schtasks /create", tool(c, "schtasks", schtasksCreateArgs(m.node, args, SELF.label)));
        files = [`schtasks:${SELF.label}`];
      }
      writeOwned(c, P(m).join(m.stateRoot, "service-manifest.json"), JSON.stringify({ label: SELF.label, files, invocation: { exec: m.node, args } }, null, 2) + "\n");
    },
    undo(c) {
      const { m } = c;
      if (!(c.intent.facts.service.files.length || c.intent.facts.service.task || c.intent.facts.service.launchdLoaded)) return;
      const file = serviceFileFor(m);
      if (m.platform === "darwin") {
        tool(c, "launchctl", ["unload", file]);
        if (c.intent.copies[file]) restore(c, file);
        else if (untouched(c, file)) m.remove(file);
      } else if (m.platform === "linux") {
        tool(c, "systemctl", ["--user", "disable", "--now", SELF.unit]);
        if (c.intent.copies[file]) restore(c, file);
        else if (untouched(c, file)) m.remove(file);
      } else {
        tool(c, "schtasks", ["/delete", "/tn", SELF.label, "/f"]);
        const xml = c.intent.copies[P(m).join(copiesDir(c), "task-target.xml")];
        if (xml) must(c, `schtasks /create /tn ${SELF.label}`, tool(c, "schtasks", ["/create", "/tn", SELF.label, "/xml", xml, "/f"]));
      }
      const manifest = P(m).join(m.stateRoot, "service-manifest.json");
      if (readJson(m, manifest)?.label === SELF.label) m.remove(manifest);
    },
  },
  "active-cli": {
    do(c) {
      writeOwned(c, P(c.m).join(c.m.stateRoot, "active-cli"), `${c.intent.facts.target.index}\n`);
    },
    undo(c) {
      const file = P(c.m).join(c.m.stateRoot, "active-cli");
      const before = c.intent.facts.activeBefore;
      if (before) c.m.write(file, `${before}\n`);
      else c.m.remove(file);
    },
  },
  commit: {
    do(c) {
      const before = readOwner(c.m);
      if (before && before !== "unreadable" && before.product === SELF.npm && c.intent.ownerGeneration === before.generation) return;
      const generation = before && before !== "unreadable" ? before.generation + 1 : 1;
      c.intent.ownerGeneration = generation;
      save(c);
      c.m.write(P(c.m).join(c.m.stateRoot, OWNER_FILE), JSON.stringify(ownerRecord(SELF, generation, c.intent.facts.target.index, c.m.now()), null, 2) + "\n");
    },
  },
  "retire-app": {
    do(c) {
      for (const app of c.intent.facts.apps) if (c.m.exists(app)) c.m.trash(app);
      for (const dir of c.intent.facts.caches) c.m.remove(dir);
    },
  },
  // The service registered before the commit found the folder fenced and
  // stepped aside; now the intent record is committed to this product.
  start: {
    do(c) {
      const f = c.intent.facts;
      const hadService = f.service.files.length > 0 || f.service.task || f.service.launchdLoaded;
      startService(c, SELF, hadService && c.m.platform !== "win32" ? [serviceFileFor(c.m)] : [], hadService, f.target.index, !!f.daemon.pid);
    },
  },
  finish: {
    do(c) {
      const left = findProduct(c.m, OTHER).filter((f) => f.state !== "stale");
      if (left.length) throw new Error(`still found: ${left.map((f) => `${f.what} at ${f.where} (${f.remove})`).join("; ")}`);
      c.m.remove(copiesDir(c));
      c.m.remove(intentFile(c.m));
    },
  },
};

export interface Outcome {
  ok: boolean;
  committed: boolean;
  notes: string[];
  error?: string;
}

/** Where a test stops the run, like a killed process: after a step was recorded,
 *  after it ran but before it was recorded, or (`started`) once it was marked as
 *  started but before it did anything. */
export interface Crash {
  step: Step;
  recorded: boolean;
  started?: true;
}

function resume(c: Ctx, crash?: Crash): Outcome {
  for (const step of STEPS) {
    if (c.intent.done.includes(step)) continue;
    try {
      if (c.intent.current !== step) {
        c.intent.current = step;
        save(c);
      }
      if (crash?.step === step && crash.started) throw Object.assign(new Error(`stopped at the start of ${step}`), { crash: true });
      ACTIONS[step].do(c);
      if (crash?.step === step && !crash.recorded) throw Object.assign(new Error(`stopped in ${step}`), { crash: true });
    } catch (e) {
      if ((e as { crash?: boolean }).crash) throw e;
      c.intent.error = `${step}: ${(e as Error).message}`;
      if (step !== "finish") save(c);
      const committed = c.intent.done.includes("commit");
      return { ok: false, committed, notes: c.notes, error: c.intent.error };
    }
    if (step === "finish") break;
    c.intent.done.push(step);
    delete c.intent.current;
    delete c.intent.error;
    save(c);
    if (crash?.step === step) throw new Error(`stopped after ${step}`);
  }
  return { ok: true, committed: true, notes: c.notes };
}

/** One replace command at a time: run, recover and abort all change the machine. */
function locked<T>(m: Machine, fn: () => T): T {
  const lock = P(m).join(m.stateRoot, "replace.lock");
  if (!m.create(lock, `${process.pid}\n`)) {
    const holder = Number(m.read(lock)?.trim());
    if (holder && m.pidAlive(holder)) throw new Error(`another replace command is running (pid ${holder}); wait for it to finish`);
    // Left by a process that is gone: taken over once.
    m.remove(lock);
    if (!m.create(lock, `${process.pid}\n`)) throw new Error("another replace command started at the same time");
  }
  try {
    return fn();
  } finally {
    m.remove(lock);
  }
}

/** Runs a plan. `crash` stops it like a killed process would, for the recovery tests. */
export function runReplace(m: Machine, plan: Plan, crash?: Crash): Outcome {
  if (!plan.facts || plan.refusals.length) throw new Error("the plan refuses");
  const facts = plan.facts;
  return locked(m, () => {
    const intent: Intent = { v: 1, id: `${Date.parse(m.now()) || 0}-${process.pid}`, from: OTHER.npm, to: SELF.npm, startedAt: m.now(), done: [], facts, copies: {}, wrote: {} };
    if (!m.create(intentFile(m), JSON.stringify(intent, null, 2) + "\n")) throw new Error("another replace started at the same time");
    return resume({ m, intent, notes: [] }, crash);
  });
}

function loadIntent(m: Machine): Intent {
  const raw = readIntent(m) as Intent | null;
  if (!raw) throw new Error("no replace is in progress");
  if (raw.v !== 1 || !Array.isArray(raw.done) || !raw.facts) throw new Error(`cannot read ${intentFile(m)}; nothing was changed`);
  if (raw.to !== SELF.npm) throw new Error(`the replace in progress is to ${raw.to === OTHER.npm ? OTHER.name : raw.to}; finish it with that product's \`replace --recover\``);
  return raw;
}

export function recoverReplace(m: Machine, crash?: Crash): Outcome {
  return locked(m, () => resume({ m, intent: loadIntent(m), notes: [] }, crash));
}

/** Whether the owner record already names this product for this replace. */
function committed(m: Machine, intent: Intent): boolean {
  if (intent.done.includes("commit")) return true;
  const owner = readOwner(m);
  return intent.current === "commit" && !!owner && owner !== "unreadable" && owner.product === SELF.npm && owner.generation === intent.ownerGeneration;
}

/** Undoes the steps done, last first. Only before the owner record changed hands.
 *  An undo that fails stops here and keeps the intent record and the copies. */
export function abortReplace(m: Machine): Outcome {
  return locked(m, () => {
    const intent = loadIntent(m);
    const c: Ctx = { m, intent, notes: [] };
    if (committed(m, intent)) throw new Error(`${SELF.name} already owns the state folder; finish with \`agent-switch replace --recover\`, or replace it back with \`npx ${OTHER.npm} replace\``);
    for (const step of [...(intent.current ? [intent.current] : []), ...[...intent.done].reverse()]) {
      try {
        ACTIONS[step].undo?.(c);
      } catch (e) {
        intent.error = `undo ${step}: ${(e as Error).message}`;
        save(c);
        return { ok: false, committed: false, notes: c.notes, error: intent.error };
      }
      intent.done = intent.done.filter((s) => s !== step);
      if (intent.current === step) delete intent.current;
      save(c);
    }
    m.remove(copiesDir(c));
    m.remove(intentFile(m));
    // Restarted only now: while the intent record existed, the daemon would have stepped aside.
    const f = intent.facts;
    startService(c, OTHER, f.service.files, f.service.task, f.source.index, !!f.daemon.pid);
    return { ok: true, committed: false, notes: c.notes };
  });
}

export const PRIVACY_NOTE =
  "macOS keeps privacy permissions per app, so the ones you gave the old app do not carry over: notifications, and for Agent Nexus also Automation of Mail (login mail). " +
  `${SELF.name}'s app asks again the first time it needs one. If it does not ask, or you said no, allow ${SELF.app} in System Settings → Notifications and System Settings → Privacy & Security → Automation. ` +
  `You can remove ${OTHER.app} from those lists.`;

// ---------- the real machine and the command ----------

export function realMachine(): Machine {
  const probe = machineProbeEnv();
  const base = probeRoot(process.env, fs.existsSync);
  const index = fileURLToPath(new URL("./index.js", import.meta.url));
  let version = "latest";
  try {
    version = JSON.parse(fs.readFileSync(path.join(path.dirname(index), "..", "package.json"), "utf8")).version ?? version;
  } catch {
    /* a bare dist: npm picks the latest */
  }
  return {
    ...probe,
    write(file, text) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, text, { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
    // Written whole to a side file, then linked into place: a crash never leaves a half record.
    create(file, text) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.new`;
      fs.writeFileSync(tmp, text, { mode: 0o600 });
      try {
        fs.linkSync(tmp, file);
        return true;
      } catch (e: any) {
        if (e?.code === "EEXIST") return false;
        throw e;
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    },
    remove: (p) => fs.rmSync(p, { recursive: true, force: true }),
    trash(p) {
      const bin = path.join(os.homedir(), ".Trash");
      fs.mkdirSync(bin, { recursive: true });
      let to = path.join(bin, path.basename(p));
      for (let i = 2; fs.existsSync(to); i++) to = path.join(bin, `${path.basename(p, ".app")} ${i}.app`);
      fs.renameSync(p, to);
    },
    pidAlive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e: any) {
        return e?.code === "EPERM";
      }
    },
    kill(pid) {
      if (base) return;
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    },
    wait: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    node: process.execPath,
    self: { index, version },
    now: () => new Date().toISOString(),
  };
}

function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => rl.question(question, (a) => (rl.close(), resolve(/^y(es)?$/i.test(a.trim())))));
}

function report(o: Outcome, json: boolean, m: Machine): void {
  if (json) {
    console.log(JSON.stringify(o));
    if (!o.ok) process.exitCode = 1;
    return;
  }
  for (const n of o.notes) console.error(`note: ${n}`);
  if (!o.ok) {
    die(
      `the replace stopped: ${o.error}\n` +
        (o.committed
          ? `${SELF.name} already owns the state folder. Fix the cause, then run \`agent-switch replace --recover\` to finish.`
          : `Run \`agent-switch replace --recover\` to finish it, or \`agent-switch replace --abort\` to undo it.`),
    );
  }
  if (!o.committed) return void console.log(`Undone. ${OTHER.name} is as it was.`);
  console.log(`${SELF.name} replaced ${OTHER.name}. Your accounts, usage history and routing are unchanged.`);
  console.log("Open a new terminal (or run `exec $SHELL`) so the shell uses the new command.");
  if (m.platform === "darwin") console.log(PRIVACY_NOTE);
}

export async function cmdReplace(flags: Record<string, string | boolean>, m: Machine = realMachine()): Promise<void> {
  const json = !!flags.json;
  if (flags.recover) return report(recoverReplace(m), json, m);
  if (flags.abort) return report(abortReplace(m), json, m);
  const plan = planReplace(m);
  if (plan.nothing) return void (json ? console.log(JSON.stringify({ ok: true, nothing: plan.nothing })) : console.log(plan.nothing));
  if (plan.refusals.length) {
    if (json) console.log(JSON.stringify({ ok: false, refusals: plan.refusals }));
    die(`cannot replace ${OTHER.name} with ${SELF.name}:\n${plan.refusals.map((r) => `  - ${r}`).join("\n")}`);
  }
  if (!json || flags.plan) {
    const say = json ? () => {} : (l: string) => console.log(l);
    say(`Replace ${OTHER.name} with ${SELF.name}. This will:`);
    for (const a of plan.actions) say(`  - ${a}`);
    say("Profiles, credentials, usage history and routing stay where they are.");
  }
  if (flags.plan) return void (json ? console.log(JSON.stringify({ ok: true, actions: plan.actions })) : undefined);
  if (!flags.yes) {
    if (!process.stdin.isTTY) die("add --yes to replace without asking");
    if (!(await ask("Continue? [y/N] "))) return void console.log("Nothing was changed.");
  }
  report(runReplace(m, plan), json, m);
}
