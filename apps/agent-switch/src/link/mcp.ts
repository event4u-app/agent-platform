/**
 * `agent-switch mcp serve` — the local MCP server agent-config connects to
 * (road-to-the-agent-config-link). Pure Node, no SDK: JSON-RPC 2.0, one message
 * per line on stdin/stdout, logs on stderr only.
 *
 * Stdio means the host starts it as a child of the agent's own process, as the
 * same user: no port, nothing listening, no token. The "Let agent-config
 * connect" setting is read on every request — off, the server answers but
 * offers no tools.
 *
 * Tools read limits and accounts and raise or decide switch requests. None moves
 * a session or switches a profile; the account tools only read (src/link/accounts.ts).
 * `switch_decide` records the USER's decision; it is marked non-read-only so a
 * host asks before calling it, and agent-config never auto-allows it.
 */

import type { LimitsReport } from "./limits.js";
import type { RequestStore, SwitchRequest } from "./requests.js";
import type { DecideArgs, RequestArgs } from "./ops.js";
import type { MoveHow } from "./requests.js";
import { forSession, requestView } from "./summary.js";
import { listAccounts, pickAccount, type AccountsDeps } from "./accounts.js";
import { redactSecrets } from "../activity.js";
import { redactForWrite } from "../vendor/secret-guard/index.js";

export const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

export interface McpDeps {
  version: string;
  enabled: () => boolean;
  status: () => unknown;
  limits: (provider?: string) => LimitsReport;
  whoami: () => { account: string | null; session: string | null; source: string };
  store: () => RequestStore;
  request: (store: RequestStore, a: RequestArgs) => { request: SwitchRequest; created: boolean };
  decide: (store: RequestStore, a: DecideArgs) => { request: SwitchRequest; applied: boolean };
  /** What the read-only account tools read; none of it writes. */
  accounts: AccountsDeps;
  now?: () => number;
}

/** The longest `outcome.detail` that leaves over MCP. */
export const DETAIL_MAX_CHARS = 4000;
const WITHHELD = "[withheld: the credential check is not working]";

/**
 * A request as it leaves over MCP: an outcome's detail can hold a child
 * command's output (and an older build stored it unredacted), so every
 * credential is masked — the activity log's patterns and the store guard's —
 * and it is cut to {@link DETAIL_MAX_CHARS}. It stays a string (link contract 1).
 * When the guard itself fails the detail is withheld, never sent unchecked.
 */
function capped<T extends Pick<SwitchRequest, "outcome">>(r: T): T {
  if (!r.outcome) return r;
  return { ...r, outcome: { ...r.outcome, detail: masked(r.outcome.detail) } };
}

/** Free text as it leaves over MCP: credentials masked, cut to {@link DETAIL_MAX_CHARS}, withheld when the guard fails. */
function masked(text: string): string {
  let clean: string;
  try {
    clean = redactForWrite("mcp-answer", redactSecrets(text)).text;
  } catch {
    clean = WITHHELD;
  }
  return clean.length > DETAIL_MAX_CHARS ? clean.slice(0, DETAIL_MAX_CHARS) : clean;
}

/**
 * Why the calling session may not decide `r`, or null when it may: a request
 * is the caller's own when it is on the caller's account and, when it names a
 * session and the caller's session is known, on that session. An unknown
 * caller owns nothing. The rest stays for the person in the app.
 */
export function notMine(r: Pick<SwitchRequest, "id" | "account" | "session">, me: { account: string | null; session: string | null }): string | null {
  if (!me.account) return `switch request ${r.id}: this session's account is unknown, so it decides no request here; the person decides in Agent Switch.`;
  if (r.account !== me.account) return `switch request ${r.id} is not this account's (${r.account}); the person decides it in Agent Switch.`;
  if (r.session && me.session && r.session !== me.session) return `switch request ${r.id} is not this session's (${r.session}); the person decides it in Agent Switch.`;
  return null;
}

type Json = Record<string, unknown>;
interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  annotations: Json;
  call: (args: Json, client: string) => unknown;
}

// All four hints, always: an absent hint falls back to the MCP default (docs/contracts/mcp.md § Annotations).
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const obj = (properties: Json = {}, required: string[] = []): Json => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string, extra: Json = {}): Json => ({ type: "string", description, ...extra });
const PROVIDERS = ["claude", "codex", "antigravity"] as const;

function tools(d: McpDeps): Tool[] {
  const need = (args: Json, k: string): string => {
    const v = args[k];
    if (typeof v !== "string" || !v) throw new Error(`"${k}" is required`);
    return v;
  };
  const opt = (args: Json, k: string): string | undefined => (typeof args[k] === "string" && args[k] ? (args[k] as string) : undefined);
  const now = d.now ?? Date.now;
  return [
    {
      name: "link_status",
      title: "Link status",
      description: "Whether this agent-switch lets agent-config connect, its version and the link contract version.",
      inputSchema: obj(),
      annotations: READ,
      call: () => d.status(),
    },
    {
      name: "limits_get",
      title: "Account limits",
      description:
        "Every account's 5-hour and weekly limits from agent-switch's cache: fill per window, reset time, burn per hour and hours until full (etaFull), whether the account can take work now (usable) and why not, whether the numbers are stale, and why the last usage read failed (readFailure: sign in again, throttled with next try, offline). Observations, not reservations. No network.",
      inputSchema: obj({ provider: str("Only this provider: claude, codex or antigravity.", { enum: ["claude", "codex", "antigravity"] }) }),
      annotations: READ,
      call: (a) => d.limits(opt(a, "provider")),
    },
    {
      name: "accounts_list",
      title: "Accounts",
      description:
        "Every account (provider/name) from agent-switch's cache: whether it is disabled, the provider's active profile, free to take work now (usable), its fullest window's fill and reset (fullest), whether the numbers are stale and how old they are (observedAt, ageMin). Read-only: switches nothing. No network.",
      inputSchema: obj({ provider: str("Only this provider: claude, codex or antigravity.", { enum: [...PROVIDERS] }) }),
      annotations: READ,
      call: (a) => listAccounts(d.accounts, { provider: a.provider }),
    },
    {
      name: "accounts_pick",
      title: "Pick an account",
      description:
        "The account a new session of `provider` would start on, and why — the same choice as `agent-switch dir --json`. Folder rules are read for this server's working folder, which is the agent's project folder. exclude leaves the named profiles of that provider out of this answer. Read-only: switches nothing, starts nothing, records nothing; blocked says a folder rule refuses every start.",
      inputSchema: obj(
        {
          provider: str("claude, codex or antigravity", { enum: [...PROVIDERS] }),
          exclude: { type: "array", items: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" }, maxItems: 32, description: "Profile names of that provider to leave out." },
        },
        ["provider"],
      ),
      annotations: READ,
      call: (a) => {
        const r = pickAccount(d.accounts, { provider: a.provider, exclude: a.exclude });
        return { ...r, why: r.why.map(masked), blocked: r.blocked === null ? null : masked(r.blocked), note: r.note === null ? null : masked(r.note) };
      },
    },
    {
      name: "session_whoami",
      title: "This session",
      description: "The account (provider/name) and, when knowable, the session key (provider/account/sessionId) of the agent that started this server.",
      inputSchema: obj(),
      annotations: READ,
      call: () => d.whoami(),
    },
    {
      name: "switch_list",
      title: "Switch requests",
      description:
        "Open switch requests (or all with all=true): which session or account should move — near its limit (kind limit) or running out well before its reset while another account would let room expire (kind pace) — the accounts it could move to, a one-sentence summary to show the user, and any decision or outcome. Pass session to get only the requests for that session.",
      inputSchema: obj({
        all: { type: "boolean", description: "Include decided, finished and expired requests." },
        session: str("provider/account/sessionId: only requests for this session (and account-level ones on its account)."),
      }),
      annotations: READ,
      call: (a) => {
        const session = opt(a, "session");
        return d
          .store()
          .peekAll()
          .filter((r) => a.all === true || ["open", "approved", "executing"].includes(r.state))
          .filter(session ? forSession(session) : () => true)
          .map((r) => capped(requestView(r, now())));
      },
    },
    {
      name: "switch_status",
      title: "Switch request",
      description: "One switch request with its decision and outcome. An outcome's `resume` is the command that opens the moved work when it could not open by itself.",
      inputSchema: obj({ id: str("The request id.") }, ["id"]),
      annotations: READ,
      call: (a) => {
        const r = d.store().peek(need(a, "id"));
        if (!r) throw new Error(`no switch request ${String(a.id).slice(0, 64)}`);
        return capped(requestView(r, now()));
      },
    },
    {
      name: "switch_request",
      title: "Ask to switch",
      description:
        "Ask the user to move work off an account that is near its limit: opens (or returns) a switch request that also shows in the Agent Switch app. Moves nothing. Give the session key, or the account for whatever runs on it; omit both for this session.",
      inputSchema: obj({ session: str("provider/account/sessionId"), account: str("provider/name") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      call: (a) => {
        let session = opt(a, "session") ?? null;
        let account = opt(a, "account");
        if (!session && !account) {
          const me = d.whoami();
          session = me.session;
          account = me.account ?? undefined;
          if (!account) throw new Error("this session's account is unknown — pass session or account");
        }
        const out = d.request(d.store(), { session, account, raisedBy: "ac" });
        return { ...out, request: capped(out.request) };
      },
    },
    {
      name: "switch_decide",
      title: "Record the user's decision",
      description:
        "Record the USER's answer to a switch request — call only after the user chose. approve moves the work to `target` (default: the first candidate) by `how` (default: the candidate's first move); decline or snooze keep it here. The first decision, here or in the Agent Switch app, counts; a later one returns the existing decision unchanged. Agent Switch carries out an approval.",
      inputSchema: obj(
        {
          id: str("The request id."),
          decision: str("approve, decline or snooze", { enum: ["approve", "decline", "snooze"] }),
          target: str("approve: provider/name of a candidate"),
          how: str("approve: after-turn, now or handoff", { enum: ["after-turn", "now", "handoff"] }),
        },
        ["id", "decision"],
      ),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      call: (a, client) => {
        const id = need(a, "id");
        const r = d.store().peek(id);
        if (!r) throw new Error(`no switch request ${id.slice(0, 64)}`);
        const no = notMine(r, d.whoami());
        if (no) throw new Error(no);
        const out = d.decide(d.store(), {
          id,
          decision: need(a, "decision") as DecideArgs["decision"],
          target: opt(a, "target"),
          how: opt(a, "how") as MoveHow | undefined,
          by: `ac:${client}`,
        });
        return { ...out, request: capped(out.request) };
      },
    },
  ];
}

export interface Rpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Json;
}

const reply = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** One server's state across messages: the client's name, for `decision.by`. */
export function createMcpHandler(d: McpDeps): (msg: Rpc) => Json | null {
  let client = "mcp";
  const list = tools(d);
  return (msg) => {
    const isRequest = msg.id !== undefined && msg.id !== null;
    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return isRequest ? fail(msg.id, -32600, "invalid request") : null;
    if (!isRequest) return null; // notifications (initialized, cancelled) need no answer
    const p = msg.params ?? {};
    switch (msg.method) {
      case "initialize": {
        const asked = typeof p.protocolVersion === "string" ? p.protocolVersion : "";
        const info = p.clientInfo as { name?: unknown } | undefined;
        if (info && typeof info.name === "string" && /^[\w.-]{1,40}$/.test(info.name)) client = info.name;
        return reply(msg.id, {
          protocolVersion: (PROTOCOLS as readonly string[]).includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "agent-switch", version: d.version },
          instructions:
            "Agent Switch holds the user's AI accounts and their limits. Read limits with limits_get. When a session nears its limit, open a switch request (switch_request), tell the user the candidates, and record their answer with switch_decide — never decide for them. Agent Switch also opens requests itself, near the limit (kind limit) or when accounts run at different paces (kind pace): switch_list with this session shows them with a summary to tell the user. Agent Switch moves the work; nothing here moves it.",
        });
      }
      case "ping":
        return reply(msg.id, {});
      case "tools/list":
        return reply(msg.id, {
          tools: d.enabled() ? list.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) : [],
        });
      case "tools/call": {
        const name = typeof p.name === "string" ? p.name : "";
        const tool = list.find((t) => t.name === name);
        if (!tool) return fail(msg.id, -32602, `unknown tool: ${name}`);
        if (!d.enabled()) return reply(msg.id, { content: [{ type: "text", text: "The agent-config link is off in Agent Switch (`agent-switch link on` turns it back on)." }], isError: true });
        try {
          const result = tool.call((p.arguments as Json) ?? {}, client);
          return reply(msg.id, { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: Array.isArray(result) ? { items: result } : result, isError: false });
        } catch (e) {
          // An error text leaves masked like an answer: it may quote what a tool read.
          return reply(msg.id, { content: [{ type: "text", text: masked(e instanceof Error ? e.message : String(e)) }], isError: true });
        }
      }
      default:
        return fail(msg.id, -32601, `method not found: ${msg.method}`);
    }
  };
}

/** Serve on stdin/stdout until stdin closes. */
export async function serveStdio(handle: (msg: Rpc) => Json | null): Promise<void> {
  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: Rpc;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(JSON.stringify(fail(null, -32700, "parse error")) + "\n");
      continue;
    }
    const res = handle(msg);
    if (res) process.stdout.write(JSON.stringify(res) + "\n");
  }
}
