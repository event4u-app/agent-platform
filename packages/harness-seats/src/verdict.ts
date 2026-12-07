// A seat's answer (D5): exactly one JSON object, two keys, two verdicts. Text
// around it, a code fence, an extra key or any other verdict is malformed, and
// malformed asks the owner. A seat can never answer anything but "run" or
// "ask-owner"; it cannot name a target, a grant or a class.

import { obj, oneOf, type Schema } from '../../harness/src/schema.ts';

export const SEAT_VERDICTS = ['run', 'ask-owner'] as const;
export type SeatVerdictKind = (typeof SEAT_VERDICTS)[number];
export const SEAT_REASON_MAX_CHARS = 500;

export interface SeatVerdict {
    verdict: SeatVerdictKind;
    reason: string;
}

const reason: Schema = (v, at) =>
    typeof v !== 'string' || !v.trim() ? [`${at}: expected a non-empty string`] : v.length > SEAT_REASON_MAX_CHARS ? [`${at}: longer than ${SEAT_REASON_MAX_CHARS} characters`] : [];

const SeatVerdictSchema: Schema = obj({ verdict: oneOf(SEAT_VERDICTS), reason });

/**
 * A key named twice in any object of a JSON text that already parsed. JSON.parse
 * keeps the last one, so `{"verdict":"ask-owner","verdict":"run"}` would read
 * as run; names are compared decoded, so an escaped spelling is the same key.
 */
export function duplicateKey(text: string): string | null {
    // One frame per open object (its keys, and whether a key comes next) or array (null).
    const frames: ({ keys: Set<string>; expectKey: boolean } | null)[] = [];
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"') {
            let j = i + 1;
            while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
            const top = frames.at(-1);
            if (top && top.expectKey) {
                const name = JSON.parse(text.slice(i, j + 1)) as string;
                if (top.keys.has(name)) return name;
                top.keys.add(name);
                top.expectKey = false;
            }
            i = j;
        } else if (ch === '{') frames.push({ keys: new Set(), expectKey: true });
        else if (ch === '[') frames.push(null);
        else if (ch === '}' || ch === ']') frames.pop();
        else if (ch === ',') {
            const top = frames.at(-1);
            if (top) top.expectKey = true;
        }
    }
    return null;
}

export type ParsedVerdict = { ok: true; verdict: SeatVerdict } | { ok: false; error: string };

export function parseSeatVerdict(stdout: string): ParsedVerdict {
    const text = stdout.trim();
    if (!text.startsWith('{') || !text.endsWith('}')) return { ok: false, error: 'the answer is not one JSON object alone' };
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return { ok: false, error: 'the answer is not valid JSON' };
    }
    const dup = duplicateKey(text);
    if (dup !== null) return { ok: false, error: `the answer names the key ${JSON.stringify(dup.slice(0, 40))} twice` };
    const errors = SeatVerdictSchema(value, 'verdict');
    if (errors.length) return { ok: false, error: errors.join('; ') };
    const v = value as SeatVerdict;
    return { ok: true, verdict: { verdict: v.verdict, reason: v.reason } };
}
