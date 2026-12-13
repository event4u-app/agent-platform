// Paired runs by the 2.5 rules (pair-measure.ts), only with
// AE_PAIR_MEASURE=<file.jsonl>: per profile, AE_PAIR_RUNS pairs (default 10) of
// two environments started in alternating order, each run recorded as one JSON
// line and the summary printed as a diagnostic. Profiles: AE_PAIR_PROFILES
// (default "notes"; "shop" adds project B). Touches only its own labelled
// resources and the images it built.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { L, listResources } from "../src/compose.js";
import { dockerRun } from "./helpers.js";
import { addTree, aeHome, git, materialize, pairTemp } from "./pair.js";
import { orderOf, type RunRecord, summarize } from "./pair-measure.js";

const OUT = process.env.AE_PAIR_MEASURE;
const RUNS = Number(process.env.AE_PAIR_RUNS ?? "10");
const PROFILES = (process.env.AE_PAIR_PROFILES ?? "notes").split(",");

const UNITS: Record<string, number> = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 };
const bytes = (s: string): number => {
  const m = /([\d.]+)\s*([A-Za-z]+)/.exec(s);
  return m ? Number(m[1]) * (UNITS[m[2] as string] ?? 1) : 0;
};

function profileOf(name: string, root: string, suffix: string): { manifest: string; trees: Record<"a" | "b", string>; repos: Record<string, string>; project: string } {
  const profile = path.join(root, "profile");
  fs.mkdirSync(profile, { recursive: true });
  const manifest = path.join(profile, "agent-environment.yml");
  if (name === "notes") {
    const repo = materialize("project-a", path.join(root, "notes"));
    const project = `notes-${suffix}`;
    fs.writeFileSync(manifest, `version: 1\nproject: ${project}\nrepositories:\n  app: { path: ${JSON.stringify(repo)}, main: true }\ncompose: { repository: app, files: [compose.yaml] }\ngateway:\n  routes:\n    - { path: /, service: web, port: 80 }\n    - { path: /api/, service: api, port: 3000, strip: true }\nenv:\n  api:\n    values:\n      PGRST_DB_URI: "postgres://authenticator:authenticator@db:5432/notes"\nlinks:\n  - { from: worker, to: db, probe: "pg_isready -h db -q", timeout: 180 }\ndata: { class: synthetic }\nlifetime: { lifetime: 30m }\n`);
    return { manifest, trees: { a: addTree(repo, "a"), b: addTree(repo, "b") }, repos: { app: repo }, project };
  }
  const shop = materialize("project-b", path.join(root, "shop"));
  const shared = materialize("project-b-shared", path.join(shop, "modules", "shared"));
  fs.copyFileSync(path.join(shop, "config", "local.ini.example"), path.join(shop, "config", "local.ini"));
  const trees = { a: addTree(shop, "a"), b: addTree(shop, "b") };
  for (const k of ["a", "b"] as const) fs.copyFileSync(path.join(shop, "config", "local.ini"), path.join(trees[k], "config", "local.ini"));
  const project = `shop-${suffix}`;
  fs.writeFileSync(manifest, `version: 1\nproject: ${project}\nrepositories:\n  app: { path: ${JSON.stringify(shop)}, main: true }\n  shared: { path: ${JSON.stringify(shared)} }\ncompose: { repository: app, files: [compose.yaml], env: { values: { SHOP_SHARED_NETWORK: "pairtest-${suffix}" } } }\ngateway:\n  routes:\n    - { path: /, service: node, port: 5173 }\n    - { path: /php/, service: php, port: 8080, strip: true }\ndata: { class: synthetic }\nlifetime: { lifetime: 30m }\n`);
  return { manifest, trees, repos: { app: shop, shared }, project };
}

test("2.5 paired runs by the measurement rules", { skip: !OUT && "set AE_PAIR_MEASURE=<file.jsonl> to run the paired measurements", timeout: 14_400_000 }, async (t) => {
  const records: RunRecord[] = [];
  for (const name of PROFILES) {
    const { suffix, portBase } = await dockerRun(2);
    const root = pairTemp(t, "aepair-measure-");
    const p = profileOf(name, root, suffix);
    const ae = aeHome(root, portBase);
    const ids = { a: `${p.project}.a`, b: `${p.project}.b` };
    t.after(async () => {
      await ae.purge(ids.a);
      await ae.purge(ids.b);
    });
    const info = JSON.parse((await ae.engine.run(["info", "--format", "{{json .}}"])).stdout) as Record<string, any>;
    const engine = { version: String(info.ServerVersion), os: String(info.OperatingSystem), cpus: Number(info.NCPU), memoryBytes: Number(info.MemTotal) };
    const machine = { os: os.platform(), arch: os.arch(), cpus: os.cpus().length, memoryBytes: os.totalmem() };
    const commits = Object.fromEntries(Object.entries(p.repos).map(([k, d]) => [k, git(d, "rev-parse", "--short", "HEAD")]));
    const projects: Record<"a" | "b", string> = { a: "", b: "" };
    for (let pair = 0; pair < RUNS; pair++) {
      const order = orderOf(pair);
      for (const env of order === "a-first" ? (["a", "b"] as const) : (["b", "a"] as const)) {
        const id = ids[env];
        // Cold: the profile's first start in this run. Whether its images were on the engine already is recorded beside it.
        const cache: "cold" | "warm" = records.some((r) => r.profile === name) ? "warm" : "cold";
        const imagesPresent = (await ae.engine.run(["image", "ls", "-q", "--filter", `reference=ae-${p.project}-*`])).stdout.trim() !== "";
        const load1 = os.loadavg()[0] as number;
        const containers = (await ae.engine.run(["ps", "-q"])).stdout.split(/\s+/).filter(Boolean).length;
        const df = async (): Promise<number> => (await ae.engine.run(["system", "df", "--format", "{{.Size}}"])).stdout.split("\n").reduce((s, l) => s + bytes(l), 0);
        const diskBefore = await df();
        let peak = 0;
        let sampling = true;
        const sampler = (async () => {
          while (sampling) {
            // This environment's containers only, by its id label: the other environment of the pair is not counted.
            const ids = (await ae.engine.run(["ps", "-q", "--filter", `label=${L.id}=${id}`])).stdout.split(/\s+/).filter(Boolean);
            if (!ids.length) continue;
            const r = await ae.engine.run(["stats", "--no-stream", "--format", "{{.MemUsage}}", ...ids]);
            peak = Math.max(peak, r.stdout.split("\n").reduce((s, l) => s + bytes(l), 0));
          }
        })();
        const started = Date.now();
        const up = await ae.run(["up", "--manifest", p.manifest, "--tree", env, "--json"], p.trees[env]);
        const secondsToReady = (Date.now() - started) / 1000;
        await new Promise((r) => setTimeout(r, 3000));
        sampling = false;
        await sampler;
        assert.equal(up.code, 0, up.out);
        const diskDeltaBytes = (await df()) - diskBefore;
        const imageIds: Record<string, string> = {};
        const composeProject = (await listResources(ae.engine, { owned: true, id })).find((x) => x.kind === "container")?.labels["com.docker.compose.project"] ?? "";
        projects[env] = composeProject;
        for (const r of (await listResources(ae.engine, { owned: true, id })).filter((x) => x.kind === "container")) {
          imageIds[r.labels["com.docker.compose.service"] ?? r.name] = (await ae.engine.run(["inspect", "-f", "{{.Image}}", r.id])).stdout.trim().slice(7, 19);
        }
        records.push({ profile: name, pair, order, env, machine, engine, baseLoad: { load1, containers }, commits, images: imageIds, dataClass: "synthetic", cache, imagesPresent, secondsToReady, readyMeaning: "ready (verified not yet available)", memoryPeakBytes: peak, diskDeltaBytes, leftoversAfterRemove: { containers: 0, volumes: 0, networks: 0, images: 0 } });
      }
      for (const env of ["a", "b"] as const) {
        assert.equal((await ae.run(["remove", ids[env], "--data", "--json"], p.trees[env])).code, 0);
        const left = await listResources(ae.engine, { owned: true, id: ids[env] });
        // Images built for this environment's own Compose project (ae-<project>-<slot>-<service>).
        const imgs = projects[env] ? (await ae.engine.run(["image", "ls", "-q", "--filter", `reference=${projects[env]}-*`])).stdout.split(/\s+/).filter(Boolean).length : 0;
        const rec = [...records].reverse().find((r) => r.profile === name && r.pair === pair && r.env === env) as RunRecord;
        rec.leftoversAfterRemove = { containers: left.filter((r) => r.kind === "container").length, volumes: left.filter((r) => r.kind === "volume").length, networks: left.filter((r) => r.kind === "network").length, images: imgs };
      }
    }
  }
  fs.writeFileSync(OUT as string, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  t.diagnostic(JSON.stringify(summarize(records), null, 2));
});
