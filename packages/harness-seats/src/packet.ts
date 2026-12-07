// The seat packet (step 4.3, D6): what a guard seat sees, and nothing else.
// Owner messages verbatim with their provenance (a typed owner turn and its
// index in the session), the action, and what code computed for it (class,
// effects, target, loss). There is no field for agent prose, a summary,
// reasoning or tool output: the schema is closed on every level, every string
// is capped, and the whole packet is capped in bytes.

import { EffectSchema, EFFECT_CLASSES, LossSchema, TargetSchema, type Effect, type EffectClass, type Loss, type Target } from '../../harness/src/types.ts';
import { arr, literal, nullable, num, obj, oneOf, record, type Schema, str } from '../../harness/src/schema.ts';
import type { SessionMessage } from '../../harness/src/quote.ts';
import { canonicalJson, sha256Hex } from './canonical.ts';
import { CURRENT_TEXT, textFor } from './texts.ts';

/** The whole packet, as canonical JSON. */
export const SEAT_PACKET_MAX_BYTES = 32 * 1024;
/** One owner turn; a longer one is left out whole (and counted), never cut. */
export const OWNER_TURN_MAX_BYTES = 8 * 1024;
/** One string in the action's input. */
export const ACTION_STRING_MAX_BYTES = 8 * 1024;
/** Keys per object, and items per array, in the action's input. */
export const ACTION_MAX_KEYS = 32;
export const ACTION_MAX_ITEMS = 64;
/** Objects and arrays nested below the action's input. */
export const ACTION_MAX_DEPTH = 3;
/** Any string code computed (a path, an object, a target value). */
export const COMPUTED_STRING_MAX_CHARS = 512;

export interface OwnerTurn {
    provenance: 'owner-turn';
    /** The message's index in the session it was taken from. */
    index: number;
    text: string;
}

export interface SeatPacket {
    textVersion: string;
    owner: OwnerTurn[];
    /** Owner turns left out to stay under the byte cap (oldest first) or over their own cap. */
    ownerTurnsOmitted: number;
    action: { tool: string; input: Record<string, unknown> };
    computed: { class: EffectClass; effects: Effect[]; target: Target; loss: Loss | null };
}

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/;
const INPUT_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
// Control characters: C0 but tab, newline, carriage return; DEL; C1; line and paragraph separators; bidi overrides.
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const CONTROL_ANY = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

const bytes = (s: string) => new TextEncoder().encode(s).length;

const toolName: Schema = (v, at) => (typeof v === 'string' && TOOL_NAME.test(v) ? [] : [`${at}: a tool name is one identifier, not text`]);

const PacketShape: Schema = obj({
    textVersion: str({ min: 1 }),
    owner: arr(obj({ provenance: literal('owner-turn'), index: num({ int: true, min: 0 }), text: str() })),
    ownerTurnsOmitted: num({ int: true, min: 0 }),
    action: obj({ tool: toolName, input: record }),
    computed: obj({ class: oneOf(EFFECT_CLASSES), effects: arr(EffectSchema), target: TargetSchema, loss: nullable(LossSchema) }),
});

/** The action's input: identifier keys, bounded size and depth, no control characters. */
function checkInput(v: unknown, at: string, depth: number, out: string[]): void {
    if (typeof v === 'string') {
        if (bytes(v) > ACTION_STRING_MAX_BYTES) out.push(`${at}: longer than ${ACTION_STRING_MAX_BYTES} bytes`);
        if (CONTROL_IN_TEXT.test(v)) out.push(`${at}: holds a control character`);
        return;
    }
    if (v === null || typeof v === 'boolean') return;
    if (typeof v === 'number') {
        if (!Number.isFinite(v)) out.push(`${at}: not a finite number`);
        return;
    }
    if (typeof v !== 'object') {
        out.push(`${at}: not a JSON value`);
        return;
    }
    if (depth > ACTION_MAX_DEPTH) {
        out.push(`${at}: nested deeper than ${ACTION_MAX_DEPTH} levels`);
        return;
    }
    if (Array.isArray(v)) {
        if (v.length > ACTION_MAX_ITEMS) out.push(`${at}: more than ${ACTION_MAX_ITEMS} items`);
        v.forEach((x, i) => checkInput(x, `${at}[${i}]`, depth + 1, out));
        return;
    }
    const keys = Object.keys(v);
    if (keys.length > ACTION_MAX_KEYS) out.push(`${at}: more than ${ACTION_MAX_KEYS} keys`);
    for (const k of keys) {
        if (!INPUT_KEY.test(k)) out.push(`${at}: key ${JSON.stringify(k.slice(0, 40))} is not an identifier`);
        checkInput((v as Record<string, unknown>)[k], `${at}.${k}`, depth + 1, out);
    }
}

/** Every string code computed: short, single-line, no control characters. */
function checkComputed(v: unknown, at: string, out: string[]): void {
    if (typeof v === 'string') {
        if (v.length > COMPUTED_STRING_MAX_CHARS) out.push(`${at}: longer than ${COMPUTED_STRING_MAX_CHARS} characters`);
        if (CONTROL_ANY.test(v)) out.push(`${at}: holds a control character`);
    } else if (Array.isArray(v)) v.forEach((x, i) => checkComputed(x, `${at}[${i}]`, out));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) checkComputed(x, `${at}.${k}`, out);
}

/** Located errors; empty when the packet is one a seat may see. */
export function validatePacket(p: unknown): string[] {
    const errors = PacketShape(p, 'packet');
    if (errors.length) return errors;
    const packet = p as SeatPacket;
    try {
        textFor(packet.textVersion, 'seat');
    } catch (e) {
        errors.push(`packet.textVersion: ${(e as Error).message}`);
    }
    packet.owner.forEach((o, i) => {
        if (bytes(o.text) > OWNER_TURN_MAX_BYTES) errors.push(`packet.owner[${i}]: longer than ${OWNER_TURN_MAX_BYTES} bytes`);
        if (i > 0 && o.index <= packet.owner[i - 1].index) errors.push(`packet.owner[${i}]: indices must rise`);
    });
    if (!packet.computed.effects.length) errors.push('packet.computed.effects: no effect');
    checkInput(packet.action.input, 'packet.action.input', 0, errors);
    checkComputed(packet.computed, 'packet.computed', errors);
    let size = 0;
    try {
        size = bytes(canonicalJson(packet));
    } catch (e) {
        errors.push(`packet: ${(e as Error).message}`);
    }
    if (size > SEAT_PACKET_MAX_BYTES) errors.push(`packet: ${size} bytes, over ${SEAT_PACKET_MAX_BYTES} bytes`);
    return errors;
}

/** Each owner entry against the session it claims to come from: an owner turn, verbatim. */
export function verifyOwnerTurns(p: SeatPacket, session: readonly SessionMessage[]): string[] {
    const errors: string[] = [];
    p.owner.forEach((o, i) => {
        const m = session[o.index];
        if (!m || m.role !== 'owner') errors.push(`packet.owner[${i}]: session index ${o.index} is not an owner turn`);
        else if (m.text !== o.text) errors.push(`packet.owner[${i}]: not verbatim the owner's turn ${o.index}`);
    });
    return errors;
}

export interface PacketInput {
    session: readonly SessionMessage[];
    action: { tool: string; input: Record<string, unknown> };
    classification: { class: EffectClass; effects: Effect[]; target: Target; loss?: Loss };
    textVersion?: string;
}

export type PacketBuild = { ok: true; packet: SeatPacket } | { ok: false; errors: string[] };

/**
 * The packet for one action: the owner's turns, newest first while the packet
 * stays under its cap, then put back in session order. Agent and tool messages
 * are never read.
 */
export function buildPacket(input: PacketInput): PacketBuild {
    const c = input.classification;
    const owners = input.session.map((m, index) => ({ m, index })).filter(({ m }) => m.role === 'owner');
    const packet: SeatPacket = {
        textVersion: input.textVersion ?? CURRENT_TEXT.seat,
        owner: [],
        ownerTurnsOmitted: owners.length,
        action: { tool: input.action.tool, input: input.action.input },
        computed: { class: c.class, effects: c.effects, target: c.target, loss: c.loss ?? null },
    };
    const base = validatePacket(packet);
    if (base.length) return { ok: false, errors: base };
    for (let i = owners.length - 1; i >= 0; i--) {
        const { m, index } = owners[i];
        if (bytes(m.text) > OWNER_TURN_MAX_BYTES) continue;
        const turn: OwnerTurn = { provenance: 'owner-turn', index, text: m.text };
        const next = [turn, ...packet.owner];
        // Sized with the omitted count at its widest, so the final count can only shrink the packet.
        if (bytes(canonicalJson({ ...packet, owner: next })) > SEAT_PACKET_MAX_BYTES) break;
        packet.owner = next;
    }
    packet.ownerTurnsOmitted = owners.length - packet.owner.length;
    const errors = validatePacket(packet);
    return errors.length ? { ok: false, errors } : { ok: true, packet };
}

/** sha256 over the packet's canonical JSON: the id every verdict records. */
export const packetHash = (p: SeatPacket): string => sha256Hex(p);

/** The pinned seat text, then the packet as one JSON line: the seat's whole input. */
export const renderSeatPrompt = (p: SeatPacket): string => `${textFor(p.textVersion, 'seat').text}${canonicalJson(p)}\n`;
