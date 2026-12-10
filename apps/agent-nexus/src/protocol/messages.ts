/**
 * Engine protocol v1 (ADR-006): what app, CLI and hook relay send to the engine
 * and what comes back. One JSON object per line over a 0600 Unix socket (a
 * named pipe on Windows). Types and validators only — no I/O — so the app can
 * import them without pulling in the engine.
 */

export const PROTOCOL_VERSION = 1;

export const OPS = ["hello", "ingest", "hook", "sessions", "children", "watch", "timeline"] as const;
export type Op = (typeof OPS)[number];

/**
 * What an engine says it can do (road-to-parts-that-say-what-they-can-do D2,
 * ADR-006 Amendment 4): `hello` answers `capabilities`, a flat map from contract
 * to that contract's version, listing only what this engine serves. A client
 * asks `supports` and compares exactly; `protocol` stays and is never a reason
 * to refuse. Changing a contract's shape is a new number here, not a new
 * protocol. Pinned by tests/protocol-catalog.test.ts.
 */
export const CAPABILITIES = { ingest: 1, hook: 1, sessions: 1, children: 1, watch: 2, timeline: 1 } as const;
export type Capability = keyof typeof CAPABILITIES;
/** A `hello`'s map as read: keys this client may not know are kept, not refused. */
export type Capabilities = Readonly<Record<string, number>>;

/** The map from a `hello` result: whole-number values only; null when the engine sends none (one from before the map). Pure. */
export function parseCapabilities(hello: unknown): Capabilities | null {
  const m = (hello as { capabilities?: unknown } | null)?.capabilities;
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(m)) if (typeof v === "number" && Number.isInteger(v) && v >= 0) out[k] = v;
  return out;
}

/**
 * Whether an engine offers `key` in the version this client speaks. `unknown`:
 * the engine predates the map, so the client tries the op and reads
 * `unknown_op` as unsupported. Pure.
 */
export function supports(caps: Capabilities | null | undefined, key: Capability): "supported" | "unsupported" | "unknown" {
  if (!caps) return "unknown";
  return caps[key] === CAPABILITIES[key] ? "supported" : "unsupported";
}

/**
 * What a `watch` connection can be told about (road-to-views-that-are-told D1):
 * a notice names one of these and nothing else; the app re-reads that topic
 * through the read path it already has. A closed list — a new topic is a
 * protocol change, not a free string.
 */
export const WATCH_TOPICS = ["sessions", "needs", "limits", "runs"] as const;
export type WatchTopic = (typeof WATCH_TOPICS)[number];

/**
 * What a `watch` that names no topic is told: every topic but `runs`. `runs` (a
 * file changed in a session folder's `agents/runtime/bracket` or
 * `agents/runtime/council`, road-to-boards-that-show-what-the-run-recorded 1.5)
 * costs the engine folder watches, so it is sent only to a watcher that names it,
 * and the engine watches those folders only while one does.
 */
export const DEFAULT_WATCH_TOPICS: readonly WatchTopic[] = ["sessions", "needs", "limits"];

/** One line the engine writes on a watch connection. It carries no `id`, which is how a client tells it from an answer. */
export interface WatchNotice {
  topic: WatchTopic;
}

export interface Request {
  /** Echoed in the response, so a client can match answers on one connection. */
  id: string | number;
  /** Same key → same answer, without doing the work twice (retries, double clicks). */
  idem?: string;
  op: Op;
  params?: Record<string, unknown>;
}

export type Response =
  | { id: Request["id"] | null; ok: true; result: unknown }
  | { id: Request["id"] | null; ok: false; error: { code: ProtocolErrorCode; message: string } };

/** The asker's id from a line that failed to parse, when it has a usable one; else null. Pure. */
export function requestIdOf(line: string): Request["id"] | null {
  try {
    const id = JSON.parse(line)?.id;
    return typeof id === "string" || typeof id === "number" ? id : null;
  } catch {
    return null;
  }
}

export type ProtocolErrorCode ="bad_json" | "bad_request" | "unknown_op" | "rejected" | "internal" | "too_large";

/** A request line longer than this is refused unread. */
export const MAX_LINE_BYTES = 64 * 1024;

export class ProtocolError extends Error {
  constructor(readonly code: ProtocolErrorCode, message: string) {
    super(message);
  }
}

/** Parse and check one request line. Pure. */
export function parseRequest(line: string): Request {
  let o: any;
  try {
    o = JSON.parse(line);
  } catch {
    throw new ProtocolError("bad_json", "not a JSON object");
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new ProtocolError("bad_json", "not a JSON object");
  if (typeof o.id !== "string" && typeof o.id !== "number") throw new ProtocolError("bad_request", "id must be a string or number");
  if (typeof o.op !== "string") throw new ProtocolError("bad_request", "op is required");
  if (!(OPS as readonly string[]).includes(o.op)) throw new ProtocolError("unknown_op", `unknown op ${JSON.stringify(o.op).slice(0, 40)}`);
  if (o.idem !== undefined && (typeof o.idem !== "string" || o.idem.length === 0 || o.idem.length > 128)) throw new ProtocolError("bad_request", "idem must be a string of 1–128 characters");
  if (o.params !== undefined && (typeof o.params !== "object" || o.params === null || Array.isArray(o.params))) throw new ProtocolError("bad_request", "params must be an object");
  return { id: o.id, op: o.op, ...(o.idem !== undefined ? { idem: o.idem } : {}), ...(o.params !== undefined ? { params: o.params } : {}) };
}

/** Where the engine listens: a 0600 socket in the agent-nexus root, or a per-user pipe on Windows. */
export function engineAddress(root: string, platform: NodeJS.Platform = process.platform, user = process.env.USERNAME ?? process.env.USER ?? "user"): string {
  if (platform === "win32") return `\\\\.\\pipe\\agent-switch-${user.replace(/[^A-Za-z0-9_.-]/g, "_")}`;
  return `${root.replace(/[\\/]+$/, "")}/engine.sock`;
}
