/**
 * `agent-nexus engine status|restart [--json]` — is the v3 engine answering?
 * `agent-nexus engine watch [--topics a,b]` — hold a `watch` connection and
 * print one JSON line per notice; the app holds this process (views-that-are-told 2.3).
 * The app reads this for "Engine stopped" in the title bar and the restart
 * banner (spec §4.1, §6.6). Hosted sessions do not depend on the engine: they
 * run in tmux and are counted here so the banner can say they keep running.
 */

import { helloEngine, watchEngine } from "../engine/client.js";
import { CAPABILITIES, WATCH_TOPICS, engineAddress, parseCapabilities, supports, type Capabilities, type Capability, type WatchTopic } from "../protocol/messages.js";
import { die, ROOT } from "../profiles.js";
import { guardInstall } from "../other-product.js";
import { serviceCli, serviceInstall, serviceRestart, serviceTarget } from "../service.js";
import { TmuxHost } from "../host/tmux-host.js";

export interface EngineStatus {
  running: boolean;
  address: string;
  protocol?: number;
  pid?: number;
  driver?: string;
  /** What the running engine says it can do; null from an engine that predates the map. */
  capabilities?: Capabilities | null;
  reason?: string;
  /** Hosted sessions still running in tmux, engine or not. */
  hostedRunning: number;
  /** Whose CLI the background service runs; the engine lives inside it. */
  service: ServiceOwner;
}

export type ServiceOwner = ReturnType<typeof serviceTarget>;

/** Why the engine does not answer. A service of another install (an older
 *  version, a dev checkout) is the cause a restart cannot fix, so it is named
 *  before the socket error. Pure. */
export function downReason(service: ServiceOwner, socketError: string, otherCli: string | null): string {
  if (service === "other-cli") return `the background service runs another Agent Nexus or Agent Switch${otherCli ? ` (${otherCli})` : ""}; restarting it does not start this engine`;
  return socketError;
}

export async function engineStatus(timeoutMs = 800, retryMs = 3000): Promise<EngineStatus> {
  const address = engineAddress(ROOT);
  const service = serviceTarget();
  const hostedRunning = TmuxHost.available() ? new TmuxHost(ROOT).list().filter((s) => s.alive).length : 0;
  try {
    const h = (await helloEngine(address, timeoutMs, retryMs)) as { protocol: number; pid: number; driver: string };
    return { running: true, address, protocol: h.protocol, pid: h.pid, driver: h.driver, capabilities: parseCapabilities(h), hostedRunning, service };
  } catch (err: any) {
    return { running: false, address, reason: downReason(service, String(err?.message ?? err), serviceCli()), hostedRunning, service };
  }
}

export async function cmdEngine(sub: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  const action = sub ?? "status";
  if (action === "restart") {
    guardInstall();
    // The engine runs inside the background service; restarting that restarts it.
    // A service of another install has no engine for this CLI: asked to restart,
    // it is moved onto this one (a deliberate act, like `activate`).
    const moved = serviceTarget() === "other-cli";
    if (moved) serviceInstall(() => {});
    else serviceRestart();
    const s = await waitForEngine(5000);
    if (flags.json) console.log(JSON.stringify({ ...s, moved }));
    else {
      if (moved) console.log("The background service now runs this Agent Nexus.");
      console.log(s.running ? `Engine is back (pid ${s.pid}).` : `Engine did not come back: ${s.reason}. See agent-nexus service status.`);
    }
    if (!s.running) process.exitCode = 1;
    return;
  }
  if (action === "watch") {
    let topics: WatchTopic[] | undefined;
    try {
      topics = parseWatchTopics(flags.topics);
    } catch (err: any) {
      die(err.message);
    }
    process.exitCode = await engineWatch(engineAddress(ROOT), topics, (line) => process.stdout.write(line + "\n"));
    return;
  }
  if (action !== "status") die("usage: agent-nexus engine status|restart [--json] | engine watch [--topics sessions,needs,limits,runs]");
  const s = await engineStatus();
  if (flags.json) {
    console.log(JSON.stringify(s));
    return;
  }
  console.log(s.running
    ? `Engine running (pid ${s.pid}, protocol ${s.protocol}, ${s.driver}).${capabilityNote(s.capabilities)}`
    : `Engine stopped: ${s.reason}.${s.hostedRunning ? ` ${s.hostedRunning} hosted session(s) keep running in tmux.` : ""} ${s.service === "other-cli" ? "Move the service here with" : "Start it with"}: agent-nexus engine restart`);
}

/** What `engine status` adds when the engine cannot do all this CLI expects: empty when it can. Pure. */
export function capabilityNote(caps: Capabilities | null | undefined): string {
  if (!caps) return " An older engine that does not say what it can do; restart it to run this one: agent-nexus engine restart.";
  const missing = (Object.keys(CAPABILITIES) as Capability[]).filter((k) => supports(caps, k) !== "supported");
  return missing.length ? ` This engine cannot: ${missing.join(", ")}.` : "";
}

/** Polls with single asks: the loop is its own retry, and a long second ask
 *  would run past `ms`. */
async function waitForEngine(ms: number): Promise<EngineStatus> {
  const end = Date.now() + ms;
  let s = await engineStatus(800, 0);
  while (!s.running && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 250));
    s = await engineStatus(Math.max(100, Math.min(800, end - Date.now())), 0);
  }
  return s;
}

/** `--topics a,b`: absent is every topic; anything outside the closed list is refused. */
export function parseWatchTopics(value: string | boolean | undefined): WatchTopic[] | undefined {
  if (value === undefined) return undefined;
  const list = typeof value === "string" ? value.split(",").map((t) => t.trim()).filter(Boolean) : [];
  if (list.length === 0) throw new Error(`--topics takes a comma list of: ${WATCH_TOPICS.join(", ")}`);
  for (const t of list) if (!(WATCH_TOPICS as readonly string[]).includes(t)) throw new Error(`unknown topic ${t}; --topics takes: ${WATCH_TOPICS.join(", ")}`);
  return list as WatchTopic[];
}

/** Print `{"status":…}`, then `{"topic":…}` per notice until the engine hangs up (0).
 *  An older engine (`unsupported`) or none (`unreachable`) ends at once with 1: the app keeps polling. */
export async function engineWatch(address: string, topics: readonly WatchTopic[] | undefined, out: (line: string) => void, timeoutMs = 2000): Promise<number> {
  // A notice in the same chunk as the answer arrives before the await resumes: held until the status line is out.
  let early: WatchTopic[] | null = [];
  const tell = (topic: WatchTopic) => out(JSON.stringify({ topic }));
  const w = await watchEngine(address, { ...(topics ? { topics } : {}), timeoutMs, onTopic: (t) => (early ? early.push(t) : tell(t)) });
  out(JSON.stringify({ status: w.status }));
  for (const t of early) tell(t);
  early = null;
  if (w.status !== "watching") return 1;
  await w.closed;
  return 0;
}
