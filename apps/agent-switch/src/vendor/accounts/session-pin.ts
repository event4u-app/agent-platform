// Generated from packages/accounts by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * A start that names an existing session can only open on the account that
 * holds it. This reads the wrapped command line for such a request (Claude's
 * `--resume <id>` / `-r <id>` / `--continue` / `-c`, Codex's `resume <id>`) and
 * picks the holder among the profiles — pure, the file checks come from the
 * caller. A named session wins over a folder rule and over balance: any other
 * account would answer "No conversation found".
 */

/** The providers a session can be pinned on. Declared here rather than imported so the
 *  package imports nothing outside itself (its vendor script rewrites only `./x.ts`);
 *  each product passes its own `ProviderId`, so a provider one product adds and this
 *  union lacks fails that product's `tsc` at `routing.ts`. */
export type ProviderId = "claude" | "codex" | "antigravity";

export type SessionRequest = { kind: "id"; id: string } | { kind: "continue" };

/** Canonical UUID — the only id ever joined into a path. A search term (Claude's
 *  `--resume <words>`) is no id, and routes as a plain start. */
const SESSION_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Codex's global options that take a value in the next word (`--flag=value` is one word). */
const CODEX_VALUE_FLAGS = new Set([
  "-C", "--cd", "-c", "--config", "-m", "--model", "-p", "--profile", "-s", "--sandbox",
  "-a", "--ask-for-approval", "-i", "--image", "--oss-provider", "--local-provider",
  "--color", "--add-dir",
]);

/** The session the wrapped command line asks for, or null when it asks for none. */
export function sessionRequest(providerId: ProviderId, args: readonly string[]): SessionRequest | null {
  const end = args.indexOf("--");
  const own = end >= 0 ? args.slice(0, end) : args;
  if (providerId === "claude") {
    for (let i = 0; i < own.length; i++) {
      const a = own[i];
      if (a === "--continue" || a === "-c") return { kind: "continue" };
      const value = a === "--resume" || a === "-r" ? own[i + 1] : a.startsWith("--resume=") ? a.slice("--resume=".length) : undefined;
      if (value !== undefined) return SESSION_ID.test(value) ? { kind: "id", id: value } : null;
    }
    return null;
  }
  if (providerId === "codex") {
    // `codex resume <id>` and `codex exec resume <id>`, with options before and
    // after each word (`codex -C /repo exec -m o3 resume --full-auto <id>`). A
    // value-taking option swallows the next word.
    let at = 0;
    const skipOptions = () => {
      while (at < own.length && own[at].startsWith("-")) at += CODEX_VALUE_FLAGS.has(own[at]) ? 2 : 1;
    };
    skipOptions();
    if (own[at] === "exec") {
      at++;
      skipOptions();
    }
    if (own[at] !== "resume") return null;
    at++;
    skipOptions();
    const id = own[at];
    return id !== undefined && SESSION_ID.test(id) ? { kind: "id", id } : null;
  }
  return null;
}

export interface PinInputs {
  /** All of this provider's profiles, in listing order. */
  names: readonly string[];
  /** Whether the profile holds the requested session: its transcript's mtime
   *  (any positive number for an id), or null. */
  holds: (name: string) => number | null;
  /** Why the profile cannot take the start (`signed out`, `disabled`, …), or null. */
  problem: (name: string) => string | null;
  /** The account routing would have picked — kept when it holds the session too. */
  preferred: string | null;
}

export type Pin = { holder: string; reason: string } | { unusable: string; problem: string; reason: string };

export function pinSession(providerId: ProviderId, req: SessionRequest, i: PinInputs): Pin | null {
  const held = i.names.map((n) => ({ n, at: i.holds(n) })).filter((h): h is { n: string; at: number } => h.at !== null);
  if (held.length === 0) return null;
  if (req.kind === "continue") {
    // The newest transcript for this folder is the conversation `--continue` opens;
    // an older one on another account would be a different conversation.
    const newest = held.reduce((a, b) => (b.at > a.at ? b : a)).n;
    const reason = `the newest ${providerId} session for this folder lives on ${providerId}/${newest}`;
    const problem = i.problem(newest);
    return problem ? { unusable: newest, problem, reason } : { holder: newest, reason: `${reason} — continuing it there` };
  }
  const reason = `session ${req.id} lives on`;
  const usable = held.filter((h) => i.problem(h.n) === null).map((h) => h.n);
  if (usable.length === 0) {
    const first = held[0].n;
    return { unusable: first, problem: i.problem(first)!, reason: `${reason} ${providerId}/${first}` };
  }
  const holder = i.preferred && usable.includes(i.preferred) ? i.preferred : usable[0];
  return { holder, reason: `${reason} ${providerId}/${holder} — resuming it there` };
}
