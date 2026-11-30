/**
 * Which browser a provider's sign-in opens in. Claude Code opens its OAuth page
 * with `$BROWSER` when set (verified against CC 2.1.312: it spawns the value as
 * ONE executable with the URL as its only argument — `open -a X` in the
 * variable is not run). So on macOS the choice becomes a tiny wrapper script
 * that hands the URL to that app; on Linux the browser binary itself is the
 * executable. Windows is not offered: nothing here has verified an override.
 *
 * Isolated sign-in (road-to-a-chat-that-reads-well Phase 5): a Chromium-family
 * browser started normally — no automation flags, so Google SSO treats it as
 * the user's own browser — with one `--user-data-dir` per account. Each
 * account then keeps its own Google login, and `agent-switch web` uses the
 * same folder, so web and CLI are one identity. Never an embedded webview:
 * Google refuses OAuth there (`disallowed_useragent`).
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface BrowserInfo {
  id: string;
  name: string;
  /** A Chromium-family browser that takes `--user-data-dir`: it can keep one profile per account. */
  isolatable: boolean;
}

/** Chromium-family browsers whose `--user-data-dir` is documented. Arc and Dia
 *  manage profiles themselves and are left out until verified. */
const ISOLATABLE = new Set(["chrome", "chrome-canary", "chromium", "brave", "edge", "vivaldi"]);

export const isIsolatable = (id: string) => ISOLATABLE.has(id);

export interface BrowserDeps {
  platform: NodeJS.Platform;
  home: string;
  exists: (p: string) => boolean;
  /** Absolute path of an executable on PATH, or null. */
  which: (binary: string) => string | null;
}

const MAC: { id: string; name: string; app: string }[] = [
  { id: "safari", name: "Safari", app: "Safari" },
  { id: "chrome", name: "Google Chrome", app: "Google Chrome" },
  { id: "chrome-canary", name: "Google Chrome Canary", app: "Google Chrome Canary" },
  { id: "firefox", name: "Firefox", app: "Firefox" },
  { id: "firefox-dev", name: "Firefox Developer Edition", app: "Firefox Developer Edition" },
  { id: "arc", name: "Arc", app: "Arc" },
  { id: "brave", name: "Brave", app: "Brave Browser" },
  { id: "edge", name: "Microsoft Edge", app: "Microsoft Edge" },
  { id: "vivaldi", name: "Vivaldi", app: "Vivaldi" },
  { id: "opera", name: "Opera", app: "Opera" },
  { id: "chromium", name: "Chromium", app: "Chromium" },
  { id: "zen", name: "Zen", app: "Zen" },
  { id: "orion", name: "Orion", app: "Orion" },
  { id: "dia", name: "Dia", app: "Dia" },
  { id: "librewolf", name: "LibreWolf", app: "LibreWolf" },
];

const LINUX: { id: string; name: string; bins: string[] }[] = [
  { id: "chrome", name: "Google Chrome", bins: ["google-chrome", "google-chrome-stable"] },
  { id: "chromium", name: "Chromium", bins: ["chromium", "chromium-browser"] },
  { id: "firefox", name: "Firefox", bins: ["firefox"] },
  { id: "brave", name: "Brave", bins: ["brave-browser", "brave"] },
  { id: "edge", name: "Microsoft Edge", bins: ["microsoft-edge", "microsoft-edge-stable"] },
  { id: "vivaldi", name: "Vivaldi", bins: ["vivaldi", "vivaldi-stable"] },
  { id: "librewolf", name: "LibreWolf", bins: ["librewolf"] },
];

/** The .app bundle (macOS) or binary (Linux) for a browser id; null when it is
 *  unknown or not installed. */
export function locateBrowser(id: string, deps: BrowserDeps): string | null {
  if (deps.platform === "darwin") {
    const b = MAC.find((x) => x.id === id);
    if (!b) return null;
    // macOS paths are POSIX whatever platform runs this (tests run on Windows too).
    for (const dir of ["/Applications", path.posix.join(deps.home, "Applications")]) {
      const app = path.posix.join(dir, `${b.app}.app`);
      if (deps.exists(app)) return app;
    }
    return null;
  }
  if (deps.platform === "linux") {
    const b = LINUX.find((x) => x.id === id);
    for (const bin of b?.bins ?? []) {
      const p = deps.which(bin);
      if (p) return p;
    }
    return null;
  }
  return null;
}

export function listBrowsers(deps: BrowserDeps): BrowserInfo[] {
  const known = deps.platform === "darwin" ? MAC : deps.platform === "linux" ? LINUX : [];
  return known.filter((b) => locateBrowser(b.id, deps) !== null).map(({ id, name }) => ({ id, name, isolatable: ISOLATABLE.has(id) }));
}

/** POSIX wrapper for `$BROWSER` that opens its URL argument in one macOS app. */
export function browserWrapperScript(appPath: string): string {
  const quoted = `'${appPath.replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\nexec /usr/bin/open -a ${quoted} "$@"\n`;
}

/**
 * POSIX wrapper for `$BROWSER` that opens its URL in a Chromium-family browser
 * with its own profile folder. macOS starts a new instance with `open -na` (a
 * running instance with the same folder takes the URL over); Linux runs the
 * binary. The flags only skip first-run screens. Pure.
 */
export function isolatedWrapperScript(platform: NodeJS.Platform, located: string, userDataDir: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const flags = `--user-data-dir=${q(userDataDir)} --no-first-run --no-default-browser-check`;
  return platform === "darwin" ? `#!/bin/sh\nexec /usr/bin/open -na ${q(located)} --args ${flags} "$@"\n` : `#!/bin/sh\nexec ${q(located)} ${flags} "$@"\n`;
}

/** One process start: the executable and its arguments, never a shell line. */
export interface LaunchPlan {
  command: string;
  args: string[];
}

/** A Chromium-family start on macOS (`open -na <app> --args …`, a running
 *  instance with the same folder takes the URL over) or Linux (the binary). */
function chromiumPlan(platform: NodeJS.Platform, located: string, flags: string[], url: string | null, newWindow: boolean): LaunchPlan {
  const tail = [...flags, ...(newWindow ? ["--new-window"] : []), ...(url ? [url] : [])];
  return platform === "darwin" ? { command: "/usr/bin/open", args: ["-na", located, "--args", ...tail] } : { command: located, args: tail };
}

/**
 * Launch plans for a browser seat (road-to-a-browser-that-opens-as-the-account
 * 2.1). Pure. No debugging port, no driver, no automation flag (constraint 2):
 * the browser is the user's own, started the way they would start it. A null
 * URL leaves the URL to the caller (a `$BROWSER` wrapper appends `"$@"`).
 */
export function ownFolderLaunchPlan(platform: NodeJS.Platform, located: string, userDataDir: string, url: string | null, newWindow: boolean): LaunchPlan {
  return chromiumPlan(platform, located, [`--user-data-dir=${userDataDir}`, "--no-first-run", "--no-default-browser-check"], url, newWindow);
}

/** A native profile of the user's browser, chosen by its directory. */
export function linkedLaunchPlan(platform: NodeJS.Platform, located: string, dataDir: string, profileDirectory: string, url: string | null, newWindow: boolean): LaunchPlan {
  return chromiumPlan(platform, located, [`--user-data-dir=${dataDir}`, `--profile-directory=${profileDirectory}`], url, newWindow);
}

/** Any other browser: it opens, but no profile can be chosen (DP-e). */
export function plainLaunchPlan(platform: NodeJS.Platform, located: string, url: string): LaunchPlan {
  return platform === "darwin" ? { command: "/usr/bin/open", args: ["-a", located, url] } : { command: located, args: [url] };
}

/** POSIX `$BROWSER` wrapper running a URL-less plan with the URL appended. Pure. */
export function wrapperScript(plan: LaunchPlan): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\nexec ${[plan.command, ...plan.args].map(q).join(" ")} "$@"\n`;
}

/** A Chromium brand's user data dir, relative to the platform's base. */
const NATIVE_DATA_DIR: Record<string, { darwin: string; linux: string | null }> = {
  chrome: { darwin: "Google/Chrome", linux: "google-chrome" },
  "chrome-canary": { darwin: "Google/Chrome Canary", linux: null },
  chromium: { darwin: "Chromium", linux: "chromium" },
  brave: { darwin: "BraveSoftware/Brave-Browser", linux: "BraveSoftware/Brave-Browser" },
  edge: { darwin: "Microsoft Edge", linux: "microsoft-edge" },
  vivaldi: { darwin: "Vivaldi", linux: "vivaldi" },
};

/** Where a Chromium-family browser keeps its own profiles; null for others. */
export function nativeDataDir(id: string, platform: NodeJS.Platform, home: string): string | null {
  const d = NATIVE_DATA_DIR[id];
  if (!d) return null;
  if (platform === "darwin") return path.posix.join(home, "Library", "Application Support", d.darwin);
  if (platform === "linux" && d.linux) return path.posix.join(home, ".config", d.linux);
  return null;
}

export interface NativeProfile {
  directory: string;
  name: string;
  email: string | null;
}

/** The profile list of a `Local State` file: `profile.info_cache` only. Pure. */
export function parseLocalState(text: string): NativeProfile[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const cache = (raw as { profile?: { info_cache?: unknown } } | null)?.profile?.info_cache;
  if (!cache || typeof cache !== "object") return [];
  return Object.entries(cache as Record<string, Record<string, unknown>>).map(([directory, info]) => {
    const email = typeof info?.user_name === "string" && info.user_name.includes("@") ? info.user_name : null;
    return { directory, name: typeof info?.name === "string" ? info.name : directory, email };
  });
}

/**
 * The native profiles of one browser. The `Local State` file is the only
 * browser data agent-switch reads (constraint 3); null when there is none.
 */
export function nativeProfiles(id: string, deps: { platform: NodeJS.Platform; home: string; read: (p: string) => string | null }): NativeProfile[] | null {
  const dir = nativeDataDir(id, deps.platform, deps.home);
  const text = dir ? deps.read(path.posix.join(dir, "Local State")) : null;
  return text === null ? null : parseLocalState(text);
}

/** The first installed browser that can keep one profile per account, or null. */
export function firstIsolatable(deps: BrowserDeps): string | null {
  return listBrowsers(deps).find((b) => b.isolatable)?.id ?? null;
}

/** `$BROWSER` wrapper that hands the URL to `agent-switch sign-in-browser` in the
 *  background (the caller must not wait on a browser window). Pure. */
export function playwrightWrapperScript(node: string, cli: string, userDataDir: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\n${q(node)} ${q(cli)} sign-in-browser --dir ${q(userDataDir)} "$@" >/dev/null 2>&1 &\nexit 0\n`;
}

function whichOnPath(binary: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, binary);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* not here */
    }
  }
  return null;
}

export function defaultBrowserDeps(home: string): BrowserDeps {
  return { platform: process.platform, home, exists: (p) => fs.existsSync(p), which: whichOnPath };
}
