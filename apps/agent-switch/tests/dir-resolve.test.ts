import { test } from "node:test";
import assert from "node:assert/strict";

import { resolveForDir, type ResolveInputs } from "../src/dir-resolve.js";
import type { UsageSnapshot } from "../src/usage.js";

const NOW = Date.parse("2026-11-23T10:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();

function fiveHour(util: number, resetsInMs: number, capturedAgoMs: number): { snapshot: UsageSnapshot; capturedMs: number } {
  return {
    snapshot: { windows: [{ key: "five_hour", label: "5h", utilization: util, resetsAt: at(resetsInMs) }], routines: null, capturedAt: at(-capturedAgoMs) },
    capturedMs: NOW - capturedAgoMs,
  };
}

function inputs(over: Partial<ResolveInputs> = {}): ResolveInputs {
  return {
    providerId: "claude",
    mapping: null,
    active: "a",
    exists: () => true,
    signedIn: () => true,
    disabled: () => false,
    sharesDefaultLogin: () => false,
    names: ["a"],
    threshold: () => 95,
    pool: () => null,
    usage: () => ({ snapshot: null, capturedMs: null }),
    now: NOW,
    ...over,
  };
}

test("a 5h window that reset 2 min ago no longer counts as full", () => {
  const r = resolveForDir(inputs({ usage: () => fiveHour(100, -2 * 60_000, 4 * 60_000) }));
  assert.equal(r.name, "a");
  assert.ok(!r.why.some((l) => l.startsWith("Skipped")), r.why.join("\n"));
  assert.ok(r.why.some((l) => l.includes("5h reset 2 min ago")), r.why.join("\n"));
});

test("fill strategy keeps the preferred account whose full window has reset", () => {
  const r = resolveForDir(inputs({ strategy: "fill", usage: () => fiveHour(100, -2 * 60_000, 4 * 60_000) }));
  assert.equal(r.name, "a");
  assert.ok(r.why.some((l) => l.includes("staying on claude/a")), r.why.join("\n"));
});
