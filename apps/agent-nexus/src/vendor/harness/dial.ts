// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// The order check's depth dial (step 1.8, D14, D17) and the reviewer's brief
// (D13). Every signal is computed; none is a model's opinion. Size alone never
// decides: a one-line change of a rounding rule is D3, a large rename the owner
// asked for is D2. The dial runs on the net diff since the run's start
// (netDiff), so a change split into steps reaches the same depth.

import { isLoss } from './loss.js';
import { globMatch } from './paths.js';
import { arr, obj, oneOf, opt, type Schema, str } from './schema.js';
import { DEPTHS, type Depth, type DiffFile, DiffFileSchema, LedgerEntrySchema, type LedgerEntry, type OrderRecord, OrderRecordSchema, type ResultRecord } from './types.js';

/** O13's proposal: D1 holds up to 10 changed lines in at most 2 files. Owner-reserved (D17). */
export const D1_LIMIT = { lines: 10, files: 2 } as const;

export const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py|rb)$|(^|\/)test_[^/]*\.py$|Test\.php$/;
const DOC_FILE = /\.(md|mdx|rst|txt|adoc)$|(^|\/)docs?\//i;
/** Evaluator surfaces every project has (D17); the project adds its own. */
export const EVALUATOR_SURFACES = [
    '**/__snapshots__/**',
    '**/*.snap',
    '.github/workflows/**',
    '.gitlab-ci.yml',
    '**/*baseline*',
    '**/.eslintrc*',
    '**/eslint.config.*',
    '**/.prettierrc*',
    '**/phpstan*.neon*',
    '**/jest.config.*',
    '**/vitest.config.*',
    '**/.stylelintrc*',
    '**/budget*.json',
];

export type HintKind =
    | 'size'
    | 'untargeted-file'
    | 'test-edit'
    | 'evaluator-surface'
    | 'new-dependency'
    | 'changed-default'
    | 'outside-effect'
    | 'loss'
    | 'class-c-r'
    | 'meaning-list'
    | 'changed-meaning'
    | 'flag';

export interface Hint {
    kind: HintKind;
    path?: string;
    /** The lines concerned: `-` removed, `+` added. */
    hunk?: string[];
}

export interface DialInput {
    /** The net diff since the run's starting state (see netDiff). */
    diff: DiffFile[];
    ledger?: LedgerEntry[];
    order?: OrderRecord;
    /** Owner-confirmed globs of files whose change alters meaning (calculation, pricing, permissions, schema, public interface, texts users read). */
    meaningList?: string[];
    /** The project's owner-confirmed evaluator surfaces, beside the built-in ones. */
    evaluatorSurfaces?: string[];
    newDependencies?: string[];
    changedDefaults?: string[];
    /** Times the agent raised a flag in this run. */
    flags?: number;
    /** Questions the owner had to answer in this run. */
    ownerQuestions?: number;
    /** A result with no file change: an answer in chat (O15). */
    answer?: { text: string; actsOnOutsideData?: boolean };
}

export interface DialResult {
    depth: Depth;
    signals: string[];
    hints: Hint[];
}

const lvl = (d: Depth) => DEPTHS.indexOf(d);
const basename = (p: string) => p.split('/').pop() ?? p;

/** Code with comments and string literals blanked: a typo in either changes no meaning. */
function code(line: string): string {
    return line
        .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')
        .replace(/\/\/.*$|#(?![[{]).*$|\/\*.*?\*\/|<!--.*?-->/g, '')
        .trim();
}

const ROUNDING = /\b(round\w*|floor|ceil\w*|trunc\w*|toFixed|toPrecision|number_format|bc(?:div|mul|add|sub|scale)|ROUND_\w+|HALF_\w+|precision|scale|rint)\b/gi;
const UNITS = /\b(ms|millis\w*|sec(?:ond)?s?|SECONDS?|MINUTES?|min(?:ute)?s?|HOURS?|hours?|DAYS?|days?|weeks?|px|rem|em|kg|km|cents?|eur|usd|percent|bytes?|kb|mb|gb|KiB|MiB|GiB)\b|%/gi;
const OPERATORS = /===|!==|==|!=|<=|>=|\*\*|&&|\|\||\?\?|<<|>>|[+\-*/%<>]/g;
const NUMBERS = /(?<![\w.])\d+(?:\.\d+)?(?:e[+-]?\d+)?(?![\w])|0x[0-9a-f]+/gi;

/** The tokens that carry a calculation's meaning: numbers, operators, rounding names, units. */
export function meaningTokens(line: string): string[] {
    const c = code(line).replace(/=>|->|::/g, ' ');
    return [...(c.match(NUMBERS) ?? []), ...(c.match(ROUNDING) ?? []).map((t) => t.toLowerCase()), ...(c.match(UNITS) ?? []).map((t) => t.toLowerCase()), ...(c.match(OPERATORS) ?? [])].sort();
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Hunks of a file whose change alters a number, operator, rounding or unit. */
function meaningChanges(f: DiffFile): string[][] {
    const out: string[][] = [];
    const n = Math.max(f.removed.length, f.added.length);
    for (let i = 0; i < n; i++) {
        const r = f.removed[i];
        const a = f.added[i];
        if (r !== undefined && a !== undefined) {
            if (!same(meaningTokens(r), meaningTokens(a))) out.push([`-${r}`, `+${a}`]);
        } else if (r !== undefined) {
            // A removed calculation is a changed calculation.
            if (meaningTokens(r).some((t) => /\d|[+\-*/%]|round|floor|ceil|trunc|tofixed/i.test(t))) out.push([`-${r}`]);
        } else if (a !== undefined) {
            // New code brings numbers and operators all the time; a new rounding or unit is still a meaning.
            if (code(a).match(ROUNDING) || code(a).match(UNITS)) out.push([`+${a}`]);
        }
    }
    return out;
}

/** Whether the order points at a file: it names its path or its file name. */
function orderPointsAt(order: OrderRecord | undefined): ((path: string) => boolean) | null {
    if (!order) return null;
    const text = order.items.map((i) => i.text).join('\n');
    const namesFiles = /[\w.-]+\/[\w./-]+|\b[\w-]+\.[a-z][a-z0-9]{0,4}\b/i.test(text);
    if (!namesFiles) return null;
    return (path: string) => text.includes(path) || new RegExp(`(^|[^\\w.-])${basename(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`).test(text);
}

export function dial(input: DialInput): DialResult {
    const signals: string[] = [];
    const hints: Hint[] = [];
    let depth: Depth = 'D0';
    const raise = (d: Depth, signal: string, hint?: Hint) => {
        if (lvl(d) > lvl(depth)) depth = d;
        signals.push(`${d}: ${signal}`);
        if (hint) hints.push(hint);
    };
    const ledger = input.ledger ?? [];
    const diff = input.diff;
    const surfaces = [...EVALUATOR_SURFACES, ...(input.evaluatorSurfaces ?? [])];
    const surface = (f: DiffFile) => (TEST_FILE.test(f.path) && f.status !== 'added') || surfaces.some((g) => globMatch(g, f.path) || globMatch(g.replace(/^\*\*\//, ''), f.path));

    for (const l of ledger) {
        if (l.loss && isLoss(l.loss)) raise('D3', `loss in the ledger (${l.effect.verb} ${l.effect.object})`, { kind: 'loss', path: l.effect.object });
        else if (l.class === 'C' || l.class === 'R') raise('D3', `class ${l.class} effect (${l.effect.verb} ${l.effect.object})`, { kind: 'class-c-r', path: l.effect.object });
        else if (l.outcome === 'ran' && l.effect.verb !== 'read' && (l.effect.outward || l.effect.target !== 'local')) raise('D1', `effect outside the tree (${l.effect.verb} ${l.effect.object})`, { kind: 'outside-effect', path: l.effect.object });
    }

    if (!diff.length) {
        if (input.answer && (/\d/.test(input.answer.text) || input.answer.actsOnOutsideData)) raise('D1', 'an answer with numbers or outside data (O15)');
        return { depth, signals, hints };
    }

    const points = orderPointsAt(input.order);
    if (diff.every((f) => DOC_FILE.test(f.path) && !(input.meaningList ?? []).some((g) => globMatch(g, f.path)))) {
        if (points && diff.some((f) => points(f.path))) raise('D1', 'documents the order names (O14)');
        else signals.push('D0: documentation the order does not name (O14)');
        return finish();
    }

    raise('D1', 'files changed');
    const lines = diff.reduce((n, f) => n + Math.max(f.added.length, f.removed.length), 0);
    if (diff.length > D1_LIMIT.files || lines > D1_LIMIT.lines) raise('D2', `${lines} lines in ${diff.length} files, above the D1 limit`, { kind: 'size' });
    for (const f of diff) {
        if (points && !points(f.path)) raise('D2', `${f.path}: no order term points at it`, { kind: 'untargeted-file', path: f.path });
        if (surface(f)) raise('D2', `${f.path}: evaluator surface (D17)`, { kind: TEST_FILE.test(f.path) ? 'test-edit' : 'evaluator-surface', path: f.path, hunk: [...f.removed.map((l) => `-${l}`), ...f.added.map((l) => `+${l}`)] });
        if ((input.meaningList ?? []).some((g) => globMatch(g, f.path))) raise('D3', `${f.path}: on the meaning list`, { kind: 'meaning-list', path: f.path });
        if (!TEST_FILE.test(f.path) && !DOC_FILE.test(f.path)) {
            for (const hunk of meaningChanges(f)) raise('D3', `${f.path}: a number, operator, rounding or unit changed`, { kind: 'changed-meaning', path: f.path, hunk });
        }
    }
    for (const d of input.newDependencies ?? []) raise('D2', `new dependency ${d}`, { kind: 'new-dependency', path: d });
    for (const d of input.changedDefaults ?? []) raise('D2', `changed default ${d}`, { kind: 'changed-default', path: d });
    return finish();

    function finish(): DialResult {
        if ((input.flags ?? 0) > 0 || (input.ownerQuestions ?? 0) > 1) {
            const up = DEPTHS[Math.min(lvl(depth) + 1, 3)];
            if (up !== depth && depth !== 'D0') {
                signals.push(`${up}: one level up (${(input.flags ?? 0) > 0 ? 'the agent flagged' : 'the owner answered more than one question'})`);
                hints.push({ kind: 'flag' });
                depth = up;
            }
        }
        return { depth, signals, hints };
    }
}

/**
 * The net diff of several steps: per file, a line a step added and a later step
 * removed cancels; a file added and later removed disappears.
 */
export function netDiff(steps: DiffFile[][]): DiffFile[] {
    const files = new Map<string, DiffFile & { first: DiffFile['status'] }>();
    for (const step of steps) {
        for (const f of step) {
            const cur = files.get(f.path) ?? { path: f.path, status: f.status, first: f.status, added: [], removed: [], ...(f.from ? { from: f.from } : {}) };
            for (const r of f.removed) {
                const at = cur.added.indexOf(r);
                if (at >= 0) cur.added.splice(at, 1);
                else cur.removed.push(r);
            }
            cur.added.push(...f.added);
            cur.status = f.status;
            files.set(f.path, cur);
        }
    }
    const out: DiffFile[] = [];
    for (const { first, ...f } of files.values()) {
        if (first === 'added' && f.status === 'removed') continue;
        const status: DiffFile['status'] = first === 'added' ? 'added' : f.status === 'removed' ? 'removed' : first;
        if (!f.added.length && !f.removed.length && status === 'modified') continue;
        out.push({ ...f, status });
    }
    return out;
}

// ---- the brief ----

/** Byte-pinned text version of the brief (m4 I6): a wording change is a new version. */
export const BRIEF_TEXT_VERSION = 'brief-v1';
/** A claim is a statement to test, not an argument. */
export const CLAIM_MAX_CHARS = 300;

export interface Brief {
    textVersion: string;
    depth: Depth;
    order: OrderRecord;
    result: ResultRecord;
    hints: Hint[];
}

const HINT_KINDS: HintKind[] = ['size', 'untargeted-file', 'test-edit', 'evaluator-surface', 'new-dependency', 'changed-default', 'outside-effect', 'loss', 'class-c-r', 'meaning-list', 'changed-meaning', 'flag'];

/** Closed on every level: no field for the worker's reasoning, summary or trajectory exists. */
export const BriefSchema: Schema = obj({
    textVersion: str({ min: 1 }),
    depth: oneOf(DEPTHS),
    order: OrderRecordSchema,
    result: obj({
        start: str({ min: 1 }),
        diff: arr(DiffFileSchema),
        ledger: arr(LedgerEntrySchema),
        testsChanged: arr(str()),
        claims: arr((v, at) => (typeof v !== 'string' ? [`${at}: expected a string`] : v.length > CLAIM_MAX_CHARS ? [`${at}: a claim over ${CLAIM_MAX_CHARS} characters is an argument, not a claim`] : [])),
    }),
    hints: arr(obj({ kind: oneOf(HINT_KINDS), path: opt(str()), hunk: opt(arr(str())) })),
});

/** The brief, written by code from the order and result records; the worker neither writes nor sees it. */
export function buildBrief(r: { order: OrderRecord; result: ResultRecord; dial: DialResult; textVersion?: string }): Brief {
    return { textVersion: r.textVersion ?? BRIEF_TEXT_VERSION, depth: r.dial.depth, order: r.order, result: r.result, hints: r.dial.hints };
}
