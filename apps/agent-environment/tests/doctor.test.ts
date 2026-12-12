// `doctor`: what keeps two environments from running side by side.
// Fixtures: tests/fixtures/shop, doctor-vars, doctor-clean (fake).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { doctor, doctorText } from "../src/doctor.js";
import { copyFixture, FIXTURES, json, run, snapshotFiles, tempDir, tempHome } from "./helpers.js";

const rows = (out: any): [string, number, string | undefined][] => out.findings.map((f: any) => [path.basename(f.file) + ":" + f.check, f.line, f.service]);

test("the shop-api fixture: exactly the rows present, with their lines, sorted", (t) => {
  const root = copyFixture(t, "shop");
  const api = path.join(root, "shop-api");
  const r = run(tempHome(t), ["doctor", "--json", "--repo", api], { cwd: root });
  const out = json(r);
  assert.equal(r.status, 1);
  assert.equal(out.contract, 1);
  assert.equal(out.ok, false);
  assert.deepEqual(out.files, [path.join(api, "compose.yaml"), path.join(api, "docker", "compose.override.yaml")]);
  assert.deepEqual(rows(out), [
    ["compose.yaml:container-name", 5, "api"],
    ["compose.yaml:published-port", 7, "api"],
    ["compose.yaml:absolute-host-path", 15, "api"],
    ["compose.yaml:published-port", 26, "db"],
    ["compose.yaml:privileged", 34, "maps-api"],
    ["compose.yaml:external-network", 41, undefined],
  ]);
  assert.ok(out.findings.every((f: any) => f.file === path.join(api, "compose.yaml") && typeof f.detail === "string" && f.detail.length > 0));
  assert.ok(!("service" in out.findings[5]));
  assert.match(out.findings[0].detail, /"shop-api"/);
  assert.match(out.findings[0].detail, /container_name/);
});

test("the shop-api variables all have a template key or a default: no variable finding", (t) => {
  const root = copyFixture(t, "shop");
  const out = json(run(tempHome(t), ["doctor", "--json", "--repo", path.join(root, "shop-api")], { cwd: root }));
  assert.ok(!out.findings.some((f: any) => f.check === "variable-without-source"));
});

test("two repositories: files and findings of both, shop-web's port included", (t) => {
  const root = copyFixture(t, "shop");
  const out = json(run(tempHome(t), ["doctor", "--json", "--repo", path.join(root, "shop-web"), "--repo", path.join(root, "shop-api")], { cwd: root }));
  const web = path.join(root, "shop-web", "compose.yaml");
  assert.ok(out.findings.some((f: any) => f.file === web && f.check === "published-port" && f.line === 7 && f.service === "web"));
  assert.ok(out.files.includes(web));
});

test("a clean fixture: exit 0, ok, no findings, and the text says so", (t) => {
  const dir = copyFixture(t, "doctor-clean");
  const r = run(tempHome(t), ["doctor", "--json", "--repo", dir], { cwd: dir });
  assert.equal(r.status, 0);
  const out = json(r);
  assert.equal(out.ok, true);
  assert.deepEqual(out.findings, []);
  const text = run(tempHome(t), ["doctor", "--repo", dir], { cwd: dir });
  assert.equal(text.status, 0);
  assert.match(text.stdout, /doctor: 1 file\(s\), 0 finding\(s\)/);
});

test("a variable without a default is a finding unless a template names it; one per name per file", (t) => {
  const root = copyFixture(t, "doctor-vars");
  const repo = path.join(root, "repo");
  const out = json(run(tempHome(t), ["doctor", "--json", "--repo", repo], { cwd: root }));
  const v = out.findings.filter((f: any) => f.check === "variable-without-source");
  assert.deepEqual(v.map((f: any) => f.line), [7, 10, 11]);
  assert.ok(v[0].detail.includes("NO_SOURCE"));
  assert.ok(v[1].detail.includes("COVERED_BY_MANIFEST"));
  assert.ok(v[2].detail.includes("WHEN_OFF_KEY"));
  assert.ok(!v.some((f: any) => f.detail.includes("HAS_TEMPLATE") || f.detail.includes("WITH_DEFAULT")));
});

test("with a manifest, only secrets.keys and the templates `values` declares cover a variable (not when_off keys); the manifest's compose files are read", (t) => {
  const root = copyFixture(t, "doctor-vars");
  const viaCwd = run(tempHome(t), ["doctor", "--json"], { cwd: root });
  const out = json(viaCwd);
  assert.deepEqual(out.files, [path.join(root, "repo", "compose.yaml")]);
  // The manifest declares no `values`: HAS_TEMPLATE has no source here, and WHEN_OFF_KEY never does while its part is on.
  assert.deepEqual(out.findings.map((f: any) => f.line), [6, 7, 11]);
  assert.ok(out.findings[0].detail.includes("HAS_TEMPLATE"));
  assert.ok(out.findings[1].detail.includes("NO_SOURCE"));
  assert.ok(out.findings[2].detail.includes("WHEN_OFF_KEY"));
  assert.ok(!out.findings.some((f: any) => f.detail.includes("COVERED_BY_MANIFEST")));
  const viaFlag = json(run(tempHome(t), ["doctor", "--json", "--manifest", path.join(root, "agent-environment.yml")], { cwd: tempDir(t) }));
  assert.deepEqual(viaFlag.findings, out.findings);
});

test("a manifest run reads the manifest's compose files, not every file of the repository", (t) => {
  const root = copyFixture(t, "shop");
  const api = path.join(root, "shop-api");
  fs.writeFileSync(path.join(api, "agent-environment.yml"), "schema: 1\nname: shop\nenvironment:\n  repositories:\n    api: .\n    web: ../shop-web\n  compose:\n    - api:compose.yaml\n    - web:compose.yaml\n  parts:\n    api:\n      repository: api\n      services: [api]\n    web:\n      repository: web\n      services: [web]\n  entry:\n    routes:\n      /: web:5173\n  secrets:\n    from: main-checkout\n    keys: []\n  data:\n    class: synthetic\n");
  const out = json(run(tempHome(t), ["doctor", "--json"], { cwd: api }));
  assert.deepEqual(out.files, [path.join(api, "compose.yaml"), path.join(root, "shop-web", "compose.yaml")]);
  assert.equal(out.findings.filter((f: any) => f.file.endsWith("compose.yaml") && f.file.includes("shop-web")).length, 1);
});

test("CRLF copies give the same findings", (t) => {
  const root = copyFixture(t, "doctor-vars");
  const lfOut = json(run(tempHome(t), ["doctor", "--json", "--repo", path.join(root, "repo")], { cwd: root }));
  const crlf = copyFixture(t, "doctor-vars");
  for (const f of [path.join(crlf, "repo", "compose.yaml"), path.join(crlf, "repo", ".env.example")]) fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/\r?\n/g, "\r\n"));
  const crOut = json(run(tempHome(t), ["doctor", "--json", "--repo", path.join(crlf, "repo")], { cwd: crlf }));
  const strip = (o: any): unknown => o.findings.map((f: any) => [f.check, f.line, f.service, f.detail]);
  assert.deepEqual(strip(crOut), strip(lfOut));
  const shop = copyFixture(t, "shop");
  const f = path.join(shop, "shop-api", "compose.yaml");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/\r?\n/g, "\r\n"));
  const a = json(run(tempHome(t), ["doctor", "--json", "--repo", path.join(shop, "shop-api")], { cwd: shop }));
  assert.deepEqual(rows(a), [
    ["compose.yaml:container-name", 5, "api"],
    ["compose.yaml:published-port", 7, "api"],
    ["compose.yaml:absolute-host-path", 15, "api"],
    ["compose.yaml:published-port", 26, "db"],
    ["compose.yaml:privileged", 34, "maps-api"],
    ["compose.yaml:external-network", 41, undefined],
  ]);
});

test("a Compose file that does not parse, and a manifest compose file that is missing, are refused with exit 2", (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "compose.yaml"), "services:\n  a: [unclosed\n");
  const r = run(tempHome(t), ["doctor", "--json", "--repo", dir], { cwd: dir });
  assert.equal(r.status, 2);
  assert.match(json(r).error.message, /compose\.yaml/);
  const root = copyFixture(t, "doctor-vars");
  fs.rmSync(path.join(root, "repo", "compose.yaml"));
  const m = run(tempHome(t), ["doctor", "--json"], { cwd: root });
  assert.equal(m.status, 2);
  assert.match(json(m).error.message, /compose\.yaml/);
});

test("doctor changes nothing: fixture copy unchanged, no home created", (t) => {
  const root = copyFixture(t, "shop");
  const before = snapshotFiles(root);
  const home = tempHome(t);
  run(home, ["doctor", "--repo", path.join(root, "shop-api")], { cwd: root });
  assert.deepEqual(snapshotFiles(root), before);
  assert.equal(fs.existsSync(home), false);
});

test("doctor() and doctorText(): one line per finding, then a summary; the source has no child_process", () => {
  const api = path.join(FIXTURES, "shop", "shop-api");
  const r = doctor({ cwd: api, repos: [api] });
  const text = doctorText(r);
  const lines = text.trimEnd().split("\n");
  assert.equal(lines.length, r.findings.length + 1);
  assert.ok(lines[0]!.startsWith(`container-name: ${path.join(api, "compose.yaml")}:5 (api): `));
  assert.ok(lines.some((l) => l.startsWith("external-network: ") && !l.includes("(")));
  assert.equal(lines.at(-1), `doctor: ${r.files.length} file(s), ${r.findings.length} finding(s)`);
  const src = fs.readFileSync(path.join(FIXTURES, "..", "..", "src", "doctor.ts"), "utf8");
  assert.ok(!/child_process/.test(src));
});

test("a bare container port, or an empty host side, publishes nothing fixed and is no finding", (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "compose.yaml"), 'services:\n  a:\n    image: x\n    ports:\n      - "8080"\n      - "127.0.0.1::9000"\n      - "127.0.0.1:9001:9001"\n      - target: 80\n');
  const out = json(run(tempHome(t), ["doctor", "--json", "--repo", dir], { cwd: dir }));
  assert.deepEqual(out.findings.map((f: any) => [f.check, f.line]), [["published-port", 7]]);
});

// ---- review fixes (cmd-review) ----
test("manifest mode: a template the manifest's `values` declares supplies its keys", (t) => {
  const root = copyFixture(t, "doctor-vars");
  const f = path.join(root, "agent-environment.yml");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("  secrets:", "  values:\n    - template: app:.env.example\n      parts: [app]\n  secrets:"));
  const out = json(run(tempHome(t), ["doctor", "--json"], { cwd: root }));
  assert.deepEqual(out.findings.map((x: any) => x.line), [7, 11]);
  assert.ok(!out.findings.some((x: any) => x.detail.includes("HAS_TEMPLATE")));
});

test("a Compose interpolation default never appears in doctor output", (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "compose.yaml"), 'services:\n  a:\n    image: x\n    container_name: n-${N:-demo-secret-value}\n    ports:\n      - "8080:${PORT:-demo-secret-value}"\n    volumes:\n      - ${HOME:-/opt/demo-secret-value}:/data\n');
  for (const extra of [[], ["--json"]]) {
    const r = run(tempHome(t), ["doctor", "--repo", dir, ...extra], { cwd: dir });
    assert.equal(r.status, 1);
    assert.equal(r.stdout.includes("demo-secret-value"), false, r.stdout);
  }
  const out = json(run(tempHome(t), ["doctor", "--repo", dir, "--json"], { cwd: dir }));
  assert.equal(out.findings.filter((x: any) => x.check === "absolute-host-path").length, 1);
});

test("a manifest compose reference that leaves its repository through a symlink is refused by doctor and a problem for plan", (t) => {
  if (process.platform === "win32") return t.skip("symlinks need privileges on Windows");
  const root = tempDir(t);
  const repo = path.join(root, "repo");
  const other = path.join(root, "other");
  fs.mkdirSync(repo);
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "compose.yaml"), "services:\n  a:\n    image: x\n    container_name: fixed\n");
  fs.symlinkSync(other, path.join(repo, "docker"));
  fs.writeFileSync(
    path.join(repo, "agent-environment.yml"),
    "schema: 1\nname: shop\nenvironment:\n  repositories:\n    api: .\n  compose:\n    - api:docker/compose.yaml\n  parts:\n    api: { repository: api, services: [a] }\n",
  );
  const d = run(tempHome(t), ["doctor", "--json"], { cwd: repo });
  assert.equal(d.status, 2, d.stdout);
  assert.match(json(d).error.message, /outside/);
  const p = json(run(tempHome(t), ["plan", "--json"], { cwd: repo }));
  assert.ok(p.problems.some((x: { key: string; message: string }) => x.key === "environment.compose[0]" && /outside/.test(x.message)), JSON.stringify(p.problems));
});
