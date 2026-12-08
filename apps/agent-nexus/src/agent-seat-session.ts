/**
 * Roadmap road-to-a-browser-the-agent-enters-by-its-own-door, step 3.2: a
 * hosted Claude session started by Nexus gets the public leg's browser tool
 * when the setting `browser.publicLeg` names a tool (default off: no tool).
 *
 * - The entry goes into a per-session file (`0600`) inside a per-session
 *   folder (`0700`) under `<ROOT>/host/browser/<session>/`, with the temporary
 *   browser folder beside it, and reaches Claude through `--mcp-config`. No
 *   global host file is ever written (`~/.claude.json`, a settings.json, a
 *   project `.mcp.json`), so a session started outside Nexus is unchanged.
 * - Only Claude takes a per-session MCP file on its command line
 *   (`--mcp-config`). Codex and Antigravity have no such flag here, so they
 *   get nothing (stop rule 0.7: printed instructions only, via
 *   `agent-nexus browser tool-entry`).
 * - The signed-in leg is never written (owner decision BQ2 is open).
 * - Way out: `host end` removes the folder (src/host/tmux-host.ts `end`); a
 *   session whose program ended on its own keeps its registry row until then,
 *   and every `host start` sweeps the folders of sessions the registry no longer
 *   knows. `uninstall --force` removes the whole root.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { browserTool, mcpConfigJson, toolEntry } from "./agent-seat-entry.js";

/** The setting's file name under the state root. */
export const PUBLIC_LEG_SETTING = "browser-tool.json";

/** The tool the public leg uses, or null (off, the default). An unknown stored tool reads as off. */
export function readPublicLeg(file: string): string | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { publicLeg?: unknown };
    return typeof raw?.publicLeg === "string" && browserTool(raw.publicLeg) ? raw.publicLeg : null;
  } catch {
    return null;
  }
}

/** Turn the public leg on with one tool, or off (null). Throws on an unknown tool. */
export function writePublicLeg(file: string, tool: string | null): void {
  if (tool !== null && !browserTool(tool)) throw new Error(`unknown browser tool ${tool}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ publicLeg: tool ?? false }) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_");

/** The session's own folder; the id cannot steer it out of `<root>/host/browser`. */
export function sessionBrowserDir(root: string, sessionId: string): string {
  return path.join(root, "host", "browser", safeId(sessionId));
}

export interface SessionBrowserInput {
  provider: string;
  root: string;
  sessionId: string;
  /** `readPublicLeg`'s answer: null = off. */
  tool: string | null;
  account: string;
}

/**
 * The extra argv for a hosted start, writing the per-session file when the
 * setting is on and the provider takes one. Throws when the entry is refused.
 */
export function sessionBrowserArgs(i: SessionBrowserInput): { args: string[]; file: string | null } {
  // Only Claude has a per-session MCP flag; codex and antigravity: nothing.
  if (i.provider !== "claude" || i.tool === null) return { args: [], file: null };
  const dir = sessionBrowserDir(i.root, i.sessionId);
  const r = toolEntry({ tool: i.tool, leg: "public", account: i.account, seat: null, sessionDir: dir, platform: process.platform });
  if (!r.ok) throw new Error(r.refusal.message);
  fs.mkdirSync(path.join(dir, "browser"), { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const file = path.join(dir, "mcp.json");
  fs.writeFileSync(file, mcpConfigJson(r.entry), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  // The `=` form: `--mcp-config` takes several values and would swallow a first prompt after it.
  return { args: [`--mcp-config=${file}`], file };
}

/** The argv that brings an existing session's file back (respawn), or nothing. */
export function existingSessionBrowserArgs(root: string, sessionId: string): string[] {
  const file = path.join(sessionBrowserDir(root, sessionId), "mcp.json");
  return fs.existsSync(file) ? [`--mcp-config=${file}`] : [];
}

/**
 * The file a chat on a hosted Claude session passes to its agent, so the tool
 * the terminal had stays (and its calls then pass the bridge's interposer): the
 * hosted window of `key`'s conversation (its own key first, then the newest of
 * `parts`), when that session has its own file. Null otherwise.
 */
export function hostedBrowserConfig(root: string, key: string, hosted: readonly { key: string; provider: string; sessionId: string }[], parts: readonly string[] = [key]): string | null {
  const h = hosted.find((x) => x.key === key) ?? [...parts].reverse().map((p) => hosted.find((x) => x.key === p)).find((x) => x !== undefined);
  if (!h || h.provider !== "claude") return null;
  const file = path.join(sessionBrowserDir(root, h.sessionId), "mcp.json");
  return fs.existsSync(file) ? file : null;
}

/**
 * How far the browser gate reaches for a hosted session's calls. `recorded`:
 * the session is parked for a chat, whose bridge interposer sees every call and
 * records the gate's decision (recording only, like the card's `shadow`).
 * `advisory`: it runs in its terminal, where no hook hands Nexus the call
 * (the hosted hook file carries no tool events; roadmap 0.6 is open), so
 * nothing is classified or recorded there (stop rule 0.6).
 */
export type BrowserGateReach = "recorded" | "advisory";

/**
 * What a `sessions --json` row says about the session's browser (step 3.4):
 * `browserLeg: "public"` when the session has its own file (only Claude gets
 * one), with the account's agent-seat origin count (null without a seat) and
 * `browserGate`. Nothing when it has none. Never the signed-in leg (owner decision BQ2 is open).
 * `parked`: whether the hosted window is parked for a chat now; unknown reads as the terminal.
 */
export function sessionBrowserFacts(
  root: string,
  provider: string,
  sessionId: string,
  account: string,
  seatOf: (account: string) => { origins: readonly unknown[] } | null,
  parked?: (sessionId: string) => boolean,
): { browserLeg?: "public"; browserOrigins?: number | null; browserGate?: BrowserGateReach } {
  if (provider !== "claude") return {};
  if (!fs.existsSync(path.join(sessionBrowserDir(root, sessionId), "mcp.json"))) return {};
  return { browserLeg: "public", browserOrigins: seatOf(account)?.origins.length ?? null, browserGate: parked?.(sessionId) === true ? "recorded" : "advisory" };
}

/** Remove one session's file and temporary browser folder. */
export function removeSessionBrowser(root: string, sessionId: string): void {
  fs.rmSync(sessionBrowserDir(root, sessionId), { recursive: true, force: true });
}

/** A folder this young may belong to a start that has not reached the registry yet. */
export const STALE_SESSION_BROWSER_MS = 10 * 60_000;

/** Remove the folders of sessions not in `live` (ids) and older than `olderThanMs`; returns the removed folder names. */
export function sweepSessionBrowsers(root: string, live: ReadonlySet<string>, olderThanMs = 0, now = Date.now()): string[] {
  const base = path.join(root, "host", "browser");
  let names: string[];
  try {
    names = fs.readdirSync(base);
  } catch {
    return [];
  }
  const keep = new Set([...live].map(safeId));
  const old = (n: string) => {
    if (olderThanMs <= 0) return true;
    try {
      return now - fs.statSync(path.join(base, n)).mtimeMs >= olderThanMs;
    } catch {
      return false;
    }
  };
  const gone = names.filter((n) => !keep.has(n) && old(n));
  for (const n of gone) fs.rmSync(path.join(base, n), { recursive: true, force: true });
  return gone;
}
