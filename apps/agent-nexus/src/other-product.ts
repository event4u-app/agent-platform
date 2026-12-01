/**
 * Agent Switch and Agent Nexus share the state folder and the agent-config
 * link. Each can be installed alone, and both together: then Agent Nexus does
 * the switching and Agent Switch passes every `agent-switch` command on to
 * `agent-nexus` (its `dist/nexus-bridge.js`). A Switch without that bridge would
 * run its own daemon and write the state folder beside Nexus, so it blocks.
 * This finds an installation of the other product: its global npm package, its
 * background service and its desktop app. Commands that install or repoint the
 * service or the shell integration refuse while a blocking one is found.
 *
 * A name alone proves nothing where the registration or package can be read:
 * a finding needs the package name, the bundle id, or a service that runs the
 * other product's CLI. A registration whose program is gone cannot run, so it
 * is reported with the way to remove it and does not block. One that exists
 * under the other product's name but cannot be read blocks, because whether it
 * runs is unknown. A tool that does not answer (no launchctl, a timeout) is no
 * evidence and blocks nothing.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { fenceRefusal } from "./ownership.js";
import { ROOT, die } from "./profiles.js";

export interface Product {
  name: string;
  npm: string;
  /** launchd label and Windows logon task name. */
  label: string;
  /** systemd user unit. */
  unit: string;
  /** Desktop app bundle, binary and native package name. */
  app: string;
  bundleId: string;
  /** Folder under the state root where the CLI caches the portable app. */
  guiCache: string;
}

export const SWITCH: Product = {
  name: "Agent Switch",
  npm: "@event4u/agent-switch",
  label: "com.event4u.agent-switch",
  unit: "agent-switch.service",
  app: "agent-switch",
  bundleId: "com.event4u.agent-switch",
  guiCache: "gui",
};

export const NEXUS: Product = {
  name: "Agent Nexus",
  npm: "@event4u/agent-nexus",
  label: "com.event4u.agent-nexus",
  unit: "agent-nexus.service",
  app: "agent-nexus",
  bundleId: "com.event4u.agent-nexus",
  guiCache: "gui-nexus",
};

export const SELF = NEXUS;
export const OTHER = SWITCH;

/** Operating-system access, injected so tests never read the real machine. */
export interface ProbeEnv {
  platform: NodeJS.Platform;
  home: string;
  stateRoot: string;
  env: Record<string, string | undefined>;
  /** A machine-wide path, as the probe sees it. */
  sys(p: string): string;
  /** File text; null when absent; throws when it exists but cannot be read. */
  read(file: string): string | null;
  exists(p: string): boolean;
  list(dir: string): string[];
  /** Null when the tool cannot be run or does not answer. */
  run(cmd: string, args: string[], vars?: Record<string, string>): { status: number; stdout: string } | null;
}

export type FindingState = "installed" | "unreadable" | "stale";

export interface Finding {
  state: FindingState;
  what: string;
  where: string;
  remove: string;
  /** A copy the CLI downloaded into the state folder: on its own it runs nothing. */
  cache?: true;
  /** An Agent Switch package that passes its commands on to Agent Nexus. */
  bridge?: true;
}

/** The file a Switch package carries when it passes its commands on to Nexus. */
export const BRIDGE_FILE = ["dist", "nexus-bridge.js"] as const;

/** The isolated test runner writes this file into the folder it names. */
export const PROBE_MARKER = ".agent-platform-test-isolated";

/** The test seam's root, honoured only beside the runner's marker: the variable
 *  alone, as a user might set it, changes nothing. */
export function probeRoot(vars: Record<string, string | undefined>, exists: (p: string) => boolean): string | null {
  const base = vars.AGENT_PLATFORM_PROBE_ROOT;
  return base && exists(path.join(base, PROBE_MARKER)) ? base : null;
}

/** A tool as the machine runs it. Under the test runner only a stand-in the test
 *  put at `<root>/bin/<tool>.mjs` is run; without one the tool does not answer,
 *  so no test can reach a real service manager or package manager. */
export function runTool(base: string | null, cmd: string, args: string[], vars: Record<string, string> = {}): { status: number; stdout: string } | null {
  const env = { ...process.env, ...vars };
  let r;
  if (base) {
    const stub = path.join(base, "bin", `${path.basename(cmd).replace(/\.(exe|cmd)$/i, "")}.mjs`);
    if (!fs.existsSync(stub)) return null;
    r = spawnSync(process.execPath, [stub, ...args], { encoding: "utf8", timeout: 30_000, env });
  } else if (process.platform === "win32" && cmd === "npm") {
    // On Windows npm is a script, which starts only through the shell.
    r = spawnSync("cmd.exe", ["/d", "/s", "/c", "npm", ...args], { encoding: "utf8", timeout: 600_000, windowsHide: true, env });
  } else {
    r = spawnSync(cmd, args, { encoding: "utf8", timeout: cmd === "npm" ? 600_000 : 5000, windowsHide: true, env });
  }
  return r.error || r.status === null ? null : { status: r.status, stdout: r.stdout ?? "" };
}

/** The real machine. Under the test runner, paths outside the home folder are
 *  re-rooted into its temporary machine and only the test's stand-in tools are
 *  asked, so a CLI a test starts never reads the developer's own installs. */
export function machineProbeEnv(): ProbeEnv {
  const base = probeRoot(process.env, fs.existsSync);
  const home = os.homedir();
  const inHome = (p: string) => p === home || p.startsWith(home + path.sep);
  return {
    platform: process.platform,
    home,
    stateRoot: ROOT,
    env: process.env,
    sys: (p) => (base && !inHome(p) ? path.join(base, p.replace(/^[A-Za-z]:/, "")) : p),
    read: (file) => {
      try {
        return fs.readFileSync(file, "utf8");
      } catch (e: any) {
        if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
        throw e;
      }
    },
    exists: (p) => fs.existsSync(p),
    list: (dir) => {
      try {
        return fs.readdirSync(dir);
      } catch {
        return [];
      }
    },
    run: (cmd, args, vars) => runTool(base, cmd, args, vars),
  };
}

/** Paths in the probed system's own spelling, whatever runs the probe. */
const P = (env: ProbeEnv): path.PlatformPath => (env.platform === "win32" ? path.win32 : path.posix);

type Read = { text: string } | "absent" | "unreadable";

function tryRead(env: ProbeEnv, file: string): Read {
  try {
    const text = env.read(file);
    return text === null ? "absent" : { text };
  } catch {
    return "unreadable";
  }
}

// ---------- npm ----------

function npmrcPrefix(env: ProbeEnv): string | null {
  const r = tryRead(env, P(env).join(env.home, ".npmrc"));
  if (typeof r !== "object") return null;
  const m = /^\s*prefix\s*=\s*(.+?)\s*$/m.exec(r.text);
  if (!m) return null;
  return m[1].replace(/^~(?=$|[\\/])/, env.home).replace(/\$\{HOME\}/g, env.home);
}

/**
 * Folders that package managers use for global installs only. A project's own
 * `node_modules` is never one of them: a package found there is not installed
 * for the user, and refusing on it would lock a user out on a wrong guess.
 */
function globalModuleRoots(env: ProbeEnv, product: Product): string[] {
  const p = P(env);
  const win = env.platform === "win32";
  const v = env.env;
  const under = (prefix: string) => (win ? p.join(prefix, "node_modules") : p.join(prefix, "lib", "node_modules"));
  const each = (dir: string, tail: string[]) => env.list(env.sys(dir)).map((x) => p.join(dir, x, ...tail));
  const roots: string[] = [];
  // npm links a global package's command into `<prefix>/bin` (`<prefix>` on Windows).
  for (const dir of (v.PATH ?? v.Path ?? "").split(p.delimiter).filter(Boolean)) {
    const bin = [SELF.app, OTHER.app].flatMap((c) => (win ? [`${c}.cmd`, `${c}.ps1`] : [c]));
    if (bin.some((c) => env.exists(env.sys(p.join(dir, c))))) roots.push(win ? p.join(dir, "node_modules") : under(p.dirname(dir)));
  }
  for (const prefix of [v.NPM_CONFIG_PREFIX, v.npm_config_prefix, npmrcPrefix(env)]) if (prefix) roots.push(under(prefix));
  const npmRoot = env.run("npm", ["root", "-g"]);
  if (npmRoot && npmRoot.status === 0 && npmRoot.stdout.trim()) roots.push(npmRoot.stdout.trim());
  // Every Node version a version manager installed has its own global folder.
  const nvm = v.NVM_DIR || p.join(env.home, ".nvm");
  roots.push(...each(p.join(nvm, "versions", "node"), win ? ["node_modules"] : ["lib", "node_modules"]));
  if (v.NVM_HOME) roots.push(...each(v.NVM_HOME, ["node_modules"]));
  for (const fnm of [v.FNM_DIR, p.join(env.home, ".local", "share", "fnm"), p.join(env.home, "Library", "Application Support", "fnm"), v.APPDATA && p.join(v.APPDATA, "fnm")]) {
    if (fnm) roots.push(...each(p.join(fnm, "node-versions"), win ? ["installation", "node_modules"] : ["installation", "lib", "node_modules"]));
  }
  roots.push(under(p.join(v.VOLTA_HOME || p.join(env.home, ".volta"), "tools", "image", "packages", ...product.npm.split("/"))));
  if (v.PNPM_HOME) roots.push(...each(p.join(v.PNPM_HOME, "global"), ["node_modules"]));
  roots.push(p.join(v.BUN_INSTALL || p.join(env.home, ".bun"), "install", "global", "node_modules"));
  roots.push(p.join(env.home, ".config", "yarn", "global", "node_modules"));
  if (v.LOCALAPPDATA) roots.push(p.join(v.LOCALAPPDATA, "Yarn", "Data", "global", "node_modules"));
  return [...new Set(roots.map((r) => env.sys(r)))];
}

function probeNpm(env: ProbeEnv, p: Product): Finding[] {
  const out: Finding[] = [];
  for (const root of globalModuleRoots(env, p)) {
    const dir = P(env).join(root, ...p.npm.split("/"));
    const r = tryRead(env, P(env).join(dir, "package.json"));
    const remove = `npm uninstall -g ${p.npm}`;
    if (r === "unreadable") out.push({ state: "unreadable", what: `npm package ${p.npm}`, where: dir, remove });
    else if (r !== "absent") {
      let name: unknown;
      try {
        name = JSON.parse(r.text)?.name;
      } catch {
        out.push({ state: "unreadable", what: `npm package ${p.npm}`, where: dir, remove });
        continue;
      }
      if (name !== p.npm) continue;
      // Switch keeps every command when the user turned its bridge off.
      const bridge = p.npm === SWITCH.npm && env.env.AGENT_SWITCH_BRIDGE !== "off" && env.exists(P(env).join(dir, ...BRIDGE_FILE));
      out.push({ state: "installed", what: `npm package ${p.npm}`, where: dir, remove, ...(bridge ? { bridge: true as const } : {}) });
    }
  }
  return out;
}

// ---------- background service ----------

/** What a registered program is: the other product's `service run`, gone, or something else. */
function programOf(env: ProbeEnv, p: Product, argv: string[]): "installed" | "stale" | "unreadable" | "foreign" {
  const run = argv.indexOf("service");
  if (run < 1 || argv[run + 1] !== "run") return "foreign";
  const script = argv[run - 1];
  if (!/index\.js$/.test(script)) return "foreign";
  if (!env.exists(script) || (run >= 2 && !env.exists(argv[0]))) return "stale";
  const pkg = tryRead(env, P(env).join(P(env).dirname(script), "..", "package.json"));
  if (pkg === "absent") return "foreign";
  if (pkg === "unreadable") return "unreadable";
  try {
    return JSON.parse(pkg.text)?.name === p.npm ? "installed" : "foreign";
  } catch {
    return "unreadable";
  }
}

function plistStrings(xml: string, key: string): string[] | null {
  const m = new RegExp(`<key>${key}</key>\\s*(<string>([^<]*)</string>|<array>([\\s\\S]*?)</array>)`).exec(xml);
  if (!m) return null;
  if (m[2] !== undefined) return [unescapeXml(m[2])];
  return [...m[3].matchAll(/<string>([^<]*)<\/string>/g)].map((x) => unescapeXml(x[1]));
}

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/** `launchctl list <label>` prints a plist-like dictionary; only its arguments matter here. */
function launchctlArgs(out: string): string[] {
  const m = /"ProgramArguments"\s*=\s*\(([\s\S]*?)\);/.exec(out);
  return m ? [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1].replace(/\\(.)/g, "$1")) : [];
}

/** Arguments of a Windows command line, quoted as `schtasks /tr` writes them. */
function splitCommandLine(s: string): string[] {
  return [...s.matchAll(/"([^"]*)"|(\S+)/g)].map((x) => x[1] ?? x[2]);
}

function serviceFinding(state: "installed" | "stale" | "unreadable", what: string, where: string, remove: string): Finding {
  return { state, what, where, remove };
}

function probeService(env: ProbeEnv, p: Product): Finding[] {
  if (env.platform === "darwin") {
    const plist = P(env).join(env.home, "Library", "LaunchAgents", `${p.label}.plist`);
    const what = `background service ${p.label}`;
    const remove = `launchctl unload "${plist}" and delete that file`;
    const r = tryRead(env, plist);
    if (r === "unreadable") return [serviceFinding("unreadable", what, plist, remove)];
    if (r !== "absent") {
      if (plistStrings(r.text, "Label")?.[0] !== p.label) return [];
      const state = programOf(env, p, plistStrings(r.text, "ProgramArguments") ?? []);
      return state === "foreign" ? [] : [serviceFinding(state, what, plist, remove)];
    }
    const loaded = env.run("launchctl", ["list", p.label]);
    if (!loaded || loaded.status !== 0) return [];
    const state = programOf(env, p, launchctlArgs(loaded.stdout));
    return state === "foreign" ? [] : [serviceFinding(state, what, `launchd (loaded, no file)`, `launchctl remove ${p.label}`)];
  }
  if (env.platform === "linux") {
    // The installers write under ~/.config whatever XDG_CONFIG_HOME says; systemd also reads XDG_CONFIG_HOME.
    const configs = [...new Set([P(env).join(env.home, ".config"), env.env.XDG_CONFIG_HOME].filter((c): c is string => !!c))];
    const what = `background service ${p.unit}`;
    const out: Finding[] = [];
    for (const config of configs) {
      const unit = P(env).join(config, "systemd", "user", p.unit);
      const remove = `systemctl --user disable --now ${p.unit}, delete ${unit}, then systemctl --user daemon-reload`;
      const r = tryRead(env, unit);
      if (r === "unreadable") out.push(serviceFinding("unreadable", what, unit, remove));
      if (typeof r !== "object") continue;
      const exec = /^ExecStart=(.*)$/m.exec(r.text);
      const state = programOf(env, p, exec ? exec[1].trim().split(/\s+/) : []);
      if (state !== "foreign") out.push(serviceFinding(state, what, unit, remove));
    }
    return out;
  }
  if (env.platform === "win32") {
    const q = env.run("schtasks", ["/query", "/tn", p.label, "/xml"]);
    if (!q || q.status !== 0) return [];
    const cmd = /<Command>([^<]*)<\/Command>/.exec(q.stdout)?.[1];
    const args = /<Arguments>([^<]*)<\/Arguments>/.exec(q.stdout)?.[1];
    if (cmd === undefined) return [serviceFinding("unreadable", `background service ${p.label}`, "Task Scheduler", `schtasks /delete /tn ${p.label} /f`)];
    // Task Scheduler may keep the quotes `schtasks /tr` was given around the program.
    const command = unescapeXml(cmd).trim();
    const program = /^"([^"]*)"/.exec(command)?.[1] ?? command;
    const state = programOf(env, p, [program, ...splitCommandLine(unescapeXml(args ?? ""))]);
    return state === "foreign" ? [] : [serviceFinding(state, `background service ${p.label}`, "Task Scheduler", `schtasks /delete /tn ${p.label} /f`)];
  }
  return [];
}

// ---------- desktop app ----------

function macBundle(env: ProbeEnv, p: Product, app: string, remove: string): Finding | null {
  if (!env.exists(app)) return null;
  const plist = P(env).join(app, "Contents", "Info.plist");
  let r = tryRead(env, plist);
  let id: string | undefined;
  if (typeof r === "object" && r.text.startsWith("bplist")) {
    const out = env.run("plutil", ["-extract", "CFBundleIdentifier", "raw", plist]);
    if (out && out.status === 0) id = out.stdout.trim();
    else r = "unreadable";
  } else if (typeof r === "object") id = plistStrings(r.text, "CFBundleIdentifier")?.[0];
  if (r === "unreadable") return { state: "unreadable", what: `desktop app ${p.app}`, where: app, remove };
  if (id !== p.bundleId) return null;
  const binary = P(env).join(app, "Contents", "MacOS", p.app);
  return { state: env.exists(binary) ? "installed" : "stale", what: `desktop app ${p.app}`, where: app, remove };
}

function cachedApps(env: ProbeEnv, p: Product, file: string): string[] {
  const cache = P(env).join(env.stateRoot, p.guiCache);
  return env.list(cache).map((v) => P(env).join(cache, v, file)).filter((f) => env.exists(f));
}

function probeApp(env: ProbeEnv, p: Product): Finding[] {
  const out: Finding[] = [];
  const cacheRemove = (f: string) => `delete ${P(env).dirname(f)}`;
  if (env.platform === "darwin") {
    for (const app of [env.sys(`/Applications/${p.app}.app`), P(env).join(env.home, "Applications", `${p.app}.app`)]) {
      const f = macBundle(env, p, app, `move ${app} to the Trash`);
      if (f) out.push(f);
    }
    for (const app of cachedApps(env, p, `${p.app}.app`)) {
      const f = macBundle(env, p, app, cacheRemove(app));
      if (f) out.push({ ...f, cache: true });
    }
  } else if (env.platform === "linux") {
    for (const dir of [env.sys("/usr/share/applications"), env.sys("/usr/local/share/applications"), P(env).join(env.home, ".local", "share", "applications")]) {
      const entry = P(env).join(dir, `${p.app}.desktop`);
      const r = tryRead(env, entry);
      const remove = `remove the ${p.app} package with your package manager (apt remove ${p.app} or dnf remove ${p.app})`;
      if (r === "unreadable") out.push({ state: "unreadable", what: `desktop app ${p.app}`, where: entry, remove });
      if (typeof r !== "object") continue;
      const exec = /^Exec=("?)([^\s"]+)\1/m.exec(r.text)?.[2];
      if (!exec || P(env).basename(exec) !== p.app) continue;
      const binary = P(env).isAbsolute(exec) ? env.sys(exec) : env.sys(`/usr/bin/${exec}`);
      out.push({ state: env.exists(binary) ? "installed" : "stale", what: `desktop app ${p.app}`, where: entry, remove });
    }
    for (const f of cachedApps(env, p, `${p.app}.AppImage`)) out.push({ state: "installed", what: `desktop app ${p.app}`, where: f, remove: cacheRemove(f), cache: true });
  } else if (env.platform === "win32") {
    const entry = (key: string, text: string) => {
      const loc = /InstallLocation\s+REG_SZ\s+(.+)/.exec(text)?.[1].trim().replace(/^"|"$/g, "");
      const exe = loc ? P(env).join(loc, `${p.app}.exe`) : null;
      out.push({ state: exe && !env.exists(env.sys(exe)) ? "stale" : "installed", what: `desktop app ${p.app}`, where: loc ?? key, remove: `Settings → Apps → Installed apps → ${p.app} → Uninstall` });
    };
    const uninstall = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
    // The NSIS installer registers under the product name.
    for (const hive of ["HKCU", "HKLM"]) {
      const key = `${hive}\\${uninstall}\\${p.app}`;
      const q = env.run("reg", ["query", key]);
      if (!q || q.status !== 0) continue;
      if (/DisplayName\s+REG_SZ\s+(.+)/.exec(q.stdout)?.[1].trim() !== p.app) continue;
      entry(key, q.stdout);
    }
    // The MSI registers under a product code; only its display name says which app it is.
    for (const base of [`HKCU\\${uninstall}`, `HKLM\\${uninstall}`, `HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall`]) {
      const q = env.run("reg", ["query", base, "/s", "/f", p.app, "/d", "/e"]);
      if (!q || q.status !== 0) continue;
      for (const block of q.stdout.split(/\r?\n(?=HKEY_)/)) {
        const key = /^\s*(HKEY_\S.*?)\s*$/m.exec(block)?.[1];
        // The NSIS entry, already read above.
        if (!key || key.endsWith(`\\${p.app}`)) continue;
        if (/DisplayName\s+REG_SZ\s+(.+)/.exec(block)?.[1].trim() !== p.app) continue;
        const full = env.run("reg", ["query", key]);
        entry(key, full && full.status === 0 ? full.stdout : block);
      }
    }
    for (const f of cachedApps(env, p, `${p.app}.exe`)) out.push({ state: "installed", what: `desktop app ${p.app}`, where: f, remove: cacheRemove(f), cache: true });
  }
  return out;
}

/** Every trace of `p` installed for this user. Reads only. */
export function findProduct(env: ProbeEnv = machineProbeEnv(), p: Product = OTHER): Finding[] {
  return [...probeNpm(env, p), ...probeService(env, p), ...probeApp(env, p)];
}

/** What blocks: a trace that can run. A cached copy of the app blocks only beside
 *  another trace; on its own it is what a change of product leaves behind.
 *  Beside a Switch package that passes its commands on to Nexus, its service and
 *  app step down for Nexus and block nothing; any other Switch package (an
 *  older one under another prefix) still does. */
function blockingOf(found: Finding[]): Finding[] {
  const live = found.filter((f) => f.state !== "stale");
  if (found.some((f) => f.bridge)) return live.filter((f) => f.what.startsWith("npm package") && !f.bridge);
  return live.some((f) => !f.cache) ? live : [];
}

/** The refusal for what was found, or null when nothing blocks. */
export function refusal(found: Finding[], other: Product = OTHER, self: Product = SELF): string | null {
  const blocking = blockingOf(found);
  if (blocking.length === 0) return null;
  const lines = blocking.map((f) => `  - ${f.what}${f.state === "unreadable" ? " (could not be read)" : ""}: ${f.where}\n    remove: ${f.remove}`);
  return [
    `${other.name} is installed for this user in a version that does not pass its commands on to ${self.name}, so both would run a background service on the same state folder. Found:`,
    ...lines,
    `Update ${other.name} (npm install -g ${other.npm}@latest), which then hands switching over to ${self.name}; or replace it, keeping every account, usage history and routing: \`npx ${self.npm} replace\`; or remove what is listed above. Then run this again. Do not run \`agent-switch uninstall\`: it deletes the state folder, and with it every account of both products. Nothing was changed.`,
  ].join("\n");
}

/** A leftover that cannot run blocks nothing, but the user should be able to clear it. */
export function leftoverNotes(found: Finding[], other: Product = OTHER, self: Product = SELF): string[] {
  if (found.some((f) => f.bridge)) return [`note: ${other.name} is installed too; it passes its commands on to ${self.name}, which does the switching.`];
  const cached = blockingOf(found).length === 0 ? found.filter((f) => f.cache && f.state !== "stale") : [];
  return [
    ...found.filter((f) => f.state === "stale").map((f) => `note: a leftover ${f.what} of ${other.name} points at a program that is gone (${f.where}); remove it: ${f.remove}`),
    ...cached.map((f) => `note: a cached copy of the ${other.name} desktop app is left in the state folder (${f.where}); remove it: ${f.remove}`),
  ];
}

/** Agent Switch beside Agent Nexus, for the desktop app's info bar: one of the
 *  two is enough, though both may stay installed (owner decision O7). */
export interface BesideSwitch {
  installed: boolean;
  /** It passes its commands on to Nexus (`dist/nexus-bridge.js`). */
  bridged: boolean;
  /** How to remove its npm package, when one is installed. */
  remove: string | null;
}

export function besideSwitch(found: Finding[]): BesideSwitch {
  const live = found.filter((f) => f.state !== "stale" && !f.cache);
  return {
    installed: live.length > 0,
    bridged: live.some((f) => f.bridge),
    remove: live.find((f) => f.what.startsWith("npm package"))?.remove ?? null,
  };
}

/** Why `uninstall` must not run: it deletes the state folder, which an installed
 *  Agent Switch keeps its accounts in too. Null when it may. */
export function uninstallRefusal(found: Finding[]): string | null {
  if (!besideSwitch(found).installed) return null;
  return (
    `${OTHER.name} is installed and uses the same state folder, so \`agent-nexus uninstall\` would delete its accounts too. ` +
    `To remove only ${SELF.name}: npm uninstall -g ${SELF.npm}, and its desktop app. Nothing was changed.`
  );
}

/** `agent-nexus beside-switch [--json]`. Reads only. */
export function cmdBesideSwitch(json: boolean, env: ProbeEnv = machineProbeEnv()): void {
  const b = besideSwitch(findProduct(env, OTHER));
  if (json) {
    console.log(JSON.stringify(b));
    return;
  }
  if (!b.installed) {
    console.log(`${OTHER.name} is not installed.`);
    return;
  }
  console.log(
    `${OTHER.name} is installed too${b.bridged ? ` and passes its commands on to ${SELF.name}` : ""}. One of the two is enough; both may stay installed. ` +
      `To keep only ${SELF.name}: ${b.remove ?? `remove ${OTHER.name}`}, or \`npx ${SELF.npm} replace\`.`,
  );
}

/** Run before a command installs or repoints the service, the shell integration
 *  or the terminals' CLI. Exits with the refusal; leftovers go to stderr. The
 *  owner record decides first: it holds also where no trace can be seen. */
export function guardInstall(env: ProbeEnv = machineProbeEnv()): void {
  const fenced = fenceRefusal(env.stateRoot);
  if (fenced) die(fenced);
  const found = findProduct(env);
  const msg = refusal(found);
  if (msg) die(msg);
  for (const note of leftoverNotes(found)) console.error(note);
}
