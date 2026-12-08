import { test } from "node:test";
import assert from "node:assert/strict";

const B = await import("../src/balance.js");
const R = await import("../src/dir-resolve.js");
import type { UsageSnapshot } from "../src/usage.js";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const H = 3_600_000;
const AT = new Date(NOW - 60_000).toISOString();

function snap(windows: { key: string; util: number; resetInH?: number }[]): UsageSnapshot {
  return {
    windows: windows.map((w) => ({
      key: w.key,
      label: w.key,
      utilization: w.util,
      resetsAt: w.resetInH === undefined ? null : new Date(NOW + w.resetInH * H).toISOString(),
    })),
    routines: null,
    capturedAt: AT,
  };
}

function usable(w: ReturnType<typeof B.weigh>) {
  assert.equal(w.usable, true);
  return w as Extract<typeof w, { usable: true }>;
}

// ---------- an unknown reset time ----------

test("weigh: a window without a reset time is weighed over its own length, not over a guessed week", () => {
  // A 5h window resets within 5 h at the latest: 50 % left is at least 10 %/h.
  assert.equal(usable(B.weigh(snap([{ key: "five_hour", util: 50 }]), NOW, 95)).need, 50 / 5);
  assert.equal(usable(B.weigh(snap([{ key: "seven_day", util: 50 }]), NOW, 95)).need, 50 / 168);
  assert.equal(usable(B.weigh(snap([{ key: "monthly", util: 40 }]), NOW, 95)).need, 60 / 720);
});

test("weigh: a window of unknown length without a reset time takes the longest length — the lowest need it can have", () => {
  const w = usable(B.weigh(snap([{ key: "window", util: 28 }]), NOW, 95));
  assert.equal(w.need, 72 / 720);
  assert.equal(w.resetH, null);
});

test("weigh: a known reset time still decides the need", () => {
  assert.equal(usable(B.weigh(snap([{ key: "five_hour", util: 50, resetInH: 2 }]), NOW, 95)).need, 25);
});

test("describe: an unknown reset says the pace is a lower bound", () => {
  const w = usable(B.weigh(snap([{ key: "five_hour", util: 20 }]), NOW, 95));
  assert.equal(B.describe("claude/a", w), "claude/a: 80% of its 5h window left, reset time unknown (at least 16.0 %/h to use it up)");
});

test("balance: an unknown reset no longer loses to a far-off known reset on a guessed week", () => {
  // 80 % of a 5h window is lost within 5 h; 40 % of the week over 60 h is not urgent.
  const usage: Record<string, UsageSnapshot> = {
    five: snap([{ key: "five_hour", util: 20 }]),
    week: snap([{ key: "seven_day", util: 60, resetInH: 60 }]),
  };
  const r = R.resolveForDir(inputs(usage));
  assert.equal(r.name, "five", r.why.join("\n"));
});

// ---------- one account per organization ----------

function inputs(usage: Record<string, UsageSnapshot>, over: Partial<Parameters<typeof R.resolveForDir>[0]> = {}): Parameters<typeof R.resolveForDir>[0] {
  return {
    providerId: "claude",
    mapping: null,
    active: null,
    names: Object.keys(usage),
    exists: () => true,
    signedIn: () => true,
    pool: () => null,
    usage: (n) => ({ snapshot: usage[n] ?? null, capturedMs: usage[n] ? Date.parse(AT) : null }),
    now: NOW,
    ...over,
  };
}

const week = (util: number, resetInH: number) => snap([{ key: "seven_day", util, resetInH }]);

test("balance: two profiles signed into the same email in the same organization count once", () => {
  const account = (n: string) => ({ a: "me@x.io\u0000org-1", b: "me@x.io\u0000org-1", c: "you@x.io\u0000org-1" })[n] ?? null;
  const r = R.resolveForDir(inputs({ a: week(10, 50), b: week(0, 10), c: week(50, 50) }, { account, active: "a" }));
  // b would win on its own numbers, but it is a's account — one set of limits, weighed once, as the preferred a.
  assert.equal(r.name, "a", r.why.join("\n"));
  assert.ok(r.why.includes("Skipped claude/b: same account as claude/a (one set of limits)"), r.why.join("\n"));
});

test("balance: the same email in two organizations stays two accounts", () => {
  const account = (n: string) => ({ a: "me@x.io\u0000org-1", b: "me@x.io\u0000org-2" })[n] ?? null;
  const r = R.resolveForDir(inputs({ a: week(10, 50), b: week(0, 10) }, { account, active: "a" }));
  assert.equal(r.name, "b", r.why.join("\n"));
  assert.ok(!r.why.some((w) => w.includes("same account")), r.why.join("\n"));
});

test("balance: an account whose organization is unknown is never folded into another", () => {
  const account = (n: string) => ({ a: "me@x.io\u0000org-1", b: null })[n] ?? null;
  const r = R.resolveForDir(inputs({ a: week(10, 50), b: week(0, 10) }, { account, active: "a" }));
  assert.equal(r.name, "b", r.why.join("\n"));
});

test("balance: a pool with two profiles of one account weighs it once", () => {
  const account = () => "me@x.io\u0000org-1";
  const r = R.resolveForDir(
    inputs(
      { a: week(10, 50), b: week(0, 10) },
      { account, names: undefined, mapping: { path: "/x", name: "pool:p" }, pool: (id) => ({ id, name: "P", members: ["claude/a", "claude/b"], createdAt: "" }) },
    ),
  );
  assert.equal(r.name, "a", r.why.join("\n"));
  assert.ok(r.why.includes("Skipped claude/b: same account as claude/a (one set of limits)"), r.why.join("\n"));
});

test("balance: the account with the most room to lose at its reset is picked", () => {
  const r = R.resolveForDir(inputs({ a: week(10, 50), b: week(0, 10) }));
  assert.equal(r.name, "b");
});

// ---------- a reserve for the account's own use ----------

test("inReserve: under RESERVE_PCT left in the fullest window", () => {
  assert.equal(B.RESERVE_PCT, 10);
  assert.equal(B.inReserve(usable(B.weigh(snap([{ key: "five_hour", util: 95, resetInH: 1 }]), NOW, 99))), true);
  assert.equal(B.inReserve(usable(B.weigh(snap([{ key: "five_hour", util: 90, resetInH: 1 }]), NOW, 99))), false);
  assert.equal(B.inReserve(usable(B.weigh(snap([{ key: "five_hour", util: 20, resetInH: 1 }, { key: "seven_day", util: 92, resetInH: 100 }]), NOW, 99))), true);
  assert.equal(B.inReserve(usable(B.weigh(snap([{ key: "five_hour", util: 20 }]), NOW, 99))), false);
});

test("balance: an account in reserve is kept out while another has room", () => {
  const usage = {
    // Without the reserve a wins: 5 %/h (5 left in 1 h) against b's 2 %/h (20 left in 10 h).
    a: snap([{ key: "five_hour", util: 95, resetInH: 1 }]),
    b: snap([{ key: "five_hour", util: 80, resetInH: 10 }]),
  };
  assert.ok(usable(B.weigh(usage.a, NOW, 99)).need > usable(B.weigh(usage.b, NOW, 99)).need);
  const r = R.resolveForDir(inputs(usage, { threshold: () => 99 }));
  assert.equal(r.name, "b", r.why.join("\n"));
  assert.ok(r.why.includes("Kept in reserve: claude/a (5h) — under 10% left while another account has room"), r.why.join("\n"));
  assert.ok(!r.why.some((l) => /^Skipped claude\/a/.test(l)), r.why.join("\n"));
});

test("balance: when every account is in reserve the current rule decides and no reserve line appears", () => {
  const usage = {
    a: snap([{ key: "five_hour", util: 95, resetInH: 1 }]),
    b: snap([{ key: "five_hour", util: 92, resetInH: 4 }]),
  };
  const r = R.resolveForDir(inputs(usage, { threshold: () => 99 }));
  assert.equal(r.name, "a", r.why.join("\n"));
  assert.ok(!r.why.some((l) => l.startsWith("Kept in reserve")), r.why.join("\n"));
});

test("balance: an account at exactly 90% is not in reserve", () => {
  const usage = {
    a: snap([{ key: "five_hour", util: 90, resetInH: 1 }]),
    b: snap([{ key: "five_hour", util: 50, resetInH: 8 }]),
  };
  const r = R.resolveForDir(inputs(usage, { threshold: () => 99 }));
  assert.equal(r.name, "a", r.why.join("\n"));
  assert.ok(!r.why.some((l) => l.startsWith("Kept in reserve")), r.why.join("\n"));
});

test("balance: the reserve reads the fullest window, not the window that is weighed", () => {
  // a's weighed window is the week (later reset, plenty left); its 5h window is nearly full.
  const usage = {
    a: snap([{ key: "five_hour", util: 95, resetInH: 1 }, { key: "seven_day", util: 10, resetInH: 24 }]),
    b: snap([{ key: "five_hour", util: 20, resetInH: 3 }, { key: "seven_day", util: 60, resetInH: 24 }]),
  };
  assert.ok(usable(B.weigh(usage.a, NOW, 99)).need > usable(B.weigh(usage.b, NOW, 99)).need);
  const r = R.resolveForDir(inputs(usage, { threshold: () => 99 }));
  assert.equal(r.name, "b", r.why.join("\n"));
});

test("balance: several accounts in reserve share one reason line", () => {
  const usage = {
    a: snap([{ key: "five_hour", util: 95, resetInH: 1 }]),
    c: snap([{ key: "seven_day", util: 93, resetInH: 2 }]),
    b: snap([{ key: "five_hour", util: 80, resetInH: 10 }]),
  };
  const r = R.resolveForDir(inputs(usage, { threshold: () => 99 }));
  assert.equal(r.name, "b", r.why.join("\n"));
  assert.equal(r.why.filter((l) => l.startsWith("Kept in reserve")).length, 1, r.why.join("\n"));
  assert.ok(r.why.includes("Kept in reserve: claude/a (5h), claude/c (7d) — under 10% left while another account has room"), r.why.join("\n"));
});

test("balance: a pool keeps its own rule — the reserve applies only to the plain balanced pick", () => {
  const usage = {
    a: snap([{ key: "five_hour", util: 95, resetInH: 1 }]),
    b: snap([{ key: "five_hour", util: 80, resetInH: 10 }]),
  };
  const r = R.resolveForDir(
    inputs(usage, { threshold: () => 99, mapping: { path: "/x", name: "pool:p" }, pool: (id) => ({ id, name: "P", members: ["claude/a", "claude/b"], createdAt: "" }) }),
  );
  assert.equal(r.name, "a", r.why.join("\n"));
  assert.ok(!r.why.some((l) => l.startsWith("Kept in reserve")), r.why.join("\n"));
});
