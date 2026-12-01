// Every product stands alone: nothing in one reaches into another, and shared
// code under packages/ reaches into none, so each builds and ships by itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { plant, rootWithThirdProduct } from "./fixtures/third-product.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "check-boundaries.mjs");
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bounds-"));
  const all = {
    "apps/agent-switch/src/index.ts": 'import { a } from "./a.js";\n',
    "apps/agent-switch/src/a.ts": "export const a = 1;\n",
    "apps/agent-switch/package.json": '{"name":"@event4u/agent-switch"}\n',
    "apps/agent-nexus/src/engine.ts": "export const e = 1;\n",
    "apps/agent-nexus/package.json": '{"name":"@event4u/agent-nexus"}\n',
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

test("the real tree keeps every product independent", () => {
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
});

test("a missing Switch module fails instead of passing", () => {
  assert.equal(run("--root", fs.mkdtempSync(path.join(os.tmpdir(), "bounds-"))).status, 1);
});

const SHARED_PLANTED = {
  "a product import by name": ["src/a.mjs", 'import { e } from "@event4u/agent-nexus";\n'],
  "a product subpath import": ["src/a.mjs", 'import { e } from "@event4u/agent-switch/dist/api.js";\n'],
  "agent-config by name": ["src/a.mjs", 'const ac = await import("@event4u/agent-config");\n'],
  "a relative import into apps/": ["src/a.mjs", 'import { e } from "../../../apps/agent-nexus/src/engine.js";\n'],
  "a stylesheet import into apps/": ["src/a.css", '@import "../../../apps/agent-switch/gui/src/index.css";\n'],
};

for (const [what, [file, text]] of Object.entries(SHARED_PLANTED)) {
  test(`a shared package with ${what} is refused`, () => {
    const r = run("--root", tree({ [`packages/theme/${file}`]: text }));
    assert.equal(r.status, 1, r.stdout);
    assert.ok(r.stderr.includes(`packages/theme/${file}`), r.stderr);
  });
}

test("a shared package may import its own files and other packages", () => {
  const r = run("--root", tree({ "packages/theme/src/a.mjs": 'import { b } from "./b.mjs";\nimport { c } from "../../util/src/c.mjs";\n', "packages/util/src/c.mjs": "export const c = 1;\n" }));
  assert.equal(r.status, 0, r.stderr);
});
const INTO_SWITCH = {
  "a relative import": ["src/b.ts", 'import { a } from "../../agent-switch/src/a.js";\n'],
  "an import by package name": ["src/b.ts", 'import { a } from "@event4u/agent-switch/a";\n'],
  "a GUI import": ["gui/src/b.tsx", 'import { a } from "../../../agent-switch/src/a.js";\n'],
  "a stylesheet import": ["gui/src/b.css", '@import "../../../agent-switch/gui/src/index.css";\n'],
  "an unquoted stylesheet url": ["gui/src/b.css", ".x { background: url(../../../agent-switch/gui/src/logo.png); }\n"],
  "a Rust include_str": ["gui/src-tauri/src/b.rs", 'const T: &str = include_str!("../../../../agent-switch/gui/src-tauri/icons/tray.png");\n'],
  "a Rust module path": ["gui/src-tauri/src/b.rs", '#[path = "../../../../agent-switch/gui/src-tauri/src/tray.rs"]\nmod tray;\n'],
  "a package dependency": ["gui/package.json", '{"dependencies":{"@event4u/agent-switch":"*"}}\n'],
};

for (const [what, [file, text]] of Object.entries(INTO_SWITCH)) {
  test(`${what} from Nexus into Switch is refused`, () => {
    const r = run("--root", tree({ [`apps/agent-nexus/${file}`]: text }));
    assert.equal(r.status, 1, r.stdout);
    assert.ok(r.stderr.includes(`apps/agent-nexus/${file}`), r.stderr);
  });
}

test("an unquoted stylesheet url into Nexus is refused", () => {
  const r = run("--root", tree({ "apps/agent-switch/gui/src/b.css": ".x { background: url(../../../agent-nexus/gui/src/logo.png); }\n" }));
  assert.equal(r.status, 1, r.stdout);
});

test("a product's own relative paths and shared packages pass", () => {
  const r = run(
    "--root",
    tree({
      "apps/agent-nexus/gui/src/b.css": '@import "./a.css";\n.x { background: url(../assets/logo.png); }\n',
      "apps/agent-nexus/gui/src-tauri/src/b.rs": 'const T: &str = include_str!("../icons/tray.png");\n',
      "apps/agent-switch/src/b.ts": 'import { s } from "../../../packages/shared/src/index.js";\nimport { t } from "@event4u/shared";\n',
      "packages/shared/src/index.ts": "export const s = 1;\n",
      "packages/shared/package.json": '{"name":"@event4u/shared"}\n',
    }),
  );
  assert.equal(r.status, 0, r.stderr);
});

test("Nexus's install check may name Switch's package as data", () => {
  const named = 'export const SWITCH = { npm: "@event4u/agent-switch" };\n';
  assert.equal(run("--root", tree({ "apps/agent-nexus/src/other-product.ts": named })).status, 0);
  assert.equal(run("--root", tree({ "apps/agent-nexus/src/b.ts": named })).status, 1);
});

for (const [what, text] of Object.entries({
  "a relative path": 'import { a } from "../../../apps/agent-switch/src/a.js";\n',
  "a package name": 'import { e } from "@event4u/agent-nexus";\n',
})) {
  test(`a shared package reaching into a product by ${what} is refused`, () => {
    const r = run("--root", tree({ "packages/shared/src/index.ts": text }));
    assert.equal(r.status, 1, r.stdout);
    assert.ok(r.stderr.includes("packages/shared/src/index.ts"), r.stderr);
  });
}

test("a third product is checked with no script change, either way", () => {
  const base = () =>
    plant(rootWithThirdProduct(), {
      "apps/agent-switch/src/a.ts": "export const a = 1;\n",
      "apps/agent-nexus/src/engine.ts": "export const e = 1;\n",
      "apps/agent-fixture/src/cli.ts": "export const c = 1;\n",
      "apps/agent-fixture/package.json": '{"name":"@event4u/agent-fixture"}\n',
    });
  const script = (root) => spawnSync(process.execPath, [path.join(root, "scripts", "check-boundaries.mjs"), "--root", root], { encoding: "utf8" });
  const clean = script(base());
  assert.equal(clean.status, 0, clean.stderr);
  const out = script(plant(base(), { "apps/agent-fixture/src/b.ts": 'import { a } from "../../agent-switch/src/a.js";\n' }));
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stderr, /apps\/agent-fixture\/src\/b\.ts/);
  const into = script(plant(base(), { "apps/agent-nexus/src/b.ts": 'import { c } from "@event4u/agent-fixture";\n' }));
  assert.equal(into.status, 1, into.stdout);
  assert.match(into.stderr, /apps\/agent-nexus\/src\/b\.ts/);
  const missing = script(plant(rootWithThirdProduct(), { "apps/agent-switch/src/a.ts": "", "apps/agent-nexus/src/e.ts": "" }));
  assert.equal(missing.status, 1, "a registered product without sources fails");
});
