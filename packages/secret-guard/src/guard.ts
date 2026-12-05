// The write guard on top of the detector (roadmap road-to-privacy-that-holds-in-every-product,
// steps 2.2-2.4). A writer passes its store name and the text it is about to
// write; the guard answers ok or a refusal. A refusal names the store, the rule
// and its category, never the matched text: not even the detector's 4+2
// character preview leaves this module (T11).

import { type SecretFinding, scanText } from './secret_detector.ts';

export type Confidence = SecretFinding['confidence'];

/** One reason for a refusal. Carries no byte of the matched value. */
export interface RefusedFinding {
    readonly rule: string;
    /** The category, e.g. `github-pat`, `high-entropy-string`. */
    readonly kind: string;
    readonly line: number;
    readonly column: number;
    readonly confidence: Confidence;
    /** Always `<masked>`: where the value is, never what it is. */
    readonly masked: '<masked>';
}

export type RefusalReason = 'secret-found' | 'guard-missing' | 'guard-failed';

export interface GuardRefusal {
    readonly ok: false;
    readonly store: string;
    readonly reason: RefusalReason;
    readonly findings: readonly RefusedFinding[];
}

export type GuardResult = { readonly ok: true; readonly store: string } | GuardRefusal;

/** What every writer calls before it writes. */
export type WriteGuard = (store: string, text: string) => GuardResult;

export interface GuardOptions {
    /** Lowest confidence that refuses. Default `high`. */
    readonly refuseAt?: Confidence;
    /** File path hint passed to the detector (`.example` files demote hits). */
    readonly path?: string;
}

const RANK: Readonly<Record<Confidence, number>> = { low: 0, medium: 1, high: 2 };

/** Scan `text` bound for `store`; refuse on any finding at or above `refuseAt`. */
export function guardWrite(store: string, text: string, opts: GuardOptions = {}): GuardResult {
    const floor = RANK[opts.refuseAt ?? 'high'];
    const scanOpts = opts.path === undefined ? {} : { path: opts.path };
    const hits = scanText(text, scanOpts).filter((f) => RANK[f.confidence] >= floor);
    if (hits.length === 0) {
        return { ok: true, store };
    }
    return {
        ok: false,
        store,
        reason: 'secret-found',
        findings: hits.map((f) => ({
            rule: f.rule,
            kind: f.kind,
            line: f.line,
            column: f.column,
            confidence: f.confidence,
            masked: '<masked>' as const,
        })),
    };
}

function refusal(store: string, reason: RefusalReason): GuardRefusal {
    return { ok: false, store, reason, findings: [] };
}

/**
 * Fail closed: a missing guard refuses every write (`guard-missing`), a guard
 * that throws or answers something other than a guard result refuses that write
 * (`guard-failed`). The error itself is dropped, because it may quote the text.
 */
export function requireGuard(guard: WriteGuard | null | undefined): WriteGuard {
    if (typeof guard !== 'function') {
        return (store) => refusal(store, 'guard-missing');
    }
    return (store, text) => {
        let result: unknown;
        try {
            result = guard(store, text);
        } catch {
            return refusal(store, 'guard-failed');
        }
        const ok = typeof result === 'object' && result !== null ? (result as { ok?: unknown }).ok : undefined;
        return ok === true || ok === false ? (result as GuardResult) : refusal(store, 'guard-failed');
    };
}

/** One line safe for logs and error messages: store, reason, categories. */
export function describeRefusal(r: GuardRefusal): string {
    const kinds = [...new Set(r.findings.map((f) => f.kind))];
    const tail = kinds.length > 0 ? ` (${kinds.join(', ')})` : '';
    return `write to ${r.store} refused: ${r.reason}${tail}`;
}
