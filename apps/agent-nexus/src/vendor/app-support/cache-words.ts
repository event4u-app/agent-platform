// Generated from packages/app-support by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * What the product says about a session's prompt cache (roadmap:
 * road-to-sessions-that-show-their-cache). Pure text from a CacheReading —
 * tokens only, never money, never a request to act. The probe behind the move
 * line is agents/evidence/cache-move-probe-2026-11.md: the cache is shared
 * within an organization and not across organizations. Shared by both products
 * through packages/app-support (road-to-one-platform-repo step 6.3).
 */

// The cache reading's shape, declared here rather than imported: each product's
// telemetry.ts produces it and differs between the products, while these types are
// the same in both (tests/app-support-vendor.test.mjs holds them equal).

export type CacheTtl = "5m" | "1h";

/**
 * Whether a Claude session's prompt cache is still warm, read from its own
 * transcript. `compacted`: a compaction replaced the history after the last
 * response, so the next turn re-sends only the summary. `unknown`: no line in
 * the tail says which TTL the session writes with.
 */
export type CacheState = "warm" | "cold" | "compacted" | "unknown";

export interface CacheReading {
  state: CacheState;
  ttl: CacheTtl | null;
  /** ISO time of the last finalized main-chain response. */
  lastResponseAt: string | null;
  /** `lastResponseAt + ttl` — the host keeps the cache one TTL after the last response. */
  expiresAt: string | null;
  /** What the next turn re-sends: the last request's input side plus its answer.
   *  null after a compaction (the summary's size is not in the transcript). */
  resendTokens: number | null;
  /** `host`: the SessionStart resume fields answered; `transcript`: derived here. */
  source: "transcript" | "host";
}


function k(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;
}

/** Local wall-clock "10:42". */
export function clock(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** "cold for 23 min" / "cold for 2 h" — or plain "cold" when the expiry is not known. */
function coldFor(c: CacheReading, nowMs: number): string {
  if (!c.expiresAt) return "cold";
  const m = Math.max(1, Math.round((nowMs - Date.parse(c.expiresAt)) / 60_000));
  return m < 120 ? `cold for ${m} min` : `cold for ${Math.round(m / 60)} h`;
}

function resent(c: CacheReading): string {
  return c.resendTokens === null ? "the whole conversation" : `~${k(c.resendTokens)}`;
}

/** The sessions-table column: "cache warm till 10:42", "cache cold · ~182k re-sent",
 *  "cache compacted". Empty when nothing is known. */
export function formatCache(c: CacheReading | null): string {
  if (!c) return "";
  if (c.state === "warm") return c.expiresAt ? `cache warm till ${clock(c.expiresAt)}` : "cache warm";
  if (c.state === "cold") return c.resendTokens === null ? "cache cold" : `cache cold · ~${k(c.resendTokens)} re-sent`;
  if (c.state === "compacted") return "cache compacted";
  return "";
}

/**
 * The line a move (takeover, rebind) prints before it acts. `sameOrg`: whether
 * the target account belongs to the source's organization; null when either
 * side's organization is unknown. null when there is nothing worth saying.
 */
export function moveCacheLine(c: CacheReading | null, target: string, sameOrg: boolean | null, nowMs: number): string | null {
  if (!c || c.state === "compacted") return null;
  if (c.state === "cold") return `Cache: ${coldFor(c, nowMs)} — the first turn on ${target} re-sends ${resent(c)}, same as staying.`;
  const warm = c.state === "warm" && c.expiresAt ? `warm till ${clock(c.expiresAt)}` : c.state === "warm" ? "warm" : null;
  if (sameOrg === true) {
    return warm ? `Cache: ${warm} — ${target} is in the same organization, so the cache moves with the session.` : null;
  }
  const here = warm ? `${warm} here` : "state unknown";
  if (sameOrg === false) return `Cache: ${here}, but ${target} is another organization — its first turn re-sends ${resent(c)}.`;
  return `Cache: ${here} — if ${target} is another organization, its first turn re-sends ${resent(c)}.`;
}

/** The line `compact` prints before typing /compact into a cold session; null otherwise. */
export function compactCacheLine(c: CacheReading | null, nowMs: number): string | null {
  if (!c || c.state !== "cold") return null;
  return `Cache ${coldFor(c, nowMs)}: this /compact re-reads ${resent(c)} as uncached input.`;
}
