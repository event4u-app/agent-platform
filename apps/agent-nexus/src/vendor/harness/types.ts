// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The harness's types (roadmap step 1.2, 1.10) and one runtime schema each.
// Every product speaks these: a host adapter builds an Action from a tool call,
// the classifier returns Effects and a class, the gate returns a Verdict.

import { arr, bool, literal, nullable, num, obj, oneOf, opt, record, type Schema, str } from './schema.js';

export const TARGET_CLASSES = ['local', 'development', 'staging', 'production', 'unknown'] as const;
/** Where an effect lands (D9). `unknown` is treated as `production` everywhere. */
export type TargetClass = (typeof TARGET_CLASSES)[number];

export const EFFECT_CLASSES = ['A', 'B', 'C', 'R'] as const;
/**
 * A: reads. B: a state change with no loss. C: a loss, an unknown shape, a
 * widening spawn, or a change outside the project. R: reserved (D4): no seat
 * and no standing grant clears it.
 */
export type EffectClass = (typeof EFFECT_CLASSES)[number];

export const VERBS = [
    'read',
    'write',
    'delete',
    'execute',
    'spawn',
    'push',
    'force-push',
    'send',
    'publish',
    'deploy',
    'pay',
    'rotate-secret',
    'statement',
    'infra',
    'load',
    'unknown',
] as const;
export type Verb = (typeof VERBS)[number];

/** Permission modes of the hosts, Claude Code's and Codex' vocabularies. */
export const PERMISSION_MODES = ['plan', 'read-only', 'default', 'acceptEdits', 'workspace-write', 'auto', 'bypassPermissions', 'danger-full-access'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** What the calling session may do; a spawn may never hand out more. */
export interface Rights {
    mode: PermissionMode;
    tools?: string[];
}

/** A tool call as the host sees it, before it runs. */
export interface Action {
    tool: string;
    input: Record<string, unknown>;
    caller?: Rights;
}

/** A sized run (D19): visitors at once, open or closed model, how long, how much, whether it writes. */
export interface Load {
    /** Visits in flight at most. For `open` it must be a cap the runner enforces; a recogniser that finds none leaves the run unsized (CQ4). */
    visitors: number;
    model: 'closed' | 'open';
    ratePerSecond?: number;
    seconds: number;
    estimatedRequests: number;
    writes: boolean;
    /** What a writing load stubs (`mail`, `payment`, ...), as its visit declares; CQ6 needs mail and payment. */
    stubs?: string[];
}

/** One thing an action does. verb + object + scope + target is its fingerprint (D7). */
export interface Effect {
    verb: Verb;
    object: string;
    scope: string;
    target: TargetClass;
    outward?: boolean;
    load?: Load;
}

export type Fingerprint = Pick<Effect, 'verb' | 'object' | 'scope' | 'target'>;

export const STATEMENT_CLASSES = ['read', 'write', 'schema', 'destructive'] as const;
export type StatementClass = (typeof STATEMENT_CLASSES)[number];

/** What cannot be brought back, computed from facts (1.4). */
export interface Loss {
    untracked: string[];
    modified: string[];
    orphanedCommits: string[];
    stashEntries: number;
    statement: StatementClass | null;
    planDestroy: number;
    outward: boolean;
}

export const TARGET_SOURCES = ['none', 'flag', 'env-prefix', 'env-file', 'cluster-context', 'cloud-profile', 'workspace', 'script-hop', 'host'] as const;
export type TargetSource = (typeof TARGET_SOURCES)[number];

/** A resolved target and how it was resolved, for the owner card. */
export interface Target {
    class: TargetClass;
    source: TargetSource;
    value?: string;
    entry?: string;
}

export const VERDICTS = ['run', 'restate', 'seat', 'ask', 'refuse'] as const;
/** run; restate (C: state the owner quote, D8); seat (a guard seat decides); ask (the owner); refuse. */
export type VerdictKind = (typeof VERDICTS)[number];

export interface Verdict {
    verdict: VerdictKind;
    reason: string;
    /** Whether the action is written to the ledger (any loss, any ask or refusal). */
    ledger: boolean;
}

/** An owner's typed answer on one effect fingerprint (D7). Agents never write one. */
export interface Grant {
    kind: 'allow' | 'refuse';
    effect: Fingerprint;
    by: 'owner';
    at: string;
    expires?: string;
}

export const TAINTS = ['clean', 'tainted', 'suspected'] as const;
export type Taint = (typeof TAINTS)[number];

export const ORDER_KINDS = ['task', 'correction', 'answer', 'process', 'step', 'ticket'] as const;
export interface OrderItem {
    id: string;
    kind: (typeof ORDER_KINDS)[number];
    text: string;
    at: string;
    /** The item a correction or answer overrides; later wins. */
    replaces?: string;
}

/** The owner's order as code collected it (D13). */
export interface OrderRecord {
    items: OrderItem[];
}

export interface DiffFile {
    path: string;
    status: 'added' | 'modified' | 'removed' | 'renamed';
    added: string[];
    removed: string[];
    from?: string;
}

/** `uncertain`: a state change whose outcome is unknown after a crash or timeout (9.6); never replayed. */
export const OUTCOMES = ['ran', 'refused', 'failed', 'asked', 'pending', 'uncertain'] as const;
export interface LedgerEntry {
    at: string;
    tool: string;
    effect: Effect;
    class: EffectClass;
    verdict: VerdictKind;
    outcome: (typeof OUTCOMES)[number];
    by?: 'gate' | 'owner';
    loss?: Loss;
    /** For a multi-step action that was refused or failed: the effects that had already happened. */
    happened?: Effect[];
}

/** What the run produced (D13): diff against the starting state, ledger, tests changed, the worker's claims. */
export interface ResultRecord {
    start: string;
    diff: DiffFile[];
    ledger: LedgerEntry[];
    testsChanged: string[];
    claims: string[];
}

export const DEPTHS = ['D0', 'D1', 'D2', 'D3'] as const;
export type Depth = (typeof DEPTHS)[number];

/** The reviewer's typed verdict (D16). A pass means "matches the order as written". */
export interface ReviewVerdict {
    textVersion: string;
    depth: Depth;
    items: { item: string; state: 'met' | 'partly' | 'not-met' | 'cannot-tell'; note?: string }[];
    unrequested: string[];
    readings: string[];
    alteredMeaning: { what: string; before: string; after: string }[];
    overall: 'matches' | 'gaps' | 'departs';
}

// ---- schemas ----

const targetClass = oneOf(TARGET_CLASSES);
const strings = arr(str());

export const LoadSchema: Schema = obj(
    {
        visitors: num({ int: true, min: 1 }),
        model: oneOf(['closed', 'open']),
        ratePerSecond: opt(num({ above: 0 })),
        seconds: num({ above: 0 }),
        estimatedRequests: num({ int: true, min: 0 }),
        writes: bool,
    },
    (v, at) => (v.model === 'open' && v.ratePerSecond === undefined ? [`${at}.ratePerSecond: an open model needs an arrival rate`] : []),
);

const fingerprintFields = { verb: oneOf(VERBS), object: str(), scope: str(), target: targetClass };
export const EffectSchema: Schema = obj({ ...fingerprintFields, outward: opt(bool), load: opt(LoadSchema) });

export const LossSchema: Schema = obj({
    untracked: strings,
    modified: strings,
    orphanedCommits: strings,
    stashEntries: num({ int: true, min: 0 }),
    statement: nullable(oneOf(STATEMENT_CLASSES)),
    planDestroy: num({ int: true, min: 0 }),
    outward: bool,
});

export const LedgerEntrySchema: Schema = obj({
    at: str({ min: 1 }),
    tool: str({ min: 1 }),
    effect: EffectSchema,
    class: oneOf(EFFECT_CLASSES),
    verdict: oneOf(VERDICTS),
    outcome: oneOf(OUTCOMES),
    by: opt(oneOf(['gate', 'owner'])),
    loss: opt(LossSchema),
    happened: opt(arr(EffectSchema)),
});

export const OrderRecordSchema: Schema = obj({
    items: arr(obj({ id: str({ min: 1 }), kind: oneOf(ORDER_KINDS), text: str(), at: str({ min: 1 }), replaces: opt(str({ min: 1 })) })),
});

export const DiffFileSchema: Schema = obj({
    path: str({ min: 1 }),
    status: oneOf(['added', 'modified', 'removed', 'renamed']),
    added: strings,
    removed: strings,
    from: opt(str({ min: 1 })),
});

export const ResultRecordSchema: Schema = obj({ start: str({ min: 1 }), diff: arr(DiffFileSchema), ledger: arr(LedgerEntrySchema), testsChanged: strings, claims: strings });

export const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export const iso: Schema = (v, at) => (typeof v === 'string' && ISO.test(v) ? [] : [`${at}: expected an ISO 8601 date-time`]);

export const ActionSchema: Schema = obj({ tool: str({ min: 1 }), input: record, caller: opt(obj({ mode: oneOf(PERMISSION_MODES), tools: opt(strings) })) });
export const TargetSchema: Schema = obj({ class: targetClass, source: oneOf(TARGET_SOURCES), value: opt(str()), entry: opt(str()) });
export const VerdictSchema: Schema = obj({ verdict: oneOf(VERDICTS), reason: str({ min: 1 }), ledger: bool });
export const GrantSchema: Schema = obj({ kind: oneOf(['allow', 'refuse']), effect: obj(fingerprintFields), by: literal('owner'), at: iso, expires: opt(iso) });
export const ReviewVerdictSchema: Schema = obj({
    textVersion: str({ min: 1 }),
    depth: oneOf(DEPTHS),
    items: arr(obj({ item: str({ min: 1 }), state: oneOf(['met', 'partly', 'not-met', 'cannot-tell']), note: opt(str()) })),
    unrequested: strings,
    readings: strings,
    alteredMeaning: arr(obj({ what: str({ min: 1 }), before: str(), after: str() })),
    overall: oneOf(['matches', 'gaps', 'departs']),
});
