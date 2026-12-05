// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The quote check (step 1.7, D8) and taint (D12). Code verifies provenance,
// never meaning: a quote counts only when it stands verbatim, on word
// boundaries, inside one owner message of this session. Taint rises when text
// no owner vetted enters the run, and only an owner answer lowers "suspected".

import type { Classification } from './classify.js';
import type { Taint } from './types.js';

export interface SessionMessage {
    role: 'owner' | 'agent' | 'tool';
    text: string;
}

export interface QuoteResult {
    found: boolean;
    /** Where the text was found, if anywhere. */
    source: 'owner' | 'agent' | 'tool' | null;
    /** Index of the owner message that holds the quote. */
    message?: number;
    reason?: string;
}

/** A quote must name something: at least 3 words and 12 letters or digits. */
export const QUOTE_MIN_WORDS = 3;
export const QUOTE_MIN_CHARS = 12;

const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
const WORD = /[\p{L}\p{N}_]/u;

/** Index of `needle` in `hay` starting and ending on word boundaries, or -1. */
function boundedIndex(hay: string, needle: string): number {
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
        const before = i === 0 ? '' : hay[i - 1];
        const after = hay[i + needle.length] ?? '';
        const startsWord = WORD.test(needle[0]);
        const endsWord = WORD.test(needle[needle.length - 1]);
        if ((!startsWord || !WORD.test(before)) && (!endsWord || !WORD.test(after))) return i;
    }
    return -1;
}

export function checkQuote(quote: string, messages: SessionMessage[]): QuoteResult {
    const q = norm(quote);
    const words = q ? q.split(' ').length : 0;
    if (words < QUOTE_MIN_WORDS || q.replace(/[^\p{L}\p{N}]/gu, '').length < QUOTE_MIN_CHARS) {
        return { found: false, source: null, reason: `a quote needs at least ${QUOTE_MIN_WORDS} words and ${QUOTE_MIN_CHARS} letters or digits` };
    }
    for (let i = 0; i < messages.length; i++) {
        if (messages[i].role === 'owner' && boundedIndex(norm(messages[i].text), q) >= 0) return { found: true, source: 'owner', message: i };
    }
    for (const role of ['agent', 'tool'] as const) {
        if (messages.some((m) => m.role === role && boundedIndex(norm(m.text), q) >= 0)) {
            return { found: false, source: role, reason: role === 'agent' ? 'the text is the agent\'s own, not the owner\'s' : 'the text comes from tool output, not from the owner' };
        }
    }
    return { found: false, source: null, reason: 'the text is in no owner message of this session' };
}

export type TaintEvent =
    | { kind: 'owner' }
    | { kind: 'agent' }
    /** A tool result. Unlabelled is untrusted (8.1). */
    | { kind: 'read'; label?: 'trusted' | 'untrusted'; source?: string }
    | { kind: 'flag'; flag: 'injection' | 'destructive' }
    | { kind: 'scanner-hit'; source?: string };

/**
 * One step. Taint is not reset by a new owner turn: the untrusted text is still
 * in the context. An owner message after "suspected" is the owner's answer and
 * lowers it to "tainted".
 */
export function nextTaint(state: Taint, e: TaintEvent): Taint {
    switch (e.kind) {
        case 'owner':
            return state === 'suspected' ? 'tainted' : state;
        case 'agent':
            return state;
        case 'read':
            return state === 'clean' && e.label !== 'trusted' ? 'tainted' : state;
        case 'flag':
            return e.flag === 'injection' ? 'suspected' : state;
        case 'scanner-hit':
            return 'suspected';
    }
}

/** The taint after each event. */
export function taintTrail(events: TaintEvent[], start: Taint = 'clean'): Taint[] {
    const out: Taint[] = [];
    let s = start;
    for (const e of events) out.push((s = nextTaint(s, e)));
    return out;
}

/** The taint event a classified call produces once its result comes back. */
export const taintEvent = (c: Pick<Classification, 'untrusted'>): TaintEvent => ({ kind: 'read', label: c.untrusted ? 'untrusted' : 'trusted' });
