// Which product a tag releases, and the refusal to build one product under the
// other's identifiers.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = (name, ...args) => spawnSync(process.execPath, [path.join(ROOT, "scripts", name), ...args], { encoding: "utf8" });

test("a tag names its product and version", () => {
  const r = script("release-target.mjs", "switch-v2.15.0");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split("\n"), ["tag=switch-v2.15.0", "module=agent-switch", "product=Agent Switch", "version=2.15.0"]);
  assert.match(script("release-target.mjs", "nexus-v3.0.0-rc.1").stdout, /module=agent-nexus\nproduct=Agent Nexus\nversion=3\.0\.0-rc\.1/);
});

for (const tag of ["2.14.3", "legacy/switch/2.14.3", "switch-2.0.0", "switch-v2.0", "nexus-v1.0.0; rm -rf /", "switch-v1.0.0\nmodule=agent-nexus", ""]) {
  test(`the tag ${JSON.stringify(tag)} releases nothing`, () => {
    const r = script("release-target.mjs", tag);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
  });
}

test("both modules carry their own identity", () => {
  const r = script("check-identity.mjs");
  assert.equal(r.status, 0, r.stderr);
});

function copyIdentityFiles() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "identity-"));
  for (const m of ["agent-switch", "agent-nexus"]) {
    for (const file of ["package.json", "gui/src-tauri/tauri.conf.json"]) {
      const to = path.join(root, "apps", m, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(ROOT, "apps", m, file), to);
    }
  }
  return root;
}

function edit(root, file, change) {
  const p = path.join(root, file);
  const json = JSON.parse(fs.readFileSync(p, "utf8"));
  change(json);
  fs.writeFileSync(p, JSON.stringify(json, null, 2));
}

test("a Nexus build under Switch's bundle id is refused", () => {
  const root = copyIdentityFiles();
  edit(root, "apps/agent-nexus/gui/src-tauri/tauri.conf.json", (c) => (c.identifier = "com.event4u.agent-switch"));
  const r = script("check-identity.mjs", "agent-nexus", "--root", root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /agent-nexus.*identifier.*com\.event4u\.agent-switch/);
});

test("a Nexus package under Switch's npm name is refused", () => {
  const root = copyIdentityFiles();
  edit(root, "apps/agent-nexus/package.json", (p) => (p.name = "@event4u/agent-switch"));
  const r = script("check-identity.mjs", "agent-nexus", "--root", root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /agent-nexus.*name.*@event4u\/agent-switch/);
});

test("a version that differs from the tag is refused", () => {
  const r = script("check-identity.mjs", "agent-switch", "--version", "0.0.1");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /version/);
});

test("an unknown module is refused", () => {
  assert.equal(script("check-identity.mjs", "agent-other").status, 1);
});

for (const [module, prefix] of [
  ["agent-switch", "switch-v"],
  ["agent-nexus", "nexus-v"],
]) {
  test(`${module}'s release helper tags its own channel`, () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, "apps", module, "scripts", "release.mjs"), "9.9.9", "--dry-run"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`tag ${prefix}9\\.9\\.9`));
  });
}

test("the release gate of agent-config's dispatch workflows lets a dry run through and refuses a real one while AC releases elsewhere", () => {
  const gate = (dry) => spawnSync(process.execPath, [path.join(ROOT, "scripts", "release-gate.mjs"), "agent-config"], { encoding: "utf8", env: { ...process.env, DRY_RUN: dry } });
  assert.equal(gate("true").status, 0);
  const real = gate("false");
  assert.equal(real.status, 1);
  assert.match(real.stderr, /released from event4u-app\/agent-config/);
  assert.equal(spawnSync(process.execPath, [path.join(ROOT, "scripts", "release-gate.mjs"), "nope"], { encoding: "utf8" }).status, 1);
});

// Agent Space has no public version before its name is checked (roadmap
// road-to-a-memory-that-travels-with-its-owner, E6): its tag releases nothing.
test("a product the registry holds back is refused by the tag and by the release gate", () => {
  const r = script("release-target.mjs", "space-v0.1.0");
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /agent-space is not released yet: .*E6/);
  const real = spawnSync(process.execPath, [path.join(ROOT, "scripts", "release-gate.mjs"), "agent-space"], { encoding: "utf8", env: { ...process.env, DRY_RUN: "false" } });
  assert.equal(real.status, 1);
  assert.match(real.stderr, /agent-space is not released yet/);
});
