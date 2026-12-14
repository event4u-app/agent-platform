// doctor: a container outside Agent Environment that publishes a database or
// cache port on every interface is a finding (roadmap step 5.1); never a fix.
import * as assert from "node:assert/strict";
import { test } from "node:test";

import { cli, fixture } from "./helpers.js";

type F = ReturnType<typeof fixture>;

const foreign = (f: F, name: string, ports: string, labels: Record<string, string> = {}): void => {
  f.engine.containers.set(name, { name, service: "x", state: "running", labels, project: "other", ports });
};

const exposed = async (f: F): Promise<{ code: number; found: { check: string; file: string; line: number; detail: string }[] }> => {
  const r = await cli(f, ["doctor", "--json"]);
  return { code: r.code, found: r.json().findings.filter((x: any) => x.check === "exposed-main-port") };
};

test("doctor names a foreign postgres published on every interface, by its container port", async (t) => {
  const f = fixture(t);
  foreign(f, "shop-db", "0.0.0.0:15432->5432/tcp");
  const { code, found } = await exposed(f);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.detail, "shop-db publishes postgres 15432 on 0.0.0.0 (every interface); anyone on the network reaches it");
  assert.equal(found[0]?.file, "(engine)");
  assert.equal(code, 1);
  const human = (await cli(f, ["doctor"])).stdout;
  assert.match(human, /exposed-main-port: \(engine\): shop-db publishes postgres 15432 on 0\.0\.0\.0/);
  assert.equal(f.engine.count((a) => a.includes("rm") || a.includes("stop")), 0, "nothing is changed");
});

test("doctor sees an IPv6 any-address, a bare port and each kind", async (t) => {
  const f = fixture(t);
  foreign(f, "cache", ":::6379->6379/tcp");
  foreign(f, "bare", ":3306->3306/tcp");
  foreign(f, "docs", "[::]:11211->11211/tcp, 0.0.0.0:11211->11211/tcp");
  foreign(f, "mongo", "0.0.0.0:27017->27017/tcp");
  const { found } = await exposed(f);
  assert.deepEqual(found.map((x) => x.detail.split(" (")[0]).sort(), ["bare publishes mysql 3306 on 0.0.0.0", "cache publishes redis 6379 on ::", "docs publishes memcached 11211 on [::]", "mongo publishes mongodb 27017 on 0.0.0.0"]);
});

test("doctor leaves loopback, web ports and owned containers alone", async (t) => {
  const f = fixture(t);
  foreign(f, "local-db", "127.0.0.1:5432->5432/tcp, [::1]:5432->5432/tcp");
  foreign(f, "web", "0.0.0.0:8080->80/tcp");
  foreign(f, "mine", "0.0.0.0:5432->5432/tcp", { "dev.event4u.environment.id": "shop.main" });
  assert.equal((await exposed(f)).found.length, 0);
});

test("doctor still answers when the engine is down", async (t) => {
  const f = fixture(t);
  foreign(f, "shop-db", "0.0.0.0:5432->5432/tcp");
  f.engine.down = true;
  const r = await cli(f, ["doctor", "--json"]);
  const j = r.json();
  assert.ok(j.engine, "the engine error is reported");
  assert.equal(j.findings.filter((x: any) => x.check === "exposed-main-port").length, 0);
});
