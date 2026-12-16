// Step 2.4 (road-to-one-harness-under-every-product), platform part. Spike 0.2(e),
// 2026-12-16, Claude Code 2.1.332: an `autoMode.environment` list in user settings
// (or `--settings`) replaces all 21 built-in entries; with "$defaults" in it they
// stay and ours are added; a project file's `autoMode` is not read at all.
import assert from "node:assert/strict";
import { test } from "node:test";

import { AUTO_MODE_DEFAULTS, autoModeEnvironment } from "../src/index.ts";

test("our entries always follow $defaults, so the built-in environment is never dropped", () => {
  const out = autoModeEnvironment(["Production hosts: *.prod.example.com", "Trusted bucket: s3://team-artifacts"]);
  assert.equal(out.environment[0], AUTO_MODE_DEFAULTS);
  assert.equal(AUTO_MODE_DEFAULTS, "$defaults");
  assert.deepEqual(out.environment.slice(1), ["Production hosts: *.prod.example.com", "Trusted bucket: s3://team-artifacts"]);
  assert.deepEqual(out.refused, []);
});

test("an empty list still keeps the built-ins (a bare [] would remove all of them)", () => {
  assert.deepEqual(autoModeEnvironment([]).environment, ["$defaults"]);
});

test("duplicates collapse; $defaults given by the caller appears once, first", () => {
  assert.deepEqual(autoModeEnvironment(["a: x", "$defaults", "a: x", "b: y"]).environment, ["$defaults", "a: x", "b: y"]);
});

test("entries that are not one plain line are refused with a reason, never written", () => {
  for (const bad of ["", "   ", "two\nlines", "tab\there? fine", 7, null, "x".repeat(2001)]) {
    const r = autoModeEnvironment([bad]);
    const refusedIt = r.refused.length === 1;
    if (bad === "tab\there? fine") {
      assert.equal(refusedIt, false, "a tab is plain text");
      continue;
    }
    assert.ok(refusedIt, JSON.stringify(bad));
    assert.deepEqual(r.environment, ["$defaults"]);
    assert.ok(r.refused[0].reason.length > 0);
  }
});

test("a non-list is refused as a whole and the built-ins still stay", () => {
  const r = autoModeEnvironment("Production hosts: x");
  assert.deepEqual(r.environment, ["$defaults"]);
  assert.equal(r.refused.length, 1);
});
