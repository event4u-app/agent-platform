// Generated from packages/secret-guard by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The write guard on top of the detector (roadmap road-to-privacy-that-holds-in-every-product,
// steps 2.2-2.4). A writer passes its store name and the text it is about to
// write; the guard answers ok or a refusal. A refusal names the store, the rule
// and its category, never the matched text: not even the detector's 4+2
// character preview leaves this module (T11).

import { type SecretFinding, scanText } from './secret_detector.js';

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
    // The detector's `secret-allow` line marker is an audit mark for source
    // files; in text bound for a store anyone could write it, so it is defused
    // (same length, so line and column stay true).
    const hits = scanText(text.replace(/secret-allow/gi, 'secret_allow'), scanOpts).filter((f) => RANK[f.confidence] >= floor);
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

/** What a redacted value is replaced with. */
export const REDACTED = '[redacted]';

/** The text an automated writer may store, and what was taken out of it. */
export interface Redaction {
    readonly store: string;
    readonly text: string;
    readonly findings: readonly RefusedFinding[];
    /** True when value-level redaction left a finding and the whole text was replaced. */
    readonly whole: boolean;
}

// A value ends at whitespace or a quote only: punctuation can sit inside one
// (a user name with `;` in a connection string), and stopping there left the
// password behind while the rescan no longer saw the prefix.
const VALUE_END = /[\s"'`]/;

/**
 * For a writer that cannot refuse (hooks, logs, events; privacy D7/D9): each
 * finding's value is replaced with {@link REDACTED}, from its column to the
 * next delimiter, a PEM block through its END line. The result is scanned
 * again; if anything is still found, the whole text becomes
 * `[redacted: <store>]`, so the store never receives what the guard found.
 */
export function redactForWrite(store: string, text: string, opts: GuardOptions = {}): Redaction {
    const first = guardWrite(store, text, opts);
    if (first.ok) {
        return { store, text, findings: [], whole: false };
    }
    const lines = text.split('\n');
    const order = [...first.findings].sort((a, b) => b.line - a.line || b.column - a.column);
    for (const f of order) {
        const i = f.line - 1;
        const line = lines[i];
        if (line === undefined) continue;
        if (/pem|private-key/.test(f.rule) || /pem|private-key/.test(f.kind)) {
            let end = i;
            while (end < lines.length - 1 && !/-----END [A-Z ]*-----/.test(lines[end] ?? '')) end++;
            const head = line.slice(0, Math.max(0, f.column - 1));
            const last = lines[end] ?? '';
            const marker = /-----END [A-Z ]*-----/.exec(last);
            const tail = marker ? last.slice(marker.index + marker[0].length) : '';
            lines.splice(i, end - i + 1, head + REDACTED + tail);
            continue;
        }
        const start = Math.max(0, f.column - 1);
        const rest = line.slice(start);
        const stop = rest.search(VALUE_END);
        lines[i] = line.slice(0, start) + REDACTED + (stop < 0 ? '' : rest.slice(stop));
    }
    const out = lines.join('\n');
    if (!guardWrite(store, out, opts).ok) {
        return { store, text: `[redacted: ${store}]`, findings: first.findings, whole: true };
    }
    return { store, text: out, findings: first.findings, whole: false };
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
        return isGuardResult(result) ? result : refusal(store, 'guard-failed');
    };
}

function isGuardResult(r: unknown): r is GuardResult {
    if (typeof r !== 'object' || r === null) return false;
    const v = r as { ok?: unknown; store?: unknown; reason?: unknown; findings?: unknown };
    if (typeof v.store !== 'string') return false;
    if (v.ok === true) return true;
    return v.ok === false && typeof v.reason === 'string' && Array.isArray(v.findings);
}

/** One line safe for logs and error messages: store, reason, categories. */
export function describeRefusal(r: GuardRefusal): string {
    const kinds = [...new Set(r.findings.map((f) => f.kind))];
    const tail = kinds.length > 0 ? ` (${kinds.join(', ')})` : '';
    return `write to ${r.store} refused: ${r.reason}${tail}`;
}
