// The removal claim is one file two products agree on (road-to-a-tree-of-its-own-and-one-step-to-ship 4.7): Agent
// Nexus writes it, Agent Environment honours it. Its name and how long it holds are the same on both sides, and the
// contract names both.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n");

function constants(rel) {
  const src = read(rel);
  const name = /export const REMOVAL_CLAIM_PREFIX = "([^"]+)";/.exec(src)?.[1];
  const stale = /export const CLAIM_STALE_MS = ([0-9_ *]+);/.exec(src)?.[1];
  assert.ok(name && stale, `${rel} declares REMOVAL_CLAIM_PREFIX and CLAIM_STALE_MS`);
  // eslint-disable-next-line no-new-func -- a product of digits and *, read from our own source
  return { name, staleMs: Function(`return ${stale.replace(/_/g, "")}`)() };
}

test("4.7: Agent Nexus writes the claim Agent Environment reads, under one name and one stale window", () => {
  const nexus = constants("apps/agent-nexus/src/removal-claim.ts");
  const environment = constants("apps/agent-environment/src/removal-claim.ts");
  assert.deepEqual(nexus, environment);
  const contract = read("apps/agent-environment/docs/contracts/environment.md");
  assert.ok(contract.includes(`worktrees/<id>/${nexus.name}<token>.json`), "the contract names where the claims lie");
  assert.ok(contract.includes(`${nexus.staleMs / 60_000} minutes`), "the contract names how long a claim holds");
});

test("4.8 (5): the capability Agent Environment names in status --json is the one Agent Nexus requires, and the contract names it", () => {
  const cap = (rel) => /export const REMOVAL_CLAIM_CAPABILITY = "([^"]+)";/.exec(read(rel))?.[1];
  const nexus = cap("apps/agent-nexus/src/environment.ts");
  const environment = cap("apps/agent-environment/src/removal-claim.ts");
  assert.ok(nexus, "Agent Nexus declares REMOVAL_CLAIM_CAPABILITY");
  assert.equal(nexus, environment);
  assert.ok(read("apps/agent-environment/docs/contracts/environment.md").includes(`"${nexus}"`), "the contract names the capability");
});
