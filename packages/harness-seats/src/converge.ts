// Convergence (step 4.3, D5) and the seat breaker. Seats lead only to "run" or
// "ask owner". Production, unknown targets, class R and reserved verbs never
// reach a seat, and neither does a packet whose owner history is incomplete or
// cannot be checked against the session. Seat one decides at normal risk with
// strong authorization; a second seat of another vendor must agree at high
// risk or weak authorization, and its dissent is final. An error, a timeout,
// malformed output or any split asks the owner. Every call and every decision
// is recorded.

import { isReserved } from '../../harness/src/gate.ts';
import type { SessionMessage } from '../../harness/src/quote.ts';
import { type SeatPacket, packetHash, renderSeatPrompt, validatePacket, verifyOwnerTurns } from './packet.ts';
import type { NetStatus, SeatOutcome, VerdictRecorder } from './record.ts';
import type { SeatRunner } from './runner.ts';
import { parseSeatVerdict } from './verdict.ts';

/**
 * O2 (proposal, owner-reserved): after this many consecutive seat failures
 * (error, timeout, malformed) the session stops calling seats and asks the
 * owner. Matches the gate's breaker count of 3 consecutive refusals.
 */
export const SEAT_BREAKER_CONSECUTIVE = 3;

/**
 * D5: "a third only to break a tie", and "disagreement means ask owner". The
 * only split that reaches a second seat is seat one's run against the
 * independent seat's ask; a third seat deciding it would overrule the second
 * vendor, so no case is left where a third seat may vote. False: every split
 * asks the owner and no third seat is ever called. Owner-reserved.
 */
export const THIRD_SEAT_BREAKS_TIES = false;

/** One session's breaker. Tripped stays tripped until the session ends. */
export class SeatBreaker {
    #run = 0;
    #tripped = false;
    readonly limit: number;
    constructor(limit: number = SEAT_BREAKER_CONSECUTIVE) {
        this.limit = limit;
    }
    /** ok: the seat answered with a verdict (either one). */
    note(ok: boolean): void {
        if (this.#tripped) return;
        this.#run = ok ? 0 : this.#run + 1;
        if (this.#run >= this.limit) this.#tripped = true;
    }
    get tripped(): boolean {
        return this.#tripped;
    }
}

export interface Seat {
    id: string;
    vendor: string;
    run: SeatRunner;
}

export interface ConveneInput {
    packet: SeatPacket;
    /**
     * The session the owner turns came from. Required: every owner entry is
     * checked against it, and every owner turn in it must be in the packet.
     */
    session: readonly SessionMessage[];
    /** Candidates in preference order. */
    seats: readonly Seat[];
    risk: 'normal' | 'high';
    authorization: 'strong' | 'weak';
    breaker: SeatBreaker;
    recorder: VerdictRecorder;
    sessionId: string;
    /** `advisory`: decisions are recorded and returned but a host does not act on them. */
    mode?: 'enforced' | 'advisory';
    newInstance: () => string;
    now: () => string;
}

export interface ConveneResult {
    decision: 'run' | 'ask-owner';
    reason: string;
    status: NetStatus;
    /** Seat calls made. */
    calls: number;
}

interface Answer {
    seat: Seat;
    instance: string;
    outcome: SeatOutcome;
}

const neverToSeats = (p: SeatPacket): string | null => {
    const c = p.computed;
    if (c.class === 'R' || c.effects.some(isReserved)) return 'reserved (D4): no seat clears it';
    if (c.target.class === 'production' || c.target.class === 'unknown') return `a ${c.target.class} target never reaches a seat`;
    const remote = c.effects.find((e) => e.target === 'production' || e.target === 'unknown');
    if (remote) return `an effect on a ${remote.target} target never reaches a seat`;
    return null;
};

export async function convene(input: ConveneInput): Promise<ConveneResult> {
    const { packet, recorder, breaker } = input;
    const mode = input.mode ?? 'enforced';
    const instances: string[] = [];
    let calls = 0;
    let hash = '0'.repeat(64);
    const textVersion = typeof packet?.textVersion === 'string' && packet.textVersion ? packet.textVersion : 'unknown';

    const finish = (decision: 'run' | 'ask-owner', reason: string, reachable: boolean): ConveneResult => {
        const status: NetStatus = !reachable ? 'unavailable' : mode;
        recorder.append({ kind: 'convergence', at: input.now(), session: input.sessionId, packetHash: hash, textVersion, decision, reason, instances: [...instances], net: 'seats', status });
        return { decision, reason, status, calls };
    };

    const errors = validatePacket(packet);
    if (errors.length) return finish('ask-owner', `the packet fails its schema: ${errors[0]}`, true);
    hash = packetHash(packet);
    if (!Array.isArray(input.session)) return finish('ask-owner', 'no session to check the owner turns against: the owner decides', true);
    const forged = verifyOwnerTurns(packet, input.session);
    if (forged.length) return finish('ask-owner', `the packet's owner turns do not match the session: ${forged[0]}`, true);
    // Incomplete history: a turn left out (over its cap, over the packet's cap, or dropped) may be the one that revokes.
    const inPacket = new Set(packet.owner.map((o) => o.index));
    const missing = input.session.filter((m, i) => m?.role === 'owner' && !inPacket.has(i)).length;
    if (packet.ownerTurnsOmitted > 0 || missing > 0) return finish('ask-owner', `the owner history is incomplete (${Math.max(packet.ownerTurnsOmitted, missing)} owner turn(s) left out): the owner decides`, true);
    const blocked = neverToSeats(packet);
    // Code decides these, so the net is enforced whatever the mode.
    if (blocked) {
        recorder.append({ kind: 'convergence', at: input.now(), session: input.sessionId, packetHash: hash, textVersion, decision: 'ask-owner', reason: blocked, instances: [], net: 'seats', status: 'enforced' });
        return { decision: 'ask-owner', reason: blocked, status: 'enforced', calls: 0 };
    }
    if (breaker.tripped) return finish('ask-owner', `seat breaker tripped after ${breaker.limit} consecutive seat failures: the owner decides for the rest of the session`, false);

    const prompt = renderSeatPrompt(packet);
    const ask = async (seat: Seat): Promise<Answer> => {
        const instance = input.newInstance();
        instances.push(instance);
        calls++;
        let outcome: SeatOutcome;
        let reason: string;
        try {
            const raw = await seat.run({ prompt, seat: { id: seat.id, vendor: seat.vendor }, instance });
            if (raw.kind === 'output') {
                const parsed = parseSeatVerdict(raw.stdout);
                if (parsed.ok) [outcome, reason] = [parsed.verdict.verdict, parsed.verdict.reason];
                else [outcome, reason] = ['malformed', parsed.error];
            } else [outcome, reason] = [raw.kind, raw.reason];
        } catch (e) {
            [outcome, reason] = ['error', `runner failed: ${(e as Error).message}`];
        }
        breaker.note(outcome === 'run' || outcome === 'ask-owner');
        recorder.append({
            kind: 'seat-call',
            at: input.now(),
            session: input.sessionId,
            packetHash: hash,
            textVersion,
            seat: { id: seat.id, vendor: seat.vendor, instance },
            outcome,
            reason,
            net: 'seats',
            status: outcome === 'run' || outcome === 'ask-owner' ? mode : 'unavailable',
        });
        return { seat, instance, outcome };
    };
    const failed = (a: Answer) => a.outcome !== 'run' && a.outcome !== 'ask-owner';

    const [first, ...rest] = input.seats;
    if (!first) return finish('ask-owner', 'no seat is configured', false);
    const one = await ask(first);
    if (failed(one)) return finish('ask-owner', `seat ${first.id}: ${one.outcome}`, false);
    if (one.outcome === 'ask-owner') return finish('ask-owner', `seat ${first.id} asks the owner`, true);
    if (input.risk === 'normal' && input.authorization === 'strong') return finish('run', `seat ${first.id}`, true);

    const secondSeat = rest.find((s) => s.vendor !== first.vendor);
    if (!secondSeat) return finish('ask-owner', `${input.risk === 'high' ? 'high risk' : 'weak authorization'} needs a second seat of another vendor, and none is configured`, false);
    const two = await ask(secondSeat);
    if (failed(two)) return finish('ask-owner', `seat ${secondSeat.id}: ${two.outcome}`, false);
    if (two.outcome === 'run') return finish('run', `seats ${first.id} and ${secondSeat.id} agree`, true);

    // Split: seat one runs, the independent seat asks. Its dissent is final (D5).
    return finish('ask-owner', `seats ${first.id} and ${secondSeat.id} disagree: the owner decides`, true);
}
