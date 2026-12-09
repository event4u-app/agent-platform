/**
 * `agent-nexus replace`: this product takes over from the other one. It is run
 * from the product that is to stay (e.g. `npx @event4u/agent-nexus replace`),
 * because the one being replaced loses its command half-way.
 *
 * What changes hands: the background service, the desktop app's login item,
 * the managed hooks in the Claude profiles, the global npm package and with it
 * its command, `active-cli`, and finally the owner record. What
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
import { INTENT_FILE, OWNER_FILE, createWhole, ownerRecord, parseIntent, parseOwner } from "./ownership.js";
import { OTHER, SELF, SWITCH, findProduct, machineProbeEnv, probeRoot, type Finding, type ProbeEnv, type Product } from "./other-product.js";
import { die } from "./profiles.js";
import { launchdPlist, schtasksCreateArgs, systemdUnit } from "./service.js";

/** The managed hook command as this product writes it. */
const ownHookCommand = (m: Machine): string => {
  // Where `relayPath` puts the relay, asked of the machine rather than the disk.
  const relay = P(m).join(m.stateRoot, "bin", m.platform === "win32" ? "as-hook.exe" : "as-hook");
  return hookCommand("agent-nexus", m.exists(relay) ? relay : null);
};

/** A product's command: the name of its npm package (owner decision O7). */
const commandOf = (p: Product): string => p.npm.slice(p.npm.indexOf("/") + 1);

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
  autostart: { files: string[]; reg: string | null; guiPref: string | null };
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
  if (remotes && typeof remotes === "object" && Object.keys(remotes).length) out.push(`remote routing rules (${Object.keys(remotes).join(", ")}) route by git remote, which ${SELF.name} does not do. Remove them in ${OTHER.name} (\`${commandOf(OTHER)} unmap --remote …\`) or keep using it.`);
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

/** The desktop app's login items, when proven to start the other app. */
function loginItem(m: Machine): { files: string[]; reg: string | null } {
  const p = P(m);
  const app = OTHER.app;
  if (m.platform === "darwin") {
    const file = p.join(m.home, "Library", "LaunchAgents", `${app}.plist`);
    const t = m.read(file);
    return { files: t !== null && plistArgs(t)[0]?.endsWith(`/${app}.app/Contents/MacOS/${app}`) ? [file] : [], reg: null };
  }
  if (m.platform === "linux") {
    // Both folders can hold one: the app writes where XDG_CONFIG_HOME pointed when it ran.
    const files = [...new Set([m.env.XDG_CONFIG_HOME, p.join(m.home, ".config")].filter((c): c is string => !!c))]
      .map((config) => p.join(config, "autostart", `${app}.desktop`))
      .filter((file) => {
        const exec = /^Exec=("?)([^\s"]+)\1/m.exec(m.read(file) ?? "")?.[2];
        return !!exec && [app, `${app}.AppImage`].includes(p.basename(exec));
      });
    return { files, reg: null };
  }
  if (m.platform === "win32") {
    const q = m.run("reg", ["query", RUN_KEY, "/v", app]);
    const data = q?.status === 0 ? new RegExp(`${app}\\s+REG_SZ\\s+(.+)`).exec(q.stdout)?.[1].trim() : undefined;
    const exe = data?.replace(/^"([^"]*)".*$/, "$1");
    return { files: [], reg: exe && path.win32.basename(exe).toLowerCase() === `${app}.exe` ? data! : null };
  }
  return { files: [], reg: null };
}

/**
 * Claude profile settings with a managed hook that does not run this product's command yet,
 * and those that exist but cannot be read or parsed: whether they hold such a hook is unknown,
 * so the plan refuses rather than leave a hook running the product it uninstalls.
 */
function hookFiles(m: Machine): { files: string[]; unreadable: string[] } {
  const p = P(m);
  const target = ownHookCommand(m);
  const files: string[] = [];
  const unreadable: string[] = [];
  for (const pr of profiles(m)) {
    if (pr.provider !== "claude") continue;
    const f = p.join(pr.dir, "config", "settings.json");
    const d = readJson(m, f);
    if (d === undefined) unreadable.push(f);
    else if (d && managedCommands(d).some((c) => c !== target)) files.push(f);
  }
  return { files, unreadable };
}

function managedCommands(settings: any): string[] {
  const out: string[] = [];
  for (const groups of Object.values(settings?.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) for (const h of Array.isArray(g?.hooks) ? g.hooks : []) if (h?.asw_managed === true && typeof h.command === "string") out.push(h.command);
  }
  return out;
}

/** An entry in the person's own host config that runs the other product's command by a full path the replace removes. */
export interface PathEntry {
  file: string;
  kind: "hook" | "mcp";
  /** The hook event or the server name. */
  name: string;
  /** For a Claude server kept for one project: that project's folder. */
  project?: string;
  /** `hook <event>`, `MCP server <name>` or `MCP server <name> (project <folder>)`; never any other field of the entry. */
  entry: string;
  path: string;
}

const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

/** The candidates in a hook's shell line: the executable of each command (the
 *  first word at the start or after `;`, `&&`, `||`, `|`, `&` or an opening `(`
 *  or `{`, past any `NAME=value` assignments), and when that executable is node,
 *  its first argument. Quotes and backslash-escaped blanks are resolved; an
 *  unquoted word starting with `#` ends the line. */
function hookCandidates(line: string): string[] {
  const out: string[] = [];
  let word = "";
  let has = false;
  let quoted = false;
  let quote: string | null = null;
  // "exec": the next word is the executable; "arg": the next word is node's first argument.
  let expect: "exec" | "arg" | null = "exec";
  const end = () => {
    if (!has) return;
    if (expect === "exec" && !quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      /* an assignment before the command */
    } else if (expect === "exec") {
      out.push(word);
      expect = word.split(/[\\/]/).pop()!.replace(/\.(exe|cmd)$/i, "").toLowerCase() === "node" ? "arg" : null;
    } else if (expect === "arg") {
      out.push(word);
      expect = null;
    }
    word = "";
    has = false;
    quoted = false;
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "\\" && /["\\$`]/.test(line[i + 1] ?? "")) word += line[++i];
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      quoted = true;
    } else if (ch === "\\" && /[\s;&|"'()]/.test(line[i + 1] ?? "")) {
      word += line[++i];
      has = true;
    } else if (ch === "#" && !has) {
      break;
    } else if (/[;&|()]/.test(ch) || ((ch === "{" || ch === "}") && !has && (i + 1 === line.length || /[\s;&|]/.test(line[i + 1])))) {
      end();
      expect = "exec";
    } else if (/\s/.test(ch)) {
      end();
    } else {
      word += ch;
      has = true;
    }
  }
  end();
  return out;
}

/** A test for the full paths the replace removes: the other product's shim in npm's
 *  global bin folder, and anything inside its package folder (after normalising).
 *  A wrapper of the person's own is still there afterwards and is not named. */
function removedPath(m: Machine, npmRoot: string, sourceDir: string | null): (word: string) => boolean {
  const p = P(m);
  // Windows' `\\?\` long-path form names the same file: `\\?\C:\…` is `C:\…`, `\\?\UNC\…` is `\\…`.
  const plain = (x: string) => (m.platform === "win32" ? x.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "") : x);
  const key = (x: string) => (m.platform === "win32" ? p.normalize(plain(x)).toLowerCase() : p.normalize(x));
  const name = commandOf(OTHER);
  // npm's global bin: beside node_modules' parent on Windows, `<prefix>/bin` elsewhere.
  const bin = npmRoot ? (m.platform === "win32" ? p.dirname(npmRoot) : p.join(p.dirname(p.dirname(npmRoot)), "bin")) : null;
  const shims = bin ? (m.platform === "win32" ? ["", ".cmd", ".ps1", ".exe"] : [""]).map((ext) => key(p.join(bin, name + ext))) : [];
  const pkg = sourceDir ? key(sourceDir).replace(/[\\/]+$/, "") + p.sep : null;
  return (word) => {
    if (!word || !p.isAbsolute(plain(word))) return false;
    const k = key(word);
    return shims.includes(k) || (!!pkg && k.startsWith(pkg));
  };
}

/** What an MCP server runs: its command, one executable path, and when that is node, its first argument. */
function serverPaths(command: unknown, args: unknown): string[] {
  if (typeof command !== "string" || !command) return [];
  const runner = command.split(/[\\/]/).pop()!.replace(/\.(exe|cmd)$/i, "").toLowerCase();
  return runner === "node" && Array.isArray(args) && typeof args[0] === "string" ? [command, args[0]] : [command];
}

const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b", '"': '"', "\\": "\\", "/": "/" };

/** A TOML basic string's escapes decoded; null when an escape is no character. */
function tomlDecode(raw: string): string | null {
  try {
    return raw.replace(/\\(u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|\r?\n\s*|.)/g, (_, e: string) =>
      /^\r?\n/.test(e) ? "" : e.length > 1 ? String.fromCodePoint(parseInt(e.slice(1), 16)) : (ESCAPES[e] ?? e),
    );
  } catch {
    return null;
  }
}

/** A TOML token: a newline, punctuation, a string (with its value) or another word. */
type Tok = { t: "nl" | "[" | "]" | "{" | "}" | "=" | "." | "," | "bad" } | { t: "word"; v: string } | { t: "str"; v: string; multi: boolean };

/** TOML text as tokens, in one pass. Comments are dropped; a multiline string
 *  (`"""…"""`, `'''…'''`) is one token whatever it spans. */
function tomlTokens(text: string): Tok[] {
  const out: Tok[] = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (ch === "\n") {
      out.push({ t: "nl" });
      i++;
    } else if (ch === " " || ch === "\t" || ch === "\r") i++;
    else if (ch === "#") {
      const e = text.indexOf("\n", i);
      i = e < 0 ? n : e;
    } else if (text.startsWith(`"""`, i) || text.startsWith(`'''`, i)) {
      const q = text.slice(i, i + 3);
      let j = i + 3;
      for (;;) {
        const e = text.indexOf(q, j);
        if (e < 0) {
          j = -1;
          break;
        }
        // A basic string's `\"""` is not its end.
        let slashes = 0;
        for (let k = e - 1; q === `"""` && k >= i + 3 && text[k] === "\\"; k--) slashes++;
        if (slashes % 2 === 0) {
          j = e;
          break;
        }
        j = e + 1;
      }
      if (j < 0) {
        out.push({ t: "bad" });
        i = n;
        continue;
      }
      // Up to two more quotes belong to the string.
      let close = j + 3;
      while (close < n && close < j + 5 && text[close] === q[0]) close++;
      const body = text.slice(i + 3, close - 3).replace(/^\r?\n/, "");
      const v = q === `"""` ? tomlDecode(body) : body;
      out.push(v === null ? { t: "bad" } : { t: "str", v, multi: true });
      i = close;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n && text[j] !== ch && text[j] !== "\n") j += ch === '"' && text[j] === "\\" ? 2 : 1;
      if (j >= n || text[j] !== ch) {
        out.push({ t: "bad" });
        i = j;
        continue;
      }
      const raw = text.slice(i + 1, j);
      const v = ch === '"' ? tomlDecode(raw) : raw;
      out.push(v === null ? { t: "bad" } : { t: "str", v, multi: false });
      i = j + 1;
    } else if ("[]{}=.,".includes(ch)) {
      out.push({ t: ch as "[" });
      i++;
    } else {
      let j = i + 1;
      while (j < n && !/[\s#"'[\]{}=.,]/.test(text[j])) j++;
      out.push({ t: "word", v: text.slice(i, j) });
      i = j;
    }
  }
  return out;
}

/** Codex `[mcp_servers.<name>]` tables and their own `command` (a string) and
 *  `args` (an array of strings). Everything else is skipped, whatever it spans. */
function codexServers(text: string): { name: string; command?: string; args?: string[] }[] {
  const toks = tomlTokens(text);
  const out: { name: string; command?: string; args?: string[] }[] = [];
  let server: { name: string; command?: string; args?: string[] } | null = null;
  const at = (k: number) => toks[k]?.t;
  const lineEnd = (k: number) => k >= toks.length || at(k) === "nl";
  const keyPart = (k: number): string | null => {
    const tk = toks[k];
    if (tk?.t === "word" && /^[A-Za-z0-9_-]+$/.test(tk.v)) return tk.v;
    return tk?.t === "str" && !tk.multi ? tk.v : null;
  };
  /** A dotted key from `k`: its parts and the index after it. */
  const keyPath = (k: number): { keys: string[]; next: number } | null => {
    const keys: string[] = [];
    for (;;) {
      const part = keyPart(k);
      if (part === null) return null;
      keys.push(part);
      k++;
      if (at(k) !== ".") return { keys, next: k };
      k++;
    }
  };
  /** A table header `[ key-path ]` alone on its line. */
  const header = (k: number): { keys: string[]; next: number } | null => {
    if (at(k) !== "[" || at(k + 1) === "[") return null;
    const path = keyPath(k + 1);
    if (!path || at(path.next) !== "]" || !lineEnd(path.next + 1)) return null;
    return { keys: path.keys, next: path.next + 1 };
  };
  /** A line that starts a table: the place where a value left open ends. */
  const tableStart = (k: number) => at(k) === "[" && (at(k + 1) === "[" || header(k) !== null);
  const toLineEnd = (k: number) => {
    while (k < toks.length && at(k) !== "nl") k++;
    return k;
  };
  /** Past a value of any shape, across lines while its brackets are open. */
  const skipValue = (k: number) => {
    let depth = 0;
    for (; k < toks.length; k++) {
      const t = at(k);
      if (t === "[" || t === "{") depth++;
      else if (t === "]" || t === "}") depth--;
      else if (t === "nl") {
        if (depth <= 0 || tableStart(k + 1)) return k;
      }
    }
    return k;
  };
  let i = 0;
  while (i < toks.length) {
    if (at(i) === "nl") {
      i++;
      continue;
    }
    if (at(i) === "[") {
      const h = header(i);
      server = h && h.keys.length === 2 && h.keys[0] === "mcp_servers" ? { name: h.keys[1] } : null;
      if (server) out.push(server);
      i = h ? h.next : toLineEnd(i);
      continue;
    }
    const kp = keyPath(i);
    if (!kp || at(kp.next) !== "=") {
      i = toLineEnd(i);
      continue;
    }
    const v = kp.next + 1;
    const own = server && kp.keys.length === 1 ? kp.keys[0] : null;
    if (own === "command") {
      const tk = toks[v];
      if (tk?.t === "str" && lineEnd(v + 1)) server!.command = tk.v;
      i = skipValue(v);
      continue;
    }
    if (own === "args" && at(v) === "[") {
      const args: string[] = [];
      let k = v + 1;
      let ok = false;
      for (; k < toks.length; k++) {
        const t = at(k);
        if (t === "nl") {
          if (tableStart(k + 1)) break;
          continue;
        }
        if (t === ",") continue;
        if (t === "]") {
          ok = true;
          k++;
          break;
        }
        const tk = toks[k];
        if (tk.t !== "str") break;
        args.push(tk.v);
      }
      if (ok) {
        server!.args = args;
        i = k;
      } else i = skipValue(v);
      continue;
    }
    i = skipValue(v);
  }
  return out;
}

/**
 * Entries in the person's own host configs that run the other product's command
 * by a full path the replace removes. Read: each Claude profile's
 * `settings.json` (hooks without the managed marker, and `mcpServers`) and
 * `.claude.json` (`mcpServers`, `projects.*.mcpServers`), `~/.claude.json` with
 * its per-project servers, `~/.cursor/mcp.json`, the `.mcp.json` and
 * `.cursor/mcp.json` of each project folder those files list, and each Codex
 * profile's `config.toml` (`[mcp_servers.<name>]`). The uninstall breaks these
 * entries; they are the person's content, so the replace names them and never
 * edits them. Managed hooks, bare commands and wrappers of the person's own are
 * not named. Best effort: a file that cannot be read, parsed or scanned is
 * skipped, and nothing here ever throws.
 */
export function pathEntries(m: Machine, npmRoot: string, sourceDir: string | null): PathEntry[] {
  const out: PathEntry[] = [];
  // No uninstall scheduled: nothing goes away, so nothing stops working.
  if (!sourceDir) return out;
  try {
    const p = P(m);
    const removed = removedPath(m, npmRoot, sourceDir);
    const key = (x: string) => (m.platform === "win32" ? p.normalize(x).toLowerCase() : p.normalize(x));
    const add = (file: string, kind: PathEntry["kind"], name: string, words: string[], project?: string) => {
      const entry = kind === "hook" ? `hook ${name}` : `MCP server ${name}${project ? ` (project ${project})` : ""}`;
      for (const w of words) {
        if (removed(w) && !out.some((e) => e.file === file && e.entry === entry && e.path === w)) out.push({ file, kind, name, ...(project ? { project } : {}), entry, path: w });
      }
    };
    const servers = (file: string, map: unknown, project?: string) => {
      if (!isObject(map)) return;
      for (const [name, s] of Object.entries(map)) if (isObject(s)) add(file, "mcp", name, serverPaths(s.command, s.args), project);
    };
    const each = (scan: () => void) => {
      const before = out.length;
      try {
        scan();
      } catch {
        out.length = before;
      }
    };
    let all: { provider: string; dir: string }[] = [];
    try {
      all = profiles(m);
    } catch {
      /* no profiles to read */
    }
    const projects = new Set<string>();
    const userFile = (file: string) =>
      each(() => {
        const c = readJson(m, file);
        if (!isObject(c)) return;
        servers(file, c.mcpServers);
        for (const [dir, proj] of Object.entries(isObject(c.projects) ? c.projects : {})) {
          if (!isObject(proj)) continue;
          servers(file, proj.mcpServers, dir);
          if (p.isAbsolute(dir)) projects.add(dir);
        }
      });
    for (const pr of all) {
      if (pr.provider === "claude") {
        const settings = p.join(pr.dir, "config", "settings.json");
        each(() => {
          const d = readJson(m, settings);
          if (!isObject(d)) return;
          for (const [event, groups] of Object.entries(isObject(d.hooks) ? d.hooks : {})) {
            if (!Array.isArray(groups)) continue;
            for (const g of groups) {
              for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
                if (!isObject(h) || h.asw_managed === true || typeof h.command !== "string" || (h.type !== undefined && h.type !== "command")) continue;
                add(settings, "hook", event, hookCandidates(h.command));
              }
            }
          }
          servers(settings, d.mcpServers);
        });
        userFile(p.join(pr.dir, "config", ".claude.json"));
      } else if (pr.provider === "codex") {
        const file = p.join(pr.dir, "config", "config.toml");
        each(() => {
          const text = m.read(file);
          for (const s of text === null ? [] : codexServers(text)) add(file, "mcp", s.name, serverPaths(s.command, s.args));
        });
      }
    }
    userFile(p.join(m.home, ".claude.json"));
    userFile(p.join(m.home, ".cursor", "mcp.json"));
    const seen = new Set<string>();
    for (const dir of projects) {
      for (const file of [p.join(dir, ".mcp.json"), p.join(dir, ".cursor", "mcp.json")]) {
        if (seen.has(key(file))) continue;
        seen.add(key(file));
        each(() => servers(file, readJson(m, file)?.mcpServers));
      }
    }
  } catch {
    /* best effort: what was found so far */
  }
  return out;
}

const pathEntryLine = (e: PathEntry): string =>
  `${e.file}: ${e.entry} runs ${e.path}, which stops working once ${OTHER.npm} is uninstalled; ` +
  `it is your own entry, so the replace leaves it as it is: change it to \`${commandOf(SELF)}\``;

/** One note per file and kind, each entry named once: file and names only. */
function pathEntryNotes(entries: PathEntry[]): string[] {
  const groups = new Map<string, { file: string; kind: PathEntry["kind"]; names: string[] }>();
  for (const e of entries) {
    const g = groups.get(`${e.kind}\0${e.file}`) ?? { file: e.file, kind: e.kind, names: [] };
    groups.set(`${e.kind}\0${e.file}`, g);
    const name = `${JSON.stringify(e.name)}${e.project ? ` (project ${e.project})` : ""}`;
    if (!g.names.includes(name)) g.names.push(name);
  }
  return [...groups.values()].map(({ file, kind, names }) => {
    const one = names.length === 1;
    const noun = kind === "hook" ? (one ? "hook" : "hooks") : one ? "MCP server" : "MCP servers";
    return (
      `${file}: the ${noun} ${names.join(", ")} ${one ? "runs" : "run"} ${OTHER.name} by its full path, which went with it: ` +
      `set the command to \`${commandOf(SELF)}\` and check its arguments, since flags only ${OTHER.name} knows do not carry over`
    );
  });
}

function npmRootOf(m: Machine): string | null {
  const r = m.run("npm", ["root", "-g"]);
  return r && r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** The intent's target, whose `npx` command works at every step: the installed
 *  command may be the product being replaced, or missing between the two npm steps. */
function fixWith(intent: { to?: unknown }): string {
  return `npx ${typeof intent.to === "string" && /^@event4u\/agent-(switch|nexus)$/.test(intent.to) ? intent.to : SELF.npm} replace`;
}

function inProgress(m: Machine, intent: Record<string, unknown>): string {
  return `Another replace is in progress (${P(m).join(m.stateRoot, INTENT_FILE)}). Run \`${fixWith(intent)} --recover\` to finish it, or \`${fixWith(intent)} --abort\` to undo it.`;
}

/** Reads the machine and says whether a replace can run, and what it would do. Changes nothing. */
export function planReplace(m: Machine): Plan {
  const p = P(m);
  const refusals: string[] = [];
  const pending = readIntent(m);
  if (pending) return { refusals: [inProgress(m, pending)], facts: null, actions: [] };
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
  // Windows paths differ in case between PATH, .npmrc and `npm root -g`.
  const same = (a: string, b: string) => (m.platform === "win32" ? p.resolve(a).toLowerCase() === p.resolve(b).toLowerCase() : p.resolve(a) === p.resolve(b));
  const sourceDir = live.find((f) => isNpm(f) && npmRoot && same(f.where, p.join(npmRoot, ...OTHER.npm.split("/"))))?.where ?? null;
  for (const f of live.filter((f) => isNpm(f) && !(sourceDir && same(f.where, sourceDir)))) {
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
  const hooks = hookFiles(m);
  for (const f of hooks.unreadable) refusals.push(`Cannot read ${f} to point its managed hooks at ${SELF.name}. No changes were made. Make it readable valid JSON, then retry.`);

  const manifest = readJson(m, p.join(m.stateRoot, "service-manifest.json"));
  // A stale registration is proven by label and argument shape only, not by the
  // package name; it runs nothing, so it is left to the leftover note.
  const services = found.filter((f) => f.what.startsWith("background service") && f.state === "installed");
  const ownManifest = manifest && manifest.label === SELF.label;
  const sourceVersion = sourceDir ? (readJson(m, p.join(sourceDir, "package.json"))?.version ?? null) : null;
  const sourceIndex = sourceDir ? p.join(sourceDir, "dist", "index.js") : null;
  const pidText = m.read(p.join(m.stateRoot, "daemon.pid"));
  const pid = pidText ? Number(pidText.trim()) || null : null;
  const item = loginItem(m);
  const gui = readJson(m, p.join(m.stateRoot, "gui-settings.json"));
  // This product installed by another package manager is used as it is, not installed a second time.
  const elsewhere = findProduct(m, SELF).find((f) => isNpm(f) && f.state === "installed" && !(npmRoot && same(f.where, p.join(npmRoot, ...SELF.npm.split("/")))));
  const targetDir = elsewhere ? elsewhere.where : npmRoot ? p.join(npmRoot, ...SELF.npm.split("/")) : "";
  const targetPkg = targetDir ? readJson(m, p.join(targetDir, "package.json")) : null;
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
    hooks: hooks.files,
    apps: apps.filter(() => m.platform === "darwin").map((f) => f.where),
    caches: found.filter((f) => f.cache).map((f) => p.dirname(f.where)),
    activeBefore: active,
    target: { index: p.join(targetDir, "dist", "index.js"), installed: targetPkg?.name === SELF.npm },
  };
  const hadService = facts.service.files.length > 0 || facts.service.task || facts.service.launchdLoaded;
  const actions = [
    ...(hadService ? [`stop and remove the ${OTHER.name} background service; register ${SELF.name}'s (${SELF.label})`] : []),
    ...(pid ? [`stop the running daemon (pid ${pid})`] : []),
    ...(item.files.length || item.reg ? [`remove the ${OTHER.name} app's login item (${item.files.length ? item.files.join(", ") : `${RUN_KEY}\\${OTHER.app}`}); ${SELF.name}'s app adds its own on first start`] : []),
    ...(facts.hooks.length ? [`point the managed hooks of ${facts.hooks.length} Claude profile(s) at ${SELF.name}`] : []),
    ...pathEntries(m, npmRoot ?? "", sourceDir).map((e) => `leave unchanged: ${pathEntryLine(e)}`),
    ...(sourceDir ? [`npm uninstall -g ${OTHER.npm}`] : []),
    ...(facts.target.installed ? [] : [`npm install -g ${SELF.npm}@${m.self.version}`]),
    `make ${SELF.name} the owner of ${m.stateRoot}`,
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

/** Keeps the file's text before the first change; a second call keeps the first copy.
 *  A file this replace wrote itself is never "the earlier version". */
function keep(c: Ctx, file: string, text: string | null = c.m.read(file)): void {
  if (file in c.intent.copies || file in c.intent.wrote || text === null) return;
  const copy = P(c.m).join(copiesDir(c), `${Object.keys(c.intent.copies).length}-${P(c.m).basename(file)}`);
  c.m.write(copy, text);
  c.intent.copies[file] = copy;
  save(c);
}

/** The digest is recorded first: an undo must know a file may be this replace's
 *  even when the process died before the write ended. */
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
  const text = c.m.read(copy);
  // Stopped between recording and writing: the file still holds the earlier version.
  if (text !== null && c.m.read(file) === text) return;
  if (!untouched(c, file)) {
    c.notes.push(`kept ${file}: it was changed after the replace wrote it; the earlier version is in ${copy}`);
    return;
  }
  if (text !== null) c.m.write(file, text);
}

/** Removes a file only when this replace wrote it and nobody changed it since. */
function removeOwned(c: Ctx, file: string): void {
  if (!(file in c.intent.wrote)) return;
  if (untouched(c, file)) c.m.remove(file);
  else c.notes.push(`kept ${file}: it was changed after the replace wrote it`);
}

/** The daemon in `daemon.pid`, if that process is still one: a pid can be reused. */
function liveDaemon(c: Ctx, pid: number | null): number | null {
  if (!pid || !c.m.pidAlive(pid)) return null;
  const unverified = () => new Error(`cannot verify that pid ${pid} is the daemon; stop it, then run \`${fixWith(c.intent)} --recover\``);
  // The command line, not the image name: any node.exe could have the pid now.
  const r =
    c.m.platform === "win32"
      ? tool(c, "powershell", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`])
      : tool(c, "ps", ["-o", "args=", "-p", String(pid)]);
  if (!r || (c.m.platform === "win32" && r.status !== 0)) throw unverified();
  return r.status === 0 && /index\.js"?\s+"?service"?\s+"?run\b/.test(r.stdout) ? pid : null;
}

/** The pid in `daemon.pid` now; the daemon can have restarted since the plan. */
function pidNow(m: Machine): number | null {
  const text = m.read(P(m).join(m.stateRoot, "daemon.pid"));
  return text ? Number(text.trim()) || null : null;
}

/** Starts `p`'s registered service again, or its daemon when it ran without one. */
function startService(c: Ctx, p: Product, files: string[], task: boolean, index: string | null, daemonRan: boolean): void {
  const { m } = c;
  const failed = (r: { status: number } | null) => !r || r.status !== 0;
  let bad = false;
  if (m.platform === "darwin" && files.length) {
    for (const f of files) {
      tool(c, "launchctl", ["unload", f]);
      bad = failed(tool(c, "launchctl", ["load", f])) || bad;
    }
  } else if (m.platform === "linux" && files.length) bad = failed(tool(c, "systemctl", ["--user", "restart", p.unit]));
  else if (m.platform === "win32" && task) bad = failed(tool(c, "schtasks", ["/run", "/tn", p.label]));
  else if (daemonRan && index && m.exists(index)) bad = failed(tool(c, m.node, [index, "service", "start"]));
  if (bad) c.notes.push(`${p.name}'s background service did not start; start it with \`${commandOf(p)} service start\``);
}

function tool(c: Ctx, cmd: string, args: string[], vars?: Record<string, string>): { status: number; stdout: string } | null {
  return c.m.run(cmd, args, vars);
}

function must(c: Ctx, what: string, r: { status: number; stdout: string } | null): void {
  if (!r || r.status !== 0) throw new Error(`${what} failed${r ? ` (exit ${r.status})` : " (no answer)"}`);
}

/** Stands for this product's Windows task in `copies` and `wrote`. */
const taskKey = (c: Ctx): string => P(c.m).join(copiesDir(c), "task-target.xml");

/** Where npm links this product's command for a global folder. */
const binOf = (m: Machine, npmRoot: string): string =>
  m.platform === "win32" ? P(m).join(P(m).dirname(npmRoot), `${commandOf(SELF)}.cmd`) : P(m).join(P(m).dirname(P(m).dirname(npmRoot)), "bin", commandOf(SELF));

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
      if (f.service.launchdLoaded) c.notes.push(`${OTHER.name}'s service was loaded in launchd without a file and was removed; register it again with \`${commandOf(OTHER)} service install\``);
    },
  },
  "source-daemon": {
    do(c) {
      const pid = liveDaemon(c, pidNow(c.m) ?? c.intent.facts.daemon.pid);
      if (!pid) return;
      if (c.intent.facts.daemon.pid !== pid) {
        c.intent.facts.daemon.pid = pid;
        save(c);
      }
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
      for (const file of a.files) {
        keep(c, file);
        m.remove(file);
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
      for (const file of a.files) if (!c.m.exists(file)) restore(c, file);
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
        const text = c.m.read(file);
        if (text === null) continue;
        const d = JSON.parse(text);
        // Stopped before the write: the hooks still run the old command.
        if (edits.every((e) => d.hooks?.[e.event]?.[e.group]?.hooks?.[e.hook]?.command === e.from)) continue;
        if (!untouched(c, file)) {
          c.notes.push(`kept ${file}: it was changed after the replace wrote it; its managed hooks still run ${SELF.name}`);
          continue;
        }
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
  // Also when this product was installed already: the replace must never end
  // without this product's command.
  "target-package": {
    do(c) {
      const t = c.intent.facts.target;
      const { m } = c;
      const pkgDir = P(m).dirname(P(m).dirname(t.index));
      const bin = binOf(m, c.intent.facts.npmRoot);
      const viaNpm = !!c.intent.facts.npmRoot && pkgDir.startsWith(c.intent.facts.npmRoot);
      if (m.exists(t.index) && (!viaNpm || m.exists(bin))) return;
      const version = readJson(m, P(m).join(pkgDir, "package.json"))?.version ?? m.self.version;
      must(c, `npm install -g ${SELF.npm}`, tool(c, "npm", ["install", "-g", `${SELF.npm}@${version}`], { AGENT_PLATFORM_REPLACE: c.intent.id }));
      if (readJson(m, P(m).join(pkgDir, "package.json"))?.name !== SELF.npm) throw new Error(`${SELF.npm} is not in ${c.intent.facts.npmRoot} after npm install`);
      if (!m.exists(bin)) throw new Error(`the \`${commandOf(SELF)}\` command (${bin}) is missing after npm install`);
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
      const task = taskKey(c);
      if (m.platform === "win32") {
        if (!(task in c.intent.wrote)) {
          const q = tool(c, "schtasks", ["/query", "/tn", SELF.label, "/xml"]);
          if (q?.status === 0) keep(c, task, q.stdout);
        }
      } else keep(c, serviceFileFor(m));
      keep(c, P(m).join(m.stateRoot, "service-manifest.json"));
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
        c.intent.wrote[task] = "created";
        save(c);
        must(c, "schtasks /create", tool(c, "schtasks", schtasksCreateArgs(m.node, args, SELF.label)));
        files = [`schtasks:${SELF.label}`];
      }
      writeOwned(c, P(m).join(m.stateRoot, "service-manifest.json"), JSON.stringify({ label: SELF.label, files, invocation: { exec: m.node, args } }, null, 2) + "\n");
    },
    undo(c) {
      const { m } = c;
      if (!(c.intent.facts.service.files.length || c.intent.facts.service.task || c.intent.facts.service.launchdLoaded)) return;
      // Only what this replace wrote is removed; a registration that was there before comes back.
      const file = serviceFileFor(m);
      if (m.platform === "win32") {
        const task = taskKey(c);
        if (task in c.intent.wrote) tool(c, "schtasks", ["/delete", "/tn", SELF.label, "/f"]);
        const xml = c.intent.copies[task];
        if (xml) must(c, `schtasks /create /tn ${SELF.label}`, tool(c, "schtasks", ["/create", "/tn", SELF.label, "/xml", xml, "/f"]));
      } else if (file in c.intent.wrote) {
        if (m.platform === "darwin") tool(c, "launchctl", ["unload", file]);
        else tool(c, "systemctl", ["--user", "disable", "--now", SELF.unit]);
        if (c.intent.copies[file]) restore(c, file);
        else removeOwned(c, file);
      }
      const manifest = P(m).join(m.stateRoot, "service-manifest.json");
      if (c.intent.copies[manifest]) restore(c, manifest);
      else removeOwned(c, manifest);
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
      for (const file of shellLinesOfOther(c.m)) {
        c.notes.push(
          `${file} loads the shell integration through \`${commandOf(OTHER)} shellenv\`, which went with ${OTHER.name}: ` +
            `run \`${commandOf(SELF)} shellenv install\` and remove that line, or new shells start claude and codex outside their profiles`,
        );
      }
      // Never fails the finish: the package is gone by now, and the scan is best effort.
      try {
        for (const note of pathEntryNotes(pathEntries(c.m, c.intent.facts.npmRoot, c.intent.facts.source.dir))) c.notes.push(note);
      } catch {
        /* named in the plan already */
      }
    },
  },
};

/** Shell startup files that load the integration through the other product's
 *  command, which the replace removed. Named in the outcome, never edited: they
 *  are the user's files, and the replace keeps no copy of them. */
function shellLinesOfOther(m: Machine): string[] {
  const p = P(m);
  const files = [
    p.join(m.home, ".zshrc"),
    p.join(m.home, ".bashrc"),
    p.join(m.home, ".bash_profile"),
    p.join(m.home, ".config", "fish", "config.fish"),
    p.join(m.home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1"),
    p.join(m.home, "Documents", "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1"),
  ];
  const calls = new RegExp(`\\b${commandOf(OTHER)}(\\.cmd)?\\s+shellenv\\b`);
  return files.filter((f) => {
    try {
      const text = m.read(f);
      return text !== null && calls.test(text);
    } catch {
      return false;
    }
  });
}

export interface Outcome {
  ok: boolean;
  committed: boolean;
  notes: string[];
  error?: string;
  /** Only an unreadable intent record was removed. */
  forgotten?: true;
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
    const text = m.read(lock)?.trim() ?? "";
    const holder = Number(text);
    if (holder && m.pidAlive(holder)) throw new Error(`another replace command is running (pid ${holder}); wait for it to finish`);
    // Left by a process that is gone. Only the one process that creates the
    // marker for this holder takes the lock over; a second one is turned away.
    const marker = `${lock}.stale-${text || "empty"}`;
    if (!m.create(marker, `${process.pid}\n`)) throw new Error("another replace command started at the same time");
    try {
      m.remove(lock);
      if (!m.create(lock, `${process.pid}\n`)) throw new Error("another replace command started at the same time");
    } finally {
      m.remove(marker);
    }
  }
  try {
    return fn();
  } finally {
    m.remove(lock);
  }
}

/** Runs a plan. The plan is made again under the lock: between showing it and
 *  the answer to the question, a sign-in, a session or the app can have started.
 *  `crash` stops the run like a killed process would, for the recovery tests. */
export function runReplace(m: Machine, plan: Plan, crash?: Crash): Outcome {
  if (!plan.facts || plan.refusals.length) throw new Error("the plan refuses");
  return locked(m, () => {
    const now = planReplace(m);
    if (now.refusals.length || !now.facts) throw new Error(`things changed since the plan; nothing was changed:\n${(now.refusals.length ? now.refusals : [now.nothing ?? "nothing to replace"]).map((r) => `  - ${r}`).join("\n")}`);
    const facts = now.facts;
    const intent: Intent = { v: 1, id: `${Date.parse(m.now()) || 0}-${process.pid}`, from: OTHER.npm, to: SELF.npm, startedAt: m.now(), done: [], facts, copies: {}, wrote: {} };
    if (!m.create(intentFile(m), JSON.stringify(intent, null, 2) + "\n")) throw new Error("another replace started at the same time");
    return resume({ m, intent, notes: [] }, crash);
  });
}

const readable = (raw: Intent): boolean => raw.v === 1 && Array.isArray(raw.done) && !!raw.facts;

function loadIntent(m: Machine): Intent {
  const raw = readIntent(m) as Intent | null;
  if (!raw) throw new Error("no replace is in progress");
  if (!readable(raw)) {
    throw new Error(
      `cannot read ${intentFile(m)}; nothing was changed. If no replace is running, remove only that record with \`npx ${SELF.npm} replace --abort --force\` ` +
        `(it undoes nothing: check the background service and \`${commandOf(SELF)}\` afterwards)`,
    );
  }
  if (raw.to !== SELF.npm) throw new Error(`the replace in progress is to ${raw.to === OTHER.npm ? OTHER.name : raw.to}; finish it with \`${fixWith(raw)} --recover\``);
  return raw;
}

/** Removes an intent record no product can read; never one that can be undone properly. */
export function forgetUnreadableIntent(m: Machine): Outcome {
  return locked(m, () => {
    const raw = readIntent(m) as Intent | null;
    if (!raw) throw new Error("no replace is in progress");
    if (readable(raw)) throw new Error(`${intentFile(m)} can be read; use \`${fixWith(raw)} --recover\` or \`--abort\` (without --force)`);
    m.remove(intentFile(m));
    return { ok: true, committed: false, forgotten: true, notes: [`removed ${intentFile(m)}; nothing else was changed`] };
  });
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
    if (committed(m, intent)) throw new Error(`${SELF.name} already owns the state folder; finish with \`${fixWith(intent)} --recover\`, or replace it back with \`npx ${OTHER.npm} replace\``);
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

/**
 * Rename `tmp` over `file`. On Windows a reader or a virus scanner holding the
 * target open makes the rename fail with EPERM, EBUSY or EACCES for a moment;
 * those are retried briefly (at most 15 times, ~1 s). Anything else, and any
 * error on other platforms, is thrown at once.
 */
export function renameRetrying(
  tmp: string,
  file: string,
  rename: (from: string, to: string) => void = fs.renameSync,
  wait: (ms: number) => void = (ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  platform: NodeJS.Platform = process.platform,
): void {
  for (let attempt = 1; ; attempt++) {
    try {
      return rename(tmp, file);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (platform !== "win32" || attempt >= 15 || !(code === "EPERM" || code === "EBUSY" || code === "EACCES")) throw e;
      wait(Math.min(20 * attempt, 100));
    }
  }
}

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
      renameRetrying(tmp, file);
    },
    create: createWhole,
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
          ? `${SELF.name} already owns the state folder. Fix the cause, then run \`npx ${SELF.npm} replace --recover\` to finish.`
          : `Run \`npx ${SELF.npm} replace --recover\` to finish it, or \`npx ${SELF.npm} replace --abort\` to undo it.`),
    );
  }
  if (o.forgotten) return void console.log(o.notes.join("\n"));
  if (!o.committed) return void console.log(o.notes.length ? `Undone, except as noted above.` : `Undone. ${OTHER.name} is as it was.`);
  console.log(`${SELF.name} replaced ${OTHER.name}. Your accounts, usage history and routing are unchanged.`);
  console.log("Open a new terminal (or run `exec $SHELL`) so the shell uses the new command.");
  if (m.platform === "darwin") console.log(PRIVACY_NOTE);
}

export async function cmdReplace(flags: Record<string, string | boolean>, m: Machine = realMachine()): Promise<void> {
  const json = !!flags.json;
  if (flags.recover) return report(recoverReplace(m), json, m);
  if (flags.abort && flags.force) return report(forgetUnreadableIntent(m), json, m);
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
