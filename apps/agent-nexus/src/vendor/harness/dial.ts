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
/**
 * Evaluator surfaces every project has (D17): CI config, expected values,
 * snapshots, baselines, budgets, lint and test-runner config. The project adds
 * its own. The classifier reserves them too (D4): an edit asks the owner.
 */
export const EVALUATOR_SURFACES = [
    '**/__snapshots__/**',
    '**/*.snap',
    '**/golden/**',
    '**/*.golden',
    '**/fixtures/expected/**',
    '.github/workflows/**',
    '.gitlab-ci.yml',
    '.circleci/**',
    '.buildkite/**',
    'azure-pipelines.yml',
    'Jenkinsfile',
    '**/*baseline*',
    '**/.eslintrc*',
    '**/eslint.config.*',
    '**/.prettierrc*',
    '**/.stylelintrc*',
    '**/biome.json',
    '**/.golangci.*',
    '**/.rubocop.yml',
    '**/phpstan*.neon*',
    '**/psalm.xml',
    '**/jest.config.*',
    '**/vitest.config.*',
    '**/stryker.conf*',
    '**/budget*.json',
    '**/.size-limit*',
];

/**
 * The harness's own code (D4, D17: its policy, corpus, thresholds and the
 * brief's code are owner-reserved): the package, the copy a product bundles,
 * and agent-config's copy. The classifier reserves all of it.
 */
export const HARNESS_SURFACES = ['packages/harness/**', 'packages/harness-seats/**', '**/vendor/harness/**', '**/_lib/harness/**'];

/**
 * The parts of the harness that judge a run (D17): its corpus and fixtures, the
 * files holding its thresholds (D1 limit, quote minimum, breaker, load ceiling,
 * page-code minimum) and the brief. Evaluator surfaces for the dial; a comment
 * in the classifier is ordinary work there.
 */
export const HARNESS_EVALUATOR_SURFACES = ['dial.ts', 'gate.ts', 'quote.ts', 'load.ts', 'browser.ts', 'settings.ts'].flatMap((f) => [`packages/harness/src/${f}`, `**/vendor/harness/${f}`, `**/_lib/harness/${f}`]).concat(['packages/harness/test/fixtures/**', 'packages/harness-seats/src/texts.ts', 'packages/harness-seats/src/converge.ts']);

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
    | 'named-untouched'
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

/** Files whose lines hold markup tags (JSX, HTML, templates): a tag's brackets and slash are not operators. */
const MARKUP_FILE = /\.(tsx|jsx|html?|vue|svelte|xml|blade\.php|erb|hbs|twig)$/i;
const TAG = /<\/?[A-Za-z][\w.:-]*(?:\s+[\w:.@-]+(?:=(?:"[^"]*"|'[^']*'|\{[^{}]*\}))?)*\s*\/?>/g;

/** Code with comments and string literals blanked: a typo in either changes no meaning. */
function code(line: string, markup = false): string {
    const c = line
        .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')
        .replace(/\/\/.*$|#(?![[{]).*$|\/\*.*?\*\/|<!--.*?-->/g, '')
        .trim();
    return markup ? c.replace(TAG, ' ').trim() : c;
}

const ROUNDING = /\b(round\w*|floor|ceil\w*|trunc\w*|toFixed|toPrecision|number_format|bc(?:div|mul|add|sub|scale)|ROUND_\w+|HALF_\w+|precision|scale|rint)\b/gi;
const UNITS = /(?<!\.)\b(ms|millis\w*|sec(?:ond)?s?|SECONDS?|MINUTES?|min(?:ute)?s?|HOURS?|hours?|DAYS?|days?|weeks?|px|rem|em|kg|km|cents?|eur|usd|percent|bytes?|kb|mb|gb|KiB|MiB|GiB)\b|%/gi;
const OPERATORS = /===|!==|==|!=|<=|>=|\*\*|&&|\|\||\?\?|<<|>>|[+\-*/%<>]/g;
const NUMBERS = /(?<![\w.])\d+(?:\.\d+)?(?:e[+-]?\d+)?(?![\w])|0x[0-9a-f]+/gi;
/** A number with its unit glued on (8px, 1.5rem, 300ms, 50%): one token. */
const NUMBER_UNITS = /(?<![\w.])\d+(?:\.\d+)?(?:px|rem|em|vh|vw|vmin|vmax|ch|pt|deg|ms|s|m|h|d|kb|mb|gb|kib|mib|gib|%)(?![\w])/gi;

/** The tokens that carry a calculation's meaning: numbers, operators, rounding names, units. */
export function meaningTokens(line: string, markup = false): string[] {
    const c = code(line, markup).replace(/=>|->|::/g, ' ');
    const glued = (c.match(NUMBER_UNITS) ?? []).map((t) => t.toLowerCase());
    const rest = c.replace(NUMBER_UNITS, ' ');
    return [...glued, ...(rest.match(NUMBERS) ?? []), ...(rest.match(ROUNDING) ?? []).map((t) => t.toLowerCase()), ...(rest.match(UNITS) ?? []).map((t) => t.toLowerCase()), ...(rest.match(OPERATORS) ?? [])].sort();
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Hunks of a file whose change alters a number, operator, rounding or unit. */
function meaningChanges(f: DiffFile): string[][] {
    const out: string[][] = [];
    const markup = MARKUP_FILE.test(f.path);
    // A line removed and added unchanged (a context line, a moved line) pairs with itself, so an inserted line does not shift the pairing.
    const added = [...f.added];
    const removed = f.removed.filter((r) => {
        const at = added.indexOf(r);
        if (at < 0) return true;
        added.splice(at, 1);
        return false;
    });
    const n = Math.max(removed.length, added.length);
    for (let i = 0; i < n; i++) {
        const r = removed[i];
        const a = added[i];
        if (r !== undefined && a !== undefined) {
            if (!same(meaningTokens(r, markup), meaningTokens(a, markup))) out.push([`-${r}`, `+${a}`]);
        } else if (r !== undefined) {
            // A removed calculation is a changed calculation.
            if (meaningTokens(r, markup).some((t) => /\d|[+\-*/%]|round|floor|ceil|trunc|tofixed/i.test(t))) out.push([`-${r}`]);
        } else if (a !== undefined) {
            // New code brings numbers and operators all the time; a new rounding or unit is still a meaning.
            const c = code(a, markup);
            if (c.match(ROUNDING) || c.match(UNITS) || c.match(NUMBER_UNITS)) out.push([`+${a}`]);
        }
    }
    return out;
}

/** Extensions that make a word in the order a file name the run is expected to touch. */
const SOURCE_EXT = /\.(tsx?|jsx?|mjs|cjs|php|py|rb|go|rs|java|kt|swift|cs|c|h|cpp|css|scss|less|html?|vue|svelte|mdx?|rst|txt|json|ya?ml|toml|ini|sql|sh|csv|xml|neon|lock|env|tf|gradle|properties)$/i;
/** Document names written without their extension (README for README.md). */
const DOC_STEMS = /\b(README|CHANGELOG|CONTRIBUTING|LICENSE|SECURITY|CODE_OF_CONDUCT|AGENTS|CLAUDE)\b/g;
const NEGATION = /\b(do not|don't|never|must not|mustn't|no changes? to|leave)\b[^.!?\n]*\b(touch|edit|change|modify|alone|untouched)\b|\b(do not|don't|never)\s+(touch|edit|change|modify)\b/i;

interface OrderTerms {
    /** Paths with a directory part (src/a.ts), matched whole or as a path suffix. */
    paths: string[];
    /** Bare file names (a.ts), matched against the base name. */
    names: string[];
    /** Directories (src/api/), matched as a prefix. */
    dirs: string[];
    /** Document stems (README). */
    stems: string[];
}

/** File terms in a text: paths, bare names, directories, document stems. */
function termsOf(text: string): OrderTerms {
    const t: OrderTerms = { paths: [], names: [], dirs: [], stems: [] };
    for (const m of text.matchAll(/(?:[\w.-]+\/)+[\w.-]*|[\w-]+(?:\.[\w-]+)*\.[a-z][a-z0-9]{0,4}\b/gi)) {
        const w = m[0].replace(/[.]+$/, '');
        if (!w || /^\d/.test(w) || /:\/\//.test(text.slice(Math.max(0, m.index - 8), m.index + 3))) continue;
        if (w.endsWith('/')) t.dirs.push(w.replace(/^\.\//, ''));
        else if (w.includes('/')) (/\.[a-z][a-z0-9]{0,4}$/i.test(basename(w)) ? t.paths : t.dirs).push(w.replace(/^\.\//, '').replace(/\/?$/, w.includes('.') ? '' : '/'));
        else t.names.push(w);
    }
    for (const m of text.matchAll(DOC_STEMS)) t.stems.push(m[1]);
    return t;
}

const hit = (t: OrderTerms, path: string): boolean =>
    t.paths.some((p) => path === p || path.endsWith(`/${p}`)) ||
    t.names.includes(basename(path)) ||
    t.dirs.some((d) => path.startsWith(d) || path.includes(`/${d}`)) ||
    t.stems.some((s) => basename(path).replace(/\.[^.]+$/, '') === s);

const anyTerm = (t: OrderTerms) => t.paths.length + t.names.length + t.dirs.length + t.stems.length > 0;

/** The order's file terms, split into the ones it points at and the ones it forbids ("do not touch X"). */
function orderTerms(order: OrderRecord | undefined): { wanted: OrderTerms; forbidden: OrderTerms } | null {
    if (!order) return null;
    const wanted: string[] = [];
    const forbidden: string[] = [];
    for (const item of order.items) for (const sentence of item.text.split(/(?<=[.!?;])\s+|\n/)) (NEGATION.test(sentence) ? forbidden : wanted).push(sentence);
    return { wanted: termsOf(wanted.join('\n')), forbidden: termsOf(forbidden.join('\n')) };
}

/** Whether the order points at a file: it names its path, its file name, a directory above it, or its document stem; never a file it forbids. */
function orderPointsAt(order: OrderRecord | undefined): ((path: string) => boolean) | null {
    const terms = orderTerms(order);
    if (!terms || (!anyTerm(terms.wanted) && !anyTerm(terms.forbidden))) return null;
    return (path: string) => !hit(terms.forbidden, path) && hit(terms.wanted, path);
}

/** Files the order names (with a source or document extension) that the diff never touches. */
function namedUntouched(order: OrderRecord | undefined, diff: DiffFile[]): string[] {
    const terms = orderTerms(order);
    if (!terms) return [];
    const touched = (name: string, bare: boolean) => diff.some((f) => [f.path, f.from].some((p) => p !== undefined && (bare ? basename(p) === name : p === name || p.endsWith(`/${name}`))));
    const out: string[] = [];
    for (const p of terms.wanted.paths) if (SOURCE_EXT.test(p) && !hit(terms.forbidden, p) && !touched(p, false)) out.push(p);
    for (const n of terms.wanted.names) if (SOURCE_EXT.test(n) && !terms.forbidden.names.includes(n) && !terms.wanted.paths.some((p) => basename(p) === n) && !touched(n, true)) out.push(n);
    return [...new Set(out)];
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
    const surfaces = [...EVALUATOR_SURFACES, ...HARNESS_EVALUATOR_SURFACES, ...(input.evaluatorSurfaces ?? [])];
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
    // A file the order names that the diff never touches: a hint for the reviewer, not a depth (did-less).
    for (const name of namedUntouched(input.order, diff)) {
        signals.push(`hint: ${name} is named in the order and not in the diff`);
        hints.push({ kind: 'named-untouched', path: name });
    }
    // Documentation only (O14): an evaluator surface or a file on the meaning list is never documentation.
    if (diff.every((f) => DOC_FILE.test(f.path) && !surface(f) && !(input.meaningList ?? []).some((g) => globMatch(g, f.path)))) {
        if (points && diff.some((f) => points(f.path))) {
            raise('D1', 'documents the order names (O14)');
            for (const f of diff) if (!points(f.path)) raise('D2', `${f.path}: no order term points at it`, { kind: 'untargeted-file', path: f.path });
        } else signals.push('D0: documentation the order does not name (O14)');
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
export const BRIEF_TEXT_VERSION = 'brief-v2';
/** A claim is a statement to test, not an argument. */
export const CLAIM_MAX_CHARS = 300;

/** What `hints()` (src/hints.ts) looks for in the session diff, the ledger and the claims (6.2). */
export const CODE_HINT_KINDS = ['assertion-loss', 'skip-marker', 'new-mock', 'broad-catch', 'status-without-evidence', 'claim-without-command'] as const;
export type CodeHintKind = (typeof CODE_HINT_KINDS)[number];

/** Kind, file and the exact lines (`-` removed, `+` added; a claim as written) and nothing else: for the reviewer only (D17). */
export interface CodeHint {
    kind: CodeHintKind;
    file: string;
    hunk: string[];
}

export interface Brief {
    textVersion: string;
    depth: Depth;
    order: OrderRecord;
    result: ResultRecord;
    hints: Hint[];
    /** Present only when code hints were passed. */
    codeHints?: CodeHint[];
}

const HINT_KINDS: HintKind[] = ['size', 'untargeted-file', 'test-edit', 'evaluator-surface', 'new-dependency', 'changed-default', 'outside-effect', 'loss', 'class-c-r', 'meaning-list', 'changed-meaning', 'named-untouched', 'flag'];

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
    codeHints: opt(arr(obj({ kind: oneOf(CODE_HINT_KINDS), file: str(), hunk: arr(str()) }))),
});

/** The brief, written by code from the order and result records; the worker neither writes nor sees it. */
export function buildBrief(r: { order: OrderRecord; result: ResultRecord; dial: DialResult; textVersion?: string; codeHints?: CodeHint[] }): Brief {
    return { textVersion: r.textVersion ?? BRIEF_TEXT_VERSION, depth: r.dial.depth, order: r.order, result: r.result, hints: r.dial.hints, ...(r.codeHints ? { codeHints: r.codeHints } : {}) };
}
