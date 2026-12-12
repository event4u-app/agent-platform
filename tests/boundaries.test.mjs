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
    "apps/agent-space/src/index.ts": "export const s = 1;\n",
    "apps/agent-space/package.json": '{"name":"@event4u/agent-space"}\n',
    "apps/agent-environment/src/index.ts": "export const v = 1;\n",
    "apps/agent-environment/package.json": '{"name":"@event4u/agent-environment"}\n',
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

// The environment views (road-to-an-environment-every-tree-can-start 11.1, D15)
// are drawn for Nexus's window too, so they may import nothing of Nexus.
const INTO_NEXUS_FROM_VIEWS = {
  "a component importing Nexus by name": ["src/components/Card.tsx", 'import { e } from "@event4u/agent-nexus";\n'],
  "a component importing Nexus's GUI": ["src/components/Card.tsx", 'import { t } from "../../../../apps/agent-nexus/gui/src/i18n/index.js";\n'],
  "a dependency on Nexus's GUI": ["package.json", '{"name":"@event4u/environment-ui","dependencies":{"agent-nexus-gui":"workspace:*"}}\n'],
};

for (const [what, [file, text]] of Object.entries(INTO_NEXUS_FROM_VIEWS)) {
  test(`the environment views: ${what} is refused`, () => {
    const r = run("--root", tree({ "apps/agent-nexus/gui/package.json": '{"name":"agent-nexus-gui"}\n', [`packages/environment-ui/${file}`]: text }));
    assert.equal(r.status, 1, r.stdout);
    assert.ok(r.stderr.includes(`packages/environment-ui/${file}`), r.stderr);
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

// Agent Space (roadmap road-to-a-memory-that-travels-with-its-owner, 1.3) is one
// more registered product: an import from it into Nexus fails like any other.
const FROM_SPACE = {
  "a relative import": ["src/b.ts", 'import { e } from "../../agent-nexus/src/engine.js";\n'],
  "an import by package name": ["src/b.ts", 'import { e } from "@event4u/agent-nexus";\n'],
  "a package dependency": ["package.json", '{"name":"@event4u/agent-space","dependencies":{"@event4u/agent-nexus":"*"}}\n'],
};

for (const [what, [file, text]] of Object.entries(FROM_SPACE)) {
  test(`${what} from Space into Nexus is refused`, () => {
    const r = run("--root", tree({ [`apps/agent-space/${file}`]: text }));
    assert.equal(r.status, 1, r.stdout);
    assert.ok(r.stderr.includes(`apps/agent-space/${file}`), r.stderr);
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
      "apps/agent-space/src/index.ts": "export const s = 1;\n",
      "apps/agent-environment/src/index.ts": "export const v = 1;\n",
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
  const missing = script(plant(rootWithThirdProduct(), { "apps/agent-switch/src/a.ts": "", "apps/agent-nexus/src/e.ts": "", "apps/agent-space/src/s.ts": "", "apps/agent-environment/src/v.ts": "" }));
  assert.equal(missing.status, 1, "a registered product without sources fails");
});

const SW = "apps/agent-switch";
const keepOut = (files) => run("--root", tree(files));

test("a relative import that resolves outside the repository is refused", () => {
  const r = keepOut({ [`${SW}/src/b.ts`]: 'import { x } from "../../../../../outside/x.js";\n' });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, new RegExp(`${SW}/src/b\\.ts: (\\.\\./){5}outside/x\\.js \\(outside the repository\\)`));
  const shared = keepOut({ "packages/theme/src/a.mjs": 'import { x } from "../../../../../outside/x.mjs";\n' });
  assert.equal(shared.status, 1, shared.stdout);
  assert.match(shared.stderr, /packages\/theme\/src\/a\.mjs: .*outside the repository/);
});

test("a bare package that no package.json or workspace package declares is refused", () => {
  const r = keepOut({ [`${SW}/src/b.ts`]: 'import { z } from "left-pad";\nimport { y } from "@scope/thing/sub";\n' });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, new RegExp(`${SW}/src/b\\.ts: left-pad \\(not declared in ${SW}/package\\.json or the workspace\\)`));
  assert.match(r.stderr, /@scope\/thing\/sub/);
  for (const text of ['import "left-pad";\n', 'export { z } from "left-pad";\n', 'const z = await import("left-pad");\n', 'const z = require("left-pad");\n', 'import type { Z } from "left-pad";\n']) {
    assert.equal(keepOut({ [`${SW}/src/b.ts`]: text }).status, 1, text);
  }
});

test("a declared package, a Node builtin, a workspace package and the package itself pass", () => {
  const r = keepOut({
    [`${SW}/package.json`]: '{"name":"@event4u/agent-switch","dependencies":{"left-pad":"1"},"devDependencies":{"@types/x":"1"},"peerDependencies":{"@scope/thing":"1"},"optionalDependencies":{"opt":"1"}}\n',
    [`${SW}/src/b.ts`]:
      'import a from "left-pad/sub";\nimport type b from "@types/x";\nimport c from "@scope/thing/sub";\nimport d from "opt";\n' +
      'import e from "node:fs";\nimport f from "path";\nimport g from "fs/promises";\nimport h from "@event4u/shared";\nimport i from "@event4u/agent-switch/api";\n',
    "packages/shared/package.json": '{"name":"@event4u/shared"}\n',
    "packages/shared/src/index.ts": "export const s = 1;\n",
  });
  assert.equal(r.status, 0, r.stderr);
});

test("the nearest package.json decides, and quoted strings that are not module specifiers are ignored", () => {
  const ok = keepOut({
    [`${SW}/gui/package.json`]: '{"name":"gui","dependencies":{"react":"1"}}\n',
    [`${SW}/gui/src/b.tsx`]: 'import r from "react";\nconst label = "not-a-package";\nconst m = "left-pad";\n',
  });
  assert.equal(ok.status, 0, ok.stderr);
  const bad = keepOut({ [`${SW}/gui/package.json`]: '{"name":"gui"}\n', [`${SW}/gui/src/b.tsx`]: 'import r from "react";\n' });
  assert.equal(bad.status, 1, bad.stdout);
  assert.match(bad.stderr, new RegExp(`${SW}/gui/src/b\\.tsx: react \\(not declared in ${SW}/gui/package\\.json or the workspace\\)`));
});

test("an import written inside a string, a fixture folder and an imported product are not held to the declaration rule", () => {
  const ok = keepOut({
    [`${SW}/tests/refs.test.ts`]: `const files = { "src/use.ts": 'import { p } from "@x/post";\\n' };\n`,
    [`${SW}/tests/fixtures/app/src/use.ts`]: 'import { m } from "@shared/money";\n',
    "apps/agent-config/package.json": '{"name":"@event4u/agent-config"}\n',
    "apps/agent-config/src/a.ts": 'import { y } from "left-pad";\nconst p = "../../../../../../outside/x";\n',
  });
  assert.equal(ok.status, 0, ok.stderr);
  const multi = keepOut({ [`${SW}/src/b.ts`]: 'import {\n  a,\n  b,\n} from "left-pad";\n' });
  assert.equal(multi.status, 1, "an import over several lines is still read");
  assert.match(multi.stderr, /left-pad \(not declared/);
});

test("the compiled-depth allowance is for tests only; links, stylesheets, manifests and backslashes are judged where they land", () => {
  const four = 'import { x } from "../../../../outside/x.js";\n';
  assert.equal(keepOut({ [`${SW}/src/b.ts`]: four }).status, 1, "a source escaping by four levels is refused");
  assert.equal(keepOut({ [`${SW}/tests/b.test.ts`]: 'import { x } from "../../../../tests/fixtures/x.js";\n' }).status, 0, "a test written for its compiled depth passes");
  assert.equal(keepOut({ [`${SW}/src/b.cjs`]: 'const x = require("..\\\\..\\\\..\\\\..\\\\..\\\\outside\\\\x.js");\n' }).status, 1, "backslashes");
  assert.equal(keepOut({ [`${SW}/src/a.css`]: ".a { background: url(../../../../../outside/i.svg); }\n" }).status, 1, "stylesheet url()");
  assert.equal(keepOut({ [`${SW}/package.json`]: '{"name":"@event4u/agent-switch","dependencies":{"sync":"file:../../../outside/sync"}}\n' }).status, 1, "a file: dependency");
  const root = tree({});
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "bounds-out-"));
  fs.writeFileSync(path.join(outside, "x.js"), "export const x = 1;\n");
  fs.symlinkSync(outside, path.join(root, SW, "src", "vendor"), "dir");
  fs.writeFileSync(path.join(root, SW, "src", "c.ts"), 'import { x } from "./vendor/x.js";\n');
  const linked = run("--root", root);
  assert.equal(linked.status, 1, "a link inside the product to a folder outside");
  assert.match(linked.stderr, /\.\/vendor\/x\.js \(outside the repository\)/);
});

test("a builtin's subpath and an inherited property name are not declarations; a relative --root works", () => {
  assert.equal(keepOut({ [`${SW}/src/b.ts`]: 'import x from "fs/not-a-builtin";\n' }).status, 1);
  assert.equal(keepOut({ [`${SW}/package.json`]: '{"name":"@event4u/agent-switch","dependencies":{}}\n', [`${SW}/src/b.ts`]: 'import x from "constructor";\n' }).status, 1);
  const root = tree({ [`${SW}/src/b.ts`]: 'import { a } from "./a.js";\n' });
  const r = spawnSync(process.execPath, [SCRIPT, "--root", path.basename(root)], { cwd: path.dirname(root), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
