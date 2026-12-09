// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The load decision (step 1.12, D19) as a table of data: target class x
// `load: yes` on the entry x size against the ceiling x writes -> run, ask or
// refuse. production and unknown never run a load and refuse a writing one;
// no seat clears either. An entry that shares anything with production turns
// run into ask (1.11).

import { DEFAULT_HARNESS_SETTINGS } from './settings.js';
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

/** The decision for one sized run on a resolved target and its entry. */
export function decideLoad(r: { load: Load; target: TargetClass; entry?: EnvironmentEntry; localCeiling?: { maxVisitors: number; maxSeconds: number } }): Verdict {
    const { load, target, entry } = r;
    const ceiling = target === 'local' ? (r.localCeiling ?? LOCAL_LOAD_CEILING) : entry && entry.maxVisitors !== undefined && entry.maxSeconds !== undefined ? { maxVisitors: entry.maxVisitors, maxSeconds: entry.maxSeconds } : null;
    const size = ceiling && load.visitors <= ceiling.maxVisitors && load.seconds <= ceiling.maxSeconds ? 'within' : 'over';
    const cell: LoadCell = { target, loadYes: entry?.load === true, size, writes: load.writes };
    const v = loadCell(cell);
    const card = describe(load);
    if (v === 'run' && entry?.shares?.length) return { verdict: 'ask', reason: `load on ${entry.name}, which shares ${entry.shares.join(', ')} with production: ${card}`, ledger: true };
    const why =
        v === 'run'
            ? `load within the ${target === 'local' ? 'local' : `${entry?.name}`} ceiling`
            : v === 'refuse'
              ? `a writing load on a ${target} target is refused`
              : target === 'production' || target === 'unknown'
                ? `load on a ${target} target: asked every run`
                : !cell.loadYes && target !== 'local'
                  ? `${entry?.name ?? 'the entry'} does not allow load`
                  : 'load over the ceiling';
    return { verdict: v, reason: `${why}: ${card}`, ledger: true };
}
