/**
 * Roadmap road-to-a-browser-the-agent-enters-by-its-own-door, step 3.1: account
 * × leg → the start entry of a host's browser tool, in the shape a host's
 * `--mcp-config` file takes (`{ "mcpServers": { <name>: { command, args } } }`).
 * Pure: no file is read or written here; src/agent-seat-session.ts writes it.
 *
 * BQ8 (which host browser tools come first) is an owner decision and open, so
 * no tool is a default and every row is `verified: false`: none has passed
 * spikes 0.3 (own folder), 0.4 (URL allowlist) and 0.5 (evaluation off).
 * The 3.1 clause "no entry for a tool 0.3–0.5 failed" needs those spikes and
 * is not built; when one runs, its result lands in the row and a failed tool
 * gets no entry.
 *
 * Every flag below was read from the pinned package itself (`npm pack`, the
 * README or option source named in `source`); a flag that could not be found
 * there is not invented but listed as a gap.
 */

import * as path from "node:path";

import type { AgentSeat } from "./agent-seat.js";

/**
 * BQ2 (may an agent act inside signed-in sessions) is owner-reserved and open:
 * the signed-in leg gets no entry. The owner's answer flips this one constant
 * (and the signed-in entry still has to be built then).
 */
export const SIGNED_IN_LEG_ALLOWED = false;

export type Leg = "public" | "signed-in";

export interface BrowserTool {
  id: string;
  /** The server's name in the `mcpServers` map. */
  name: string;
  /** The npm package `npx` runs. */
  pkg: string;
  /** The version whose flags were read; the entry runs exactly this one (risk: a renamed flag). */
  pin: string;
  /** Passed spikes 0.3–0.5. Always false until they run on the owner's machine. */
  verified: false;
  /** The file the flags were read from, inside the pinned package. */
  source: string;
  /** The public leg's flags after the package, given the temporary browser folder. */
  publicArgs: (dataDir: string) => string[];
  /** What the tool has no flag for (data folder, allowlist, evaluation off), said rather than invented. */
  gaps: string[];
}

export const BROWSER_TOOLS: readonly BrowserTool[] = [
  {
    id: "playwright-mcp",
    name: "playwright",
    pkg: "@playwright/mcp",
    pin: "0.0.86",
    verified: false,
    // @playwright/mcp@0.0.86 README.md, the options table (`--user-data-dir`, `--allowed-origins`,
    // `--isolated`) and the "Core automation" tool list (browser_evaluate, browser_run_code_unsafe).
    source: "@playwright/mcp@0.0.86/README.md (options table; Tools › Core automation)",
    publicArgs: (dataDir) => ["--user-data-dir", dataDir],
    gaps: [
      "evaluate-off: no flag; browser_evaluate and browser_run_code_unsafe are core tools, always on",
      "allowlist: --allowed-origins exists, but the README says it is not a security boundary and does not affect redirects (unused on the public leg)",
    ],
  },
  {
    id: "chrome-devtools-mcp",
    name: "chrome-devtools",
    pkg: "chrome-devtools-mcp",
    pin: "1.15.0",
    verified: false,
    // chrome-devtools-mcp@1.15.0 out/Default/gen/src/config/browser-options.js (userDataDir, isolated),
    // mcp-options.js (javascriptEvaluation, usageStatistics, CLI_EXAMPLES with the kebab forms
    // `--user-data-dir=…`, `--no-usage-statistics`) and puppeteer-options.js (allowedUrlPattern).
    source: "chrome-devtools-mcp@1.15.0/out/Default/gen/src/config/{browser-options,mcp-options,puppeteer-options}.js",
    publicArgs: (dataDir) => ["--user-data-dir", dataDir, "--no-javascript-evaluation", "--no-usage-statistics"],
    gaps: [
      "evaluate-off: --no-javascript-evaluation turns off the evaluation tools only; its own text says it is not a sandbox (page scripts still run)",
      "allowlist: --allowed-url-pattern needs Chrome 149+ (unused on the public leg)",
    ],
  },
];

export interface ToolEntry {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  pin: string;
  verified: false;
  gaps: string[];
}

export type EntryRefusalCode = "signed-in-refused" | "unknown-tool" | "unknown-leg" | "session-dir-relative";

export interface EntryRefusal {
  code: EntryRefusalCode;
  message: string;
}

export type ToolEntryResult = { ok: true; entry: ToolEntry } | { ok: false; refusal: EntryRefusal };

export interface ToolEntryInput {
  tool: string;
  leg: Leg | string;
  account: string;
  /** The account's agent seat; only the signed-in leg would read it. */
  seat: AgentSeat | null;
  /** The session's own folder (src/agent-seat-session.ts); the browser folder goes inside it. */
  sessionDir: string;
  platform: NodeJS.Platform;
}

export function browserTool(id: string): BrowserTool | null {
  return BROWSER_TOOLS.find((t) => t.id === id) ?? null;
}

/** The start entry for one tool and leg. Pure. */
export function toolEntry(i: ToolEntryInput): ToolEntryResult {
  const tool = browserTool(i.tool);
  if (!tool) return { ok: false, refusal: { code: "unknown-tool", message: `unknown browser tool ${i.tool} (known: ${BROWSER_TOOLS.map((t) => t.id).join(", ")})` } };
  if (i.leg === "signed-in" && !SIGNED_IN_LEG_ALLOWED) {
    return { ok: false, refusal: { code: "signed-in-refused", message: `no signed-in entry for ${i.account}: owner decision BQ2 is open (may an agent act inside signed-in sessions)` } };
  }
  if (i.leg !== "public") return { ok: false, refusal: { code: "unknown-leg", message: `unknown leg ${i.leg} (public or signed-in)` } };
  const p = i.platform === "win32" ? path.win32 : path.posix;
  if (!p.isAbsolute(i.sessionDir)) return { ok: false, refusal: { code: "session-dir-relative", message: `the session folder must be absolute: ${i.sessionDir}` } };
  // Public = no account data: a fresh folder of the session's own, no origin list, nothing from the seat.
  const dataDir = p.join(i.sessionDir, "browser");
  const npx = ["-y", `${tool.pkg}@${tool.pin}`, ...tool.publicArgs(dataDir)];
  // Claude Code on native Windows starts an npx server through `cmd /c` (npx is a .cmd there).
  const [command, args] = i.platform === "win32" ? ["cmd", ["/c", "npx", ...npx]] : ["npx", npx];
  return { ok: true, entry: { name: tool.name, command, args, pin: tool.pin, verified: false, gaps: [...tool.gaps] } };
}

/** The `--mcp-config` file's text for one entry. Pure. */
export function mcpConfigJson(e: ToolEntry): string {
  return JSON.stringify({ mcpServers: { [e.name]: { command: e.command, args: e.args, ...(e.env ? { env: e.env } : {}) } } }, null, 2) + "\n";
}
