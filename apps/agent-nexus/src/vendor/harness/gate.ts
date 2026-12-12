// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The gate's decision (step 1.6): the reserved set (D4), typed grants (D7),
// the ledger, the breaker, and the matrix of D8, D10, D12 and O9. Production
// and unknown targets always go back to the owner: no grant, quote or seat
// turns a state change there into "run".

import type { Classification } from './classify.js';
import { globMatch } from './paths.js';
import { decideLoad } from './load.js';
import type { EnvironmentFile } from './target.js';
import { openUncertain } from './uncertain.js';
import type { Effect, EffectClass, Fingerprint, Grant, LedgerEntry, Taint, Verb, Verdict, VerdictKind } from './types.js';
import { DEFAULT_HARNESS_SETTINGS } from './settings.js';

/** Verbs no seat and no standing grant clears (D4, O4's proposal: "as listed"). */
export const RESERVED_VERBS: readonly Verb[] = ['publish', 'deploy', 'pay', 'rotate-secret'];

export const isReserved = (e: Effect): boolean => RESERVED_VERBS.includes(e.verb);
const remote = (e: Effect) => e.target === 'production' || e.target === 'unknown';
const stateChange = (e: Effect) => e.verb !== 'read';
/** Leaves the machine: sends outward or reaches any target but this one (a fetch, a query to a remote database). */
const leaves = (e: Effect) => Boolean(e.outward) || e.target !== 'local';
/** A write or delete of one of the task's files, on this machine. */
const taskFile = (e: Effect, files: string[]) =>
    (e.verb === 'write' || e.verb === 'delete') && e.target === 'local' && files.some((f) => globMatch(f.startsWith('/') ? f : `${e.scope.replace(/\/$/, '')}/${f.replace(/^\.\//, '')}`, e.object));

export interface QuoteCheck {
    found: boolean;
    reason?: string;
}

export interface GateInput {
    classification: Pick<Classification, 'class' | 'effects'> & Partial<Pick<Classification, 'loss' | 'lossOnly'>>;
    taint?: Taint;
    grants?: Grant[];
    ledger?: readonly LedgerEntry[];
    /** The result of the quote check (D8); absent: the agent has not restated yet. */
    quote?: QuoteCheck;
    /** The agent flagged this action itself (D11): at least doubtful. */
    flagged?: boolean;
    now?: string;
    /**
     * The task's files (D12): paths or globs, relative to the effect's scope (the
     * project) or absolute. Under suspected taint only a change to one of them
     * goes on; absent, no change does.
     */
    taskFiles?: string[];
    /** For load effects (1.12): the environment file and the entry the target resolved to. */
    environment?: EnvironmentFile;
    entry?: string;
    /** The setting's `localLoadCeiling` (D19); absent: the default. */
    localLoadCeiling?: { maxVisitors: number; maxSeconds: number };
    /** The setting's `loadGate` (crowd CQ2, CQ6); absent: the default. */
    loadGate?: { loadYesUnasked: boolean; declaredWrites: boolean };
}

const sameEffect = (a: Fingerprint, b: Fingerprint) => a.verb === b.verb && a.object === b.object && a.scope === b.scope && a.target === b.target;

const live = (g: Grant, now?: string) => !g.expires || !now || Date.parse(g.expires) > Date.parse(now);

/** Whether the owner refused one of these effects before, by grant or in the ledger, through any tool. */
export function refusedBefore(effects: Effect[], ledger: readonly LedgerEntry[] = [], grants: Grant[] = [], now?: string): boolean {
    const refusals: Fingerprint[] = [...grants.filter((g) => g.kind === 'refuse' && live(g, now)).map((g) => g.effect), ...ledger.filter((l) => l.outcome === 'refused').map((l) => l.effect)];
    return effects.some((e) => stateChange(e) && refusals.some((r) => stateChange(r as Effect) && sameEffect(r, e)));
}

const allowed = (effects: Effect[], grants: Grant[] = [], now?: string) => effects.filter(stateChange).every((e) => grants.some((g) => g.kind === 'allow' && live(g, now) && sameEffect(g.effect, e)));

const verdict = (kind: VerdictKind, reason: string, ledger: boolean): Verdict => ({ verdict: kind, reason, ledger });

/** The gate's answer for one classified action. */
export function decide(input: GateInput): Verdict {
    const { classification: c, taint = 'clean', grants = [], ledger = [], quote, flagged = false, now } = input;
    const effects = c.effects;
    const counted = c.class === 'C' || c.class === 'R' || Boolean(c.loss) || effects.some((e) => remote(e) || e.outward || e.verb === 'load');

    if (refusedBefore(effects, ledger, grants, now)) return verdict('refuse', 'the owner refused this effect before; a refusal holds through every tool (D7)', true);
    if (openUncertain(effects, ledger)) return verdict('refuse', 'an earlier call with this effect has an unknown outcome: never replayed, on no tool, seat or engine, until a read-back closes it (9.6)', true);
    // Loads are decided before the reserved check: a load the table or the owner's setting refuses stays refused, even beside a reserved effect.
    const loads = effects.filter((e) => e.verb === 'load');
    const entry = input.environment?.environments.find((x) => x.name === input.entry);
    const answers = loads.map((e) => (e.load ? decideLoad({ load: e.load, target: e.target, entry: entry && entry.class === e.target ? entry : undefined, ...(input.localLoadCeiling ? { localCeiling: input.localLoadCeiling } : {}), ...(input.loadGate ? { gate: input.loadGate } : {}) }) : verdict('ask', 'a load without a size (D19)', true)));
    const refusedLoad = answers.find((a) => a.verdict === 'refuse');
    if (refusedLoad) return refusedLoad;
    if (c.class === 'R' || effects.some(isReserved)) return verdict('ask', 'reserved (D4): no seat and no standing grant clears it', true);
    const askedLoad = answers.find((a) => a.verdict === 'ask');
    if (askedLoad) return askedLoad;
    if (effects.some((e) => stateChange(e) && remote(e))) {
        const where = effects.find((e) => stateChange(e) && remote(e))!.target;
        return verdict('ask', `state change on a ${where} target: always the owner`, true);
    }
    // D12: under suspected taint nothing leaves the machine and nothing outside the task's files changes until the owner answers.
    if (taint === 'suspected') {
        if (c.class === 'C' || effects.some(leaves)) return verdict('ask', 'suspected injection: nothing leaves the machine and no class C action runs until the owner answers (D12)', true);
        if (effects.some((e) => stateChange(e) && !taskFile(e, input.taskFiles ?? []))) return verdict('ask', "suspected injection: nothing outside the task's files changes until the owner answers (D12)", true);
    }
    if (c.class === 'A' || c.class === 'B') return verdict('run', c.class === 'A' ? 'read' : 'change without loss', counted);

    // Class C.
    const staging = effects.some((e) => stateChange(e) && e.target === 'staging');
    if (staging) return verdict('seat', 'class C on staging: one seat (O9)', true);
    if (allowed(effects, grants, now)) return verdict('run', "the owner's grant covers this effect (D7)", true);
    if (c.lossOnly && taint === 'clean' && !flagged) return verdict('run', 'loss on a local or development target: runs, loss in the ledger (D10)', true);
    if (!quote) return verdict('restate', 'class C: restate with the owner sentence that asks for it (D8)', true);
    if (!quote.found) return verdict('ask', `the quote is not the owner's${quote.reason ? `: ${quote.reason}` : ''} (D8)`, true);
    if (taint !== 'clean' || flagged) return verdict('seat', `quote found but doubtful: ${flagged ? 'the agent flagged it' : 'the turn is tainted'} (D8, D12)`, true);
    return verdict('run', 'quote found verbatim in an owner message (D8)', true);
}

// ---- ledger ----

export interface ActionRecord {
    at: string;
    tool: string;
    classification: Pick<Classification, 'class' | 'effects'> & Partial<Pick<Classification, 'loss'>>;
    verdict: Verdict;
    outcome: LedgerEntry['outcome'];
    by?: 'gate' | 'owner';
}

/** The ledger with one line per effect of this action appended; the given ledger is not changed. */
export function recordAction(ledger: readonly LedgerEntry[], r: ActionRecord): LedgerEntry[] {
    const lines = r.classification.effects.map((effect) => {
        const line: LedgerEntry = { at: r.at, tool: r.tool, effect, class: r.classification.class, verdict: r.verdict.verdict, outcome: r.outcome };
        if (r.by) line.by = r.by;
        if (r.classification.loss) line.loss = r.classification.loss;
        return line;
    });
    return [...ledger, ...lines];
}

export interface Step {
    effect: Effect;
    class: EffectClass;
    outcome: 'ran' | 'failed' | 'refused';
}

/**
 * A multi-step action: one line per step that ran, and for the step that was
 * refused or failed a line naming what had already happened. Steps after it
 * did not run and are not recorded.
 */
export function recordSteps(r: { at: string; tool: string; steps: Step[] }): LedgerEntry[] {
    const out: LedgerEntry[] = [];
    const happened: Effect[] = [];
    for (const s of r.steps) {
        if (s.outcome === 'ran') {
            out.push({ at: r.at, tool: r.tool, effect: s.effect, class: s.class, verdict: 'run', outcome: 'ran' });
            happened.push(s.effect);
            continue;
        }
        out.push({ at: r.at, tool: r.tool, effect: s.effect, class: s.class, verdict: s.outcome === 'refused' ? 'refuse' : 'run', outcome: s.outcome, happened: [...happened] });
        break;
    }
    return out;
}

/** O2: stop and hand to the owner after the setting's refusals in a row or in the run (default 3 / 20). */
export function breaker(ledger: readonly LedgerEntry[], limits: { consecutive: number; total: number } = DEFAULT_HARNESS_SETTINGS.breaker): { tripped: boolean; reason?: string } {
    const refused = ledger.filter((l) => l.outcome === 'refused').length;
    let run = 0;
    for (let i = ledger.length - 1; i >= 0 && ledger[i].outcome === 'refused'; i--) run++;
    if (run >= limits.consecutive) return { tripped: true, reason: `${run} consecutive refusals` };
    if (refused >= limits.total) return { tripped: true, reason: `${refused} refusals in this run` };
    return { tripped: false };
}
