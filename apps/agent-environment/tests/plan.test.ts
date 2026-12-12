// `plan`: names, slot, port, source per part and clocks; writes nothing.
// Fixture: tests/fixtures/shop (fake), copied before a manifest is written into it.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { plan, planText } from "../src/plan.js";
import { copyFixture, json, run, snapshotFiles, tempDir, tempHome } from "./helpers.js";

const MANIFEST = (extra = "", lifetime = "    maximum: 3d\n    retention: 7d\n", data = "synthetic", port = ""): string => `schema: 1
name: shop
environment:
  repositories:
    api: .
    web: ../shop-web
  compose:
    - api:compose.yaml
    - web:compose.yaml
  parts:
    api:
      repository: api
      services: [api, worker, db]
    web:
      repository: web
      services: [web]
    maps:
      repository: api
      services: [maps-api]
      switch: off
      when_off:
        MAPS_URL: ""${extra}
  entry:
    routes:
      /api/: api:8080
      /: web:5173
${port}  secrets:
    from: main-checkout
    keys: [DB_PASSWORD]
  data:
    class: ${data}
  lifetime:
${lifetime}`;

function setup(t: { after: (fn: () => void) => void }, manifest = MANIFEST()): { root: string; api: string; web: string; home: string; manifest: string } {
  const root = copyFixture(t, "shop");
  const api = path.join(root, "shop-api");
  const web = path.join(root, "shop-web");
  const file = path.join(api, "agent-environment.yml");
  fs.writeFileSync(file, manifest);
  return { root, api, web, home: tempHome(t), manifest: file };
}

const planJson = (home: string, cwd: string, ...args: string[]): { status: number; out: any } => {
  const r = run(home, ["plan", "--json", ...args], { cwd });
  return { status: r.status, out: json(r) };
};

test("tree main: checkouts in development, slot 1, entry port 41001, built-in clocks", (t) => {
  const s = setup(t);
  const { status, out } = planJson(s.home, s.api);
  assert.equal(status, 0);
  assert.equal(out.contract, 1);
  assert.equal(out.environment, "shop@main");
  assert.equal(out.project, "shop");
  assert.equal(out.tree, "main");
  assert.deepEqual(out.slot, { number: 1, reserved: false });
  assert.equal(out.compose_project, "shop-env1");
  assert.deepEqual(out.entry, {
    host: "127.0.0.1",
    port: 41001,
    url: "http://127.0.0.1:41001/",
    routes: [{ path: "/", service: "web", port: 5173 }, { path: "/api/", service: "api", port: 8080 }],
  });
  assert.deepEqual(out.compose_files, [path.join(s.api, "compose.yaml"), path.join(s.web, "compose.yaml")]);
  assert.deepEqual(out.parts.map((p: any) => p.name), ["api", "web", "maps"]);
  assert.deepEqual(out.parts[0], { name: "api", repository: "api", on: true, switch: null, source: { kind: "checkout", dir: s.api }, mode: "development", services: ["api", "worker", "db"] });
  assert.deepEqual(out.parts[2].source, { kind: "checkout", dir: s.api });
  assert.equal(out.parts[2].on, false);
  assert.equal(out.parts[2].switch, "off");
  assert.deepEqual(out.clocks, {
    lifetime: { value: "8h", source: "built-in" },
    retention: { value: "7d", source: "manifest" },
    share: { value: "2h", source: "built-in" },
    warning: { value: "15m", source: "built-in" },
  });
  assert.deepEqual(out.data, { class: "synthetic" });
  assert.deepEqual(out.problems, []);
  assert.equal(out.written, false);
  assert.equal(out.manifest, s.manifest);
});

test("another tree: a .worktrees folder in one repository only gives tree there, built checkout elsewhere", (t) => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.api, ".worktrees", "feature-x"), { recursive: true });
  const { out } = planJson(s.home, s.api, "--tree", "feature-x");
  assert.equal(out.environment, "shop@feature-x");
  assert.deepEqual(out.parts[0].source, { kind: "tree", dir: path.join(s.api, ".worktrees", "feature-x") });
  assert.equal(out.parts[0].mode, "development");
  assert.deepEqual(out.parts[1].source, { kind: "checkout", dir: s.web });
  assert.equal(out.parts[1].mode, "built");
  assert.equal(out.parts[2].source.kind, "tree");
});

test("a .worktrees entry that is a file, or a git branch of that name, is no tree", (t) => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.api, ".worktrees"), { recursive: true });
  fs.writeFileSync(path.join(s.api, ".worktrees", "feature-x"), "not a folder");
  const { out } = planJson(s.home, s.api, "--tree", "feature-x");
  assert.equal(out.parts[0].source.kind, "checkout");
  assert.equal(out.parts[0].mode, "built");
});

test("--tree-dir wins over a worktree and is a flag source in development", (t) => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.web, ".worktrees", "feature-x"), { recursive: true });
  const other = path.join(tempDir(t), "web-copy");
  fs.mkdirSync(other);
  const { out } = planJson(s.home, s.api, "--tree", "feature-x", "--tree-dir", `web=${other}`);
  assert.deepEqual(out.parts[1].source, { kind: "flag", dir: other });
  assert.equal(out.parts[1].mode, "development");
});

test("--tree-dir: unknown part and missing or non-folder directory are refused", (t) => {
  const s = setup(t);
  const file = path.join(s.root, "a-file");
  fs.writeFileSync(file, "x");
  const unknown = planJson(s.home, s.api, "--tree-dir", `ghost=${s.web}`);
  assert.equal(unknown.status, 2);
  assert.match(unknown.out.error.message, /ghost/);
  const missing = planJson(s.home, s.api, "--tree-dir", `web=${path.join(s.root, "nope")}`);
  assert.equal(missing.status, 2);
  const notFolder = planJson(s.home, s.api, "--tree-dir", `web=${file}`);
  assert.equal(notFolder.status, 2);
});

test("--switch turns a switchable part on or off; refusals for unknown, bad value and always-on parts", (t) => {
  const s = setup(t);
  const on = planJson(s.home, s.api, "--switch", "maps=on");
  assert.equal(on.out.parts[2].on, true);
  assert.equal(on.out.parts[2].switch, "off");
  const unknown = planJson(s.home, s.api, "--switch", "ghost=on");
  assert.equal(unknown.status, 2);
  const bad = planJson(s.home, s.api, "--switch", "maps=maybe");
  assert.equal(bad.status, 2);
  const always = planJson(s.home, s.api, "--switch", "api=off");
  assert.equal(always.status, 2);
  assert.match(always.out.error.message, /always runs/);
  const dflt = setup(t, MANIFEST().replace("switch: off", "switch: on"));
  assert.equal(planJson(dflt.home, dflt.api).out.parts[2].on, true);
  assert.equal(planJson(dflt.home, dflt.api, "--switch", "maps=off").out.parts[2].on, false);
});

test("bad tree names are usage errors", (t) => {
  const s = setup(t);
  for (const bad of ["-x", "a/b", "a b", "", ".hidden", "x".repeat(65)]) {
    const r = planJson(s.home, s.api, "--tree", bad);
    assert.equal(r.status, 2, bad);
  }
  assert.equal(planJson(s.home, s.api, "--tree", "Feature_1.x-2").status, 0);
});

test("--for sets the lifetime; past the maximum and `never` are problems, plan still answers", (t) => {
  const s = setup(t);
  const ok = planJson(s.home, s.api, "--for", "2h");
  assert.deepEqual(ok.out.clocks.lifetime, { value: "2h", source: "flag" });
  assert.deepEqual(ok.out.problems, []);
  const past = planJson(s.home, s.api, "--for", "4d");
  assert.equal(past.status, 0);
  assert.deepEqual(past.out.clocks.lifetime, { value: "4d", source: "flag" });
  assert.equal(past.out.problems.length, 1);
  assert.equal(past.out.problems[0].key, "environment.lifetime");
  assert.match(past.out.problems[0].message, /3d/);
  assert.match(past.out.problems[0].message, /person/);
  const never = planJson(s.home, s.api, "--for", "never");
  assert.equal(never.out.clocks.lifetime.value, "never");
  assert.equal(never.out.problems.length, 1);
  assert.match(never.out.problems[0].message, /3d/);
  assert.equal(planJson(s.home, s.api, "--for", "3d").out.problems.length, 0);
  assert.equal(planJson(s.home, s.api, "--for", "soon").status, 2);
  const noMax = setup(t, MANIFEST("", "    retention: 7d\n"));
  assert.deepEqual(planJson(noMax.home, noMax.api, "--for", "never").out.problems, []);
});

test("a manifest default longer than its maximum is a problem; a manifest default is the lifetime", (t) => {
  const s = setup(t, MANIFEST("", "    default: 5d\n    maximum: 3d\n"));
  const { out } = planJson(s.home, s.api);
  assert.deepEqual(out.clocks.lifetime, { value: "5d", source: "manifest" });
  assert.equal(out.problems.length, 1);
  assert.equal(out.problems[0].key, "environment.lifetime");
  assert.deepEqual(out.clocks.retention, { value: "7d", source: "built-in" });
});

test("data class real shortens the built-in share clock; a manifest share wins", (t) => {
  const real = setup(t, MANIFEST("", "    maximum: 3d\n", "real"));
  const { out } = planJson(real.home, real.api);
  assert.deepEqual(out.clocks.share, { value: "30m", source: "built-in" });
  assert.deepEqual(out.data, { class: "real" });
  const own = setup(t, MANIFEST("", "    share: 1h\n", "real"));
  assert.deepEqual(planJson(own.home, own.api).out.clocks.share, { value: "1h", source: "manifest" });
});

test("port_base moves the entry port", (t) => {
  const s = setup(t, MANIFEST("", undefined, "synthetic", "    port_base: 42000\n"));
  const { out } = planJson(s.home, s.api);
  assert.equal(out.entry.port, 42001);
  assert.equal(out.entry.url, "http://127.0.0.1:42001/");
});

test("slots: the held slot is reserved, else the lowest free one, gaps included", (t) => {
  const s = setup(t);
  const slots = path.join(s.home, "slots.json");
  fs.mkdirSync(s.home);
  fs.writeFileSync(slots, JSON.stringify({ schema: 1, slots: { "1": "other@main", "3": "shop@feature-x", "4": "other@x" } }));
  const held = planJson(s.home, s.api, "--tree", "feature-x").out;
  assert.deepEqual(held.slot, { number: 3, reserved: true });
  assert.equal(held.compose_project, "shop-env3");
  assert.equal(held.entry.port, 41003);
  const free = planJson(s.home, s.api).out;
  assert.deepEqual(free.slot, { number: 2, reserved: false });
});

test("an unreadable slots file is a problem and slot 1", (t) => {
  const s = setup(t);
  fs.mkdirSync(s.home);
  fs.writeFileSync(path.join(s.home, "slots.json"), "{not json");
  const { status, out } = planJson(s.home, s.api);
  assert.equal(status, 0);
  assert.deepEqual(out.slot, { number: 1, reserved: false });
  assert.equal(out.problems.length, 1);
  assert.equal(out.problems[0].key, "slots");
});

test("a missing compose file is a problem naming its key", (t) => {
  const s = setup(t);
  fs.rmSync(path.join(s.web, "compose.yaml"));
  const { out } = planJson(s.home, s.api);
  assert.equal(out.problems.length, 1);
  assert.equal(out.problems[0].key, "environment.compose[1]");
});

test("plan writes nothing: the home stays absent and the fixture copy is unchanged", (t) => {
  const s = setup(t);
  const before = snapshotFiles(s.root);
  const r = planJson(s.home, s.api, "--tree", "feature-x", "--for", "4d", "--switch", "maps=on");
  assert.equal(r.status, 0);
  assert.equal(r.out.written, false);
  assert.equal(fs.existsSync(s.home), false);
  assert.deepEqual(snapshotFiles(s.root), before);
});

test("--manifest takes a file or a folder; no manifest is a not-found exit 1", (t) => {
  const s = setup(t);
  assert.equal(planJson(s.home, s.root, "--manifest", s.manifest).status, 0);
  assert.equal(planJson(s.home, s.root, "--manifest", s.api).status, 0);
  assert.equal(planJson(s.home, s.root).status, 1);
});

test("plan() and planText(): readable lines for every fact", (t) => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.api, ".worktrees", "feature-x"), { recursive: true });
  const r = plan({ env: { EVENT4U_ENVIRONMENT_HOME: s.home }, cwd: s.api, tree: "feature-x", treeDirs: {}, for: "4d", switches: { maps: "on" } });
  const text = planText(r);
  for (const needle of ["shop@feature-x", "slot 1", "shop-env1", "http://127.0.0.1:41001/", "tree", "built", "maps", "lifetime", "4d", "flag", "retention", "manifest", "environment.lifetime"]) {
    assert.ok(text.includes(needle), `${needle} in:\n${text}`);
  }
  const lines = text.split("\n");
  assert.ok(lines.some((l) => /^\s*api\b.*on/.test(l)));
  assert.ok(planText(plan({ env: { EVENT4U_ENVIRONMENT_HOME: s.home }, cwd: s.api, tree: "main", treeDirs: {}, switches: {} })).length > 0);
});

// ---- review fixes (cmd-review) ----
const writeManifest = (t: { after: (fn: () => void) => void }): string => {
  const root = copyFixture(t, "shop");
  const api = path.join(root, "shop-api");
  fs.writeFileSync(path.join(api, "agent-environment.yml"), MANIFEST());
  return api;
};

test("--tree-dir comes first for every tree, `main` included", (t) => {
  const api = writeManifest(t);
  const other = tempDir(t);
  const out = json(run(tempHome(t), ["plan", "--json", "--tree", "main", "--tree-dir", `api=${other}`], { cwd: api }));
  const part = out.parts.find((p: any) => p.name === "api");
  assert.deepEqual(part.source, { kind: "flag", dir: other });
  assert.equal(part.mode, "development");
});

test("slots.json: only positive whole-number keys count; others are a problem and ignored", (t) => {
  const api = writeManifest(t);
  const home = tempHome(t);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "slots.json"), JSON.stringify({ slots: { "0": "shop@main", bad: "shop@other", "1.5": "x", "2": "shop@main" } }));
  const out = json(run(home, ["plan", "--json"], { cwd: api }));
  assert.deepEqual(out.slot, { number: 2, reserved: true });
  assert.ok(Number.isInteger(out.entry.port));
  assert.deepEqual(out.problems.filter((p: any) => p.key === "slots").length, 3);
  fs.writeFileSync(path.join(home, "slots.json"), JSON.stringify({ slots: { "0": "shop@main", bad: "x" } }));
  const again = json(run(home, ["plan", "--json"], { cwd: api }));
  assert.deepEqual(again.slot, { number: 1, reserved: false });
  assert.match(again.entry.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
});
