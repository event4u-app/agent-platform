// Linked means probed: an environment is ready only after each declared edge
// answered from inside the calling service, and the gateway answered from this
// machine. A broken edge is reported as that edge.
import { composeArgs, type ComposeTarget } from "./compose.js";
import type { Engine } from "./engine.js";
import type { Link } from "./manifest.js";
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
