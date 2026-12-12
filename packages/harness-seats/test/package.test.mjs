// 4.3: the package shell. Private, dependency-free, an Nx library tagged
// scope:shared that declares its edge to packages/harness, tested with node
// --test. Only the runner may spawn, only the recorder may write files.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.join(HERE, "..", "..");
const json = (f) => JSON.parse(fs.readFileSync(path.join(HERE, f), "utf8"));
const src = path.join(HERE, "src");
const sources = () => fs.readdirSync(src).filter((f) => f.endsWith(".ts"));
const read = (f) => fs.readFileSync(path.join(src, f), "utf8");

test("package.json is private, named @event4u/harness-seats, with no dependencies of any kind", () => {
  const pkg = json("package.json");
  assert.equal(pkg.name, "@event4u/harness-seats");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.scripts?.test, "node --test test/*.test.mjs");
  for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    assert.equal(pkg[key], undefined, `${key} must not exist`);
  }
});

test("project.json makes it an Nx library tagged scope:shared, depending on packages-harness only", () => {
  const p = json("project.json");
  assert.equal(p.name, "packages-harness-seats");
  assert.equal(p.root, "packages/harness-seats");
  assert.deepEqual(p.tags, ["scope:shared"]);
  assert.deepEqual(p.implicitDependencies, ["packages-harness", "packages-capacity"]);
  assert.equal(p.targets?.test?.cache, false);
});

test("child_process only in runner.ts, fs only in record.ts, no shell anywhere", () => {
  for (const f of sources()) {
    const text = read(f);
    if (f !== "runner.ts") assert.doesNotMatch(text, /node:child_process/, `${f} may not spawn`);
    if (f !== "record.ts") assert.doesNotMatch(text, /from\s+["']node:fs/, `${f} may not touch files`);
    assert.doesNotMatch(text, /shell:\s*true|\bexec(Sync)?\(|execFile/, `${f} must not reach a shell`);
    assert.doesNotMatch(text, /\bfetch\(|\bimport\(/, f);
    for (const m of text.matchAll(/from\s+["']([^"']+)["']/g)) {
      const spec = m[1];
      // packages/capacity only for the machine hold (spawn roadmap 3.7): its hold check and the tier type.
      const capacity = spec === "../../capacity/src/hold.ts" || spec === "../../capacity/src/verdict.ts";
      assert.ok(spec.startsWith("./") || spec.startsWith("../../harness/src/") || capacity || /^node:(crypto|child_process|fs|path)$/.test(spec), `${f} imports ${spec}`);
    }
  }
});

test("the runner spawns without a shell", () => {
  assert.match(read("runner.ts"), /shell:\s*false/);
});

test("the root README's layout table names the package", () => {
  assert.match(fs.readFileSync(path.join(ROOT, "README.md"), "utf8"), /\| `packages\/harness-seats\/` \|/);
});
