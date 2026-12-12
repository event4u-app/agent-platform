// Agent Nexus carries the machine-capacity readers as a generated copy of
// packages/capacity (spawn roadmap 3.9, OQ-RA6 = 2; bundled at build time, never
// a runtime dependency). The copy may differ from the package only in its header
// and import specifiers, and each moved src/capacity/<module>.ts stays a thin
// re-export of it, so nobody re-grows a second copy of the readers in Nexus.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { drift, TARGET, write } from "../packages/capacity/bin/vendor.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEXUS = path.join(ROOT, "apps/agent-nexus");
const MOVED = ["probe", "sample", "verdict", "verdict-file"];

const read = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const code = (file) => read(file).split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("//"));

test("Nexus's copy of the capacity readers matches the package", () => {
  assert.deepEqual(drift(NEXUS), []);
});

test("each moved src/capacity/<module>.ts is only the re-export of the copy", () => {
  for (const m of MOVED) assert.deepEqual(code(path.join(NEXUS, "src/capacity", `${m}.ts`)), [`export * from "../vendor/capacity/${m}.js";`], m);
});

test("Nexus's settings keep only the store: the pure settings come from the copy", () => {
  const text = read(path.join(NEXUS, "src/capacity/settings.ts"));
  assert.match(text, /from "\.\.\/vendor\/capacity\/settings\.js"/);
  assert.doesNotMatch(text, /export function parseCapacityValue/);
  assert.doesNotMatch(text, /export const CAPACITY_DEFAULTS/);
});

test("a hand edit, a missing file and an extra file in a copy are each drift", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-vendor-"));
  try {
    write(dir);
    assert.deepEqual(drift(dir), []);
    const out = path.join(dir, TARGET);
    fs.appendFileSync(path.join(out, "verdict.ts"), "// edit\n");
    fs.rmSync(path.join(out, "probe.ts"));
    fs.writeFileSync(path.join(out, "extra.ts"), "");
    assert.deepEqual(drift(dir), ["extra.ts", "probe.ts", "verdict.ts"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the copy imports with .js specifiers and survives CRLF checkouts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-vendor-"));
  try {
    write(dir);
    const out = path.join(dir, TARGET);
    for (const f of fs.readdirSync(out)) assert.doesNotMatch(fs.readFileSync(path.join(out, f), "utf8"), /from\s+['"]\.\/[\w.-]+\.ts['"]/, f);
    for (const f of fs.readdirSync(out)) fs.writeFileSync(path.join(out, f), fs.readFileSync(path.join(out, f), "utf8").replace(/\n/g, "\r\n"));
    assert.deepEqual(drift(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
