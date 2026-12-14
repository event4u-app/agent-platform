/**
 * The agent-config link's CLI front door (road-to-the-agent-config-link).
 * `limits` reads every account's limits from cache; `switch` raises and decides
 * requests. Nothing here moves a session — the service carries out approvals.
 */

import { ProposalStore } from "../link/proposals.js";
import { ShotStore } from "../link/shots.js";
import { chatBridgePid, PROCESS_ANCESTRY } from "../link/shot-request.js";
import { mcpStatus } from "../link/status.js";
import { liveSessions } from "../api.js";
import { chatSessionFromEnv } from "../chat-session-env.js";
import { profileFromConfigDir } from "../hooks.js";
import { createMcpHandler, serveStdio } from "../link/mcp.js";
import { appendAudit } from "../link/audit.js";
import { actStartsFile } from "../link/act.js";
import { hostedFolder, selfActRunner } from "../link/act-runner.js";
import { parseDoor, readCap, type Door } from "../link/door.js";
import { readSources } from "../link/read-sources.js";
import { decideSwitch, describeRequest, readLimits, requestSwitch } from "../link/ops.js";
import type { MoveHow, Raiser } from "../link/requests.js";
import { requestStore } from "../link/store.js";
import { forSession, requestSummary, requestView } from "../link/summary.js";
import { ROOT, die, readLinkAutoConnect, readLinkExecutor, readPaceSuggest, setLinkAutoConnect, setLinkExecutor, setPaceSuggest, type LinkExecutor } from "../profiles.js";
import { currentVersion } from "../updates.js";
import { logActivity } from "./shared.js";
import { shipPlanFor } from "./ship.js";
import { findTarget } from "./bridge.js";
import { switchSessionFolder } from "../link/session-folder.js";
import { collisionsForFolder, environmentForFolder } from "../environment-session.js";
import { spawnSync } from "node:child_process";
import { canonical } from "../link/door.js";
import { isProviderId, type ProviderId } from "../providers.js";

export { readLimits } from "../link/ops.js";

export function cmdLimits(provider: ProviderId | undefined, flags: Record<string, unknown>): void {
  const r = readLimits(provider);
  if (flags.json) {
    process.stdout.write(JSON.stringify(r, null, 2) + "\n");
    return;
  }
  if (!r.accounts.length) {
    console.log("No accounts yet — add one with `agent-nexus add <name>`.");
    return;
  }
  for (const a of r.accounts) {
    const windows = a.windows.map((w) => `${w.key} ${w.fill === null ? "?" : `${w.fill}%`}`).join(" · ") || "no readout";
    console.log(`${a.usable ? "✓" : "·"} ${a.id.padEnd(24)} ${windows}${a.why ? `  (${a.why})` : ""}`);
  }
}

const USAGE =
  "usage: agent-nexus switch list [--all] [--session provider/account/id] [--json]\n" +
  "       agent-nexus switch show <id> [--json]\n" +
  "       agent-nexus switch request (--account provider/name | --session provider/account/id) [--by ac] [--json]\n" +
  "       agent-nexus switch decide <id> approve [--to provider/name] [--how after-turn|now|handoff] [--by <who>] [--executed <what>] [--json]\n" +
  "       agent-nexus switch decide <id> decline|snooze [--by <who>] [--json]";

const HOWS: readonly MoveHow[] = ["after-turn", "now", "handoff"];
const ACTIVE = new Set(["open", "approved", "executing"]);

function out(flags: Record<string, unknown>, json: unknown, text: string): void {
  if (flags.json) process.stdout.write(JSON.stringify(json, null, 2) + "\n");
  else console.log(text);
}

export function cmdSwitch(sub: string | undefined, positional: string[], flags: Record<string, unknown>): void {
  const store = requestStore();
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  try {
    if (sub === "list" || sub === undefined) {
      const all = store.list();
      const session = str("session");
      const rows = (flags.all ? all : all.filter((r) => ACTIVE.has(r.state))).filter(session ? forSession(session) : () => true);
      const now = Date.now();
      return out(flags, rows.map((r) => requestView(r, now)), rows.length ? rows.map(describeRequest).join("\n") : "No open switch requests.");
    }
    if (sub === "show" || sub === "status") {
      const id = positional[0] ?? die(USAGE);
      const r = store.get(id) ?? die(`no switch request ${id}`);
      return out(flags, requestView(r, Date.now()), `${describeRequest(r)}\n${requestSummary(r, Date.now())}`);
    }
    if (sub === "request") {
      const by = str("by") ?? "as-cli";
      if (by !== "as-cli" && by !== "ac") die("--by is as-cli (default) or ac");
      const { request, created } = requestSwitch(store, { account: str("account"), session: str("session") ?? null, raisedBy: by as Raiser });
      return out(flags, { created, request }, `${created ? "Raised" : "Already open"}: ${describeRequest(request)}`);
    }
    if (sub === "decide") {
      const [id, decision] = positional;
      if (!id || (decision !== "approve" && decision !== "decline" && decision !== "snooze")) die(USAGE);
      const how = str("how");
      if (how !== undefined && !HOWS.includes(how as MoveHow)) die(`--how is one of ${HOWS.join(", ")}`);
      const executed = flags.executed === undefined ? undefined : typeof flags.executed === "string" ? flags.executed : "";
      if (executed !== undefined && decision !== "approve") die("--executed records an approval the caller already carried out");
      const { request, applied } = decideSwitch(store, { id, decision, target: str("to"), how: how as MoveHow | undefined, by: str("by") ?? "as-cli", executed });
      const text = applied
        ? `Decided: ${describeRequest(request)}`
        : `Not changed — the request is already ${request.state}${request.decision ? ` (by ${request.decision.by})` : ""}: ${describeRequest(request)}`;
      return out(flags, { applied, request }, text);
    }
  } catch (e) {
    die((e as Error).message);
  }
  die(USAGE);
}

/** The contract agent-config reads; bump only with a breaking change to a tool or
 *  JSON shape. agent-config treats any other number as no link at all, so added
 *  fields and optional arguments stay on 1. */
export const LINK_CONTRACT = 1;

export function linkStatus(): { enabled: boolean; executor: LinkExecutor; version: string; contract: number; mcp: { command: string; args: string[] } } {
  return { enabled: readLinkAutoConnect(), executor: readLinkExecutor(), version: currentVersion(), contract: LINK_CONTRACT, mcp: { command: "agent-nexus", args: ["mcp", "serve"] } };
}

const LINK_USAGE = "usage: agent-nexus link [on|off|status] [--json]\n       agent-nexus link executor [app|service] [--json]";

/** `agent-nexus link [on|off|status] [--json]` — whether agent-config may connect
 *  to this agent-nexus (MCP server + its own wiring). Default on.
 *  `link executor app|service` — who carries out a move answered in the app. */
export function cmdLink(sub: string | undefined, json = false, arg?: string): void {
  if (sub === "executor") {
    if (arg !== undefined) {
      if (arg !== "app" && arg !== "service") die(LINK_USAGE);
      if (readLinkExecutor() !== arg) {
        setLinkExecutor(arg);
        logActivity("settings", null, `agent-config moves carried out by the ${arg}`, "user changed it");
      }
    }
    const executor = readLinkExecutor();
    if (json) console.log(JSON.stringify({ executor }));
    else console.log(executor === "service" ? "Moves answered in the app are carried out by the background service." : "Moves answered in the app are carried out by the app (default).");
    return;
  }
  if (sub === "on" || sub === "off") {
    const on = sub === "on";
    if (readLinkAutoConnect() !== on) {
      setLinkAutoConnect(on);
      logActivity("settings", null, `agent-config link ${on ? "on" : "off"}`, "user changed it");
    }
  } else if (sub && sub !== "status") die(LINK_USAGE);
  const s = linkStatus();
  if (json) console.log(JSON.stringify(s));
  else console.log(`agent-config link ${s.enabled ? "ON" : "OFF"} — ${s.enabled ? "agent-config connects to `agent-nexus mcp serve` and may raise and decide switch requests" : "agent-config does not connect; `mcp serve` offers no tools. Turn it on with `agent-nexus link on`"}.`);
}

/** `agent-nexus pace [on|off|status] [--json]` — whether the service suggests a
 *  switch when accounts run at different paces. Default on; only ever asks. */
export function cmdPace(sub: string | undefined, json = false): void {
  if (sub === "on" || sub === "off") {
    const on = sub === "on";
    if (readPaceSuggest() !== on) {
      setPaceSuggest(on);
      logActivity("settings", null, `pace suggestions ${on ? "on" : "off"}`, "user changed it");
    }
  } else if (sub && sub !== "status") die("usage: agent-nexus pace [on|off|status] [--json]");
  const enabled = readPaceSuggest();
  if (json) console.log(JSON.stringify({ enabled }));
  else console.log(`Pace suggestions ${enabled ? "ON — the service asks to move a session when its account runs out well before its reset while another account would let room expire" : "OFF — only the limit ask (at 90 %) remains"}.`);
}

const CONFIG_KEYS = [["claude", "CLAUDE_CONFIG_DIR"], ["codex", "CODEX_HOME"]] as const;

/** Which account and session started this process: a chat bridge's own statement
 *  (AGENT_NEXUS_CHAT_SESSION, refused when it names another account than the
 *  config env), a hosted pane's, else the provider's own config env (set by the
 *  agent-nexus wrapper) and for Claude the host's registry entry of the parent
 *  process — an MCP server is the agent's direct child. */
export function whoami(env: NodeJS.ProcessEnv = process.env, parentPid: number = process.ppid): { account: string | null; session: string | null; source: string } {
  const configured = (key: "CLAUDE_CONFIG_DIR" | "CODEX_HOME", provider: string): string | null => {
    const dir = env[key];
    const p = dir ? profileFromConfigDir(dir, ROOT) : null;
    return p && p.provider === provider ? `${p.provider}/${p.profile}` : null;
  };
  // A chat in this app: its bridge names the session (`claude -p` may not be in the registry).
  const chat = chatSessionFromEnv(env);
  const chatKey = chat ? CONFIG_KEYS.find(([provider]) => chat.account.startsWith(`${provider}/`))?.[1] : undefined;
  if (chat && chatKey) {
    const account = configured(chatKey, chat.account.split("/")[0]);
    // Another account than the one the agent runs under: not this process's session.
    if (account && account !== chat.account) return { account, session: null, source: chatKey };
    return { account: chat.account, session: chat.session, source: "chat" };
  }
  const hosted = env.AGENT_SWITCH_HOST_PANE;
  if (hosted && hosted.split("/").length === 3) return { account: hosted.split("/").slice(0, 2).join("/"), session: hosted, source: "hosted" };
  for (const [provider, key] of CONFIG_KEYS) {
    const account = configured(key, provider);
    if (!account) continue;
    const sid = provider === "claude" ? (liveSessions(env[key]!).find((l) => l.pid === parentPid)?.sessionId ?? null) : null;
    return { account, session: sid ? `${account}/${sid}` : null, source: key };
  }
  return { account: null, session: null, source: "none" };
}

let pinnedShip: { key: string; target: ReturnType<typeof findTarget> } | null = null;
/** The scope check's lookup, kept for the plan that follows it in the same call, so a hook event in between cannot move the folder. */
function lookUpForScope(session: string): ReturnType<typeof findTarget> {
  const t = findTarget(session);
  pinnedShip = { key: session, target: t };
  return t;
}
/** The target the plan uses: the one the scope check judged, once; otherwise a fresh lookup. */
function takeShipTarget(session: string): ReturnType<typeof findTarget> {
  const p = pinnedShip;
  pinnedShip = null;
  return p && p.key === session ? p.target : findTarget(session);
}

/** The git toplevel of a folder, or the folder itself when it is no checkout. */
export function shipCheckoutOf(cwd: string): string {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  const top = r.status === 0 ? r.stdout.trim() : "";
  return top ? canonical(top) : cwd;
}

/** `agent-nexus mcp serve [--tier N] [--groups a,b] [--read-only] [--scope <path>]` — the stdio MCP server agent-config connects to. `act` is never a default group. */
export async function cmdMcpServe(flags: Record<string, string | boolean> = {}): Promise<void> {
  let door: Door;
  try {
    door = parseDoor(flags);
  } catch (e) {
    die(`${(e as Error).message}\nusage: agent-nexus mcp serve [--tier 0|1|2|3] [--groups link,sessions,catalog,act,clips,shot] [--read-only] [--scope <folder>]`);
  }
  await serveStdio(
    createMcpHandler({
      door,
      cap: () => readCap(),
      audit: (line) => appendAudit(line),
      read: readSources,
      proposals: () => new ProposalStore(),
      // The shot group: an ask is bound to this server's own session, needs that session's chat open in Agent Nexus,
      // and that chat's bridge must be this server's grandparent (bridge → claude → mcp serve).
      shots: () => new ShotStore(),
      composer: (session) => chatBridgePid(session),
      ancestry: PROCESS_ANCESTRY,
      // The acting group (Phase 8): served only with --groups act; tier 2 stays in the folder the host started this server in.
      act: { runner: selfActRunner, home: process.cwd(), startsFile: actStartsFile(ROOT), hosted: hostedFolder(ROOT) },
      mcpStatus: () => mcpStatus(),
      capacity: async () => (await import("../capacity/index.js")).capacityStatus(),
      // The session's environment (environment roadmap 5.2): one read-only reading per call; starting one stays agent-environment mcp serve.
      environment: (cwd) => environmentForFolder(cwd),
      // Its collision check (untouched roadmap 3.3), only when environment_get is asked for it.
      environmentCollisions: (cwd) => collisionsForFolder(cwd),
      version: currentVersion(),
      enabled: readLinkAutoConnect,
      status: linkStatus,
      limits: (provider) => readLimits(provider && isProviderId(provider) ? provider : undefined),
      whoami: () => whoami(),
      store: requestStore,
      request: requestSwitch,
      decide: decideSwitch,
      // One lookup serves both the scope check and the plan, so a hook event in between cannot move the folder.
      shipPlan: (session, o) => shipPlanFor(session, o, takeShipTarget(session)),
      // The checkout the plan covers (its toplevel, which holds the session's folder), so --scope judges what the plan describes.
      sessionCwd: (session) => {
        const t = lookUpForScope(session);
        return "error" in t ? null : shipCheckoutOf(t.cwd);
      },
      // The switch tools judge a request by its session's own folder (not its checkout), and a caller whose session is unknown by the folder this server runs in.
      sessionFolder: (session) => switchSessionFolder(session),
      home: process.cwd(),
    }),
  );
}
