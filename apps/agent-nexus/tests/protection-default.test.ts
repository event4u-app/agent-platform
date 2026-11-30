import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// In-process: profiles.ts reads AGENT_SWITCH_HOME once at load, so set it before the import.
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-protdefault-")));
process.env.AGENT_SWITCH_HOME = ROOT;
fs.writeFileSync(path.join(ROOT, ".layout-v2"), "2\n");
const { cmdProtection } = await import("../src/commands/usage.js");
const { readProtection, readProtectionDefault, setProtectionDefault, setProtection, DEFAULT_PROTECTION } = await import("../src/protection.js");

for (const n of ["old", "pinned"]) fs.mkdirSync(path.join(ROOT, "claude", n, "config"), { recursive: true });

function capture(fn: () => void): string {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    fn();
    return lines.join("\n");
  } finally {
    console.log = log;
  }
}

test("protection default: unset reads the built-in default", () => {
  const file = path.join(ROOT, "unit-a.json");
  assert.deepEqual(readProtectionDefault(file), DEFAULT_PROTECTION);
});

test("protection default: a stored default applies to a new profile, existing ones keep what they had", () => {
  const file = path.join(ROOT, "unit-b.json");
  setProtection("claude", "pinned", { thresholdPct: 95 }, file);
  const next = setProtectionDefault({ enabled: false, thresholdPct: 90 }, [{ provider: "claude", name: "old" }, { provider: "claude", name: "pinned" }], file);
  assert.deepEqual(next, { enabled: false, thresholdPct: 90 });
  assert.deepEqual(readProtectionDefault(file), { enabled: false, thresholdPct: 90 });
  // A profile that existed before keeps the default it was on.
  assert.deepEqual(readProtection("claude", "old", file), DEFAULT_PROTECTION);
  assert.deepEqual(readProtection("claude", "pinned", file), { enabled: true, thresholdPct: 95 });
  // A profile added afterwards gets the stored default.
  assert.deepEqual(readProtection("claude", "brand-new", file), { enabled: false, thresholdPct: 90 });
  // Per-profile writes keep the stored default.
  setProtection("claude", "old", { enabled: false }, file);
  assert.deepEqual(readProtectionDefault(file), { enabled: false, thresholdPct: 90 });
});

test("protection default: rejects an invalid threshold", () => {
  const file = path.join(ROOT, "unit-c.json");
  assert.throws(() => setProtectionDefault({ thresholdPct: 0 }, [], file), /threshold/);
});

test("CLI: protection default reads and writes the default for new accounts as JSON", () => {
  assert.deepEqual(JSON.parse(capture(() => cmdProtection("default", [], { json: true }))), DEFAULT_PROTECTION);
  const set = JSON.parse(capture(() => cmdProtection("default", [], { off: true, threshold: "95", json: true })));
  assert.deepEqual(set, { enabled: false, thresholdPct: 95 });
  assert.deepEqual(JSON.parse(capture(() => cmdProtection("default", [], { json: true }))), { enabled: false, thresholdPct: 95 });
  // The existing profiles were pinned to what they had, so nothing changed for them.
  const rows = JSON.parse(capture(() => cmdProtection(undefined, [], { json: true })));
  assert.ok(rows.every((r: any) => r.enabled === true && r.thresholdPct === 98));
  assert.match(capture(() => cmdProtection("default", [], {})), /New accounts: off at 95%/);
});
