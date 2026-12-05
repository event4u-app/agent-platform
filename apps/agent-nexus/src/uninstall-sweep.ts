/**
 * What `uninstall --force` removes outside the state folder: the stores the
 * product created that `rmSync(ROOT)` does not reach (road-to-stores-that-leave-
 * with-their-owner F2). Each part removes only what the product itself wrote,
 * recognised by its own marker, name or program, and never the person's own
 * settings or a provider's data (Claude Code's credentials, transcripts, prompt
 * history). `--keep` names the parts that stay.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { withHooksRemoved } from "./hooks.js";
import { withStatuslineRemoved, type Ownership } from "./statusline.js";
import { removeShellIntegration } from "./shellenv.js";

/** The parts `--keep` can name, in the order `uninstall` handles them. */
export const KEEP_PARTS = ["shell", "autostart", "claude", "keychain", "signing", "webview"] as const;
export type KeepPart = (typeof KEEP_PARTS)[number];

/** `--keep a,b`: the named parts; an unknown name is an error naming the known ones. */
export function parseKeep(raw: string | boolean | undefined): Set<KeepPart> {
  if (raw === undefined || raw === false) return new Set();
  if (raw === true) throw new Error(`--keep needs a list: ${KEEP_PARTS.join(",")}`);
  const names = raw.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !(KEEP_PARTS as readonly string[]).includes(n));
  if (unknown.length > 0 || names.length === 0) throw new Error(`--keep takes ${KEEP_PARTS.join(", ")} (comma-separated), not "${unknown.join(",") || raw}"`);
  return new Set(names as KeepPart[]);
}

// ---------- shell ----------

export function sweepShell(home: string): string[] {
  return removeShellIntegration(home);
}

// ---------- autostart: the desktop app's login item ----------

function plistProgram(text: string): string | null {
  const m = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(text);
  return m ? m[1] : null;
}

/** The desktop app's login item files, when they start this app: on macOS
 *  `~/Library/LaunchAgents/<app>.plist`, on Linux `<config>/autostart/<app>.desktop`.
 *  A file of the same name that starts another program stays. */
export function autostartFiles(home: string, app: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const read = (f: string): string | null => {
    try {
      return fs.readFileSync(f, "utf8");
    } catch {
      return null;
    }
  };
  if (platform === "darwin") {
    const file = path.join(home, "Library", "LaunchAgents", `${app}.plist`);
    const prog = plistProgram(read(file) ?? "");
    return prog !== null && prog.endsWith(`/${app}.app/Contents/MacOS/${app}`) ? [file] : [];
  }
  if (platform === "linux") {
    return [...new Set([env.XDG_CONFIG_HOME, path.join(home, ".config")].filter((c): c is string => !!c))]
      .map((config) => path.join(config, "autostart", `${app}.desktop`))
      .filter((file) => {
        const exec = /^Exec=("?)([^\s"]+)\1/m.exec(read(file) ?? "")?.[2];
        return !!exec && [app, `${app}.AppImage`].includes(path.basename(exec));
      });
  }
  return [];
}

export function sweepAutostart(home: string, app: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const files = autostartFiles(home, app, platform, env);
  for (const f of files) fs.rmSync(f, { force: true });
  return files;
}

// ---------- claude: what the product wrote into ~/.claude ----------

export interface ClaudeSweep {
  file: string;
  changed: boolean;
  error?: string;
}

/**
 * Take the product's own entries out of `~/.claude/settings.json`: the hooks it
 * marks as managed (lifecycle, chat and protection-brake hooks, which reach the
 * global file through a profile's shared settings link) and its status line.
 * Every other key stays exactly as it is, including values a person set through
 * `claude-settings set`. A file that does not parse is left alone and reported.
 * The prompt history (`history.jsonl`) is the person's and stays; only a merge
 * temp file the product left behind goes.
 */
export function sweepClaude(claudeHome: string, statusline: Ownership): ClaudeSweep {
  const file = path.join(claudeHome, "settings.json");
  fs.rmSync(path.join(claudeHome, "history.jsonl.agent-switch-merge"), { force: true });
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { file, changed: false };
  }
  let before: Record<string, any>;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    before = parsed;
  } catch {
    return { file, changed: false, error: `${file} does not parse as a JSON object; its hooks were left as they are` };
  }
  const after = withStatuslineRemoved(withHooksRemoved(before), statusline).settings;
  if (JSON.stringify(before) === JSON.stringify(after)) return { file, changed: false };
  // writeFileSync follows a symlinked settings file, so the link stays a link.
  fs.writeFileSync(file, JSON.stringify(after, null, 2) + "\n", { mode: 0o600 });
  return { file, changed: true };
}

// ---------- keychain: agy and login-mail passwords ----------

export interface KeychainOps {
  /** Services in the keychain search list starting with the prefix. */
  listServices(prefix: string): string[];
  deletePassword(service: string): boolean;
}

/** Delete the named services and every other service under the prefixes (an
 *  entry of a profile or mailbox removed earlier). Returns what was deleted. */
export function sweepKeychain(known: readonly string[], prefixes: readonly string[], ops: KeychainOps): string[] {
  const all = new Set(known);
  for (const p of prefixes) for (const s of ops.listServices(p)) all.add(s);
  return [...all].filter((s) => ops.deletePassword(s));
}

// ---------- webview: the desktop app's storage ----------

/** The desktop app's WebKit storage and cache on macOS, by its bundle id. */
export function webviewDirs(home: string, bundleId: string, platform: NodeJS.Platform): string[] {
  if (platform !== "darwin") return [];
  return [path.join(home, "Library", "WebKit", bundleId), path.join(home, "Library", "Caches", bundleId)];
}

export function sweepWebview(home: string, bundleId: string, platform: NodeJS.Platform): string[] {
  const dirs = webviewDirs(home, bundleId, platform).filter((d) => fs.existsSync(d));
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  return dirs;
}
