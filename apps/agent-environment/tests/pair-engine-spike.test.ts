// The engine spike of road-to-two-environments-side-by-side 2.2, only with
// AE_ENGINE_SPIKE=1: separate main containers, each a simulated machine of the
// machine model (src/machine.ts SIM_CREATE_SH, its own engine inside a
// privileged container), run fixture project B's unmodified Compose file as its
// README says. Pass criteria P1–P6 were declared on the reading page
// (docs/evidence/environment-pair-reading.md § 2.2) before the first run; each
// is one assertion here, and the readings are printed as diagnostics. Needs a
// privileged container on the engine; it creates only containers, networks and
// volumes labelled dev.event4u.environment.simulated=<its own names>.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { SIM_CREATE_SH, SIM_DESTROY_SH, SIM_DOCKERFILE } from "../src/machine.js";
import { tempDir } from "./helpers.js";
import { materialize } from "./pair.js";

const ON = process.env.AE_ENGINE_SPIKE === "1";

function docker(args: readonly string[], input?: string): { code: number; out: string } {
  const r = spawnSync("docker", [...args], { encoding: "utf8", input, timeout: 1_800_000, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

const inside = (machine: string, script: string): { code: number; out: string } => docker(["exec", `ae-sim-${machine}`, "sh", "-c", script]);

/** curl inside a machine until it answers 2xx, at most `seconds`. */
function answers(machine: string, url: string, seconds = 120): { code: number; out: string } {
  let last = { code: 1, out: "" };
  for (let i = 0; i < seconds; i++) {
    last = inside(machine, `curl -fsS -m 5 ${url}`);
    if (last.code === 0) return last;
    spawnSync("sleep", ["1"]);
  }
  return last;
}

test("2.2 engine spike: project B unmodified in two main containers with their own engines", { skip: !ON && "set AE_ENGINE_SPIKE=1 to run the engine spike (privileged containers)", timeout: 3_600_000 }, async (t) => {
  // The machine model's teardown removes every ae-sim-base image with the last simulated machine on the engine;
  // with one already there (the person's own, or an older version) the spike would take what is not its own.
  const existing = docker(["images", "-q", "--filter", "reference=ae-sim-base"]).out + docker(["ps", "-a", "-q", "--filter", "label=dev.event4u.environment.simulated"]).out;
  if (existing.trim()) {
    t.skip("this engine has simulated machines or their base image already; the spike runs only on an engine without them");
    return;
  }
  const suffix = Math.random().toString(16).slice(2, 8);
  const root = tempDir(t, "aespike-");
  const shop = materialize("project-b", path.join(root, "shop"));
  materialize("project-b-shared", path.join(shop, "modules", "shared"));
  fs.copyFileSync(path.join(shop, "config", "local.ini.example"), path.join(shop, "config", "local.ini"));
  const machines = [`pairspike-${suffix}-a`, `pairspike-${suffix}-b`];
  const readings: Record<string, unknown> = {};
  t.after(() => {
    // The names carry this run's suffix: whatever exists under them is the spike's, however far creation got.
    for (const m of machines) spawnSync("sh", ["-c", SIM_DESTROY_SH, "sh", m], { encoding: "utf8" });
  });

  for (const m of machines) {
    const made = spawnSync("sh", ["-c", SIM_CREATE_SH, "sh", m, "3g", "-"], { encoding: "utf8", input: SIM_DOCKERFILE, timeout: 1_800_000 });
    assert.equal(made.status, 0, `${m}: ${made.stderr}`);
    assert.equal(docker(["exec", `ae-sim-${m}`, "mkdir", "-p", "/work"]).code, 0);
    assert.equal(docker(["cp", shop, `ae-sim-${m}:/work/shop`]).code, 0);
    // The README's own steps, nothing else: the shared network, then compose up --build.
    const started = Date.now();
    const up = inside(m, "docker network create shop-shared >/dev/null && cd /work/shop && docker compose up -d --build 2>&1");
    readings[`${m} up seconds`] = Math.round((Date.now() - started) / 1000);
    // P1: the unmodified Compose file starts inside the nested engine.
    assert.equal(up.code, 0, `P1 ${m}: ${up.out.slice(-800)}`);
  }

  for (const m of machines) {
    // P2: the dev server's /api/ reaches the backend by its alias on the external network.
    const api = answers(m, "http://localhost:5173/api/");
    assert.equal(api.code, 0, `P2 ${m}: ${api.out}`);
    assert.equal(JSON.parse(api.out).service, "shop-php", `P2 ${m}: ${api.out}`);
    assert.equal(JSON.parse(api.out).shared, "shared 1.0", `P2 ${m}: the nested module is mounted from its own checkout`);
  }

  // P3: both run at once with identical inner names and ports.
  const listing = machines.map((m) => inside(m, "docker ps --format '{{.Names}} {{.Ports}}' | sort").out);
  assert.match(listing[0] as string, /shop-php .*8081->8080/);
  assert.match(listing[0] as string, /shop-node .*5173->5173/);
  assert.equal(listing[0], listing[1], "P3: identical inner container names and ports");

  // P5: memory read at the main container's cgroup, while the stacks run.
  for (const m of machines) {
    const current = Number(inside(m, "cat /sys/fs/cgroup/memory.current").out);
    const peak = Number(inside(m, "cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo 0").out);
    const stats = docker(["stats", "--no-stream", "--format", "{{.MemUsage}} {{.CPUPerc}}", `ae-sim-${m}`]).out;
    const innerStats = inside(m, "docker stats --no-stream --format '{{.Name}} {{.MemUsage}}'").out;
    const disk = inside(m, "du -sx /var/lib/docker 2>/dev/null | cut -f1").out;
    readings[`${m} memory.current bytes`] = current;
    readings[`${m} memory.peak bytes`] = peak;
    readings[`${m} outer docker stats`] = stats;
    readings[`${m} inner docker stats`] = innerStats.split("\n");
    readings[`${m} inner engine disk KiB`] = Number(disk);
    assert.ok(current > 0, `P5 ${m}: memory.current is ${current}`);
  }

  // P4: removing main container A leaves B answering.
  const gone = spawnSync("sh", ["-c", SIM_DESTROY_SH, "sh", machines[0] as string], { encoding: "utf8" });
  assert.equal(gone.status, 0, gone.stderr);
  const after = answers(machines[1] as string, "http://localhost:5173/api/", 30);
  assert.equal(after.code, 0, `P4: ${after.out}`);

  // P6: teardown leaves nothing labelled for the spike's names.
  const last = spawnSync("sh", ["-c", SIM_DESTROY_SH, "sh", machines[1] as string], { encoding: "utf8" });
  assert.equal(last.status, 0, last.stderr);
  for (const m of machines) {
    const left = ["ps -a -q", "volume ls -q", "network ls -q"].map((c) => docker([...c.split(" "), "--filter", `label=dev.event4u.environment.simulated=${m}`]).out).join("");
    assert.equal(left, "", `P6 ${m}: left on the host`);
  }
  assert.equal(docker(["images", "-q", "--filter", "reference=ae-sim-base"]).out, "", "P6: the base image went with the last machine");
  t.diagnostic(JSON.stringify(readings, null, 2));
});
