// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The capacity statement (road-to-a-capacity-measured-from-another-machine 4.1, CA5,
// CA7, CA8): one statement per crowd ramp, built from its records only — the ramp
// record and its child run records, never the ramp's own result line. Pure.
//
// What it will not say: a size that was not measured, a step above the first one
// that was void, unsettled, failed or not run, a number from a ramp whose records do
// not prove the generator and the target on different machines, anything about a
// production or unknown target, or a comparison across ramp hashes.

import { DEFAULT_HARNESS_SETTINGS, type HarnessSettings } from './settings.js';
import type { Load } from './types.js';

// ---- the records, as a host keeps them (structural: Nexus passes its own) ----

/** One verdict sample of the generator machine (capacity 1.1, CA3). */
export interface CapacityGeneratorSample {
    sampledAt: number;
    verdict: 'go' | 'hold' | 'unknown';
    reason: string;
    cpu: 'known' | 'unknown';
}

/** The generator machine on a child run record (capacity 1.1). */
export interface CapacityGenerator {
    os: string;
    cores: number;
    memoryMiB: number | null;
    /** The generator's own interface addresses. */
    addresses: string[];
    addressesCut?: true;
    /** The target's addresses as resolved when the run started; [] when it did not resolve. */
    target: string[];
    samples: CapacityGeneratorSample[];
    missed?: number;
}

/** The target machine over the owner's SSH login (capacity 2.1, CA4). */
export interface CapacityTargetMachine {
    samples: { verdict: 'go' | 'hold' | 'unknown'; cpu: 'known' | 'unknown' }[];
    notSeen?: string;
    missed?: number;
}

/** A child run record: the fields of a crowd run the statement reads. */
export interface CapacityRun {
    id: string;
    host: string;
    path: string;
    targetClass: string;
    commit: string | null;
    state: string;
    stopReason?: string;
    load: { planned: Pick<Load, 'visitors' | 'model' | 'seconds'> };
    /** The visit file's sha-256: a run of another visit is not the ramp's. */
    visit?: { sha: string };
    generator?: CapacityGenerator;
    targetMachine?: CapacityTargetMachine;
    timings?: { visits: number; p50Ms: number; p95Ms: number };
}

export interface CapacityRampChild {
    step: number;
    rep: number;
    run: string;
    hash: string;
    outcome?: 'held' | 'failed' | 'void';
    reason?: string;
}

/** A ramp record (capacity 3.1): its steps and children; its `result` is never read. */
export interface CapacityRamp {
    id: string;
    host: string;
    path: string;
    targetClass: string;
    entry?: string;
    seconds: number;
    steps: number[];
    hash: string;
    state: string;
    children: CapacityRampChild[];
    visit?: { sha: string };
    /**
     * Read only to make a step stricter: a ramp that ended void, failed or unsettled at a
     * step (`crowd ramp off` while a child still ran) voids that step; a `held` result is never read.
     */
    result?: { kind: string; step: number; reason?: string };
}

// ---- the statement ---------------------------------------------------------------

/** CD10: every step runs twice. */
export const CAPACITY_REPETITIONS = 2;
/** Classes a capacity is measured on (crowd classifier; production and unknown never). */
export const CAPACITY_CLASSES: readonly string[] = ['local', 'development', 'staging'];
/** CD7's stop conditions: a run that ended on one of these failed. */
export const CAPACITY_FAILURES: readonly string[] = ['error-share', 'slow', 'too-many'];

export type CapacitySeparation = 'apart' | 'same-machine' | 'not-proven';
export type NoStatementReason = 'target-class' | 'ramp-open' | 'records-inconsistent' | 'same-machine' | 'not-proven' | 'no-step-held';
export type StepOutcome = 'held' | 'failed' | 'unsettled' | 'void' | 'not-run' | 'not-counted';

export interface StatementRun {
    rep: number;
    run: string;
    outcome: 'held' | 'failed' | 'void';
    reason?: string;
    timings?: { visits: number; p50Ms: number; p95Ms: number };
    /** The timings come from a run whose generator read `hold` (shown only with `heldTimings` on). */
    timingsHeld?: true;
}

export interface StatementStep {
    step: number;
    result: StepOutcome;
    reason?: string;
    /** A generator `hold` sample in one of the step's runs: the step never counts. */
    generatorHold: boolean;
    /** The target machine read `hold` while the step ran (it does not end the claim: that is the site's machine). */
    targetHold: boolean;
    runs: StatementRun[];
    /** (max - min) / mean of the two repetitions per measure, unrounded; null without both timings. */
    spread: { p50: number; p95: number } | null;
}

/** One generator `hold` sample of a child run (AC-3: every one is on the statement). */
export interface GeneratorHold {
    step: number;
    rep: number;
    sampledAt: number;
    reason: string;
}

export interface NotSeen {
    what: 'generator-room' | 'target-machine';
    step: number;
    reason: string;
}

export interface CapacityStatement {
    schema: 1;
    ramp: string;
    hash: string;
    kind: 'held-up-to' | 'first-failed-at' | 'none';
    /** The largest step that held, every step below it held too; absent when none did. */
    heldUpTo?: number;
    failedAt?: { step: number; stop: string; route: string };
    /** The step that ended the claim, when not every step held. `not-run` names no size in the text. */
    endedBy?: { step: number; kind: 'failed' | 'unsettled' | 'void' | 'not-run'; reason?: string };
    none?: NoStatementReason[];
    target: { host: string; class: string; entry?: string; route: string };
    commit: string | null;
    model: 'closed' | 'open' | null;
    seconds: number;
    /** Every step at least one of whose runs started, up to the one that ended the claim. */
    measured: number[];
    /** Every generator `hold` sample of every child run, by step, repetition and time — also on a statement with no number. */
    generatorHolds: GeneratorHold[];
    generator: { os: string; cores: number; memoryMiB: number | null } | null;
    separation: CapacitySeparation;
    steps: StatementStep[];
    notSeen: NotSeen[];
}

export interface CapacityOptions {
    /** The crowd setting `heldTimings` (capacity 1.2): show a generator-held step's timings, marked. Default off. */
    heldTimings?: boolean;
}

// ---- separation (CA8) --------------------------------------------------------------

/**
 * One spelling per address: no zone, lower case; IPv6 expanded to eight groups without
 * leading zeros (an embedded dotted v4 tail read as two groups); a v4-mapped v6
 * (`::ffff:a00:2`, `::ffff:10.0.0.2`) as its v4. Text that is no address stays as written.
 */
export function canonicalAddress(a: string): string {
    let s = a.replace(/%.*$/s, '').trim().toLowerCase();
    if (!s.includes(':')) return s;
    const v4 = s.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
        const o = v4.slice(2).map(Number);
        if (o.some((x) => x > 255)) return s;
        s = `${v4[1]}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
    }
    const halves = s.split('::');
    if (halves.length > 2) return s;
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
    if (fill < 0 || (halves.length === 2 && fill < 1)) return s;
    const groups = [...head, ...Array<string>(fill).fill('0'), ...tail];
    if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return s;
    const n = groups.map((g) => parseInt(g, 16));
    if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) return `${n[6]! >> 8}.${n[6]! & 255}.${n[7]! >> 8}.${n[7]! & 255}`;
    return n.map((x) => x.toString(16)).join(':');
}

const plain = canonicalAddress;

/** Loopback (127/8, ::1) or unspecified (0.0.0.0, ::), in canonical spelling: the address reaches the machine it is read on. */
const here = (a: string): boolean => /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a) || a === '0.0.0.0' || a === '0:0:0:0:0:0:0:1' || a === '0:0:0:0:0:0:0:0';

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
    const x = new Set(a.map(plain));
    const y = new Set(b.map(plain));
    return x.size === y.size && [...x].every((v) => y.has(v));
};

/** CA8 over every child run that started: any overlap or loopback is the same machine; any gap is unproven. */
export function capacitySeparation(runs: readonly Pick<CapacityRun, 'generator'>[]): CapacitySeparation {
    if (!runs.length) return 'not-proven';
    let proven = true;
    let first: string[] | null = null;
    for (const r of runs) {
        const g = r.generator;
        if (!g) {
            proven = false;
            continue;
        }
        const own = new Set(g.addresses.map(plain));
        if (g.target.map(plain).some((a) => here(a) || own.has(a))) return 'same-machine';
        if (!g.target.length || g.addressesCut || !g.addresses.length) proven = false;
        else if (first === null) first = g.target;
        else if (!sameSet(first, g.target)) proven = false;
    }
    return proven ? 'apart' : 'not-proven';
}

// ---- outcomes (CA7) -------------------------------------------------------------------

const STRICT: Record<'held' | 'failed' | 'void', number> = { held: 0, failed: 1, void: 2 };

/** What one child counted for, from its record; the ramp's recorded outcome can only make it stricter. */
function childOutcomeOf(child: CapacityRampChild, run: CapacityRun | undefined, commit: string | null | undefined): { outcome: 'held' | 'failed' | 'void'; reason?: string } {
    let own: { outcome: 'held' | 'failed' | 'void'; reason?: string };
    if (!run) own = { outcome: 'void', reason: 'missing' };
    else if (run.state === 'declined') own = { outcome: 'void', reason: 'declined' };
    else if (run.state !== 'ended') own = { outcome: 'void', reason: 'not-ended' };
    else if (run.generator?.samples.some((s) => s.verdict === 'hold')) own = { outcome: 'void', reason: 'generator-hold' };
    else if (commit !== undefined && run.commit !== commit) own = { outcome: 'void', reason: 'commit-changed' };
    else if (run.stopReason === 'planned-end') own = { outcome: 'held' };
    else if (run.stopReason && CAPACITY_FAILURES.includes(run.stopReason)) own = { outcome: 'failed', reason: run.stopReason };
    else own = { outcome: 'void', reason: run.stopReason ?? 'unknown' };
    if (child.outcome && STRICT[child.outcome] !== undefined && STRICT[child.outcome] > STRICT[own.outcome]) return { outcome: child.outcome, ...(child.reason ? { reason: child.reason } : {}) };
    return own;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const spreadOf = (a: number, b: number): number => {
    const mean = (a + b) / 2;
    return mean > 0 ? Math.abs(a - b) / mean : 0;
};

function generatorNotSeen(g: CapacityGenerator | undefined): string | null {
    if (!g || !g.samples.length) return 'no-samples';
    if (g.samples.some((s) => s.cpu === 'unknown')) return 'cpu-unknown';
    if (g.samples.some((s) => s.verdict === 'unknown')) return 'unknown';
    if (g.missed) return 'missed';
    return null;
}

function targetNotSeen(t: CapacityTargetMachine | undefined): string | null {
    if (!t) return 'not-recorded';
    if (!t.samples.length) return t.notSeen ?? 'not-recorded';
    if (t.samples.some((s) => s.cpu === 'unknown')) return 'cpu-unknown';
    if (t.samples.some((s) => s.verdict === 'unknown')) return 'unknown';
    if (t.missed) return 'missed';
    return null;
}

const HEX64 = /^[0-9a-f]{64}$/;

/** Whether the ramp and its children agree with each other and with the run records. */
function consistent(ramp: CapacityRamp, byId: ReadonlyMap<string, CapacityRun>): boolean {
    if (!HEX64.test(ramp.hash) || !Array.isArray(ramp.steps) || !ramp.steps.length) return false;
    for (const [i, s] of ramp.steps.entries()) if (!Number.isSafeInteger(s) || s < 1 || (i > 0 && s <= ramp.steps[i - 1]!)) return false;
    const seen = new Set<string>();
    const ids = new Set<string>();
    const hashOf = new Map<number, string>();
    for (const c of ramp.children) {
        if (!ramp.steps.includes(c.step) || !Number.isInteger(c.rep) || c.rep < 1 || c.rep > CAPACITY_REPETITIONS || !HEX64.test(c.hash) || c.hash === ramp.hash) return false;
        const key = `${c.step}/${c.rep}`;
        if (seen.has(key)) return false;
        seen.add(key);
        // One run never stands for two repetitions.
        if (ids.has(c.run)) return false;
        ids.add(c.run);
        const h = hashOf.get(c.step);
        if (h !== undefined && h !== c.hash) return false;
        hashOf.set(c.step, c.hash);
        const r = byId.get(c.run);
        if (r && (r.host !== ramp.host || r.path !== ramp.path || r.targetClass !== ramp.targetClass || r.load.planned.visitors !== c.step || r.load.planned.seconds !== ramp.seconds)) return false;
        // The hash cannot be recomputed here (CD14's pass conditions are the host's); the visit it names is bound instead.
        if (r && ramp.visit && r.visit?.sha !== ramp.visit.sha) return false;
    }
    // A child's hash carries its size: two steps under one hash are not two sizes.
    if (new Set(hashOf.values()).size !== hashOf.size) return false;
    // One generator machine per ramp (CA2).
    const gens = ramp.children.map((c) => byId.get(c.run)?.generator).filter((g): g is CapacityGenerator => !!g);
    if (gens.some((g) => g.os !== gens[0]!.os || g.cores !== gens[0]!.cores || g.memoryMiB !== gens[0]!.memoryMiB)) return false;
    // One model across the ramp.
    const models = new Set(ramp.children.map((c) => byId.get(c.run)?.load.planned.model).filter((m) => m !== undefined));
    return models.size <= 1;
}

const STARTED = (r: CapacityRun): boolean => r.state !== 'asked' && r.state !== 'declined';

/** Reasons a ramp records for a child that never sent traffic (the ramp card's set). */
const NEVER_RAN: readonly string[] = ['declined', 'ramp-declined', 'ramps-off', 'crowd-off', 'ask-refused'];

/** Every generator `hold` sample of the children, by step, repetition and time. */
function holdsOf(children: readonly CapacityRampChild[], byId: ReadonlyMap<string, CapacityRun>): GeneratorHold[] {
    const out: GeneratorHold[] = [];
    for (const c of children) {
        const samples = [...(byId.get(c.run)?.generator?.samples ?? [])].filter((x) => x.verdict === 'hold').sort((a, b) => a.sampledAt - b.sampledAt);
        for (const x of samples) out.push({ step: c.step, rep: c.rep, sampledAt: x.sampledAt, reason: x.reason });
    }
    return out;
}

/** The capacity statement of `ramp` from its child run records (`runs`, a list or id → record). Pure. */
export function buildCapacityStatement(ramp: CapacityRamp, runs: readonly CapacityRun[] | ReadonlyMap<string, CapacityRun>, options: CapacityOptions = {}): CapacityStatement {
    const byId: ReadonlyMap<string, CapacityRun> = runs instanceof Map ? runs : new Map((runs as readonly CapacityRun[]).map((r) => [r.id, r]));
    const children = [...ramp.children].sort((a, b) => a.step - b.step || a.rep - b.rep);
    const mine = children.map((c) => byId.get(c.run)).filter((r): r is CapacityRun => !!r);
    const firstGen = mine.find((r) => r.generator)?.generator;
    const model = mine.find((r) => r.load?.planned?.model)?.load.planned.model ?? null;
    const base: CapacityStatement = {
        schema: 1,
        ramp: ramp.id,
        hash: ramp.hash,
        kind: 'none',
        target: { host: ramp.host, class: ramp.targetClass, ...(ramp.entry !== undefined ? { entry: ramp.entry } : {}), route: ramp.path },
        commit: null,
        model,
        seconds: ramp.seconds,
        measured: [],
        generatorHolds: holdsOf(children, byId),
        generator: firstGen ? { os: firstGen.os, cores: firstGen.cores, memoryMiB: firstGen.memoryMiB } : null,
        separation: 'not-proven',
        steps: [],
        notSeen: [],
    };
    const none = (reason: NoStatementReason, separation: CapacitySeparation = base.separation): CapacityStatement => ({ ...base, separation, none: [reason] });

    if (!CAPACITY_CLASSES.includes(ramp.targetClass)) return none('target-class');
    if (ramp.state !== 'ended') return none('ramp-open');
    if (!consistent({ ...ramp, children }, byId)) return none('records-inconsistent');
    // A child whose record is gone but that may have sent traffic is evidence that disappeared: never "apart".
    const gap = children.some((c) => !byId.has(c.run) && !(c.outcome === 'void' && c.reason !== undefined && NEVER_RAN.includes(c.reason)));
    const read = capacitySeparation(mine.filter(STARTED));
    const separation: CapacitySeparation = gap && read === 'apart' ? 'not-proven' : read;
    if (separation !== 'apart') return none(separation, separation);
    // The ramp's own end, read only downward: a step it ended void (or failed, unsettled) at never holds.
    const rampEnd = ramp.result && ramp.result.kind !== 'held' && Number.isFinite(ramp.result.step) ? ramp.result : undefined;

    // The commit every counted run must share: the first started child's.
    const commit = mine.find(STARTED)?.commit ?? null;
    const steps: StatementStep[] = [];
    const measured: number[] = [];
    const notSeen: NotSeen[] = [];
    let heldUpTo: number | undefined;
    let endedBy: CapacityStatement['endedBy'];
    for (const step of ramp.steps) {
        if (endedBy) {
            steps.push({ step, result: 'not-counted', generatorHold: false, targetHold: false, runs: [], spread: null });
            continue;
        }
        const own = children.filter((c) => c.step === step);
        const decided = own.map((c) => ({ c, run: byId.get(c.run), ...childOutcomeOf(c, byId.get(c.run), commit) }));
        const generatorHold = decided.some((d) => d.run?.generator?.samples.some((s) => s.verdict === 'hold'));
        const targetHold = decided.some((d) => d.run?.targetMachine?.samples.some((s) => s.verdict === 'hold'));
        const voided = decided.find((d) => d.outcome === 'void');
        let result: StepOutcome;
        let reason: string | undefined;
        if (voided) [result, reason] = ['void', voided.reason];
        else if (decided.length < CAPACITY_REPETITIONS) result = 'not-run';
        else {
            const failed = decided.filter((d) => d.outcome === 'failed');
            if (failed.length === decided.length) [result, reason] = ['failed', failed[0]!.reason];
            else if (failed.length) [result, reason] = ['unsettled', failed[0]!.reason];
            else result = 'held';
        }
        if (rampEnd && rampEnd.step === step && (result === 'held' || result === 'not-run')) [result, reason] = ['void', rampEnd.reason ?? 'unknown'];
        const showTimings = !generatorHold || options.heldTimings === true;
        const shown: StatementRun[] = decided.map((d) => ({
            rep: d.c.rep,
            run: d.c.run,
            outcome: d.outcome,
            ...(d.reason ? { reason: d.reason } : {}),
            ...(showTimings && d.run?.timings ? { timings: { ...d.run.timings }, ...(generatorHold ? { timingsHeld: true as const } : {}) } : {}),
        }));
        const t = shown.map((r) => r.timings);
        const spread = result !== 'not-run' && t.length === CAPACITY_REPETITIONS && t[0] && t[1] ? { p50: spreadOf(t[0].p50Ms, t[1].p50Ms), p95: spreadOf(t[0].p95Ms, t[1].p95Ms) } : null;
        steps.push({ step, result, ...(reason ? { reason } : {}), generatorHold: !!generatorHold, targetHold: !!targetHold, runs: result === 'not-run' ? shown.map(({ timings: _t, timingsHeld: _h, ...r }) => r) : shown, spread: result === 'not-run' ? null : spread });
        if (result === 'not-run') {
            endedBy = { step, kind: 'not-run' };
            continue;
        }
        // A step is measured only when one of its runs started: a declined or vanished run measured nothing.
        if (decided.some((d) => d.run && STARTED(d.run))) measured.push(step);
        for (const d of decided) {
            if (!d.run || !STARTED(d.run)) continue;
            const g = generatorNotSeen(d.run.generator);
            if (g && !notSeen.some((n) => n.what === 'generator-room' && n.step === step && n.reason === g)) notSeen.push({ what: 'generator-room', step, reason: g });
            const tm = targetNotSeen(d.run.targetMachine);
            if (tm && !notSeen.some((n) => n.what === 'target-machine' && n.step === step && n.reason === tm)) notSeen.push({ what: 'target-machine', step, reason: tm });
        }
        if (result === 'held') heldUpTo = step;
        else endedBy = { step, kind: result, ...(reason ? { reason } : {}) };
    }

    const out: CapacityStatement = { ...base, commit, separation, measured, steps, notSeen, ...(heldUpTo !== undefined ? { heldUpTo } : {}), ...(endedBy ? { endedBy } : {}) };
    if (endedBy?.kind === 'failed') return { ...out, kind: 'first-failed-at', failedAt: { step: endedBy.step, stop: endedBy.reason ?? 'unknown', route: ramp.path } };
    if (heldUpTo !== undefined) return { ...out, kind: 'held-up-to' };
    return { ...out, kind: 'none', none: ['no-step-held'] };
}

// ---- words ----------------------------------------------------------------------------

const NONE_WORDS: Record<NoStatementReason, string> = {
    'target-class': 'the target is not local, development or staging',
    'ramp-open': 'the ramp has not ended',
    'records-inconsistent': 'the ramp and its run records do not agree',
    'same-machine': 'the records show the generator and the target on the same machine',
    'not-proven': 'the records do not prove the generator and the target on different machines',
    'no-step-held': 'no step held',
};

const spreadText = (s: StatementStep['spread']): string => (s ? `spread p50 ${round2(s.p50)} / p95 ${round2(s.p95)}` : 'spread not seen (timings missing)');

/** The statement in words (English; the same records give the same lines). Pure. */
export function capacityStatementText(s: CapacityStatement): string[] {
    const where = `${s.target.host}${s.target.route} (${s.target.class}${s.target.entry ? `, entry ${s.target.entry}` : ''})`;
    const head = [`Capacity of ${where}, ramp ${s.ramp}`];
    const hash = `  Ramp hash:  ${s.hash.slice(0, 16)}… (compares only with the same ramp hash)`;
    const limit = '  Limit:      separation is read from the target\'s addresses as resolved when each run started; the gate proxy resolves the name again on connect, which no record shows';
    const n = s.generatorHolds.length;
    const holds = n ? [`  Holds:      ${n} generator hold sample${n === 1 ? '' : 's'} (the generator was short of room); a step with one never counts`] : [];
    if (s.kind === 'none' && s.none && s.none[0] !== 'no-step-held') return [...head, `  Statement:  no capacity statement: ${s.none.map((x) => NONE_WORDS[x]).join('; ')}`, hash, limit, ...holds];
    let claim: string;
    if (s.kind === 'first-failed-at' && s.failedAt) claim = `first failed at ${s.failedAt.step} visitors (stop condition ${s.failedAt.stop}, step ${s.failedAt.step}, route ${s.failedAt.route})${s.heldUpTo !== undefined ? `; held up to ${s.heldUpTo} visitors before it` : ''}`;
    else if (s.kind === 'held-up-to') claim = `held up to ${s.heldUpTo} visitors`;
    else claim = 'no capacity statement: no step held';
    const ended = s.endedBy && s.endedBy.kind !== 'failed' ? (s.endedBy.kind === 'not-run' || !s.measured.includes(s.endedBy.step) ? `the records end after ${s.measured.length ? `${s.measured[s.measured.length - 1]} visitors` : 'no step'}` : `${s.endedBy.kind} at ${s.endedBy.step} visitors${s.endedBy.reason ? ` (${s.endedBy.reason})` : ''}`) : null;
    const g = s.generator ? `${s.generator.os}, ${s.generator.cores} cores${s.generator.memoryMiB !== null ? `, ${s.generator.memoryMiB} MiB` : ''}` : 'not recorded';
    const shownSteps = s.steps.filter((x) => s.measured.includes(x.step));
    return [
        ...head,
        `  Statement:  ${claim}`,
        ...(ended ? [`  Ended:      ${ended}`] : []),
        `  Measured:   ${s.measured.length ? `${s.measured.join(', ')} visitors` : 'no step'}, ${s.model ?? 'unknown'} model, ${s.seconds} s per run; each step is asked ${CAPACITY_REPETITIONS} times`,
        `  Commit:     ${s.commit ?? 'unknown'}`,
        hash,
        `  Generator:  ${g}; the records show it on a different machine than the target`,
        limit,
        ...shownSteps.map(
            (x) =>
                `  Step ${x.step}:${' '.repeat(Math.max(1, 5 - String(x.step).length))}${x.result}, ${x.runs.length} run${x.runs.length === 1 ? '' : 's'}${x.reason ? ` (${x.reason})` : ''}${x.generatorHold ? ', generator short of room (hold): never counts' : ''}${x.targetHold ? ', target machine short of room (hold)' : ''}, ${spreadText(x.spread)}${x.runs.some((r) => r.timingsHeld) ? ', timings from a held generator' : ''}`,
        ),
        ...holds,
        ...s.notSeen.map((n) => `  Not seen:   ${n.what === 'generator-room' ? 'generator room not fully seen' : 'target machine not seen'} at ${n.step} visitors (${n.reason})`),
    ];
}

// ---- comparison (CA1, CD10) ------------------------------------------------------------

export type TimingDifference = 'within-spread' | 'faster' | 'slower' | 'not-timed';

export type CapacityComparison =
    | { comparable: false; reason: 'different-ramp-hash' | 'different-target' | 'no-statement' }
    | { comparable: true; capacity: 'same' | 'higher' | 'lower' | 'inconclusive'; steps: { step: number; p50: TimingDifference; p95: TimingDifference }[] };

const meanOf = (st: StatementStep, k: 'p50Ms' | 'p95Ms'): number | null => {
    const v = st.runs.map((r) => r.timings?.[k]);
    return v.length === CAPACITY_REPETITIONS && v.every((x) => typeof x === 'number') ? (v[0]! + v[1]!) / 2 : null;
};

/** How a statement ended: every step held, failed (a site outcome), or cut short (void, unsettled, not run: no site outcome). */
const endOf = (s: CapacityStatement): 'all-held' | 'failed' | 'cut' => (s.kind === 'first-failed-at' ? 'failed' : s.endedBy ? 'cut' : 'all-held');

/**
 * `b`'s capacity against `a`'s. A direction needs a site outcome on the lower side: a
 * failure at a step the other side held. A ramp cut short (void, unsettled, not run)
 * says nothing about the step it stopped at, so the answer is `inconclusive`.
 */
function direction(a: CapacityStatement, b: CapacityStatement): 'same' | 'higher' | 'lower' | 'inconclusive' {
    const ha = a.heldUpTo ?? 0;
    const hb = b.heldUpTo ?? 0;
    if (ha === hb) return endOf(a) === endOf(b) && a.failedAt?.step === b.failedAt?.step ? 'same' : 'inconclusive';
    const [low, high] = hb < ha ? [b, a] : [a, b];
    if (endOf(low) !== 'failed' || !low.failedAt || low.failedAt.step > (high.heldUpTo ?? 0)) return 'inconclusive';
    return hb < ha ? 'lower' : 'higher';
}

/**
 * `b` against `a`: refused across ramp hashes or targets, or when either has no
 * statement; a timing difference counts only above the larger of the spread floor
 * and either step's own spread (CD10). Pure.
 */
export function compareCapacity(a: CapacityStatement, b: CapacityStatement, settings: HarnessSettings = DEFAULT_HARNESS_SETTINGS): CapacityComparison {
    if (a.hash !== b.hash) return { comparable: false, reason: 'different-ramp-hash' };
    if (a.target.host !== b.target.host || a.target.class !== b.target.class || a.target.route !== b.target.route) return { comparable: false, reason: 'different-target' };
    if (a.kind === 'none' || b.kind === 'none') return { comparable: false, reason: 'no-statement' };
    const floor = settings.capacity?.spreadFloor ?? DEFAULT_HARNESS_SETTINGS.capacity.spreadFloor;
    const steps: { step: number; p50: TimingDifference; p95: TimingDifference }[] = [];
    for (const sa of a.steps) {
        const sb = b.steps.find((x) => x.step === sa.step);
        if (sa.result !== 'held' || !sb || sb.result !== 'held') continue;
        const diff = (k: 'p50Ms' | 'p95Ms', key: 'p50' | 'p95'): TimingDifference => {
            const x = meanOf(sa, k);
            const y = meanOf(sb, k);
            if (x === null || y === null || !sa.spread || !sb.spread) return 'not-timed';
            const d = spreadOf(x, y);
            const bar = Math.max(floor, sa.spread[key], sb.spread[key]);
            return d > bar ? (y > x ? 'slower' : 'faster') : 'within-spread';
        };
        steps.push({ step: sa.step, p50: diff('p50Ms', 'p50'), p95: diff('p95Ms', 'p95') });
    }
    return { comparable: true, capacity: direction(a, b), steps };
}
