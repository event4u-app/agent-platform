// Agent Switch stands alone: nothing in it reaches into another module, so it
// builds and ships without Agent Nexus.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "check-boundaries.mjs");
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bounds-"));
  const all = {
    "apps/agent-switch/src/index.ts": 'import { a } from "./a.js";\n',
    "apps/agent-switch/src/a.ts": "export const a = 1;\n",
    "apps/agent-switch/package.json": '{"name":"@event4u/agent-switch"}\n',
    "apps/agent-nexus/src/engine.ts": "export const e = 1;\n",
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

test("the real tree keeps Switch independent", () => {
  const r = run();
  assert.equal(r.status, 0, r.stderr);
});

test("a clean tree passes", () => {
  assert.equal(run("--root", tree({})).status, 0);
});

const PLANTED = {
  "a relative import": ['src/b.ts', 'import { e } from "../../agent-nexus/src/engine.js";\n'],
  "a type-only import": ['src/b.ts', 'import type { E } from "../../agent-nexus/src/engine.js";\n'],
  "a dynamic import": ['src/b.ts', 'const e = await import("../../agent-nexus/src/engine.js");\n'],
  "a re-export": ['src/b.ts', 'export * from "../../agent-nexus/src/engine.js";\n'],
  "an import by package name": ['gui/src/b.tsx', 'import { e } from "@event4u/agent-nexus";\n'],
  "a GUI import": ['gui/src/b.tsx', 'import { e } from "../../../agent-nexus/src/engine.js";\n'],
  "a stylesheet import": ['gui/src/b.css', '@import "../../../agent-nexus/gui/src/index.css";\n'],
  "a Rust include": ['gui/src-tauri/src/b.rs', 'include!("../../../../agent-nexus/gui/src-tauri/src/tray.rs");\n'],
  "a tsconfig path": ['tsconfig.json', '{"extends":"../agent-nexus/tsconfig.json"}\n'],
  "a package dependency": ['gui/package.json', '{"dependencies":{"@event4u/agent-nexus":"*"}}\n'],
};

for (const [what, [file, text]] of Object.entries(PLANTED)) {
  test(`${what} into Nexus is refused`, () => {
    const r = run("--root", tree({ [`apps/agent-switch/${file}`]: text }));
    assert.equal(r.status, 1, r.stdout);
    assert.ok(r.stderr.includes(`apps/agent-switch/${file}`), r.stderr);
  });
}

test("the install check may name Nexus's package as data, and nothing else may", () => {
  const named = 'export const OTHER = { npm: "@event4u/agent-nexus" };\n';
  assert.equal(run("--root", tree({ "apps/agent-switch/src/other-product.ts": named })).status, 0);
  const elsewhere = run("--root", tree({ "apps/agent-switch/src/b.ts": named }));
  assert.equal(elsewhere.status, 1);
  const importing = run("--root", tree({ "apps/agent-switch/src/other-product.ts": 'import { e } from "@event4u/agent-nexus/engine";\nimport { f } from "../../agent-nexus/src/engine.js";\n' }));
  assert.equal(importing.status, 1);
  assert.match(importing.stderr, /@event4u\/agent-nexus\/engine/);
  assert.match(importing.stderr, /agent-nexus\/src\/engine\.js/);
  const exact = run("--root", tree({ "apps/agent-switch/src/other-product.ts": 'const n = await import("@event4u/agent-nexus");\n' }));
  assert.equal(exact.status, 1, "an import of the bare name still fails there");
  assert.equal(run("--root", tree({ "apps/agent-switch/scripts/preinstall.mjs": named })).status, 0, "the npm preinstall check names it as data too");
  assert.equal(run("--root", tree({ "apps/agent-switch/scripts/release.mjs": named })).status, 1, "no other script");
  assert.equal(run("--root", tree({ "apps/agent-switch/scripts/preinstall.mjs": 'const n = await import("@event4u/agent-nexus");\n' })).status, 1);
});

test("a missing Switch module fails instead of passing", () => {
  assert.equal(run("--root", fs.mkdtempSync(path.join(os.tmpdir(), "bounds-"))).status, 1);
});
