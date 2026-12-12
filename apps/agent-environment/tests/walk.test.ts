// plan, doctor and init find the environment repository's file from inside a member (environment-repository roadmap 4.2).
// Fixtures: tests/fixtures/shop (fake) copied into <temp>/shop-environment, a `.git` folder in each member.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { doctor } from "../src/doctor.js";
import { init } from "../src/init.js";
import { MANIFEST_FILE, parseProjectFile } from "../src/manifest.js";
import { plan } from "../src/plan.js";
import { copyFixture, FIXTURES, json, run, tempDir, tempHome } from "./helpers.js";

const PROJECT = `# the project\r
schema: 1
name: shop
project:
  main: api
  members:
    api:
      path: shop-api
    web:
      path: shop-web
`;

const ENVIRONMENT = `environment:
  compose:
    - api:compose.yaml
    - web:compose.yaml
  parts:
    api:
      repository: api
      services: [api, worker, db, maps-api]
    web:
      repository: web
      services: [web]
  entry:
    routes:
      /: web:5173
`;

type T = { after: (fn: () => void) => void };

/** <temp>/shop-environment with the two shop members, each a fake checkout, and `text` as its manifest (none: no file). */
function envRepo(t: T, text?: string): { dir: string; file: string; api: string; web: string; home: string } {
  const dir = path.join(tempDir(t), "shop-environment");
  fs.mkdirSync(dir);
  fs.cpSync(path.join(FIXTURES, "shop", "shop-api"), path.join(dir, "shop-api"), { recursive: true });
  fs.cpSync(path.join(FIXTURES, "shop", "shop-web"), path.join(dir, "shop-web"), { recursive: true });
  for (const m of ["shop-api", "shop-web"]) fs.mkdirSync(path.join(dir, m, ".git"));
  const file = path.join(dir, MANIFEST_FILE);
  if (text !== undefined) fs.writeFileSync(file, text);
  return { dir, file, api: path.join(dir, "shop-api"), web: path.join(dir, "shop-web"), home: tempHome(t) };
}

const planIn = (home: string, cwd: string, manifest?: string) => plan({ env: { EVENT4U_ENVIRONMENT_HOME: home } as never, cwd, ...(manifest ? { manifest } : {}), tree: "main", treeDirs: {}, switches: {} });
const passing = (store: string) => ({ ok: true as const, store });
const initIn = (home: string, cwd: string, extra: Record<string, unknown> = {}) =>
  init({ env: { EVENT4U_ENVIRONMENT_HOME: home } as never, cwd, repos: [], write: true, guard: passing, falsePositive: [], ...extra } as never);

test("plan from deep inside a member reads the environment repository's manifest", (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  const r = planIn(s.home, path.join(s.api, "docker"));
  assert.equal(r.manifest, s.file);
  assert.equal(r.environment.length > 0, true);
  assert.deepEqual(r.parts.map((p) => p.name), ["api", "web"]);
});

test("plan through the CLI with --json from inside a member", (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  const r = run(s.home, ["plan", "--json"], { cwd: s.web });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(json(r).manifest, s.file);
});

test("doctor from inside a member reads the compose files the manifest names", (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  const r = doctor({ cwd: path.join(s.api, "docker"), repos: [] });
  assert.deepEqual(r.files, [path.join(s.api, "compose.yaml"), path.join(s.web, "compose.yaml")]);
});

test("without an environment repository plan and doctor behave as before", (t) => {
  const s = envRepo(t);
  assert.throws(() => planIn(s.home, s.api), (e: { exit?: number; message: string }) => e.exit === 1 && /no agent-environment\.yml at /.test(e.message));
  const r = doctor({ cwd: s.api, repos: [] });
  assert.deepEqual(r.files, [path.join(s.api, "compose.yaml"), path.join(s.api, "docker", "compose.override.yaml")]);
});

test("a project-only file above is refused for plan with the hint", (t) => {
  const s = envRepo(t, PROJECT);
  assert.throws(() => planIn(s.home, s.api), (e: { exit?: number; message: string }) => e.exit === 2 && /has only a project section; agent-environment init proposes the environment section/.test(e.message));
  // doctor does not use a project-only file: it reads the folder's own Compose files
  assert.equal(doctor({ cwd: s.api, repos: [] }).files[0], path.join(s.api, "compose.yaml"));
});

test("an explicit manifest wins over the environment repository", (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  const other = path.join(tempDir(t), "other");
  fs.mkdirSync(other);
  fs.cpSync(s.api, path.join(other, "shop-api"), { recursive: true });
  fs.cpSync(s.web, path.join(other, "shop-web"), { recursive: true });
  fs.writeFileSync(path.join(other, MANIFEST_FILE), PROJECT + ENVIRONMENT);
  assert.equal(planIn(s.home, s.api, path.join(other, MANIFEST_FILE)).manifest, path.join(other, MANIFEST_FILE));
});

test("a manifest in the current folder wins over the environment repository above", (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  fs.writeFileSync(path.join(s.api, MANIFEST_FILE), `schema: 1\nname: local\nenvironment:\n  repositories:\n    api: .\n  compose:\n    - api:compose.yaml\n  parts:\n    api:\n      repository: api\n      services: [api]\n  entry:\n    routes:\n      /: api:8080\n`);
  assert.equal(planIn(s.home, s.api).manifest, path.join(s.api, MANIFEST_FILE));
});

test("init without --into targets the environment repository and appends to a project-only file", (t) => {
  const s = envRepo(t, PROJECT);
  const before = fs.readFileSync(s.file);
  const r = initIn(s.home, s.api, { repos: [{ role: "api", dir: s.api }, { role: "web", dir: s.web }] });
  assert.equal(r.appended, true);
  assert.equal(r.written, true);
  assert.equal(r.target, s.file);
  assert.equal(r.name, "shop");
  const after = fs.readFileSync(s.file);
  assert.ok(after.subarray(0, before.length).equals(before), "the existing text stays byte for byte");
  const parsed = parseProjectFile(after.toString("utf8"), s.dir);
  assert.deepEqual(parsed.errors, []);
  assert.ok(parsed.file?.project && parsed.file.environment);
  assert.deepEqual(Object.keys(parsed.file.environment.repositories).sort(), ["api", "web"]);
  assert.deepEqual(fs.readdirSync(s.dir).filter((n) => n.endsWith(".tmp")), []);
});

test("init refuses when the file already has an environment section, and leaves it", (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  const before = fs.readFileSync(s.file);
  assert.throws(() => initIn(s.home, s.api, { repos: [{ role: "api", dir: s.api }, { role: "web", dir: s.web }] }), (e: { exit?: number }) => e.exit === 2);
  assert.ok(fs.readFileSync(s.file).equals(before));
});

test("init validates what it appends: a --name that differs from the file's name is refused, nothing written", (t) => {
  const s = envRepo(t, PROJECT);
  const before = fs.readFileSync(s.file);
  assert.throws(() => initIn(s.home, s.api, { name: "other", repos: [{ role: "api", dir: s.api }] }), (e: { exit?: number; message: string }) => e.exit === 2 && /not other/.test(e.message));
  assert.ok(fs.readFileSync(s.file).equals(before));
});

test("init appending to a file whose merged text is invalid is refused, nothing written", (t) => {
  // the proposal names a repository role `api` while the project's members would make a duplicate part reference invalid
  const s = envRepo(t, PROJECT.replace("main: api", "main: nope"));
  const before = fs.readFileSync(s.file);
  assert.throws(() => initIn(s.home, s.api, { repos: [{ role: "api", dir: s.api }] }), (e: { exit?: number }) => e.exit === 2);
  assert.ok(fs.readFileSync(s.file).equals(before));
});

test("init without --write shows the proposal and changes nothing", (t) => {
  const s = envRepo(t, PROJECT);
  const before = fs.readFileSync(s.file);
  const r = initIn(s.home, s.api, { write: false, repos: [{ role: "api", dir: s.api }] });
  assert.equal(r.written, false);
  assert.equal(r.target, s.file);
  assert.ok(fs.readFileSync(s.file).equals(before));
});

test("init with a guard that refuses appends nothing", (t) => {
  const s = envRepo(t, PROJECT);
  const before = fs.readFileSync(s.file);
  const refusing = () => ({ ok: false as const, store: "environment.manifest", reason: "secret-found" as const, findings: [{ rule: "x", kind: "token", line: 1, column: 1, confidence: "high" as const, masked: "<masked>" as const }] });
  assert.throws(() => initIn(s.home, s.api, { guard: refusing, repos: [{ role: "api", dir: s.api }] }), (e: { exit?: number }) => e.exit === 4);
  assert.ok(fs.readFileSync(s.file).equals(before));
});

test("review 5: doctor at the root of a project-only environment repository scans the folder's own Compose files; plan is refused there", (t) => {
  const s = envRepo(t, PROJECT);
  fs.writeFileSync(path.join(s.dir, "compose.yaml"), "services:\n  app:\n    image: x\n    container_name: fixed\n");
  const r = doctor({ cwd: s.dir, repos: [] });
  assert.deepEqual(r.files, [path.join(s.dir, "compose.yaml")]);
  assert.ok(r.findings.some((f) => f.check === "container-name"));
  const cli = run(s.home, ["doctor", "--json"], { cwd: s.dir });
  assert.equal(cli.status, 1, cli.stderr);
  assert.throws(() => planIn(s.home, s.dir), (e: { exit?: number; message: string }) => e.exit === 2 && /has only a project section/.test(e.message));
});
