// The verdict record (step 4.3, D18): every seat call and every convergence,
// with the packet hash, the text version, the seat and its instance, the
// outcome, and the net's status (`enforced`, `advisory`, `unavailable`, and
// `held` for a seat the machine held: never run, never passed). The
// recorder only appends; each record is checked against its closed schema
// before the sink sees it, and written as one canonical JSON line.

import * as fs from 'node:fs';
import { arr, literal, obj, oneOf, type Schema, str } from '../../harness/src/schema.ts';
import { iso } from '../../harness/src/types.ts';
import { canonicalJson } from './canonical.ts';

export const NET_STATUSES = ['enforced', 'advisory', 'unavailable', 'held'] as const;
export type NetStatus = (typeof NET_STATUSES)[number];
export const SEAT_OUTCOMES = ['run', 'ask-owner', 'error', 'timeout', 'malformed'] as const;
export type SeatOutcome = (typeof SEAT_OUTCOMES)[number];

export interface SeatCallRecord {
    kind: 'seat-call';
    at: string;
    session: string;
    packetHash: string;
    textVersion: string;
    seat: { id: string; vendor: string; instance: string };
    outcome: SeatOutcome;
    reason: string;
    net: 'seats';
    status: NetStatus;
}

export interface ConvergenceRecord {
    kind: 'convergence';
    at: string;
    session: string;
    packetHash: string;
    textVersion: string;
    /** `held`: the machine held the next seat; nothing was decided and the gate stays shut. */
    decision: 'run' | 'ask-owner' | 'held';
    reason: string;
    /** The instances whose answers this decision rests on, in call order. */
    instances: string[];
    net: 'seats';
    status: NetStatus;
}

export type SeatRecord = SeatCallRecord | ConvergenceRecord;

const hash: Schema = (v, at) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? [] : [`${at}: expected a sha256 hex digest`]);
const common = { at: iso, session: str({ min: 1 }), packetHash: hash, textVersion: str({ min: 1 }), reason: str(), net: literal('seats'), status: oneOf(NET_STATUSES) };
const SeatCallSchema = obj({ kind: literal('seat-call'), ...common, seat: obj({ id: str({ min: 1 }), vendor: str({ min: 1 }), instance: str({ min: 1 }) }), outcome: oneOf(SEAT_OUTCOMES) });
const ConvergenceSchema = obj({ kind: literal('convergence'), ...common, decision: oneOf(['run', 'ask-owner', 'held']), instances: arr(str({ min: 1 })) });

export function validateRecord(r: unknown): string[] {
    const kind = (r as { kind?: unknown })?.kind;
    const errors = kind === 'seat-call' ? SeatCallSchema(r, 'record') : kind === 'convergence' ? ConvergenceSchema(r, 'record') : ['record.kind: expected "seat-call" or "convergence"'];
    if (errors.length) return errors;
    // `held` is one state: a review the machine held called no seat and decided nothing.
    const x = r as SeatRecord;
    if (x.kind === 'seat-call' && x.status === 'held') return ['record.status: a seat call is never held (a held seat is not called)'];
    if (x.kind === 'convergence' && (x.decision === 'held') !== (x.status === 'held')) return ['record: decision held and status held go together'];
    return [];
}

/** Receives one JSON line, no newline. */
export type RecordSink = (line: string) => void;

export interface VerdictRecorder {
    append(r: SeatRecord): void;
    entries(): SeatRecord[];
}

export function createRecorder(sink: RecordSink): VerdictRecorder {
    const kept: string[] = [];
    return Object.freeze({
        append(r: SeatRecord) {
            const errors = validateRecord(r);
            if (errors.length) throw new Error(`record refused: ${errors.join('; ')}`);
            const line = canonicalJson(r);
            sink(line);
            kept.push(line);
        },
        entries: () => kept.map((l) => JSON.parse(l) as SeatRecord),
    });
}

/** Appends JSON lines to a file; the file is opened for appending on every write. */
export const fileSink =
    (file: string): RecordSink =>
    (line) =>
        fs.appendFileSync(file, `${line}\n`, { encoding: 'utf8', flag: 'a' });

/** The records in a JSON-lines file; CRLF-safe. */
export const readRecords = (file: string): SeatRecord[] =>
    fs
        .readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as SeatRecord);
