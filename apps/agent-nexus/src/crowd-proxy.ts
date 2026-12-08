/**
 * The gate proxy of a crowd run (review round 2, findings 2, 4, 5 and 11). It
 * runs inside the supervisor process and every browser request of the run
 * goes through it: the generated config sets `--proxy-server` to this proxy
 * and `--proxy-bypass-list=<-loopback>` only, so Chromium has no host entry to
 * read as a pattern and no implicit loopback bypass. If the supervisor dies,
 * the browser loses all network: the run fails closed.
 *
 * - Listens on 127.0.0.1 only, on an ephemeral port.
 * - The allowed list carries the scheme (review round 3, finding 1):
 *   `http://host:port` entries take plain HTTP (absolute-form) only,
 *   `https://host:port` entries take CONNECT tunnels only. A tunnel to a
 *   plain-http destination would carry cleartext requests past the method and
 *   rate checks, so it is refused. A bare `host:port` entry is plain HTTP.
 *   Matching is exact (lower-case, the scheme's port when a plain HTTP URL
 *   names none). Anything else: 403 and a `blocked` record. A CONNECT
 *   authority is read with a strict grammar (`host:port`, the host in the form
 *   crowd-target accepts, never normalised by a URL parser, finding 6); one
 *   that does not fit is answered 400 and recorded `blocked`.
 * - Plain HTTP: only GET, HEAD and OPTIONS go out; any other method is
 *   answered 405 and recorded `refused-write` (writing visits are not offered,
 *   CQ6). Inside a CONNECT tunnel (https) the method cannot be seen: on https
 *   targets writes cannot be checked ({@link CROWD_HTTPS_WRITES_NOTE}).
 * - A hard rate ceiling, {@link CROWD_MAX_REQUESTS_PER_SECOND}: one dispatcher
 *   releases requests at least 1/ceiling apart, each release timed from the
 *   current clock, so an event-loop stall builds no credit and never releases
 *   the queue as a burst (finding 2). Excess requests wait in a bounded queue,
 *   and an overflow is answered 503 by the proxy and recorded `throttled`.
 *   A tunnel counts once when it opens; the requests a browser sends inside a
 *   tunnel are not limited one by one (the proxy cannot see them), so for https
 *   the bound is the tunnel count, at most {@link CROWD_MAX_TUNNELS} at once —
 *   the residual the card states.
 * - Records per request: method, host:port, path without query, status, ms,
 *   bytes; a 429 or 503 from the site counts as too many the moment its headers
 *   arrive (finding 7; crowd-stops reads it).
 *   Never bodies, headers, cookies or query strings.
 */

import * as http from "node:http";
import * as net from "node:net";

import { CROWD_TOO_MANY_STATUSES } from "./crowd-stops.js";
import { hostSyntaxOk } from "./crowd-target.js";

/** The hard request-rate ceiling of a crowd run, per second. Nothing raises it. */
export const CROWD_MAX_REQUESTS_PER_SECOND = 50;
/** Concurrent CONNECT tunnels: twice the visitor ceiling (a browser opens a few connections per host). */
export const CROWD_MAX_TUNNELS = 2 * 20;
/** Requests waiting for their turn; one more is answered 503 (`throttled`). */
export const CROWD_MAX_QUEUE = 100;
/** What the card says about https targets. */
export const CROWD_HTTPS_WRITES_NOTE =
  "writes cannot be checked on https targets: the proxy sees only the tunnel, not the requests inside it, and those requests are not rate-limited one by one (at most 40 tunnels at once)";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const MAX_PATH_CHARS = 200;
const MAX_PATH_KEYS = 500;
const UPSTREAM_TIMEOUT_MS = 30_000;
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authorization", "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade"]);

export interface ProxyRecord {
  kind: "request" | "blocked" | "refused-write" | "throttled" | "tunnel";
  method: string;
  host: string;
  path?: string;
  status?: number;
  ms?: number;
  /** Response bytes forwarded (plain HTTP only). */
  bytes?: number;
}

export interface CrowdProxyStats {
  requests: number;
  blocked: number;
  refusedWrites: number;
  throttled: number;
  tooMany: number;
  statuses: Record<string, number>;
  paths: Record<string, number>;
}

export interface CrowdProxy {
  port: number;
  stats(): CrowdProxyStats;
  close(): Promise<void>;
}

/** Whether the proxy can see the method of every request to this origin (plain http only). Pure. */
export function writesCheckedFor(origin: string): boolean {
  return origin.toLowerCase().startsWith("http:");
}

/**
 * `host:port` with the port given explicitly, the host lower-case and in the
 * form the URL parser produces; null otherwise. Also the strict grammar of a
 * CONNECT authority (round 3, finding 6): no userinfo, no path, no other
 * spelling of a host. Pure.
 */
function exactEntry(raw: string): string | null {
  const m = /^(\[::1\]|[^:[\]]+):([1-9][0-9]{0,4})$/.exec(raw.toLowerCase());
  if (!m || Number(m[2]) > 65535 || !hostSyntaxOk(m[1]!)) return null;
  try {
    if (new URL(`http://${m[1]}/`).hostname !== m[1]) return null;
  } catch {
    return null;
  }
  return `${m[1]}:${m[2]}`;
}

/** One allowed-list entry: `http://host:port`, `https://host:port`, or a bare `host:port` (plain http). Pure. */
function allowedEntry(raw: string): { scheme: "http" | "https"; key: string } | null {
  const m = /^(https?):\/\/(.*)$/i.exec(raw);
  if (!m && /:\/\//.test(raw)) return null;
  const key = exactEntry(m ? m[2]! : raw);
  return key ? { scheme: m ? (m[1]!.toLowerCase() as "http" | "https") : "http", key } : null;
}

/**
 * The proxy's allowed list for a run, with schemes (round 3, finding 1): the
 * target with its own scheme and effective port (the stored host drops the
 * scheme's default), then the extra hosts as stored, plain http only — an
 * `--allow-host` names no scheme, so it never gets a tunnel. Pure.
 */
export function allowedHostsFor(run: { origin: string; hosts: readonly string[] }): string[] {
  const u = new URL(run.origin);
  const scheme = u.protocol === "https:" ? "https" : "http";
  const out = [`${scheme}://${u.hostname.toLowerCase()}:${u.port || (scheme === "https" ? "443" : "80")}`];
  for (const h of run.hosts.slice(1)) {
    const e = `http://${h.toLowerCase()}`;
    if (!out.includes(e)) out.push(e);
  }
  return out;
}

/** The `host:port` a CONNECT names, by the strict grammar of {@link exactEntry}, or null. */
function connectTarget(authority: string): { key: string; hostname: string; port: number } | null {
  const key = exactEntry(authority);
  if (!key) return null;
  const at = key.lastIndexOf(":");
  return { key, hostname: key.slice(0, at), port: Number(key.slice(at + 1)) };
}

/** Starts a gate proxy for one run. `maxRps` may lower the ceiling (tests), never raise it. */
export function startCrowdProxy(opts: { allowed: string[]; onRecord?: (r: ProxyRecord) => void; maxRps?: number }): Promise<CrowdProxy> {
  const allowed = new Set<string>();
  const tunnelsTo = new Set<string>();
  for (const raw of opts.allowed) {
    const e = typeof raw === "string" ? allowedEntry(raw) : null;
    if (!e) return Promise.reject(new Error(`crowd proxy: allowed entry ${JSON.stringify(String(raw)).slice(0, 80)} is not a host:port with an explicit port (optionally http:// or https://)`));
    (e.scheme === "https" ? tunnelsTo : allowed).add(e.key);
  }
  const rps = typeof opts.maxRps === "number" && Number.isFinite(opts.maxRps) && opts.maxRps > 0 ? Math.min(opts.maxRps, CROWD_MAX_REQUESTS_PER_SECOND) : CROWD_MAX_REQUESTS_PER_SECOND;
  const interval = 1000 / rps;

  const stats: CrowdProxyStats = { requests: 0, blocked: 0, refusedWrites: 0, throttled: 0, tooMany: 0, statuses: {}, paths: {} };
  const record = (r: ProxyRecord) => {
    try {
      opts.onRecord?.(r);
    } catch {
      // A failing listener never breaks the gate.
    }
  };
  const countPath = (p: string) => {
    if (p in stats.paths || Object.keys(stats.paths).length < MAX_PATH_KEYS) stats.paths[p] = (stats.paths[p] ?? 0) + 1;
    else stats.paths["(other)"] = (stats.paths["(other)"] ?? 0) + 1;
  };

  // The rate gate (round 3, finding 2): one dispatcher, one timer. Each release is timed from the clock at
  // the moment it happens (next = max(now, last + interval)); after a stall the queue goes on at one per
  // interval, with no credit built up while the loop was blocked.
  let lastRelease = -Infinity;
  let closed = false;
  type Slot = "go" | "full" | "closed";
  const queue: ((s: Slot) => void)[] = [];
  let timer: NodeJS.Timeout | undefined;
  const pump = () => {
    timer = undefined;
    if (closed || !queue.length) return;
    const now = Date.now();
    const next = lastRelease + interval;
    if (now >= next) {
      lastRelease = now;
      queue.shift()!("go");
      if (queue.length) timer = setTimeout(pump, interval);
    } else {
      timer = setTimeout(pump, next - now);
    }
  };
  const slot = (): Promise<Slot> => {
    if (closed) return Promise.resolve("closed");
    const now = Date.now();
    if (!queue.length && now >= lastRelease + interval) {
      lastRelease = now;
      return Promise.resolve("go");
    }
    if (queue.length >= CROWD_MAX_QUEUE) return Promise.resolve("full");
    return new Promise((resolve) => {
      queue.push(resolve);
      if (!timer) pump();
    });
  };

  const sockets = new Set<net.Socket>();
  const track = (s: net.Socket) => {
    sockets.add(s);
    s.once("close", () => sockets.delete(s));
    s.on("error", () => s.destroy());
  };
  let tunnels = 0;

  const server = http.createServer();
  server.on("connection", track);

  server.on("request", (req, res) => {
    const t0 = Date.now();
    const method = (req.method ?? "").toUpperCase();
    const answer = (status: number) => {
      if (!res.headersSent) res.writeHead(status, { "content-type": "text/plain", connection: "close" });
      res.end();
      req.resume();
    };
    let u: URL;
    try {
      u = new URL(req.url ?? "");
    } catch {
      stats.blocked++;
      record({ kind: "blocked", method, host: "(not a proxy request)" });
      return answer(400);
    }
    const path = u.pathname.slice(0, MAX_PATH_CHARS);
    const host = `${u.hostname.toLowerCase()}:${u.port || (u.protocol === "https:" ? "443" : "80")}`;
    if (u.protocol !== "http:" || u.username || u.password || !allowed.has(host)) {
      stats.blocked++;
      record({ kind: "blocked", method, host, path });
      return answer(403);
    }
    if (!READ_METHODS.has(method)) {
      stats.refusedWrites++;
      record({ kind: "refused-write", method, host, path });
      return answer(405);
    }
    void slot().then((s) => {
      if (s === "closed") return void res.destroy();
      if (s === "full") {
        stats.throttled++;
        record({ kind: "throttled", method, host, path });
        return answer(503);
      }
      stats.requests++;
      countPath(path);
      const headers: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k) && v !== undefined) headers[k] = v;
      headers.host = u.host;
      const up = http.request({ host: u.hostname.replace(/^\[(.*)\]$/, "$1"), port: Number(u.port || 80), method, path: `${u.pathname}${u.search}`, headers, agent: false, timeout: UPSTREAM_TIMEOUT_MS });
      let bytes = 0;
      // Counted when the status is known (round 3, finding 7: a 429 / 503 counts on its headers, not its end).
      const count = (status: number) => {
        stats.statuses[String(status)] = (stats.statuses[String(status)] ?? 0) + 1;
        if (CROWD_TOO_MANY_STATUSES.includes(status)) stats.tooMany++;
      };
      const finish = (status: number) => record({ kind: "request", method, host, path, status, ms: Date.now() - t0, bytes });
      up.on("response", (ur) => {
        const status = ur.statusCode ?? 502;
        count(status);
        const out: http.OutgoingHttpHeaders = {};
        for (const [k, v] of Object.entries(ur.headers)) if (!HOP_BY_HOP.has(k) && v !== undefined) out[k] = v;
        res.writeHead(status, out);
        ur.on("data", (c: Buffer) => {
          bytes += c.length;
        });
        ur.pipe(res);
        let done = false;
        const once = () => {
          if (!done) {
            done = true;
            finish(status);
          }
        };
        ur.once("end", once);
        ur.once("error", () => {
          once();
          res.destroy();
        });
        res.once("close", () => {
          if (!ur.complete) ur.destroy();
          once();
        });
      });
      up.on("timeout", () => up.destroy(new Error("upstream timeout")));
      up.on("error", () => {
        if (res.headersSent) return void res.destroy();
        count(502);
        finish(502);
        answer(502);
      });
      res.once("close", () => up.destroy());
      req.pipe(up);
    });
  });

  server.on("connect", (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    const t0 = Date.now();
    const target = connectTarget(req.url ?? "");
    const refuse = (status: number, text: string) => {
      client.end(`HTTP/1.1 ${status} ${text}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    };
    if (!target) {
      // Not a plain host:port (round 3, finding 6). The raw authority is not recorded: it may carry userinfo.
      stats.blocked++;
      record({ kind: "blocked", method: "CONNECT", host: "(not a host:port)" });
      return refuse(400, "Bad Request");
    }
    const host = target.key;
    // Tunnels only to destinations declared https (round 3, finding 1).
    if (!tunnelsTo.has(target.key)) {
      stats.blocked++;
      record({ kind: "blocked", method: "CONNECT", host });
      return refuse(403, "Forbidden");
    }
    if (tunnels >= CROWD_MAX_TUNNELS) {
      stats.throttled++;
      record({ kind: "throttled", method: "CONNECT", host });
      return refuse(503, "Service Unavailable");
    }
    tunnels++;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        tunnels--;
      }
    };
    client.once("close", release);
    void slot().then((s) => {
      if (s !== "go" || client.destroyed) {
        release();
        if (s === "closed") return void client.destroy();
        if (!client.destroyed) {
          stats.throttled++;
          record({ kind: "throttled", method: "CONNECT", host });
          refuse(503, "Service Unavailable");
        }
        return;
      }
      stats.requests++;
      const up = net.connect(target.port, target.hostname.replace(/^\[(.*)\]$/, "$1"));
      track(up);
      up.once("connect", () => {
        record({ kind: "tunnel", method: "CONNECT", host, status: 200, ms: Date.now() - t0 });
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) up.write(head);
        up.pipe(client);
        client.pipe(up);
      });
      up.once("error", () => {
        if (!client.destroyed) refuse(502, "Bad Gateway");
      });
      up.once("close", () => client.destroy());
      client.once("close", () => up.destroy());
    });
  });

  // An Upgrade outside CONNECT (plain ws://) is not forwarded.
  server.on("upgrade", (req: http.IncomingMessage, socket: net.Socket) => {
    stats.blocked++;
    record({ kind: "blocked", method: (req.method ?? "").toUpperCase(), host: "(upgrade)" });
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  });
  server.on("clientError", (_e, socket) => socket.destroy());

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const port = (server.address() as net.AddressInfo).port;
      resolve({
        port,
        stats: () => ({ ...stats, statuses: { ...stats.statuses }, paths: { ...stats.paths } }),
        close: () =>
          new Promise<void>((done) => {
            closed = true;
            if (timer) clearTimeout(timer);
            timer = undefined;
            for (const w of queue.splice(0)) w("closed");
            server.close(() => done());
            for (const s of sockets) s.destroy();
          }),
      });
    });
  });
}
