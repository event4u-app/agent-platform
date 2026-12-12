// The expected memory of an environment (status --json weight, plan --json plan.weight) and the switch values
// status --services carries, tied to the measured page docs/evidence/environment-baseline-reading.md § 0.4.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { BASELINE_MIB, DEV_SERVER_MIB, weightOfPlan, weightOfSwitches } from "../src/weight.js";
import { APP_DIR, cli, fixture, MANIFEST, SWITCHES, TEMPLATE } from "./helpers.js";

const COMPOSE = `services:
  web: { image: nginx:alpine, depends_on: [api] }
  api: { image: busybox, depends_on: [gps], volumes: ["./vendor:/app/vendor"] }
  gps: { image: busybox }
  worker: { image: busybox }
  vite: { image: node:22, volumes: ["./node_modules:/app/node_modules"] }
  redis: { image: redis:7 }
  mailpit: { image: axllent/mailpit }
  catcher: { image: busybox }
  db: { image: postgres:16 }
`;
const svc = (image: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ image, networks: { default: null }, ...extra });
function model(dir: string): Record<string, any> {
  return {
    name: "shop",
    networks: { default: { name: "shop_default" } },
    services: {
      web: svc("nginx:alpine", { depends_on: { api: { condition: "service_started", required: true } } }),
      api: svc("busybox", { depends_on: { gps: { condition: "service_started", required: true } }, volumes: [{ type: "bind", source: path.join(dir, "vendor"), target: "/app/vendor" }] }),
      gps: svc("busybox"),
      worker: svc("busybox"),
      vite: svc("node:22", { volumes: [{ type: "bind", source: path.join(dir, "node_modules"), target: "/app/node_modules" }] }),
      redis: svc("redis:7"),
      mailpit: svc("axllent/mailpit"),
      catcher: svc("busybox"),
      db: svc("postgres:16"),
    },
  };
}
function project(t: { after: (fn: () => void) => void }) {
  const f = fixture(t, `${MANIFEST.replace("  caches: [redis]\n", `  caches: [redis]\n${TEMPLATE}`)}${SWITCHES}`);
  fs.writeFileSync(path.join(f.main, "compose.yml"), COMPOSE);
  fs.mkdirSync(path.join(f.main, "database"));
  fs.writeFileSync(path.join(f.main, "database", "seed.sql"), "INSERT INTO users VALUES (1);\n");
  f.engine.model = model(f.main);
  return f;
}

test("the constants are the measured ones: 0.31 GiB without the queue worker, 803 MiB a web dev server after a compile", () => {
  const page = fs.readFileSync(path.join(APP_DIR, "..", "..", "docs", "evidence", "environment-baseline-reading.md"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(page.includes("without the queue worker **≈ 0.31 GiB**"));
  assert.ok(page.includes("the web dev server **803 MiB** after a compile"));
  assert.equal(BASELINE_MIB, Math.round(0.31 * 1024));
  assert.equal(DEV_SERVER_MIB, 803);
});

test("weight counts one baseline and an own dev server for each switch that watches", () => {
  assert.equal(weightOfSwitches({}), BASELINE_MIB);
  assert.equal(weightOfSwitches({ assets: "built", gps: "off" }), BASELINE_MIB);
  assert.equal(weightOfSwitches({ web: "watch", frontend: "watch", search: "own" }), BASELINE_MIB + 2 * DEV_SERVER_MIB);
  assert.equal(weightOfPlan([{ kind: "dev", value: "watch" }, { kind: "dev", value: "built" }, { kind: "stack", value: "own" }]), BASELINE_MIB + DEV_SERVER_MIB);
  assert.equal(weightOfPlan([]), BASELINE_MIB);
});

test("status --json: weight while it runs, null once stopped; a watching dev server adds its own", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up", "--switch", "gps=own"])).code, 0);
  let s = (await cli(f, ["status", "--json"])).json();
  assert.deepEqual(s.environments[0].weight, { memoryMiB: BASELINE_MIB });
  assert.deepEqual((await cli(f, ["status", "shop.main", "--json"])).json().environment.weight, { memoryMiB: BASELINE_MIB });
  assert.equal((await cli(f, ["switch", "assets", "watch"])).code, 0);
  assert.deepEqual((await cli(f, ["status", "shop.main", "--json"])).json().environment.weight, { memoryMiB: BASELINE_MIB + DEV_SERVER_MIB });
  assert.equal((await cli(f, ["stop"])).code, 0);
  s = (await cli(f, ["status", "--json"])).json();
  assert.equal(s.environments[0].weight, null);
  assert.equal((await cli(f, ["status", "shop.main", "--json"])).json().environment.weight, null);
});

test("plan --json carries the weight of its switch rows", async (t) => {
  const f = project(t);
  let r = await cli(f, ["plan", "--switch", "gps=own", "--json"]);
  assert.deepEqual(r.json().plan.weight, { memoryMiB: BASELINE_MIB });
  r = await cli(f, ["plan", "--switch", "gps=own", "--switch", "assets=watch", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json().plan.weight, { memoryMiB: BASELINE_MIB + DEV_SERVER_MIB });
});

test("status --services carries the values each switch takes, without it the field is absent", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up", "--switch", "gps=own"])).code, 0);
  const live = (await cli(f, ["status", "shop.main", "--services", "--json"])).json().environment;
  assert.deepEqual(live.switchValues.gps, ["off", "shared", "own"]);
  assert.deepEqual(live.switchValues.assets, ["built", "watch"]);
  assert.deepEqual(live.switchValues.worker, ["on", "off"]);
  assert.ok(!("switchValues" in (await cli(f, ["status", "shop.main", "--json"])).json().environment));
  assert.ok(!("switchValues" in (await cli(f, ["status", "--json"])).json().environments[0]));
  assert.equal((await cli(f, ["stop"])).code, 0);
  assert.equal((await cli(f, ["status", "shop.main", "--services", "--json"])).json().environment.switchValues, null);
});
