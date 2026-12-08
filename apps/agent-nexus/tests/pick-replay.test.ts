import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import type { HistorySample } from "../src/history.js";
import type { PickEntry } from "../src/picks.js";

const P = await import("../src/pick-replay.js");

const T = Date.parse("2026-11-01T12:00:00Z");
const MIN = 60_000;
const at = (min: number) => new Date(T + min * MIN).toISOString();

function s(min: number, w: Record<string, number>): HistorySample {
  return { at: at(min), windows: Object.entries(w).map(([key, utilization]) => ({ key, utilization })) };
}
/** A history of one five-hour window: [minutes from T, utilization]. */
function five(...pts: [number, number][]): HistorySample[] {
  return pts.map(([m, u]) => s(m, { five_hour: u }));
}
function seven(u: number, min = -10): HistorySample[] {
  return [s(min, { seven_day: u })];
}
const DAY = 1440;
const header = (n: number, provider = "claude") => `No folder rule — balancing across ${n} ${provider} account${n === 1 ? "" : "s"} by what each would lose at its reset`;
/** A balanced decision: header for a roster of `n`, optional lines between, then the `Picked` line. */
function pick(min: number, chosen: string | null, n = 1, extra: string[] = []): PickEntry {
  if (chosen === null) return { at: at(min), provider: "claude", chosen, why: ["No active profile — nothing to pick"] };
  return { at: at(min), provider: chosen.split("/")[0], chosen, why: [header(n, chosen.split("/")[0]), ...extra, `Picked ${chosen}: 60% of its 5h window left, resets in 5 h (12.0 %/h to use it up) · usage checked just now`] };
}
function only(report: ReturnType<typeof P.replayPicks>, rule: (typeof P.RULES)[number]): Record<string, number> {
  return report.rules[rule].picksByProfile;
}

test("entries that are not balanced decisions are counted and ignored", () => {
  const r = P.replayPicks(
    [
      { ...pick(0, "claude/A"), why: ["Rule: folder ~/x → claude/A"] },
      pick(1, null),
      pick(2, "claude/A"),
    ],
    { "claude/A": seven(50) },
  );
  assert.equal(r.entries, 3);
  assert.equal(r.skippedEntries, 2);
  assert.equal(r.decisions, 1);
  assert.equal(r.from, at(2));
  assert.deepEqual(r.byProvider, { claude: 1 });
  assert.equal(r.actual.decisions, 1);
});

test("a header after a Strategy line is a balanced decision", () => {
  const e = pick(0, "claude/A", 1);
  e.why.unshift("Strategy default — claude/Z cannot take work right now, balancing across the rest");
  const r = P.replayPicks([e], { "claude/A": seven(50) });
  assert.equal(r.skippedEntries, 0);
  assert.equal(r.decisions, 1);
  assert.equal(r.actual.decisions, 1);
});

test("a header with no Picked line is a fallback, not a decision", () => {
  const fallback: PickEntry = { at: at(0), provider: "claude", chosen: "claude/A", why: [header(1), "No account has fresh usage to weigh — using the plain-start account"] };
  const shared: PickEntry = { at: at(1), provider: "claude", chosen: "claude/A", why: [header(1), "Strategy default — claude/A already has a live session — sharing it"] };
  const other: PickEntry = { ...pick(2, "claude/A"), why: [header(1), "Picked claude/Z: 10% left"] };
  const r = P.replayPicks([fallback, shared, other], { "claude/A": seven(50) });
  assert.equal(r.decisions, 0);
  assert.equal(r.skippedEntries, 3);
});

test("a roster that does not add up makes the decision unscored", () => {
  const histories = { "claude/A": seven(50), "claude/B": seven(40) };
  // The ledger weighed three accounts; only two histories exist.
  const r = P.replayPicks([pick(0, "claude/A", 3)], histories);
  assert.equal(r.decisions, 1);
  assert.equal(r.unscored, 1);
  assert.equal(r.rules.current.decisions, 0);
  // Structural skips named in the entry count towards the roster.
  const ok = P.replayPicks([pick(0, "claude/A", 3, ["Skipped claude/Z: disabled"])], histories);
  assert.equal(ok.unscored, 0);
  // An extra history the ledger never weighed (an archived profile) breaks the roster too.
  const extra = P.replayPicks([pick(0, "claude/A", 2)], { ...histories, "claude/Old": seven(10) });
  assert.equal(extra.unscored, 1);
});

test("a why list at the ledger's line cap is unscored: skips may be cut off", () => {
  const e = pick(0, "claude/A", 1, Array.from({ length: 18 }, (_, i) => `Note: filler ${i}`));
  assert.equal(e.why.length, 20);
  const r = P.replayPicks([e], { "claude/A": seven(50) });
  assert.equal(r.decisions, 1);
  assert.equal(r.unscored, 1);
  assert.equal(r.actual.decisions, 0);
});

test("structural skips stay excluded, a (limit N%) skip is recomputed from the history", () => {
  const histories = { "claude/A": seven(80), "claude/B": seven(10), "claude/C": seven(40), "claude/D": seven(0) };
  const r = P.replayPicks(
    [
      pick(0, "claude/A", 4, [
        "Skipped claude/B: disabled",
        "Skipped claude/C: at 99% of its 5h window (limit 98%)",
        "Skipped claude/D: usage checked 3 h ago (too old to trust)",
      ]),
    ],
    histories,
  );
  // B and D would beat C (90 and 100 vs 60 left over a week) if they were not excluded.
  assert.deepEqual(only(r, "current"), { "claude/C": 1 });
});

test("a stale usage sample drops a candidate; an unknown chosen makes the decision unscored", () => {
  const histories = { "claude/A": [s(-180, { seven_day: 0 })], "claude/B": seven(80) };
  const r = P.replayPicks([pick(0, "claude/B", 2)], histories);
  assert.deepEqual(only(r, "current"), { "claude/B": 1 }); // A would win, but its usage is 3 h old
  const u = P.replayPicks([pick(0, "claude/A", 2)], histories);
  assert.equal(u.decisions, 1);
  assert.equal(u.unscored, 1);
  assert.equal(u.rules.current.decisions, 0);
  assert.equal(u.actual.decisions, 0);
});

test("a reset is inferred from a drop; rest at reset is read from the sample before it", () => {
  const A: HistorySample[] = [
    s(-10, { five_hour: 80, seven_day: 50 }),
    s(50, { five_hour: 85, seven_day: 52 }),
    s(60, { five_hour: 5, seven_day: 53 }), // five_hour reset
    s(120, { five_hour: 6, seven_day: 10 }), // seven_day reset: a drop of 43
  ];
  const r = P.replayPicks([pick(0, "claude/A")], { "claude/A": A });
  assert.equal(r.actual.meanRestAtReset, 47);
  assert.deepEqual(r.profiles["claude/A"], { resets: 1, meanRestAtWeeklyReset: 47, samplesAtLimit: 0 });
  // A drop of 43 is no reset when the drop must be 50, and the week has no earlier reset to extrapolate from.
  const strict = P.replayPicks([pick(0, "claude/A")], { "claude/A": A }, { resetDropPct: 50 });
  assert.equal(strict.actual.meanRestAtReset, null);
  assert.deepEqual(strict.profiles["claude/A"], { resets: 0, meanRestAtWeeklyReset: null, samplesAtLimit: 0 });
});

test("rest at reset is the week's, not the weighed window's", () => {
  const A: HistorySample[] = [
    s(-10, { five_hour: 80, seven_day: 40 }),
    s(60, { five_hour: 5, seven_day: 45 }), // five_hour reset in 1 h; the week resets later
    s(200, { five_hour: 6, seven_day: 5 }),
  ];
  const r = P.replayPicks([pick(0, "claude/A")], { "claude/A": A });
  assert.equal(r.actual.meanRestAtReset, 55); // week: 100 - 45, not the five-hour window's 100 - 80 -> 20
});

test("a drop of exactly resetDropPct, or a fall to 2 % or less, is a reset", () => {
  const r = P.replayPicks([], {
    "claude/Exact": [s(-30, { seven_day: 50 }), s(-20, { seven_day: 40 })],
    "claude/Near0": [s(-30, { seven_day: 3 }), s(-20, { seven_day: 1 })],
    "claude/Flat0": [s(-30, { seven_day: 2 }), s(-20, { seven_day: 2 })],
    "claude/Small": [s(-30, { seven_day: 50 }), s(-20, { seven_day: 41 })],
  });
  assert.equal(r.profiles["claude/Exact"].resets, 1);
  assert.equal(r.profiles["claude/Near0"].resets, 1);
  assert.equal(r.profiles["claude/Flat0"].resets, 0);
  assert.equal(r.profiles["claude/Small"].resets, 0);
});

test("a weekly reset is extrapolated in whole weeks from the latest one seen", () => {
  const A: HistorySample[] = [s(-14 * DAY, { seven_day: 80 }), s(-13 * DAY, { seven_day: 5 }), s(-10, { seven_day: 40 })];
  // Reset at -13 d, so the next is at +1 d (-13 + 14); the last sample before it reads 40 % used.
  const r = P.replayPicks([pick(0, "claude/A")], { "claude/A": A });
  assert.equal(r.actual.meanRestAtReset, 60);
  // No reset ever observed: nothing to extrapolate from.
  const none = P.replayPicks([pick(0, "claude/A")], { "claude/A": seven(50) });
  assert.equal(none.actual.meanRestAtReset, null);
});

test("a window without an observed reset gives no rest at reset", () => {
  const r = P.replayPicks([pick(0, "claude/A")], { "claude/A": five([-10, 30], [30, 40]) });
  assert.equal(r.actual.meanRestAtReset, null);
});

test("current: highest need, a level tie goes to the lowest peak", () => {
  // Both weigh 60 % left over 5 h = 12 %/h; A's fullest window is the 70 % week, B's the 40 %.
  const histories = {
    "claude/A": [s(-10, { five_hour: 40, seven_day: 70 }), s(300, { five_hour: 0, seven_day: 70 })],
    "claude/B": [s(-10, { five_hour: 40, seven_day: 30 }), s(300, { five_hour: 0, seven_day: 30 })],
  };
  const r = P.replayPicks([pick(0, "claude/A", 2)], histories);
  assert.deepEqual(only(r, "current"), { "claude/B": 1 });
  assert.equal(r.rules.current.agreement, 0);
  // Clearly more need beats a lower peak.
  const more = P.replayPicks([pick(0, "claude/A", 2)], { ...histories, "claude/B": [s(-10, { five_hour: 60, seven_day: 30 }), s(300, { five_hour: 0, seven_day: 30 })] });
  assert.deepEqual(only(more, "current"), { "claude/A": 1 });
});

test("band80 takes the earliest five-hour reset inside the band, not the highest need", () => {
  const histories = {
    "claude/M": five([-10, 20], [180, 0]), // 80 left, resets in 3 h: 26.7 %/h
    "claude/N": five([-10, 40], [150, 0]), // 60 left, resets in 2.5 h: 24 %/h, inside the band
  };
  const r = P.replayPicks([pick(0, "claude/M", 2)], histories);
  assert.deepEqual(only(r, "current"), { "claude/M": 1 });
  assert.deepEqual(only(r, "band80"), { "claude/N": 1 });
  assert.equal(r.rules.band80.agreement, 0);
  assert.equal(r.rules.current.agreement, 1);
  // Outside a 95 % band N no longer qualifies.
  const tight = P.replayPicks([pick(0, "claude/M", 2)], histories, { band: 0.95 });
  assert.deepEqual(only(tight, "band80"), { "claude/M": 1 });
});

test("hysteresis20 keeps its previous pick while it is within 20 % of the best", () => {
  const histories = {
    "claude/X": five([-10, 40], [5, 52], [300, 0]), // d1: 60 left; d2: 48 left
    "claude/Y": five([-10, 50], [5, 45], [300, 0]), // d1: 50 left; d2: 55 left
  };
  const r = P.replayPicks([pick(0, "claude/X", 2), pick(10, "claude/X", 2)], histories);
  // d1: X 12.0 > Y 10.0. d2 (4.83 h to reset): X 9.93, Y 11.38 — Y is best, X is within 1/1.2 of it.
  assert.deepEqual(only(r, "current"), { "claude/X": 1, "claude/Y": 1 });
  assert.deepEqual(only(r, "hysteresis20"), { "claude/X": 2 });
  assert.equal(r.rules.current.flaps, 1);
  assert.equal(r.rules.hysteresis20.flaps, 0);
  assert.equal(r.rules.current.agreement, 0.5);
  assert.equal(r.rules.hysteresis20.agreement, 1);
  // With no tolerance it switches like current.
  const none = P.replayPicks([pick(0, "claude/X", 2), pick(10, "claude/X", 2)], histories, { hysteresis: 0 });
  assert.deepEqual(only(none, "hysteresis20"), { "claude/X": 1, "claude/Y": 1 });
});

test("reserve skips an account with little left, in any window", () => {
  const histories = {
    "claude/K": five([-10, 92], [60, 0]), // 8 % left, 1 h: 8 %/h
    "claude/L": five([-10, 50], [600, 0]), // 50 % left, 10 h: 5 %/h
  };
  const r = P.replayPicks([pick(0, "claude/L", 2)], histories);
  assert.deepEqual(only(r, "current"), { "claude/K": 1 });
  assert.deepEqual(only(r, "reserve"), { "claude/L": 1 });
  // Lowering the reserve to 5 % lets K back in.
  const lax = P.replayPicks([pick(0, "claude/L", 2)], histories, { reservePct: 5 });
  assert.deepEqual(only(lax, "reserve"), { "claude/K": 1 });
  // The weighed window has room, but the week is nearly spent: the reserve looks at every window.
  const week = {
    "claude/P": [s(-10, { five_hour: 20, seven_day: 95 }), s(300, { five_hour: 0, seven_day: 95 })], // 16 %/h
    "claude/Q": [s(-10, { five_hour: 40, seven_day: 30 }), s(300, { five_hour: 0, seven_day: 30 })], // 12 %/h
  };
  const w = P.replayPicks([pick(0, "claude/Q", 2)], week);
  assert.deepEqual(only(w, "current"), { "claude/P": 1 });
  assert.deepEqual(only(w, "reserve"), { "claude/Q": 1 });
});

test("reserve falls back to the current rule when no candidate has room, as the live pick does", () => {
  const histories = {
    "claude/K": five([-10, 92], [60, 0]),
    "claude/L": five([-10, 95], [600, 0]),
  };
  const r = P.replayPicks([pick(0, "claude/L", 2), pick(10, "claude/L", 2)], histories);
  assert.equal(r.rules.reserve.decisions, 2);
  assert.deepEqual(only(r, "reserve"), only(r, "current"));
  assert.equal(r.rules.reserve.limitHits, r.rules.current.limitHits);
});

test("from and to are normalised timestamps, never the ledger's own text", () => {
  const raw = "Sun, 01 Nov 2026 12:00:00 GMT (claude/secret-name /Users/alice)";
  const e = { ...pick(0, "claude/A", 1), at: raw };
  const r = P.replayPicks([e], { "claude/A": seven(50) });
  assert.equal(r.decisions, 1);
  assert.equal(r.from, new Date(Date.parse(raw)).toISOString());
  assert.equal(r.to, r.from);
  assert.ok(!JSON.stringify(P.anonymiseReport(r)).includes("alice"));
});

test("pressure30 spreads two quick picks over the accounts", () => {
  const histories = {
    "claude/A": five([-10, 40], [300, 0]), // 60 left
    "claude/B": five([-10, 46], [300, 0]), // 54 left
  };
  const r = P.replayPicks([pick(0, "claude/A", 2), pick(10, "claude/A", 2)], histories);
  assert.deepEqual(only(r, "current"), { "claude/A": 2 });
  assert.deepEqual(only(r, "pressure30"), { "claude/A": 1, "claude/B": 1 });
  assert.equal(r.rules.pressure30.flaps, 1);
  assert.equal(r.rules.current.flaps, 0);
  // Ten minutes after an earlier pick is outside a 5-minute pressure window.
  const short = P.replayPicks([pick(0, "claude/A", 2), pick(10, "claude/A", 2)], histories, { pressureMs: 5 * MIN });
  assert.deepEqual(only(short, "pressure30"), { "claude/A": 2 });
  // An earlier entry in the same millisecond is still an earlier pick.
  const same = P.replayPicks([pick(0, "claude/A", 2), pick(0, "claude/A", 2)], histories);
  assert.deepEqual(only(same, "pressure30"), { "claude/A": 1, "claude/B": 1 });
});

test("a limit hit counts only inside the five-hour look-ahead", () => {
  const histories = {
    "claude/A": five([-10, 30], [120, 99], [360, 99]), // hits the limit 2 h in; the sample at 6 h is outside the look-ahead
    "claude/B": five([-10, 50]),
  };
  const r = P.replayPicks([pick(0, "claude/B", 2)], histories);
  assert.deepEqual(only(r, "current"), { "claude/A": 1 }); // 70 % left over 5 h beats 50 %
  assert.equal(r.rules.current.limitHits, 1);
  assert.equal(r.actual.limitHits, 0);
  assert.equal(r.profiles["claude/A"].samplesAtLimit, 2);
  assert.equal(r.profiles["claude/B"].samplesAtLimit, 0);
  // Only the sample beyond 5 h is at the limit: not a hit. Without the bound it would be one.
  const late = { "claude/A": five([-10, 30], [120, 50], [360, 99]), "claude/B": five([-10, 50]) };
  const l = P.replayPicks([pick(0, "claude/B", 2)], late);
  assert.deepEqual(only(l, "current"), { "claude/A": 1 });
  assert.equal(l.rules.current.limitHits, 0);
  assert.equal(l.rules.current.limitUnobserved, 0);
});

test("a pick with no sample after it is unobserved, not a clean outcome", () => {
  const histories = { "claude/A": five([-10, 30]), "claude/B": five([-10, 50]) };
  const r = P.replayPicks([pick(0, "claude/B", 2)], histories);
  assert.deepEqual(only(r, "current"), { "claude/A": 1 });
  assert.equal(r.rules.current.limitUnobserved, 1);
  assert.equal(r.rules.current.limitHits, 0);
  assert.equal(r.actual.limitUnobserved, 1);
});

test("a profile's own limit, as the ledger recorded it, replaces the default threshold", () => {
  const histories = {
    "claude/A": five([-70, 96]), // under the default 98 %, over its own 95 %
    "claude/B": five([-70, 97]),
  };
  const limited = "Skipped claude/A: at 96% of its 5h window (limit 95%)";
  const r = P.replayPicks([pick(-60, "claude/B", 2, [limited]), pick(0, "claude/B", 2)], histories);
  // A would win on need (4 vs 3 left) at the default limit; the ledger says A stops at 95 %.
  assert.deepEqual(only(r, "current"), { "claude/B": 2 });
  // The same limit judges a later sample of that profile.
  const hist2 = { "claude/A": five([-70, 90], [60, 96]), "claude/B": five([-70, 50]) };
  const h = P.replayPicks([pick(-60, "claude/B", 2, [limited]), pick(0, "claude/A", 2)], hist2);
  assert.equal(h.actual.limitHits, 1);
  const d = P.replayPicks([pick(0, "claude/A", 2)], hist2);
  assert.equal(d.actual.limitHits, 0);
});

test("an entry with an unreadable time is dropped before the ordering", () => {
  const bad: PickEntry = { ...pick(5, "claude/A"), at: "not a time" };
  const r = P.replayPicks([pick(10, "claude/A"), bad, pick(0, "claude/A")], { "claude/A": five([-10, 30], [20, 40]) });
  assert.equal(r.skippedEntries, 1);
  assert.equal(r.decisions, 2);
  assert.equal(r.from, at(0));
  assert.equal(r.to, at(10));
});

test("a provider outside the fixed set, or a history id outside it, never becomes a key", () => {
  const evil: PickEntry = { at: at(0), provider: "/Users/alice/x", chosen: "/Users/alice/x/p", why: [header(1, "/Users/alice/x"), "Picked /Users/alice/x/p: 1% left"] };
  const other: PickEntry = { ...pick(1, "claude/A"), provider: "foo", chosen: "foo/A" };
  const r = P.replayPicks([evil, other, pick(2, "claude/A", 1)], { "claude/A": seven(50), "alice-work/p": seven(10), "claude/a/b": seven(10) });
  assert.equal(r.skippedEntries, 2);
  assert.deepEqual(Object.keys(r.byProvider), ["claude"]);
  assert.deepEqual(Object.keys(r.profiles), ["claude/A"]);
  const text = JSON.stringify(P.anonymiseReport(r));
  assert.ok(!text.includes("alice"));
  assert.ok(!text.includes("foo"));
});

test("anonymiseReport leaves no profile id behind", () => {
  const histories = {
    "claude/zed-private": five([-10, 40], [5, 52], [300, 0]),
    "claude/amy-private": five([-10, 50], [5, 45], [300, 0]),
    "codex/mia-private": five([-10, 10]),
  };
  const r = P.replayPicks([pick(0, "claude/zed-private", 2), pick(10, "claude/zed-private", 2)], histories);
  const text = JSON.stringify(P.anonymiseReport(r));
  for (const name of ["zed-private", "amy-private", "mia-private"]) assert.ok(!text.includes(name), name);
  const a = P.anonymiseReport(r);
  // Sorted ids: claude/amy → claude#1, claude/zed → claude#2, codex/mia → codex#1.
  assert.deepEqual(Object.keys(a.profiles).sort(), ["claude#1", "claude#2", "codex#1"]);
  assert.deepEqual(a.rules.hysteresis20.picksByProfile, { "claude#2": 2 });
  assert.equal(a.decisions, r.decisions);
});

test("anonymiseReport leaves no non-provider string as a key, even on a hand-built report", () => {
  const r = P.replayPicks([pick(0, "claude/A")], { "claude/A": seven(50) });
  const dirty = { ...r, byProvider: { "/Users/alice/x": 3, claude: 1 }, profiles: { ...r.profiles, "alice-work/p": r.profiles["claude/A"] } };
  const text = JSON.stringify(P.anonymiseReport(dirty));
  assert.ok(!text.includes("alice"));
});

// The script that reads the person's files: errors name no path and no error text.
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/measure-pick-replay.mjs");
function runScript(args: string[]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-replay-home-"));
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOME: home } });
}

test("measure-pick-replay: an unreadable ledger or history dir exits 2 and names no path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-replay-"));
  const ghost = path.join(dir, "zelda-secret-user", "picks.jsonl");
  const a = runScript(["--picks", ghost, "--histories", dir]);
  assert.equal(a.status, 2);
  assert.ok(a.stderr.includes("measure-pick-replay: cannot read the ledger"), a.stderr);
  assert.ok(!a.stderr.includes("zelda-secret-user"));
  const ledger = path.join(dir, "picks.jsonl");
  fs.writeFileSync(ledger, "");
  const b = runScript(["--picks", ledger, "--histories", path.join(dir, "zelda-secret-user")]);
  assert.equal(b.status, 2);
  assert.ok(b.stderr.includes("measure-pick-replay: cannot read the history directory"), b.stderr);
  assert.ok(!b.stderr.includes("zelda-secret-user"));
});

test("measure-pick-replay: only first-level directories named after a provider count", { skip: fs.existsSync(path.resolve(path.dirname(SCRIPT), "../dist/pick-replay.js")) ? false : "run `npm run build` first" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-replay-"));
  const hist = JSON.stringify({ samples: [s(-10, { seven_day: 50 })] });
  for (const id of ["claude/A", "evil-user/p"]) {
    fs.mkdirSync(path.join(dir, "h", id), { recursive: true });
    fs.writeFileSync(path.join(dir, "h", id, "usage-history.json"), hist);
  }
  fs.writeFileSync(path.join(dir, "picks.jsonl"), "");
  const r = runScript(["--picks", path.join(dir, "picks.jsonl"), "--histories", path.join(dir, "h")]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes("evil"));
  assert.deepEqual(Object.keys(JSON.parse(r.stdout).profiles), ["claude#1"]);
});
