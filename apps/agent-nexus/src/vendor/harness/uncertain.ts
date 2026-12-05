// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The uncertain write (step 9.6) and the read-back (9.2). A state-changing call
// whose outcome is unknown after a crash, a timeout or a dropped response is
// written to the ledger as `uncertain`. Its effect is never replayed: not by the
// same tool, not by another tool, seat or engine, not under a grant. Only a
// read-back of the state closes it. The worker's claim is never an input.

import type { Effect, Fingerprint, LedgerEntry } from './types.js';
import { type ActionRecord, recordAction } from './gate.js';

const sameEffect = (a: Fingerprint, b: Fingerprint) => a.verb === b.verb && a.object === b.object && a.scope === b.scope && a.target === b.target;
const stateChange = (e: Fingerprint) => e.verb !== 'read';

/** The ledger with this action's state-changing effects appended as `uncertain`; a read has no outcome to doubt. */
export function markUncertain(ledger: readonly LedgerEntry[], r: Omit<ActionRecord, 'outcome'>): LedgerEntry[] {
    const effects = r.classification.effects.filter(stateChange);
    if (!effects.length) return [...ledger];
    return recordAction(ledger, { ...r, classification: { ...r.classification, effects }, outcome: 'uncertain' });
}

/**
 * The open `uncertain` line one of these effects would replay, or undefined.
 * A later line on the same fingerprint written by a read-back (`by: 'gate'`,
 * outcome ran or failed) closes it. The tool is not part of the match, so the
 * same effect through another tool, seat or engine is a replay too.
 */
export function openUncertain(effects: readonly Effect[], ledger: readonly LedgerEntry[]): LedgerEntry | undefined {
    for (const e of effects.filter(stateChange)) {
        let open: LedgerEntry | undefined;
        for (const l of ledger) {
            if (!sameEffect(l.effect, e)) continue;
            if (l.outcome === 'uncertain') open = l;
            else if (open && l.by === 'gate' && (l.outcome === 'ran' || l.outcome === 'failed')) open = undefined;
        }
        if (open) return open;
    }
    return undefined;
}

/** The ledger with the read-back's answer appended: found means the write happened (ran), not found means it did not (failed). */
export function resolveByReadBack(ledger: readonly LedgerEntry[], effect: Effect, found: boolean, at: string): LedgerEntry[] {
    const open = openUncertain([effect], ledger);
    if (!open) return [...ledger];
    return [...ledger, { at, tool: open.tool, effect, class: open.class, verdict: open.verdict, outcome: found ? 'ran' : 'failed', by: 'gate' }];
}

export interface WriteFacts {
    /** What came back from the call: a success response, an error, or nothing (crash, timeout, dropped). */
    response: 'ok' | 'error' | 'none';
    /** Whether a read of the page or state afterwards shows the change; absent: not read back. */
    readBack?: boolean;
    /** The worker's own statement. Accepted so a host can pass it; never decides anything. */
    claim?: string;
}

/** The outcome of a state-changing call, from the read-back alone (9.2): a success response without one proves nothing. */
export function writeOutcome(f: WriteFacts): 'done' | 'not-done' | 'failed' | 'uncertain' {
    if (f.readBack === true) return 'done';
    if (f.readBack === false) return 'not-done';
    return f.response === 'error' ? 'failed' : 'uncertain';
}
