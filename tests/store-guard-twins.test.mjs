// Agent Nexus and Agent Switch carry the same store guard module and its test;
// they may differ only in the product name the person sees (privacy 2.2, 2.3).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const norm = (file) =>
  fs
    .readFileSync(path.join(ROOT, file), "utf8")
    .replace(/^const PRODUCT = "agent-(nexus|switch)";$/m, 'const PRODUCT = "<product>";')
    .replace(/The same file is in Agent (Switch|Nexus); keep the two equal\./, "");

test("both products carry the same store guard and the same test", () => {
  for (const f of ["src/store-guard.ts", "tests/store-guard.test.ts"]) assert.equal(norm(`apps/agent-nexus/${f}`), norm(`apps/agent-switch/${f}`), f);
});
