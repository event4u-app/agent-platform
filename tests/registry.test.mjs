// The product registry (scripts/products.mjs) is the one place a product is
// declared: identity, release tags and test isolation read it, so a third
// product joins by an entry, not by editing the scripts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { PRODUCTS, presentProducts } from "../scripts/products.mjs";
import { THIRD, plant, rootWithThirdProduct } from "./fixtures/third-product.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const KINDS = new Set(["tauri", "cli"]);
const TAURI_ONLY = ["bundleId", "productName"];

test("every entry names its kind, folder, tag prefix and package, and Tauri fields only for Tauri", () => {
  for (const [module, p] of Object.entries({ ...PRODUCTS, ...THIRD })) {
    assert.ok(KINDS.has(p.kind), `${module}: kind ${p.kind}`);
    assert.equal(p.dir, `apps/${module}`, `${module}: dir`);
    assert.match(p.tagPrefix, /^[a-z]+-v$/, `${module}: tagPrefix`);
    assert.match(p.npm, /^@event4u\/[a-z-]+$/, `${module}: npm`);
    for (const field of TAURI_ONLY) {
      if (p.kind === "tauri") assert.equal(typeof p[field], "string", `${module}: ${field}`);
      else assert.equal(p[field], undefined, `${module}: ${field} belongs to Tauri products only`);
    }
    const iso = p.isolation;
    assert.ok(Array.isArray(iso?.stripEnv) && iso.stripEnv.length > 0, `${module}: isolation.stripEnv`);
    assert.equal(typeof iso.stateEnv, "object", `${module}: isolation.stateEnv`);
    assert.ok(Array.isArray(iso.socketEnv), `${module}: isolation.socketEnv`);
    assert.ok(Array.isArray(iso.services?.launchd) && Array.isArray(iso.services?.systemd), `${module}: isolation.services`);
  }
});

test("no two products share a tag prefix, package name or bundle id", () => {
  for (const field of ["tagPrefix", "npm", "bundleId"]) {
    const values = Object.values(PRODUCTS).map((p) => p[field]).filter(Boolean);
    assert.equal(new Set(values).size, values.length, field);
  }
  const prefixes = Object.values(PRODUCTS).map((p) => p.tagPrefix);
  for (const a of prefixes) for (const b of prefixes) if (a !== b) assert.ok(!a.startsWith(b), `${a} starts with ${b}`);
});

test("the real products keep their kinds", () => {
  assert.equal(PRODUCTS["agent-switch"].kind, "tauri");
  assert.equal(PRODUCTS["agent-nexus"].kind, "tauri");
  assert.equal(PRODUCTS["agent-config"].kind, "cli");
});

test("an imported product registered before its folder exists is skipped by identity and boundaries, with a note", () => {
  const root = copyRealIdentity(rootWithThirdProduct());
  fs.appendFileSync(path.join(root, "scripts", "products.mjs"), 'PRODUCTS["agent-fixture"] = { ...PRODUCTS["agent-fixture"], importedFrom: "event4u-app/agent-fixture" };\n');
  plant(root, Object.fromEntries(Object.values(presentProducts(PRODUCTS, ROOT).present).map((p) => [`${p.dir}/src/index.ts`, "export {};\n"])));
  for (const script of ["check-identity.mjs", "check-boundaries.mjs"]) {
    const r = scriptIn(root, script, "--root", root);
    assert.equal(r.status, 0, `${script}: ${r.stderr}`);
    assert.match(r.stdout, /skipped agent-fixture: apps\/agent-fixture does not exist yet/, script);
    assert.doesNotMatch(r.stdout, /ok: .*agent-fixture/, script);
  }
  const named = scriptIn(root, "check-identity.mjs", "agent-fixture", "--root", root);
  assert.equal(named.status, 1, "a release names its product: a missing folder is an error then");
  assert.match(named.stderr, /agent-fixture: apps\/agent-fixture does not exist/);
});

test("agent-config's tag is refused here while its own repository releases it", () => {
  const r = scriptIn(ROOT, "release-target.mjs", "config-v20.11.0");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /agent-config is released from event4u-app\/agent-config/);
});

const scriptIn = (root, name, ...args) => spawnSync(process.execPath, [path.join(root, "scripts", name), ...args], { encoding: "utf8" });

function copyRealIdentity(root) {
  for (const p of Object.values(presentProducts(PRODUCTS, ROOT).present)) {
    for (const file of p.kind === "tauri" ? ["package.json", "gui/src-tauri/tauri.conf.json"] : ["package.json"]) {
      const to = path.join(root, p.dir, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(ROOT, p.dir, file), to);
    }
  }
  return root;
}

test("a third cli product passes identity with no script change, from package.json alone", () => {
  const root = copyRealIdentity(rootWithThirdProduct());
  plant(root, { "apps/agent-fixture/package.json": '{"name":"@event4u/agent-fixture","version":"1.2.3"}\n' });
  const all = scriptIn(root, "check-identity.mjs", "--root", root);
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /agent-fixture/);
  assert.equal(scriptIn(root, "check-identity.mjs", "agent-fixture", "--version", "1.2.3", "--root", root).status, 0);
});

test("a third cli product under another product's package name or version is refused", () => {
  const root = copyRealIdentity(rootWithThirdProduct());
  plant(root, { "apps/agent-fixture/package.json": '{"name":"@event4u/agent-nexus","version":"1.2.3"}\n' });
  const named = scriptIn(root, "check-identity.mjs", "agent-fixture", "--root", root);
  assert.equal(named.status, 1);
  assert.match(named.stderr, /agent-fixture: package name is @event4u\/agent-nexus/);
  plant(root, { "apps/agent-fixture/package.json": '{"name":"@event4u/agent-fixture","version":"1.2.3"}\n' });
  const versioned = scriptIn(root, "check-identity.mjs", "agent-fixture", "--version", "2.0.0", "--root", root);
  assert.equal(versioned.status, 1);
  assert.match(versioned.stderr, /package version/);
});

test("a third cli product's tag releases it with no script change", () => {
  const root = rootWithThirdProduct();
  const r = scriptIn(root, "release-target.mjs", "fixture-v0.4.0");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split("\n"), ["tag=fixture-v0.4.0", "module=agent-fixture", "product=Agent Fixture", "version=0.4.0"]);
  const refused = scriptIn(root, "release-target.mjs", "fixture-0.4.0");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /fixture-vX\.Y\.Z/, "the refusal names the new prefix");
});

test("the refusal names every registered prefix", () => {
  const r = scriptIn(ROOT, "release-target.mjs", "v1.0.0");
  assert.equal(r.status, 1);
  for (const p of Object.values(PRODUCTS)) assert.ok(r.stderr.includes(`${p.tagPrefix}X.Y.Z`), r.stderr);
});

test("a third product's isolation is declared in the registry, not in the runner", () => {
  const root = rootWithThirdProduct();
  const r = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "test-isolated.mjs"), "--", process.execPath, "-e", "console.log(JSON.stringify({home:require('node:os').homedir(),state:process.env.AGENT_FIXTURE_HOME,leak:process.env.AGENT_FIXTURE_TOKEN??null,switch:process.env.AGENT_SWITCH_HOME}))"],
    { encoding: "utf8", env: { ...process.env, AGENT_FIXTURE_TOKEN: "/real/fixture", AGENT_FIXTURE_HOME: "/real/home" } },
  );
  assert.equal(r.status, 0, r.stderr);
  const seen = JSON.parse(r.stdout.trim().split("\n")[0]);
  assert.notEqual(seen.home, os.userInfo().homedir);
  assert.equal(seen.state, path.join(seen.home, ".agent-fixture"));
  assert.equal(seen.leak, null);
  assert.equal(seen.switch, path.join(seen.home, ".agent-switch"), "the real products stay isolated as before");
});
