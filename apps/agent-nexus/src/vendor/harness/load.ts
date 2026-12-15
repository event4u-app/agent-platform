// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The load decision (step 1.12, D19) as a table of data: target class x
// `load: yes` on the entry x size against the ceiling x writes -> run, ask or
// refuse. production and unknown never run a load and refuse a writing one;
// no seat clears either. An entry that shares anything with production turns
// run into ask (1.11).

import { DEFAULT_HARNESS_SETTINGS, type HarnessSettings } from './settings.js';

/** The owner's `loadGate` setting (crowd CQ2, CQ6). */
export type LoadGate = HarnessSettings['loadGate'];
import type { EnvironmentEntry } from './target.js';
import type { Load, TargetClass, Verdict, VerdictKind } from './types.js';

export interface LoadRow {
    target: TargetClass | TargetClass[];
    loadYes: boolean | '*';
    size: 'within' | 'over' | '*';
    writes: boolean | '*';
    verdict: Extract<VerdictKind, 'run' | 'ask' | 'refuse'>;
}

export const LOAD_TABLE: readonly LoadRow[] = [
    // local runs up to its ceiling; `load: yes` has no entry to sit on there.
    { target: 'local', loadYes: '*', size: 'within', writes: '*', verdict: 'run' },
    { target: 'local', loadYes: '*', size: 'over', writes: '*', verdict: 'ask' },
    // declared development and staging run only with `load: yes`, within the entry's ceiling.
    { target: ['development', 'staging'], loadYes: true, size: 'within', writes: '*', verdict: 'run' },
    { target: ['development', 'staging'], loadYes: true, size: 'over', writes: '*', verdict: 'ask' },
    { target: ['development', 'staging'], loadYes: false, size: '*', writes: '*', verdict: 'ask' },
    // production and unknown: ask every run; a writing load is refused.
    { target: ['production', 'unknown'], loadYes: '*', size: '*', writes: false, verdict: 'ask' },
    { target: ['production', 'unknown'], loadYes: '*', size: '*', writes: true, verdict: 'refuse' },
];

/** The default ceiling on `local`: the owner's default (2026-12-09); the setting's `localLoadCeiling` changes it. */
export const LOCAL_LOAD_CEILING = DEFAULT_HARNESS_SETTINGS.localLoadCeiling;

export interface LoadCell {
    target: TargetClass;
    loadYes: boolean;
    size: 'within' | 'over';
    writes: boolean;
}

const matches = <T>(rule: T | '*', v: T) => rule === '*' || rule === v;

/** The table's verdict for one cell. */
export function loadCell(c: LoadCell): LoadRow['verdict'] {
    const row = LOAD_TABLE.find((r) => [r.target].flat().includes(c.target) && matches(r.loadYes, c.loadYes) && matches(r.size, c.size) && matches(r.writes, c.writes));
    return row ? row.verdict : 'ask';
}

const describe = (l: Load) => `${l.visitors} visitors (${l.model}${l.ratePerSecond ? `, ${l.ratePerSecond}/s` : ''}) for ${l.seconds} s, ~${l.estimatedRequests} requests${l.writes ? ', writing' : ''}`;

/** The test users and stubs CQ6 needs before a writing load runs on development or staging. */
const REQUIRED_STUBS = ['mail', 'payment'] as const;

/** What a writing load on a declared entry still lacks for CQ6; empty when it has it all. */
function missingForWrites(load: Load, entry: EnvironmentEntry | undefined): string[] {
    const missing: string[] = [];
    if (!entry?.testUsers) missing.push('named test users');
    const stubs = REQUIRED_STUBS.filter((s) => !(load.stubs ?? []).includes(s));
    if (stubs.length) missing.push(`${stubs.join(' and ')} stubbed`);
    return missing;
}

/**
 * The decision for one sized run on a resolved target and its entry. `gate`
 * is the owner's `loadGate` setting (crowd CQ2 and CQ6); absent, its defaults.
 */
export function decideLoad(r: { load: Load; target: TargetClass; entry?: EnvironmentEntry; localCeiling?: { maxVisitors: number; maxSeconds: number }; gate?: LoadGate }): Verdict {
    const { load, target, entry } = r;
    const gate = r.gate ?? DEFAULT_HARNESS_SETTINGS.loadGate;
    const ceiling = target === 'local' ? (r.localCeiling ?? LOCAL_LOAD_CEILING) : entry && entry.maxVisitors !== undefined && entry.maxSeconds !== undefined ? { maxVisitors: entry.maxVisitors, maxSeconds: entry.maxSeconds } : null;
    // CQ4: an arrival-rate load is sized only with its rate; without one the visitor count says nothing about it.
    const unrated = load.model === 'open' && !(typeof load.ratePerSecond === 'number' && load.ratePerSecond > 0);
    const size = !unrated && ceiling && load.visitors <= ceiling.maxVisitors && load.seconds <= ceiling.maxSeconds ? 'within' : 'over';
    const cell: LoadCell = { target, loadYes: entry?.load === true, size, writes: load.writes };
    const v = loadCell(cell);
    const card = describe(load);
    const declared = target === 'development' || target === 'staging';
    if (declared && load.writes && !gate.declaredWrites) return { verdict: 'refuse', reason: `a writing load on ${entry?.name ?? `a ${target} target`} is refused: writes on development and staging are off (loadGate.declaredWrites): ${card}`, ledger: true };
    if (v === 'run' && entry?.shares?.length) return { verdict: 'ask', reason: `load on ${entry.name}, which shares ${entry.shares.join(', ')} with production: ${card}`, ledger: true };
    if (v === 'run' && declared && !gate.loadYesUnasked) return { verdict: 'ask', reason: `load on ${entry?.name ?? target}: asked every run (loadGate.loadYesUnasked is off): ${card}`, ledger: true };
    if (v === 'run' && declared && load.writes) {
        const missing = missingForWrites(load, entry);
        if (missing.length) return { verdict: 'ask', reason: `a writing load on ${entry?.name ?? target} needs ${missing.join(' and ')} to run unasked (CQ6): ${card}`, ledger: true };
    }
    const why =
        v === 'run'
            ? `load within the ${target === 'local' ? 'local' : `${entry?.name}`} ceiling`
            : v === 'refuse'
              ? `a writing load on a ${target} target is refused`
              : target === 'production' || target === 'unknown'
                ? `load on a ${target} target: asked every run`
                : !cell.loadYes && target !== 'local'
                  ? `${entry?.name ?? 'the entry'} does not allow load`
                  : unrated
                    ? 'an arrival-rate load without a rate'
                    : 'load over the ceiling';
    return { verdict: v, reason: `${why}: ${card}`, ledger: true };
}
