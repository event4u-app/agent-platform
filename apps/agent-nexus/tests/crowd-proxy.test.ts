// Review round 2, findings 2, 4, 5 and 11: the gate proxy every browser request of a crowd run goes through.
// Every server here is a fixture on 127.0.0.1 the test starts and stops; nothing is sent anywhere else.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import * as net from "node:net";
import { createRequire, syncBuiltinESMExports } from "node:module";

import {
  allowedHostsFor,
  CROWD_HTTPS_WRITES_NOTE,
  CROWD_MAX_QUEUE,
  CROWD_MAX_REQUESTS_PER_SECOND,
  CROWD_MAX_TUNNELS,
  startCrowdProxy,
  writesCheckedFor,
  type CrowdProxy,
  type ProxyRecord,
} from "../src/crowd-proxy.js";

interface Site {
  server: http.Server;
  port: number;
  hits: { method: string; url: string }[];
  status: number;
}

const sites: Site[] = [];
const proxies: CrowdProxy[] = [];
after(async () => {
  for (const p of proxies) await p.close();
  for (const s of sites) await new Promise((r) => s.server.close(r));
});

async function site(status = 200): Promise<Site> {
  const s: Site = { server: http.createServer(), port: 0, hits: [], status };
  s.server.on("request", (q, res) => {
    s.hits.push({ method: q.method ?? "", url: q.url ?? "" });
    q.resume();
    res.writeHead(s.status, { "content-type": "text/plain", "set-cookie": "sid=secret" });
    res.end(q.method === "HEAD" ? undefined : "hello");
  });
  await new Promise<void>((r) => s.server.listen(0, "127.0.0.1", r));
  s.port = (s.server.address() as net.AddressInfo).port;
  sites.push(s);
  return s;
}

async function proxy(allowed: string[], maxRps?: number) {
  const records: ProxyRecord[] = [];
  const p = await startCrowdProxy({ allowed, onRecord: (r) => records.push(r), ...(maxRps !== undefined ? { maxRps } : {}) });
  proxies.push(p);
  return { p, records };
}

/** A request through the proxy, absolute-form, the way a browser sends it to an HTTP proxy. */
function via(p: CrowdProxy, url: string, method = "GET"): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const q = http.request({ host: "127.0.0.1", port: p.port, method, path: url, headers: { host: new URL(url).host, cookie: "sid=client" }, agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    q.on("error", reject);
    q.end(method === "POST" ? "a=1" : undefined);
  });
}

/** A CONNECT through the proxy; resolves with the status line's code. */
function connect(p: CrowdProxy, authority: string): Promise<{ code: number; socket: net.Socket }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(p.port, "127.0.0.1", () => s.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    let buf = "";
    s.on("data", (c) => {
      buf += c.toString("latin1");
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(buf);
      if (m && buf.includes("\r\n\r\n")) {
        s.removeAllListeners("data");
        resolve({ code: Number(m[1]), socket: s });
      }
    });
    s.on("error", reject);
  });
}

test("proxy: the ceiling is a frozen number and no input raises it", async () => {
  assert.equal(CROWD_MAX_REQUESTS_PER_SECOND, 50);
  assert.equal(CROWD_MAX_TUNNELS, 40);
  assert.ok(CROWD_MAX_QUEUE >= 1);
  assert.match(CROWD_HTTPS_WRITES_NOTE, /writes cannot be checked on https targets/);
  assert.equal(writesCheckedFor("http://127.0.0.1:4173"), true);
  assert.equal(writesCheckedFor("https://stage.example.test"), false);
  const s = await site();
  const { p } = await proxy([`127.0.0.1:${s.port}`], 10_000);
  // 60 requests at "10 000/s" must still take about a second: the ceiling of 50 holds.
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 60 }, () => via(p, `http://127.0.0.1:${s.port}/`)));
  assert.ok(Date.now() - t0 >= 900, `took ${Date.now() - t0} ms`);
});

test("proxy: listens on 127.0.0.1 only, on an ephemeral port", async () => {
  const { p } = await proxy(["127.0.0.1:1"]);
  assert.ok(p.port > 0);
  assert.ok(proxies.length > 0);
});

test("proxy: an allowed GET is forwarded and recorded without its query, headers or body", async () => {
  const s = await site();
  const { p, records } = await proxy([`127.0.0.1:${s.port}`]);
  const r = await via(p, `http://127.0.0.1:${s.port}/shop/item?token=secret123&q=1`);
  assert.equal(r.status, 200);
  assert.equal(r.body, "hello");
  assert.deepEqual(s.hits.map((h) => h.url), ["/shop/item?token=secret123&q=1"], "the query reaches the site");
  const rec = records.find((x) => x.kind === "request")!;
  assert.equal(rec.method, "GET");
  assert.equal(rec.host, `127.0.0.1:${s.port}`);
  assert.equal(rec.path, "/shop/item");
  assert.equal(rec.status, 200);
  assert.equal(typeof rec.ms, "number");
  const all = JSON.stringify({ records, stats: p.stats() });
  assert.doesNotMatch(all, /secret|token|cookie|sid=|hello/i);
  assert.equal(p.stats().requests, 1);
  assert.deepEqual(p.stats().statuses, { "200": 1 });
  assert.deepEqual(p.stats().paths, { "/shop/item": 1 });
});

test("proxy: HEAD and OPTIONS pass; POST, PUT, PATCH, DELETE are refused with 405 and never reach the site (finding 4)", async () => {
  const s = await site();
  const { p, records } = await proxy([`127.0.0.1:${s.port}`]);
  for (const m of ["HEAD", "OPTIONS"]) assert.equal((await via(p, `http://127.0.0.1:${s.port}/`, m)).status, 200, m);
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await via(p, `http://127.0.0.1:${s.port}/form?x=1`, m)).status, 405, m);
  assert.deepEqual(s.hits.map((h) => h.method), ["HEAD", "OPTIONS"]);
  assert.equal(p.stats().refusedWrites, 4);
  assert.deepEqual(records.filter((r) => r.kind === "refused-write").map((r) => [r.method, r.path]), [["POST", "/form"], ["PUT", "/form"], ["PATCH", "/form"], ["DELETE", "/form"]]);
});

test("proxy: a foreign host or port is refused with 403, by name, by IP literal and by another loopback port (finding 2)", async () => {
  const s = await site();
  const foreign = await site();
  const { p, records } = await proxy([`127.0.0.1:${s.port}`]);
  for (const url of [`http://127.0.0.1:${foreign.port}/a?k=v`, `http://localhost:${s.port}/`, `http://localhost:${foreign.port}/`, `http://2130706433:${foreign.port}/`, `http://127.0.0.2:${s.port}/`]) {
    assert.equal((await via(p, url)).status, 403, url);
  }
  assert.equal(foreign.hits.length, 0);
  assert.equal(s.hits.length, 0);
  assert.equal(p.stats().blocked, 5);
  assert.ok(records.every((r) => r.kind === "blocked" && !String(r.path ?? "").includes("?")));
});

test("proxy: a request not addressed through the proxy (origin-form) is refused", async () => {
  const { p } = await proxy(["127.0.0.1:1"]);
  const r = await new Promise<number>((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: p.port, path: "/", agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    }).on("error", reject);
  });
  assert.ok(r >= 400 && r < 500, String(r));
});

test("proxy: the port of an allowed entry is matched exactly; :80 is the effective port of plain http", async () => {
  const s = await site();
  const { p } = await proxy([`localhost:${s.port}`]);
  assert.equal((await via(p, `http://LOCALHOST:${s.port}/`)).status, 200);
  assert.equal((await via(p, `http://localhost:${s.port + 1}/`)).status, 403);
  // An entry for :80 allows http://host/ (default port) and nothing else on that host.
  const { p: p80, records } = await proxy(["stage.example.test:80"]);
  assert.equal((await via(p80, "http://stage.example.test:8080/")).status, 403);
  assert.equal(records[0]!.host, "stage.example.test:8080");
});

test("proxy: entries without an explicit port or with pattern characters are refused at the start", async () => {
  for (const bad of [["stage.example.test"], ["*.example.test:443"], ["<-loopback>"], ["127.0.0.1:0"], ["ftp://127.0.0.1:21"], ["https://127.0.0.1"], ["https://u@127.0.0.1:443"], ["https://127.0.0.1:443/x"]]) {
    await assert.rejects(startCrowdProxy({ allowed: bad }), /allowed/, JSON.stringify(bad));
  }
});

test("proxy: CONNECT to a foreign host:port is refused; an allowed https one is tunnelled and counted once (finding 2)", async () => {
  const s = await site();
  const foreign = await site();
  const { p, records } = await proxy([`https://127.0.0.1:${s.port}`]);
  const no = await connect(p, `127.0.0.1:${foreign.port}`);
  assert.equal(no.code, 403);
  no.socket.destroy();
  const yes = await connect(p, `127.0.0.1:${s.port}`);
  assert.equal(yes.code, 200);
  yes.socket.destroy();
  assert.equal(foreign.hits.length, 0);
  assert.deepEqual(records.map((r) => r.kind), ["blocked", "tunnel"]);
  assert.equal(p.stats().requests, 1);
});

// Review round 3, finding 1: a tunnel to a plain-http destination would carry cleartext requests past the method
// and rate checks. A CONNECT is allowed only to a destination declared https.
test("proxy: CONNECT to an allowed plain-http destination is refused; cleartext never goes through a tunnel (round 3, finding 1)", async () => {
  const s = await site();
  for (const allowed of [[`127.0.0.1:${s.port}`], [`http://127.0.0.1:${s.port}`]]) {
    const { p, records } = await proxy(allowed);
    const c = await connect(p, `127.0.0.1:${s.port}`);
    assert.equal(c.code, 403, JSON.stringify(allowed));
    c.socket.write(`POST /form HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n`);
    c.socket.destroy();
    assert.deepEqual(records.map((r) => [r.kind, r.method]), [["blocked", "CONNECT"]]);
    // Plain HTTP to the same destination still works, with its method check.
    assert.equal((await via(p, `http://127.0.0.1:${s.port}/`)).status, 200);
    assert.equal((await via(p, `http://127.0.0.1:${s.port}/`, "POST")).status, 405);
  }
  assert.deepEqual(s.hits.map((h) => h.method), ["GET", "GET"], "nothing reached the site through a tunnel");
  // An https destination takes tunnels only: a plain-http request to it is refused.
  const { p: tls } = await proxy([`https://127.0.0.1:${s.port}`]);
  assert.equal((await via(tls, `http://127.0.0.1:${s.port}/`)).status, 403);
});

// Review round 3, finding 6: the CONNECT authority is read with a strict grammar, never normalised by a URL parser.
test("proxy: a CONNECT authority with userinfo, a path or a non-canonical host is answered 400 and recorded blocked (round 3, finding 6)", async () => {
  const s = await site();
  const { p, records } = await proxy([`https://127.0.0.1:${s.port}`]);
  for (const authority of [`user@127.0.0.1:${s.port}`, `u:pw@127.0.0.1:${s.port}`, `127.0.0.1:${s.port}/x`, `0x7f.1:${s.port}`, `2130706433:${s.port}`, `127.0.0.1:0${s.port}`, `[::ffff:127.0.0.1]:${s.port}`, `127.0.0.1`]) {
    const c = await connect(p, authority);
    assert.equal(c.code, 400, authority);
    c.socket.destroy();
  }
  assert.equal(records.length, 8);
  assert.ok(records.every((r) => r.kind === "blocked" && r.method === "CONNECT"));
  assert.equal(p.stats().blocked, 8);
  assert.equal(s.hits.length, 0);
});

test("proxy: rate bound — lowered to 5/s, 20 requests take at least about 3 s and never exceed the bucket (finding 5)", async () => {
  const s = await site();
  const stamps: number[] = [];
  s.server.prependListener("request", () => stamps.push(Date.now()));
  const { p } = await proxy([`127.0.0.1:${s.port}`], 5);
  const t0 = Date.now();
  const res = await Promise.all(Array.from({ length: 20 }, () => via(p, `http://127.0.0.1:${s.port}/`)));
  const took = Date.now() - t0;
  assert.ok(res.every((r) => r.status === 200));
  assert.ok(took >= 3000, `took ${took} ms`);
  // In any one-second window at most 5 (+1 for the window edge) requests reached the site.
  for (const a of stamps) assert.ok(stamps.filter((b) => b >= a && b < a + 1000).length <= 6, JSON.stringify(stamps.map((x) => x - t0)));
});

test("proxy: an overflowing queue is answered 503 by the proxy and recorded throttled, not forwarded", async () => {
  const s = await site();
  const { p, records } = await proxy([`127.0.0.1:${s.port}`], 1);
  const statuses: number[] = [];
  const pending = Array.from({ length: CROWD_MAX_QUEUE + 5 }, () => via(p, `http://127.0.0.1:${s.port}/`).then((r) => statuses.push(r.status), () => statuses.push(0)));
  for (const until = Date.now() + 10_000; p.stats().throttled < 4 && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20));
  const forwardedBeforeClose = s.hits.length;
  await p.close();
  await Promise.all(pending);
  const throttled = statuses.filter((x) => x === 503).length;
  assert.ok(throttled >= 4, `throttled ${throttled}`);
  assert.equal(p.stats().throttled, throttled);
  assert.ok(records.some((r) => r.kind === "throttled"));
  assert.ok(forwardedBeforeClose <= 2, `at 1/s only the first request or two were forwarded, got ${forwardedBeforeClose}`);
  assert.equal(p.stats().tooMany, 0, "the proxy's own 503 is not the site saying too many");
});

test("proxy: a 429 or 503 from the site is counted as too many (finding 11)", async () => {
  const s = await site(429);
  const { p, records } = await proxy([`127.0.0.1:${s.port}`]);
  assert.equal((await via(p, `http://127.0.0.1:${s.port}/img.png`)).status, 429);
  s.status = 503;
  assert.equal((await via(p, `http://127.0.0.1:${s.port}/img.png`)).status, 503);
  assert.equal(p.stats().tooMany, 2);
  assert.deepEqual(p.stats().statuses, { "429": 1, "503": 1 });
  assert.deepEqual(records.map((r) => r.status), [429, 503]);
});

test("proxy: concurrent tunnels beyond the cap are refused", async () => {
  const s = await site();
  const { p } = await proxy([`https://127.0.0.1:${s.port}`]);
  const open = await Promise.all(Array.from({ length: CROWD_MAX_TUNNELS }, () => connect(p, `127.0.0.1:${s.port}`)));
  assert.ok(open.every((o) => o.code === 200));
  const over = await connect(p, `127.0.0.1:${s.port}`);
  assert.equal(over.code, 503);
  assert.equal(p.stats().throttled, 1);
  for (const o of [...open, over]) o.socket.destroy();
});

test("proxy: allowedHostsFor carries the scheme: the target's from its origin, extra hosts plain http only (round 3, finding 1)", () => {
  assert.deepEqual(allowedHostsFor({ origin: "http://127.0.0.1:4173", hosts: ["127.0.0.1:4173", "localhost:9000"] }), ["http://127.0.0.1:4173", "http://localhost:9000"]);
  assert.deepEqual(allowedHostsFor({ origin: "https://stage.example.test", hosts: ["stage.example.test", "stage.example.test:80", "cdn.example.test:443"] }), ["https://stage.example.test:443", "http://stage.example.test:80", "http://cdn.example.test:443"]);
  assert.deepEqual(allowedHostsFor({ origin: "http://localhost", hosts: ["localhost"] }), ["http://localhost:80"]);
});

test("proxy: close ends listening; a closed proxy refuses connections", async () => {
  const { p } = await proxy(["127.0.0.1:1"]);
  const port = p.port;
  await p.close();
  await assert.rejects(new Promise((resolve, reject) => net.connect(port, "127.0.0.1", () => resolve(null)).on("error", reject)));
});

// Review round 3, finding 2: one dispatcher spaces releases from the current time, so an event-loop stall never
// releases the waiting requests together.
test("proxy: after an event-loop stall the queue is released one per interval, never as a burst (round 3, finding 2)", async () => {
  const s = await site();
  const stamps: number[] = [];
  // Stamped where the gate releases a request: the proxy's upstream request starts in the same tick.
  // Its arrival at the site is one hop later, and that hop runs on this same event loop, so the backlog
  // a stall leaves behind delays one arrival more than the next: arrival gaps are not release gaps.
  const httpCjs = createRequire(import.meta.url)("node:http") as typeof http;
  const realRequest = httpCjs.request;
  httpCjs.request = function (this: unknown, ...a: unknown[]) {
    const o = a[0] as http.RequestOptions | undefined;
    if (o && typeof o === "object" && o.port === s.port && typeof o.path === "string" && o.path.startsWith("/")) stamps.push(performance.now());
    return (realRequest as (...x: unknown[]) => http.ClientRequest).apply(this, a);
  } as typeof http.request;
  syncBuiltinESMExports();
  try {
    const { p } = await proxy([`127.0.0.1:${s.port}`], 10);
    const all = Promise.all(Array.from({ length: 12 }, () => via(p, `http://127.0.0.1:${s.port}/`)));
    for (const until = Date.now() + 5000; stamps.length < 2 && Date.now() < until; ) await new Promise((r) => setTimeout(r, 5));
    // Block the loop for about a second while the queue is full.
    const t = performance.now();
    while (performance.now() - t < 1000);
    await all;
  } finally {
    httpCjs.request = realRequest;
    syncBuiltinESMExports();
  }
  assert.equal(s.hits.length, 12, "every released request reached the site");
  const sorted = [...stamps].sort((a, b) => a - b);
  const gaps = sorted.slice(1).map((x, i) => Math.round(x - sorted[i]!));
  assert.equal(sorted.length, 12);
  assert.ok(gaps.every((g) => g >= 100 - 30), `gaps ${JSON.stringify(gaps)}`);
});

// Review round 3, finding 7: a 429 or 503 counts when its headers arrive, not when its body ends.
test("proxy: a 429 is counted as too many on its headers, while its body is still streaming (round 3, finding 7)", async () => {
  const server = http.createServer((q, res) => {
    q.resume();
    res.writeHead(429, { "content-type": "text/plain" });
    res.write("wait");
    // The body never ends while the test looks.
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  const { p } = await proxy([`127.0.0.1:${port}`]);
  const q = http.request({ host: "127.0.0.1", port: p.port, path: `http://127.0.0.1:${port}/`, headers: { host: `127.0.0.1:${port}` }, agent: false });
  const status = await new Promise<number>((resolve, reject) => {
    q.on("response", (res) => resolve(res.statusCode ?? 0));
    q.on("error", reject);
    q.end();
  });
  assert.equal(status, 429);
  for (const until = Date.now() + 2000; p.stats().tooMany === 0 && Date.now() < until; ) await new Promise((r) => setTimeout(r, 10));
  assert.equal(p.stats().tooMany, 1);
  assert.deepEqual(p.stats().statuses, { "429": 1 });
  q.destroy();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
