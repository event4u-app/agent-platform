// plan, doctor and init find the environment repository's file from inside a member
// (environment-repository roadmap 4.2; ported from PR #139 onto this implementation's
// manifest, whose keys are the file's environment section). The fixture's main checkout
// `shop` is the member `api` of an environment repository at the fixture's root.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { MANIFEST_FILE, parseManifest, parseProjectFile } from "../src/manifest.js";
import { cli, fixture, type Fixture, MANIFEST, SECRET } from "./helpers.js";

const PROJECT = `# the project\r
schema: 1
name: shop
project:
  main: api
  members:
    api:
      path: shop
`;

/** MANIFEST as an environment section: no version or project, the files read from the member api. */
const ENVIRONMENT = `environment:\n${MANIFEST.split("\n")
  .filter((l) => !/^(version|project):/.test(l))
  .join("\n")
  .replace("compose:\n  files: [compose.yml]", "compose:\n  repository: api\n  files: [compose.yml]")
  .replace("    template: .env.example", "    repository: api\n    template: .env.example")
  .split("\n")
  .map((l) => (l === "" ? l : `  ${l}`))
  .join("\n")}`;

type T = { after: (fn: () => void) => void };

/** The fixture with its root as the environment repository holding `text` (none: no file); the checkout's own manifest removed. */
function envRepo(t: T, text?: string): Fixture & { file: string } {
  const f = fixture(t);
  fs.rmSync(path.join(f.main, MANIFEST_FILE));
  const file = path.join(f.root, MANIFEST_FILE);
  if (text !== undefined) fs.writeFileSync(file, text);
  return { ...f, file };
}

test("the environment section is the manifest: it parses, and takes the member as its main repository", (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  const m = parseManifest(fs.readFileSync(s.file, "utf8"), s.file);
  assert.equal(m.project, "shop");
  assert.deepEqual(m.repositories, { api: { path: s.main, main: true, role: "required" } });
  assert.equal(m.projectSection?.main, "api");
});

test("plan from deep inside a member reads the environment repository's manifest", async (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  const r = await cli(s, ["plan", "--json"], { cwd: path.join(s.main, "api") });
  assert.equal(r.code, 0, r.stderr);
  const p = r.json().plan;
  assert.equal(p.manifest, s.file);
  assert.deepEqual(p.parts, [{ repository: "api", dir: s.main, source: "main", role: "required" }]);
});

test("a manifest nearer the folder wins over the environment repository above; --manifest wins over both", async (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  fs.writeFileSync(path.join(s.main, MANIFEST_FILE), MANIFEST);
  assert.equal((await cli(s, ["plan", "--json"])).json().plan.manifest, path.join(s.main, MANIFEST_FILE));
  fs.rmSync(path.join(s.main, MANIFEST_FILE));
  const other = path.join(s.root, "other.yml");
  fs.writeFileSync(other, MANIFEST.replace("project: shop", "project: other"));
  const r = await cli(s, ["plan", "--manifest", other, "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json().plan.manifest, other);
});

test("a project-only file above is refused for plan with the hint; doctor names it and reads the engine only", async (t) => {
  const s = envRepo(t, PROJECT);
  const plan = await cli(s, ["plan", "--json"]);
  assert.equal(plan.code, 2);
  assert.match(plan.json().error.message, /has only a project section .*agent-environment init proposes/);
  const doctor = await cli(s, ["doctor", "--json"]);
  assert.equal(doctor.json().manifest, null);
  assert.match((await cli(s, ["doctor"])).stdout, /has only a project section/);
});

test("init without --out targets the environment repository and appends to a project-only file", async (t) => {
  const s = envRepo(t, PROJECT);
  const before = fs.readFileSync(s.file);
  const r = await cli(s, ["init", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const j = r.json();
  assert.equal(j.file, s.file);
  assert.equal(j.appended, true);
  assert.equal(j.written, true);
  assert.equal(j.project, "shop");
  const after = fs.readFileSync(s.file);
  assert.ok(after.subarray(0, before.length).equals(before), "the existing text stays byte for byte");
  const parsed = parseProjectFile(after.toString("utf8"), s.root);
  assert.deepEqual(parsed.errors, []);
  assert.ok(parsed.file?.project && parsed.file.environment);
  assert.equal(parsed.file.environment.repositories.main?.path, s.main);
  assert.deepEqual(fs.readdirSync(s.root).filter((n) => n.endsWith(".tmp")), []);
  const plan = await cli(s, ["plan", "--json"]);
  assert.equal(plan.code, 0, plan.stderr);
  assert.equal(plan.json().plan.manifest, s.file);
});

test("init appends to the project-only file of an environment repository beside the main checkout too", async (t) => {
  const f = fixture(t);
  fs.rmSync(path.join(f.main, MANIFEST_FILE));
  const beside = path.join(f.root, "shop-environment");
  fs.mkdirSync(beside);
  const file = path.join(beside, MANIFEST_FILE);
  fs.writeFileSync(file, "schema: 1\nname: shop\nproject:\n  members:\n    api: { path: ../shop }\n");
  const j = (await cli(f, ["init", "--json"])).json();
  assert.equal(j.file, file);
  assert.equal(j.appended, true);
  assert.equal(parseManifest(fs.readFileSync(file, "utf8"), file).repositories.main?.path, f.main);
});

test("init never replaces a file with a project section, also not with --force, and leaves it", async (t) => {
  const s = envRepo(t, PROJECT + ENVIRONMENT);
  const before = fs.readFileSync(s.file);
  for (const args of [["init", "--json"], ["init", "--force", "--json"]]) {
    const r = await cli(s, args);
    assert.equal(r.code, 2);
    assert.match(r.json().error.message, /holds the project section/);
  }
  assert.ok(fs.readFileSync(s.file).equals(before));
});

test("init --print shows the proposal and changes nothing", async (t) => {
  const s = envRepo(t, PROJECT);
  const before = fs.readFileSync(s.file);
  const r = await cli(s, ["init", "--print", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json().written, false);
  assert.equal(r.json().file, s.file);
  assert.ok(fs.readFileSync(s.file).equals(before));
});

test("an append the secret guard refuses writes nothing (exit 4)", async (t) => {
  const s = envRepo(t, `${PROJECT}# ${SECRET}\n`);
  const before = fs.readFileSync(s.file);
  const r = await cli(s, ["init", "--json"]);
  assert.equal(r.code, 4, r.stdout);
  assert.ok(fs.readFileSync(s.file).equals(before));
  assert.deepEqual(fs.readdirSync(s.root).filter((n) => n.endsWith(".tmp")), []);
});

test("review 6: a symlinked agent-environment.yml is refused, in the append and the create path, and the link survives", async (t) => {
  const s = envRepo(t);
  const real = path.join(s.root, "real.yml");
  fs.writeFileSync(real, PROJECT);
  try {
    fs.symlinkSync(real, s.file, "file");
  } catch {
    t.skip("symlinks need a privilege here (Windows without developer mode)");
    return;
  }
  const before = fs.readFileSync(real);
  const r = await cli(s, ["init", "--out", s.root, "--json"]);
  assert.equal(r.code, 2);
  assert.match(r.json().error.message, /is a symlink; init never replaces a link/);
  assert.ok(fs.lstatSync(s.file).isSymbolicLink());
  assert.ok(fs.readFileSync(real).equals(before));
  fs.rmSync(s.file);
  fs.symlinkSync(path.join(s.root, "dangling.yml"), s.file, "file");
  const r2 = await cli(s, ["init", "--out", s.root, "--force", "--json"]);
  assert.equal(r2.code, 2);
  assert.match(r2.json().error.message, /is a symlink; init never replaces a link/);
  assert.ok(!fs.existsSync(path.join(s.root, "dangling.yml")));
});
