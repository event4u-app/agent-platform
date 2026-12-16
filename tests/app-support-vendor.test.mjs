// Each product carries the shared app modules (keep-unknown, notify,
// release-notes) as generated copies of packages/app-support (step 6.3, R5:
// bundled at build time, never a runtime dependency). release-notes also lands
// in the GUI tree, which is a browser bundle and must never get a node: import.
// A copy may differ from the package only in its header and import specifiers,
// and each product file stays a thin re-export, so nobody re-grows a second copy.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { drift, TARGETS, vendored, write } from "../packages/app-support/bin/vendor.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONSUMERS = ["apps/agent-nexus", "apps/agent-switch"];
/** Products that import the copies where they use them, with no src/<module>.ts re-export (Agent Environment keeps its own notify; Agent Space uses only lock-wait). */
const DIRECT = ["apps/agent-environment", "apps/agent-space"];
const MODULES = ["cache-words", "keep-unknown", "lock-wait", "notify", "plain-dir", "plain-read", "release-notes"];
const [CLI, GUI] = TARGETS.map((t) => t.dir);

const read = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
/** A scratch product with a GUI (a gui/ folder), like Agent Switch and Agent Nexus. */
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-"));
  fs.mkdirSync(path.join(dir, "gui"));
  return dir;
};
const code = (file) => read(file).split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("//"));

test("every product's copies of the app modules match the package", () => {
  for (const dir of [...CONSUMERS, ...DIRECT]) assert.deepEqual(drift(path.join(ROOT, dir)), [], dir);
});

test("the package holds exactly the moved modules", () => {
  const files = fs.readdirSync(path.join(ROOT, "packages/app-support/src")).filter((f) => f.endsWith(".ts")).sort();
  assert.deepEqual(files, [...MODULES.map((m) => `${m}.ts`), "index.ts"].sort());
});

test("each product's src/<module>.ts is only the re-export of the copy", () => {
  for (const dir of CONSUMERS) {
    for (const m of MODULES) {
      assert.deepEqual(code(path.join(ROOT, dir, "src", `${m}.ts`)), [`export * from "./vendor/app-support/${m}.js";`], `${dir}/src/${m}.ts`);
    }
  }
});

// cache-words declares the cache reading's types itself (panel 2026-12-15, as session-pin
// declares ProviderId), so nothing ties them to each product's telemetry.ts but this test.
const CACHE_TYPES = ["CacheTtl", "CacheState", "CacheReading"];
const declaration = (text, name) => {
  const start = text.search(new RegExp(`^export (type|interface) ${name}\\b`, "m"));
  assert.ok(start >= 0, `${name} declared`);
  const rest = text.slice(start);
  const end = rest.startsWith("export interface") ? rest.indexOf("\n}") + 2 : rest.indexOf(";") + 1;
  return rest.slice(0, end).split("\n").filter((line) => !line.trim().startsWith("/**") && !line.trim().startsWith("*")).join("\n");
};

test("cache-words' cache types are the ones each product's telemetry.ts declares", () => {
  const pkg = read(path.join(ROOT, "packages/app-support/src/cache-words.ts"));
  for (const dir of CONSUMERS) {
    const own = read(path.join(ROOT, dir, "src/telemetry.ts"));
    for (const name of CACHE_TYPES) assert.equal(declaration(pkg, name), declaration(own, name), `${dir} ${name}`);
  }
});

test("each product's gui/src/release-notes.ts is only the re-export of the GUI copy", () => {
  for (const dir of CONSUMERS) {
    assert.deepEqual(code(path.join(ROOT, dir, "gui/src/release-notes.ts")), [`export * from "./vendor/app-support/release-notes.js";`], dir);
  }
});

test("the GUI target holds only release-notes.ts, and nothing in it imports node:", () => {
  const dir = tmp();
  write(dir);
  assert.deepEqual(fs.readdirSync(path.join(dir, GUI)), ["release-notes.ts"]);
  assert.deepEqual(fs.readdirSync(path.join(dir, CLI)).sort(), [...MODULES.map((m) => `${m}.ts`), "index.ts"].sort());
  for (const f of fs.readdirSync(path.join(dir, GUI))) {
    assert.doesNotMatch(read(path.join(dir, GUI, f)), /['"]node:/, f);
  }
});

test("a hand edit, a missing file and an extra file in each target are drift", () => {
  const dir = tmp();
  write(dir);
  assert.deepEqual(drift(dir), []);
  const cli = path.join(dir, CLI);
  const gui = path.join(dir, GUI);
  fs.appendFileSync(path.join(cli, "keep-unknown.ts"), "// edit\n");
  fs.rmSync(path.join(cli, "notify.ts"));
  fs.writeFileSync(path.join(cli, "extra.ts"), "");
  fs.appendFileSync(path.join(gui, "release-notes.ts"), "// edit\n");
  fs.writeFileSync(path.join(gui, "notify.ts"), "");
  const cliDir = CLI.split(path.sep).join("/");
  const guiDir = GUI.split(path.sep).join("/");
  assert.deepEqual(drift(dir), [`${cliDir}/extra.ts`, `${cliDir}/keep-unknown.ts`, `${cliDir}/notify.ts`, `${guiDir}/notify.ts`, `${guiDir}/release-notes.ts`]);
});

test("a product without a gui/ folder gets the CLI copy only, and that is not drift", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-"));
  write(dir);
  assert.equal(fs.existsSync(path.join(dir, "gui")), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, CLI)).sort(), [...MODULES.map((m) => `${m}.ts`), "index.ts"].sort());
  assert.deepEqual(drift(dir), []);
  assert.equal(fs.existsSync(path.join(ROOT, "apps/agent-space/gui")), false, "Agent Space has no window of its own");
});

test("a missing GUI copy is drift", () => {
  const dir = tmp();
  write(dir);
  fs.rmSync(path.join(dir, GUI), { recursive: true });
  assert.deepEqual(drift(dir), [`${GUI.split(path.sep).join("/")}/release-notes.ts`]);
});

test("the copies import with .js specifiers, so tsc under Node16 resolution compiles them", () => {
  const dir = tmp();
  write(dir);
  for (const target of [CLI, GUI]) {
    for (const f of fs.readdirSync(path.join(dir, target))) {
      assert.doesNotMatch(fs.readFileSync(path.join(dir, target, f), "utf8"), /from\s+['"]\.\/[\w.-]+\.ts['"]/, f);
    }
  }
  assert.match(fs.readFileSync(path.join(dir, CLI, "notify.ts"), "utf8"), /from "\.\/keep-unknown\.js"/);
});

test("copies checked out with CRLF line endings are not drift", () => {
  const dir = tmp();
  write(dir);
  for (const target of [CLI, GUI]) {
    const out = path.join(dir, target);
    for (const f of fs.readdirSync(out)) fs.writeFileSync(path.join(out, f), fs.readFileSync(path.join(out, f), "utf8").replace(/\n/g, "\r\n"));
  }
  assert.deepEqual(drift(dir), []);
});

test("a lazy import gets a .js specifier too, so the product's tsc accepts it", () => {
  const out = vendored('const m = await import("./lazy.ts");\nimport { a } from "./b.ts";\n');
  assert.match(out, /import\("\.\/lazy\.js"\)/);
  assert.match(out, /from "\.\/b\.js"/);
});
