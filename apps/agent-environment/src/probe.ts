// Linked means probed: an environment is ready only after each declared edge
// answered from inside the calling service, and the gateway answered from this
// machine. A broken edge is reported as that edge.
import { composeArgs, type ComposeTarget } from "./compose.js";
import type { Engine } from "./engine.js";
import type { Check, Link } from "./manifest.js";
import type { LinkResult } from "./state.js";

export interface ProbeClock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

/** An HTTP GET from this machine; true on any HTTP answer. */
export type HttpProbe = (url: string, timeoutMs: number) => Promise<{ ok: boolean; detail: string }>;

export const fetchProbe: HttpProbe = async (url, timeoutMs) => {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "manual" });
    await r.body?.cancel();
    return { ok: r.status < 500, detail: `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, detail: (e as Error).name === "TimeoutError" ? "no answer" : ((e as Error).cause as Error | undefined)?.message ?? (e as Error).message };
  }
};

async function until<T>(clock: ProbeClock, timeoutSec: number, attempt: () => Promise<{ ok: boolean; detail: T }>): Promise<{ ok: boolean; detail: T }> {
  const end = clock.now().getTime() + timeoutSec * 1000;
  let last = await attempt();
  while (!last.ok && clock.now().getTime() < end) {
    await clock.sleep(1000);
    last = await attempt();
  }
  return last;
}

export async function probeLink(engine: Engine, t: ComposeTarget, link: Link, clock: ProbeClock): Promise<LinkResult> {
  const r = await until(clock, link.timeoutSec, async () => {
    const x = await engine.run(composeArgs(t, "exec", "-T", link.from, ...link.probe), { timeoutMs: 30_000 });
    return { ok: x.code === 0, detail: x.code === 0 ? "answered" : `${link.probe[0]} exited ${x.code}${x.stderr.trim() ? `: ${x.stderr.trim().split(/\r?\n/).pop()}` : ""}` };
  });
  return { from: link.from, to: link.to, ok: r.ok, detail: r.detail };
}

export async function probeGateway(http: HttpProbe, url: string, clock: ProbeClock, timeoutSec = 60): Promise<LinkResult> {
  const r = await until(clock, timeoutSec, () => http(url, 5000));
  return { from: "this machine", to: "gateway", ok: r.ok, detail: r.detail };
}

/** One answer to a check (2.1): status, Location and the start of the body; null status: no answer. */
export interface CheckAnswer {
  status: number | null;
  location: string | null;
  body: string;
  detail: string;
}

/** An HTTP GET from this machine that keeps the answer, redirects not followed. */
export type CheckProbe = (url: string, timeoutMs: number) => Promise<CheckAnswer>;

/** The body is read up to this many bytes: a marker sits near the top of a page. */
export const CHECK_BODY_LIMIT = 256 * 1024;

export const fetchCheck: CheckProbe = async (url, timeoutMs) => {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "manual" });
    let body = "";
    const reader = r.body?.getReader();
    if (reader) {
      const dec = new TextDecoder();
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.byteLength;
        body += dec.decode(value, { stream: true });
        if (n >= CHECK_BODY_LIMIT) {
          await reader.cancel();
          break;
        }
      }
    }
    return { status: r.status, location: r.headers.get("location"), body, detail: `HTTP ${r.status}` };
  } catch (e) {
    return { status: null, location: null, body: "", detail: (e as Error).name === "TimeoutError" ? "no answer" : ((e as Error).cause as Error | undefined)?.message ?? (e as Error).message };
  }
};

export interface CheckResult {
  path: string;
  required: boolean;
  ok: boolean;
  status: number | null;
  detail: string;
}

/** Whether `location` (as the answer gave it) points where the check expects: a prefix of the path or of the whole URL. */
function locationMatches(got: string, want: string, base: string): boolean {
  let abs: URL;
  try {
    abs = new URL(got, base);
  } catch {
    return false;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(want)) return abs.href.startsWith(want);
  return `${abs.pathname}${abs.search}`.startsWith(want);
}

/** A redirect target as a detail may name it: origin and path, never its query or fragment (a signed login link may carry a token). */
export function safeLocation(got: string, base: string): string {
  try {
    const u = new URL(got, base);
    return u.origin === new URL(base).origin ? u.pathname : `${u.origin}${u.pathname}`;
  } catch {
    return "an unreadable location";
  }
}

/** The URL of `path` on the gateway at `url`: always the gateway's own origin, whatever the path holds. */
export function onGateway(url: string, p: string): string {
  const u = new URL(url);
  return `${u.origin}${p.startsWith("/") ? p : `/${p}`}`;
}

/** Judges one answer against its check; the detail never quotes the body (it may hold anything). */
export function judgeCheck(c: Check, a: CheckAnswer, url: string): CheckResult {
  const base = { path: c.path, required: c.required, status: a.status };
  if (a.status === null) return { ...base, ok: false, detail: a.detail };
  if (!c.status.includes(a.status)) {
    const redirect = a.status >= 300 && a.status < 400 && a.location ? `, a redirect to ${safeLocation(a.location, url)}` : "";
    return { ...base, ok: false, detail: `HTTP ${a.status}${redirect}; expected ${c.status.join(" or ")}` };
  }
  if (a.status >= 300 && a.status < 400 && c.location !== null) {
    if (!a.location || !locationMatches(a.location, c.location, url)) return { ...base, ok: false, detail: `HTTP ${a.status} to ${a.location ? safeLocation(a.location, url) : "nowhere"}; expected a redirect to ${c.location}` };
  }
  if (c.text !== null && !a.body.includes(c.text)) return { ...base, ok: false, detail: `HTTP ${a.status} without the expected text ${JSON.stringify(c.text)} (another service may have answered)` };
  return { ...base, ok: true, detail: `HTTP ${a.status}` };
}

/**
 * An answer that says "not yet": none at all, or a 502, 503 or 504 the check does not list. A service that is
 * still starting behind a gateway that already answers gives exactly these (PostgREST loading its schema: 503).
 */
function notYet(c: Check, a: CheckAnswer): boolean {
  return a.status === null || ([502, 503, 504].includes(a.status) && !c.status.includes(a.status));
}

/**
 * Runs every check against the gateway at `url`, in parallel, each within its own timeout. With a clock, an
 * answer that says "not yet" is asked again once a second until the timeout ends; the last answer decides.
 */
export async function runChecks(probe: CheckProbe, url: string, checks: readonly Check[], clock?: ProbeClock): Promise<CheckResult[]> {
  return Promise.all(
    checks.map(async (c) => {
      const target = onGateway(url, c.path);
      const end = (clock?.now().getTime() ?? 0) + c.timeoutSec * 1000;
      let answer = await probe(target, c.timeoutSec * 1000);
      while (clock && notYet(c, answer)) {
        await clock.sleep(1000);
        const left = end - clock.now().getTime();
        if (left < 1000) break;
        answer = await probe(target, left);
      }
      return judgeCheck(c, answer, target);
    }),
  );
}
