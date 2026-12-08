/**
 * Replay of the pick ledger: what the current account-balance rule chose, set
 * against candidate rules, judged in hindsight from each account's own usage
 * history. Pure — everything comes from the arguments, nothing is read or
 * written here. See scripts/measure-pick-replay.mjs for the file-reading front.
 */

import { level, weigh } from "./balance.js";
import type { HistorySample } from "./history.js";
import { MAX_WHY, type PickEntry } from "./picks.js";
import type { UsageSnapshot } from "./usage.js";

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const HORIZON_MS = 5 * HOUR_MS;
const FLAP_MS = 30 * MIN_MS;
const WEEK_MS = 7 * 24 * HOUR_MS;
const BALANCED_PREFIX = "No folder rule — balancing across";
const HEADER_RE = /^No folder rule — balancing across (\d+) \S+ account/;
/** The providers a ledger entry or history id may name — nothing else becomes a key in a report. */
export const PROVIDERS = ["claude", "codex", "antigravity", "gemini"] as const;
const PROVIDER_SET: ReadonlySet<string> = new Set(PROVIDERS);
const ID_RE = /^(claude|codex|antigravity|gemini)\/[^/]+$/;

export const RULES = ["current", "band80", "hysteresis20", "reserve", "pressure30"] as const;
export type RuleName = (typeof RULES)[number];

export interface ReplayOptions {
  thresholdPct?: number;
  staleMs?: number;
  resetDropPct?: number;
  band?: number;
  hysteresis?: number;
  reservePct?: number;
  pressureMs?: number;
}

export interface RuleStats {
  decisions: number;
  agreement: number;
  limitHits: number;
  /** Picks with no usage sample in the five hours after them: no verdict either way. */
  limitUnobserved: number;
  meanRestAtReset: number | null;
  flaps: number;
  picksByProfile: Record<string, number>;
}

export interface ProfileStats {
  resets: number;
  meanRestAtWeeklyReset: number | null;
  samplesAtLimit: number;
}

export interface ReplayReport {
  from: string | null;
  to: string | null;
  entries: number;
  skippedEntries: number;
  /** Balanced decisions found, scored or not. */
  decisions: number;
  /** Decisions that could not be compared (no usage for the chosen account, or no usable candidate). */
  unscored: number;
  byProvider: Record<string, number>;
  rules: Record<RuleName, RuleStats>;
  actual: RuleStats;
  profiles: Record<string, ProfileStats>;
}

interface Series {
  points: { ms: number; util: number }[];
  /** Index into `points` of each sample that is a reset. */
  resets: number[];
}

interface ProfileData {
  samples: { ms: number; sample: HistorySample }[];
  byKey: Map<string, Series>;
}

interface Cand {
  id: string;
  need: number;
  rest: number;
  /** The least room (100 − utilization) in any window the sample reports. */
  minRest: number;
  peak: number;
  key: string;
  fiveReset: number | null;
}

function buildProfile(samples: HistorySample[], dropPct: number): ProfileData {
  const sorted = samples
    .map((sample) => ({ ms: Date.parse(sample.at), sample }))
    .filter((s) => Number.isFinite(s.ms))
    .sort((a, b) => a.ms - b.ms);
  const byKey = new Map<string, Series>();
  for (const { ms, sample } of sorted) {
    for (const w of sample.windows) {
      if (typeof w.utilization !== "number") continue;
      let s = byKey.get(w.key);
      if (!s) byKey.set(w.key, (s = { points: [], resets: [] }));
      const prev = s.points[s.points.length - 1];
      // A reset is a drop of at least dropPct, or a fall to 2 % or less from a higher value.
      if (prev && (w.utilization <= prev.util - dropPct || (w.utilization <= 2 && prev.util > w.utilization))) s.resets.push(s.points.length);
      s.points.push({ ms, util: w.utilization });
    }
  }
  return { samples: sorted, byKey };
}

function isWeekly(key: string): boolean {
  return key === "seven_day" || key.startsWith("weekly_") || key.startsWith("seven_day_");
}

/**
 * When the window resets next after t: the first observed reset, else — for a
 * weekly window — the latest reset at or before t plus whole weeks until it is
 * past t. Null when none is known.
 */
function nextResetMs(s: Series | undefined, key: string, t: number): number | null {
  if (!s) return null;
  let last: number | null = null;
  for (const i of s.resets) {
    const ms = s.points[i].ms;
    if (ms > t) return ms;
    last = ms;
  }
  if (!isWeekly(key) || last === null) return null;
  return last + (Math.floor((t - last) / WEEK_MS) + 1) * WEEK_MS;
}

/** Room left (100 − utilization) at the last sample strictly before `ms`. */
function restBefore(s: Series, ms: number): number | null {
  let found: number | null = null;
  for (const pt of s.points) {
    if (pt.ms >= ms) break;
    found = 100 - pt.util;
  }
  return found;
}

function usageAt(p: ProfileData, t: number, staleMs: number): HistorySample | null {
  let found: { ms: number; sample: HistorySample } | null = null;
  for (const s of p.samples) {
    if (s.ms > t) break;
    found = s;
  }
  return found && t - found.ms <= staleMs ? found.sample : null;
}

function candidateAt(id: string, p: ProfileData, t: number, o: Required<ReplayOptions>, thresholdPct: number): Cand | null {
  const sample = usageAt(p, t, o.staleMs);
  if (!sample) return null;
  const snapshot: UsageSnapshot = {
    windows: sample.windows.map((w) => {
      const r = nextResetMs(p.byKey.get(w.key), w.key, t);
      return { key: w.key, label: w.key, utilization: w.utilization, resetsAt: r === null ? null : new Date(r).toISOString() };
    }),
    routines: null,
    capturedAt: sample.at,
  };
  const w = weigh(snapshot, t, thresholdPct);
  if (!w.usable) return null;
  const rests = sample.windows.filter((x) => typeof x.utilization === "number").map((x) => 100 - (x.utilization as number));
  return { id, need: w.need, rest: w.rest, minRest: Math.min(...rests), peak: w.peak, key: w.key, fiveReset: nextResetMs(p.byKey.get("five_hour"), "five_hour", t) };
}

function pickCurrent(cs: Cand[], score: (c: Cand) => number = (c) => c.need): Cand {
  const top = cs.reduce((a, b) => (score(b) > score(a) ? b : a));
  const tied = cs.filter((c) => level(score(c), score(top)));
  return tied.reduce((a, b) => (b.peak < a.peak ? b : a));
}

interface Outcome {
  limitHit: boolean;
  /** At least one sample of the profile lies in (t, t + 5 h]. */
  observed: boolean;
  rest: number | null;
}

function outcome(p: ProfileData, t: number, thresholdPct: number): Outcome {
  let limitHit = false;
  let observed = false;
  for (const { ms, sample } of p.samples) {
    if (ms <= t || ms > t + HORIZON_MS) continue;
    observed = true;
    if (sample.windows.some((w) => typeof w.utilization === "number" && w.utilization >= thresholdPct)) limitHit = true;
  }
  // Rest is the week's: what was left unused when it reset.
  const week = p.byKey.get("seven_day");
  const reset = nextResetMs(week, "seven_day", t);
  const rest = week && reset !== null ? restBefore(week, reset) : null;
  return { limitHit, observed, rest };
}

class Tally {
  decisions = 0;
  agree = 0;
  limitHits = 0;
  unobserved = 0;
  rests: number[] = [];
  flaps = 0;
  by: Record<string, number> = {};
  private last = new Map<string, { ms: number; id: string }>();
  add(provider: string, t: number, id: string, real: string, out: Outcome): void {
    this.decisions++;
    if (id === real) this.agree++;
    if (!out.observed) this.unobserved++;
    else if (out.limitHit) this.limitHits++;
    if (out.rest !== null) this.rests.push(out.rest);
    const prev = this.last.get(provider);
    if (prev && t - prev.ms < FLAP_MS && prev.id !== id) this.flaps++;
    this.last.set(provider, { ms: t, id });
    this.by[id] = (this.by[id] ?? 0) + 1;
  }
  stats(): RuleStats {
    return {
      decisions: this.decisions,
      agreement: this.decisions ? this.agree / this.decisions : 0,
      limitHits: this.limitHits,
      limitUnobserved: this.unobserved,
      meanRestAtReset: this.rests.length ? this.rests.reduce((a, b) => a + b, 0) / this.rests.length : null,
      flaps: this.flaps,
      picksByProfile: this.by,
    };
  }
}

const LIMIT_RE = /^Skipped (\S+): at \d+(?:\.\d+)? ?% of its .* window \(limit (\d+(?:\.\d+)?)%\)$/;

/** Profiles the resolver dropped for a reason the history cannot recompute. */
function structuralSkips(why: string[]): Set<string> {
  const out = new Set<string>();
  for (const line of why) {
    const m = /^Skipped (\S+): (.*)$/.exec(line);
    if (!m) continue;
    if (/\(limit \d+(\.\d+)?%\)$/.test(m[2])) continue;
    out.add(m[1]);
  }
  return out;
}

export function replayPicks(picks: PickEntry[], histories: Record<string, HistorySample[]>, opts: ReplayOptions = {}): ReplayReport {
  const o: Required<ReplayOptions> = {
    thresholdPct: 98,
    staleMs: 2 * HOUR_MS,
    resetDropPct: 10,
    band: 0.8,
    hysteresis: 0.2,
    reservePct: 10,
    pressureMs: 30 * MIN_MS,
    ...opts,
  };
  const ids = Object.keys(histories)
    .filter((id) => ID_RE.test(id))
    .sort();
  const data = new Map<string, ProfileData>(ids.map((id) => [id, buildProfile(histories[id], o.resetDropPct)]));

  let skippedEntries = 0;
  const timed: { e: PickEntry; t: number }[] = [];
  for (const e of picks) {
    const t = Date.parse(e.at);
    if (Number.isFinite(t)) timed.push({ e, t });
    else skippedEntries++;
  }
  timed.sort((a, b) => a.t - b.t);
  const tallies = {} as Record<RuleName, Tally>;
  for (const r of RULES) tallies[r] = new Tally();
  const actual = new Tally();
  const prevPick = new Map<string, string>(); // `${rule}|${provider}` → id
  const ownPicks = new Map<RuleName, { ms: number; id: string }[]>(RULES.map((r) => [r, []]));
  /** Each profile's own limit, as the ledger last stated it. */
  const limits = new Map<string, number>();
  const limitOf = (id: string): number => limits.get(id) ?? o.thresholdPct;

  let decisions = 0;
  let unscored = 0;
  let from: string | null = null;
  let to: string | null = null;
  const byProvider: Record<string, number> = {};

  for (const { e, t } of timed) {
    const why = Array.isArray(e.why) ? e.why.filter((l): l is string => typeof l === "string") : [];
    if (!PROVIDER_SET.has(e.provider)) {
      skippedEntries++;
      continue;
    }
    for (const line of why) {
      const m = LIMIT_RE.exec(line);
      if (m && ID_RE.test(m[1])) limits.set(m[1], Number(m[2]));
    }
    const chosen = e.chosen;
    // A decision is a balanced header (a Strategy line may precede it) plus the line naming the pick.
    if (
      typeof chosen !== "string" ||
      !ID_RE.test(chosen) ||
      !chosen.startsWith(`${e.provider}/`) ||
      !why.some((l) => l.startsWith(BALANCED_PREFIX)) ||
      !why.some((l) => l.startsWith(`Picked ${chosen}:`))
    ) {
      skippedEntries++;
      continue;
    }
    decisions++;
    const iso = new Date(t).toISOString();
    from ??= iso;
    to = iso;
    byProvider[e.provider] = (byProvider[e.provider] ?? 0) + 1;

    const excluded = structuralSkips(why);
    const pool = new Set(ids.filter((id) => id.startsWith(`${e.provider}/`) && !excluded.has(id)));
    pool.add(chosen);
    // The ledger's own roster must add up, or the replay weighs a different set of accounts.
    const header = HEADER_RE.exec(why.find((l) => l.startsWith(BALANCED_PREFIX)) ?? "");
    const named = [...excluded].filter((id) => !pool.has(id)).length;
    if (!header || Number(header[1]) !== pool.size + named || (Array.isArray(e.why) ? e.why.length : 0) >= MAX_WHY) {
      unscored++;
      continue;
    }
    const cands: Cand[] = [];
    for (const id of [...pool].sort()) {
      const p = data.get(id);
      const c = p ? candidateAt(id, p, t, o, limitOf(id)) : null;
      if (c) cands.push(c);
    }
    const chosenData = data.get(chosen);
    if (!chosenData || !usageAt(chosenData, t, o.staleMs) || !cands.length) {
      unscored++;
      continue;
    }

    const best = Math.max(...cands.map((c) => c.need));
    const choose = (rule: RuleName): Cand => {
      switch (rule) {
        case "current":
          return pickCurrent(cands);
        case "band80": {
          const inBand = cands.filter((c) => c.need >= o.band * best);
          return inBand.reduce((a, b) => {
            const ar = a.fiveReset ?? Infinity;
            const br = b.fiveReset ?? Infinity;
            return br < ar || (br === ar && b.need > a.need) ? b : a;
          });
        }
        case "hysteresis20": {
          const prev = prevPick.get(`${rule}|${e.provider}`);
          const keep = cands.find((c) => c.id === prev);
          return keep && keep.need >= best / (1 + o.hysteresis) ? keep : pickCurrent(cands);
        }
        case "reserve": {
          // Room is room in every window, not only the weighed one; with none to spare the
          // current rule decides, as the live pick does.
          const roomy = cands.filter((c) => c.minRest >= o.reservePct);
          return pickCurrent(roomy.length ? roomy : cands);
        }
        case "pressure30": {
          const mine = ownPicks.get(rule) ?? [];
          const n = (c: Cand) => mine.filter((m) => m.id === c.id && m.ms <= t && t - m.ms <= o.pressureMs).length;
          return pickCurrent(cands, (c) => c.need / (1 + n(c)));
        }
      }
    };

    const judge = (id: string) => outcome(data.get(id) as ProfileData, t, limitOf(id));
    actual.add(e.provider, t, chosen, chosen, judge(chosen));
    for (const rule of RULES) {
      const c = choose(rule);
      tallies[rule].add(e.provider, t, c.id, chosen, judge(c.id));
      prevPick.set(`${rule}|${e.provider}`, c.id);
      ownPicks.get(rule)?.push({ ms: t, id: c.id });
    }
  }

  const rules = {} as Record<RuleName, RuleStats>;
  for (const r of RULES) rules[r] = tallies[r].stats();

  const profiles: Record<string, ProfileStats> = {};
  for (const id of ids) {
    const p = data.get(id) as ProfileData;
    const weekly = p.byKey.get("seven_day");
    const rests = (weekly?.resets ?? []).map((i) => 100 - (weekly as Series).points[i - 1].util);
    profiles[id] = {
      resets: weekly?.resets.length ?? 0,
      meanRestAtWeeklyReset: rests.length ? rests.reduce((a, b) => a + b, 0) / rests.length : null,
      samplesAtLimit: p.samples.filter((s) => s.sample.windows.some((w) => typeof w.utilization === "number" && w.utilization >= o.thresholdPct)).length,
    };
  }

  return { from, to, entries: picks.length, skippedEntries, decisions, unscored, byProvider, rules, actual: actual.stats(), profiles };
}

/** Every profile id replaced by `provider#n`, n counting per provider over the sorted ids. */
export function anonymiseReport(report: ReplayReport): ReplayReport {
  const all = new Set<string>(Object.keys(report.profiles));
  for (const s of [report.actual, ...Object.values(report.rules)]) for (const id of Object.keys(s.picksByProfile)) all.add(id);
  const counts: Record<string, number> = {};
  const map = new Map<string, string>();
  for (const id of [...all].sort()) {
    const provider = ID_RE.test(id) ? id.slice(0, id.indexOf("/")) : "profile";
    counts[provider] = (counts[provider] ?? 0) + 1;
    map.set(id, `${provider}#${counts[provider]}`);
  }
  const rename = <T>(rec: Record<string, T>): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(rec)) out[map.get(k) ?? k] = v;
    return out;
  };
  const stats = (s: RuleStats): RuleStats => ({ ...s, picksByProfile: rename(s.picksByProfile) });
  const rules = {} as Record<RuleName, RuleStats>;
  for (const r of RULES) rules[r] = stats(report.rules[r]);
  const byProvider: Record<string, number> = {};
  for (const [k, v] of Object.entries(report.byProvider)) {
    const key = PROVIDER_SET.has(k) ? k : "other";
    byProvider[key] = (byProvider[key] ?? 0) + v;
  }
  return { ...report, byProvider, rules, actual: stats(report.actual), profiles: rename(report.profiles) };
}
