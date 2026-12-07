/**
 * The engine's protocol server (ADR-006): one listener per user, line-delimited
 * JSON (src/protocol/messages.ts). The socket file is created with mode 0600
 * and lives in the agent-nexus root (itself 0700), so only the user reaches
 * it; there is no port. A second engine finds the socket alive and refuses to
 * start; a socket left by a crashed engine is taken over.
 */

import * as fs from "node:fs";
import * as net from "node:net";

import { MAX_LINE_BYTES, PROTOCOL_VERSION, ProtocolError, WATCH_TOPICS, parseRequest, type Request, type Response, type WatchTopic } from "../protocol/messages.js";
import { HOOK_ENV_KEYS, takeInHook } from "../hook-intake.js";
import { IngestRejected, ringProducer, ringSeq, sessionKey, type Store } from "../store/store.js";
import { notificationAsks } from "../hooks.js";
import type { WatchHub } from "./watch.js";

export type Handler = (req: Request) => unknown;

export class EngineRunning extends Error {}

/** Whether a hook event can change what Needs you lists: a question or approval, or a turn that failed. Pure. */
export function eventTouchesNeeds(record: { event?: unknown; notificationType?: unknown }): boolean {
  if (record.event === "StopFailure") return true;
  return record.event === "Notification" && notificationAsks(typeof record.notificationType === "string" ? record.notificationType : undefined);
}

/**
 * Answers `hello`, `ingest`, `hook`, `sessions`, `children` from one store
 * (`watch` is the server's, see startEngineServer). `hook` answers only after
 * the ring line is written and the store row committed — the relay's
 * acknowledgement point (src/hook-intake.ts). With a hub, a stored hook event
 * then tells watchers `sessions`, and `needs` when it asks something.
 */
export function storeHandler(store: Store, root?: string, hub?: WatchHub): Handler {
  return (req) => {
    const p = req.params ?? {};
    switch (req.op) {
      case "hello":
        return { protocol: PROTOCOL_VERSION, pid: process.pid, driver: store.db.name };
      case "ingest": {
        const { producer, seq, provider, account, record } = p as any;
        try {
          return { stored: store.ingest({ producer, seq, provider, account, record }) };
        } catch (err) {
          if (err instanceof IngestRejected) throw new ProtocolError("rejected", err.message);
          throw err;
        }
      }
      case "hook": {
        if (!root) throw new ProtocolError("rejected", "this engine takes no hook events");
        const env: Record<string, string> = {};
        const given = (p.env ?? {}) as Record<string, unknown>;
        for (const k of HOOK_ENV_KEYS) if (typeof given[k] === "string") env[k] = given[k] as string;
        const t = takeInHook(p.payload, env, root);
        if (!t) return { stored: false, reason: "no account" };
        // Queued, not written: the notice leaves after this answer.
        hub?.publish("sessions");
        if (eventTouchesNeeds(t.record)) hub?.publish("needs");
        // The ring line is the durable copy; from here on the answer is "stored",
        // or the relay's fallback would write the line a second time.
        try {
          store.ingest({ producer: ringProducer(t.provider, t.account), seq: ringSeq(t.line), provider: t.provider, account: t.account, record: t.record as unknown as Record<string, unknown> });
          return { stored: true, indexed: true };
        } catch {
          return { stored: true, indexed: false };
        }
      }
      case "sessions":
        return store.sessions();
      case "watch":
        // The server answers `watch` itself; a handler alone cannot keep a connection told.
        throw new ProtocolError("unknown_op", "this engine does not watch");
      case "children": {
        const { provider, account, sessionId } = p as Record<string, unknown>;
        if (typeof provider !== "string" || typeof account !== "string" || typeof sessionId !== "string") {
          throw new ProtocolError("bad_request", "children needs provider, account and sessionId");
        }
        return store.children(sessionKey(provider, account, sessionId));
      }
    }
  };
}

/** Remembers the last answers by idempotency key. */
class IdemCache {
  private readonly map = new Map<string, Response>();
  constructor(private readonly max = 1000) {}
  get(k: string) {
    return this.map.get(k);
  }
  set(k: string, v: Response) {
    this.map.set(k, v);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
}

function canConnect(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const c = net.connect(address);
    c.once("connect", () => (c.destroy(), resolve(true)));
    c.once("error", () => resolve(false));
  });
}

/** The topics a `watch` request asks for: all when it names none; a name outside the list is refused. Pure. */
export function watchTopics(params: Record<string, unknown> | undefined): WatchTopic[] {
  const asked = params?.topics;
  if (asked === undefined) return [...WATCH_TOPICS];
  if (!Array.isArray(asked) || asked.length === 0 || asked.some((t) => !(WATCH_TOPICS as readonly unknown[]).includes(t))) {
    throw new ProtocolError("bad_request", `topics must be a non-empty list of ${WATCH_TOPICS.join(", ")}`);
  }
  return [...new Set(asked as WatchTopic[])];
}

/**
 * Start listening on `address`. Resolves with the server once it accepts connections.
 * With a hub, `watch` keeps its connection open and the hub writes notices on it
 * (road-to-views-that-are-told D1); without one, `watch` answers `unknown_op`
 * like an engine from before the op, and the app keeps polling.
 */
export async function startEngineServer(address: string, handler: Handler, opts: { hub?: WatchHub } = {}): Promise<net.Server> {
  const isPipe = address.startsWith("\\\\.\\pipe\\");
  if (!isPipe && fs.existsSync(address)) {
    if (await canConnect(address)) throw new EngineRunning(`an engine already listens on ${address}`);
    fs.unlinkSync(address); // left behind by an engine that did not shut down
  }
  const idem = new IdemCache();
  const answer = (line: string, sock: net.Socket): Response => {
    let req: Request;
    try {
      req = parseRequest(line);
    } catch (err) {
      const e = err as ProtocolError;
      return { id: null, ok: false, error: { code: e.code ?? "bad_request", message: e.message } };
    }
    if (req.idem && req.op !== "watch") {
      const seen = idem.get(`${req.op}:${req.idem}`);
      if (seen) return { ...seen, id: req.id };
    }
    let res: Response;
    try {
      if (req.op === "watch") {
        if (!opts.hub) throw new ProtocolError("unknown_op", "this engine does not watch");
        const topics = watchTopics(req.params);
        opts.hub.add(sock, topics);
        res = { id: req.id, ok: true, result: { topics } };
      } else res = { id: req.id, ok: true, result: handler(req) ?? null };
    } catch (err) {
      res = err instanceof ProtocolError
        ? { id: req.id, ok: false, error: { code: err.code, message: err.message } }
        : { id: req.id, ok: false, error: { code: "internal", message: "the engine could not answer" } };
    }
    if (req.idem && res.ok && req.op !== "watch") idem.set(`${req.op}:${req.idem}`, res);
    return res;
  };

  const server = net.createServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim()) sock.write(JSON.stringify(answer(line, sock)) + "\n");
      }
      if (Buffer.byteLength(buf) > MAX_LINE_BYTES) {
        sock.end(JSON.stringify({ id: null, ok: false, error: { code: "too_large", message: `a request line is limited to ${MAX_LINE_BYTES} bytes` } }) + "\n");
        buf = "";
      }
    });
    sock.on("error", () => {
      // a client that went away mid-answer is not the engine's problem
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // The umask makes the socket 0600 from its first moment, before any chmod could.
    const old = isPipe ? undefined : process.umask(0o177);
    server.listen(address, () => {
      if (old !== undefined) process.umask(old);
      server.off("error", reject);
      resolve();
    });
  });
  if (!isPipe) fs.chmodSync(address, 0o600);
  const hub = opts.hub;
  if (hub) {
    // A watch connection never ends by itself, and `close` waits for every connection.
    const close = server.close.bind(server);
    server.close = ((cb?: (err?: Error) => void) => {
      hub.closeAll();
      return close(cb);
    }) as typeof server.close;
  }
  return server;
}
