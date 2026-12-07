/**
 * A short-lived protocol client: one connection, one or more requests, close.
 * Used by the CLI, the hook relay and tests. When no engine listens it rejects
 * with `EngineUnreachable`, so callers can fall back to files.
 */

import * as net from "node:net";

import type { TimelineAnswer, TimelineQuery } from "./timelines.js";
import { WATCH_TOPICS, parseCapabilities, supports, type Capabilities, type Op, type Request, type Response, type WatchTopic } from "../protocol/messages.js";

export class EngineUnreachable extends Error {}
/** Connected, but no answer in time: the engine is alive and its loop is busy. */
export class EngineBusy extends EngineUnreachable {}

export interface Call {
  op: Op;
  params?: Record<string, unknown>;
  idem?: string;
}

export function callEngine(address: string, calls: Call[], timeoutMs = 2000): Promise<Response[]> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(address);
    const out: Response[] = [];
    let buf = "";
    let settled = false;
    let connected = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      err ? reject(err) : resolve(out);
    };
    const timer = setTimeout(() => {
      const msg = `no answer from the engine within ${timeoutMs} ms`;
      done(connected ? new EngineBusy(msg) : new EngineUnreachable(msg));
    }, timeoutMs);
    sock.setEncoding("utf8");
    sock.once("connect", () => {
      connected = true;
      const reqs: Request[] = calls.map((c, i) => ({ id: i, op: c.op, ...(c.params ? { params: c.params } : {}), ...(c.idem ? { idem: c.idem } : {}) }));
      sock.write(reqs.map((r) => JSON.stringify(r)).join("\n") + "\n");
    });
    sock.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        out.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
        if (out.length === calls.length) done();
      }
    });
    sock.once("error", (err: NodeJS.ErrnoException) => done(new EngineUnreachable(`engine not reachable at ${address} (${err.code ?? err.message})`)));
    sock.once("close", () => done(out.length === calls.length ? undefined : new EngineUnreachable("the engine closed the connection")));
  });
}

/** `hello`, asked a second time with a longer wait when the first ask reached a
 *  live socket but timed out: the daemon shares its loop with the engine, so a
 *  slow tick must not read as a stopped engine. A missing socket fails at once. */
export async function helloEngine(address: string, firstMs = 800, retryMs = 3000): Promise<unknown> {
  const ask = async (ms: number) => {
    const [r] = await callEngine(address, [{ op: "hello" }], ms);
    if (!r.ok) throw new EngineUnreachable(r.error.message);
    return r.result;
  };
  try {
    return await ask(firstMs);
  } catch (err) {
    if (!(err instanceof EngineBusy) || retryMs <= 0) throw err;
    return ask(retryMs);
  }
}

/**
 * What the engine says it can do (road-to-parts-that-say-what-they-can-do 1.2):
 * its `hello` map, or null from an engine that predates the map. Rejects like
 * `helloEngine` when no engine answers.
 */
export async function engineCapabilities(address: string, firstMs?: number, retryMs?: number): Promise<Capabilities | null> {
  return parseCapabilities(await helloEngine(address, firstMs, retryMs));
}

/**
 * A held `watch` connection (road-to-views-that-are-told 2.1). `watching`: the
 * engine will write `{topic}` notices until either side closes. `unsupported`:
 * the engine answered `unknown_op` (older, or no hub) — keep polling as before.
 * `unreachable`: no engine, or no answer in time — keep polling too.
 * Given the engine's `capabilities`, a map without `watch` (or with another
 * version of it) is `unsupported` without asking.
 */
export interface Watch {
  status: "watching" | "unsupported" | "unreachable";
  close(): void;
  /** Settles when the connection is gone (at once unless `watching`). */
  closed: Promise<void>;
}

export interface WatchOptions {
  topics?: readonly WatchTopic[];
  onTopic: (topic: WatchTopic) => void;
  /** Every line read, answers included; for tests and logs. */
  onLine?: (line: string) => void;
  timeoutMs?: number;
  /** The engine's `hello` map, when the caller has it; null/absent = try the op. */
  capabilities?: Capabilities | null;
}

export function watchEngine(address: string, opts: WatchOptions): Promise<Watch> {
  if (supports(opts.capabilities, "watch") === "unsupported") return Promise.resolve({ status: "unsupported", close() {}, closed: Promise.resolve() });
  return new Promise((resolve) => {
    const sock = net.connect(address);
    let buf = "";
    let status: Watch["status"] | null = null;
    let markClosed!: () => void;
    const closed = new Promise<void>((r) => (markClosed = r));
    const settle = (s: Watch["status"]) => {
      if (status) return;
      status = s;
      clearTimeout(timer);
      if (s !== "watching") sock.destroy();
      resolve({ status: s, close: () => sock.destroy(), closed });
    };
    const timer = setTimeout(() => settle("unreachable"), opts.timeoutMs ?? 2000);
    sock.setEncoding("utf8");
    sock.once("connect", () => {
      const req: Request = { id: "watch", op: "watch", ...(opts.topics ? { params: { topics: [...opts.topics] } } : {}) };
      sock.write(JSON.stringify(req) + "\n");
    });
    sock.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        opts.onLine?.(line);
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg && msg.id === "watch") {
          if (msg.ok) settle("watching");
          else settle(msg.error?.code === "unknown_op" ? "unsupported" : "unreachable");
        } else if (status === null && msg && msg.id === null && msg.ok === false && msg.error?.code === "unknown_op") {
          // An engine from before the map answers an op it does not know without the id (1582c34b9 and older).
          settle("unsupported");
        } else if (status === "watching" && msg && msg.id === undefined && (WATCH_TOPICS as readonly unknown[]).includes(msg.topic)) {
          opts.onTopic(msg.topic);
        }
      }
    });
    sock.on("error", () => settle("unreachable"));
    sock.once("close", () => {
      settle("unreachable");
      markClosed();
    });
  });
}

/**
 * A Claude transcript's page from the engine's in-memory reader (road-to-views-that-are-told 1.3).
 * Null on anything but an answer: no engine, an engine from before the op (`unknown_op`), one with
 * another build's reader (`rejected`), or no answer in time — and without asking when the given
 * `capabilities` lack `timeline`. The caller then reads the file itself.
 */
export async function engineTimeline(address: string, file: string, q: TimelineQuery, reader: string, timeoutMs = 4000, capabilities?: Capabilities | null): Promise<TimelineAnswer | null> {
  if (supports(capabilities, "timeline") === "unsupported") return null;
  try {
    const [r] = await callEngine(address, [{ op: "timeline", params: { file, reader, ...q } }], timeoutMs);
    return r.ok ? (r.result as TimelineAnswer) : null;
  } catch {
    return null;
  }
}
