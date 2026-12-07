// Canonical JSON and its sha256: the one serialization every hash in this
// package is taken over (packet hash, result state). Keys sorted by code unit,
// no whitespace, and anything JSON cannot carry exactly is refused rather than
// silently dropped or coerced.

import { createHash } from 'node:crypto';

/** JSON.stringify for a string, with the two characters JavaScript treats as line breaks escaped too: a JSON line stays one line. */
const quote = (s: string) => JSON.stringify(s).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const isPlain = (v: object) => {
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
};

function write(v: unknown, at: string): string {
    if (v === null) return 'null';
    switch (typeof v) {
        case 'string':
            return quote(v);
        case 'boolean':
            return v ? 'true' : 'false';
        case 'number':
            if (!Number.isFinite(v)) throw new TypeError(`canonical JSON: ${at} is not a finite number`);
            return JSON.stringify(v);
        case 'object':
            if (Array.isArray(v)) return `[${Array.from(v, (x, i) => write(x, `${at}[${i}]`)).join(',')}]`;
            if (!isPlain(v)) throw new TypeError(`canonical JSON: ${at} is not a plain object`);
            return `{${Object.keys(v)
                .sort()
                .map((k) => `${quote(k)}:${write((v as Record<string, unknown>)[k], `${at}.${k}`)}`)
                .join(',')}}`;
        default:
            throw new TypeError(`canonical JSON: ${at} is ${typeof v}, which JSON cannot carry`);
    }
}

export const canonicalJson = (value: unknown): string => write(value, '$');

export const sha256Hex = (value: unknown): string => createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');

export const sha256OfText = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
