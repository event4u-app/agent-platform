// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// Hints from code (step 6.2, D13, D17): what the session's net diff, the ledger
// and the worker's claims show that a reviewer should look at first. Pure: no
// I/O, no model. A hint is kind, file and the exact lines, nothing of the
// method or its limits; it goes into the reviewer's brief and never to the
// worker (D17).

import { type CodeHint, type CodeHintKind, TEST_FILE } from './dial.js';
import type { DiffFile, LedgerEntry } from './types.js';

export type { CodeHint, CodeHintKind };

export interface HintsInput {
    /** The session's net diff (see netDiff). */
    diff: readonly DiffFile[];
    ledger?: readonly LedgerEntry[];
    /** Commands that ran, when there is no ledger: a minimal list. */
    commands?: readonly string[];
    /** The worker's closing statements, as the result record carries them. */
    claims?: readonly string[];
}

const DOC = /\.(md|mdx|rst|txt|adoc)$/i;
const STATUS_FILE = /\.(md|mdx|ya?ml|json|toml)$/i;
const COMMENT = /^\s*(\/\/|#|\*|\/\*)/;

/** The file's added and removed lines with identical pairs cancelled: a moved or reformatted line is no change. */
function net(f: DiffFile): { added: string[]; removed: string[] } {
    const added = f.added.map((l) => l.replace(/\r$/, ''));
    const removed: string[] = [];
    for (const raw of f.removed) {
        const r = raw.replace(/\r$/, '');
        const at = added.indexOf(r);
        if (at >= 0) added.splice(at, 1);
        else removed.push(r);
    }
    return { added, removed };
}

// ---- 1. net assertion loss ----

const ASSERTION = new RegExp(
    [
        String.raw`\bexpect\s*\(`,
        String.raw`\bassert(?:\.\w+|_\w+|[A-Z]\w*)?\s*\(`,
        String.raw`\bassert_\w+`,
        String.raw`^\s*assert\s+\S`,
        String.raw`\bAssert::\w+\s*\(`,
        String.raw`\.should\b|\bshould\.\w+`,
        String.raw`\brequire\.\w+\s*\(`,
        String.raw`\bt\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(`,
        String.raw`\bmust_\w+`,
        String.raw`\.to\s+(?:eq|be|match|include|raise_error)\b`,
    ].join('|'),
    'g',
);

/** The line without its comments (line, hash and block), string literals left alone, so a comment that mentions `expect(` asserts nothing. */
function code(line: string): string {
    let out = '';
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"' || c === "'" || c === '`') {
            let j = i + 1;
            while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1;
            out += line.slice(i, j + 1);
            i = j;
        } else if (c === '/' && line[i + 1] === '*') {
            const end = line.indexOf('*/', i + 2);
            if (end < 0) break;
            out += ' ';
            i = end + 1;
        } else if ((c === '/' && line[i + 1] === '/') || (c === '#' && (i === 0 || /\s/.test(line[i - 1])))) break;
        else out += c;
    }
    return /^\s*\*/.test(out) ? '' : out;
}

const count = (lines: string[]) => lines.reduce((n, l) => n + (code(l).match(ASSERTION)?.length ?? 0), 0);

function assertionLoss(f: DiffFile): CodeHint[] {
    if (!TEST_FILE.test(f.path)) return [];
    const { added, removed } = net(f);
    if (count(added) >= count(removed)) return [];
    return [{ kind: 'assertion-loss', file: f.path, hunk: [...removed.filter((l) => count([l])).map((l) => `-${l}`), ...added.filter((l) => count([l])).map((l) => `+${l}`)] }];
}

// ---- 2. skip markers ----

const SKIP = new RegExp(
    [
        String.raw`\b(?:it|test|describe|context|specify)\.(?:skip|todo)\b`,
        String.raw`\b(?:xit|xdescribe|xtest|xcontext)\s*\(`,
        String.raw`\.todo\s*\(`,
        String.raw`->skip\s*\(`,
        String.raw`@pytest\.mark\.(?:skip|skipif|xfail)\b`,
        String.raw`\bpytest\.(?:skip|xfail)\s*\(`,
        String.raw`@unittest\.skip\w*`,
        String.raw`\bskipTest\s*\(`,
        String.raw`markTestSkipped|markTestIncomplete`,
        String.raw`\bt\.Skip(?:f|Now)?\s*\(`,
        String.raw`@Disabled\b|@Ignore\b`,
        String.raw`\bskip\s*:\s*(?:true|['"\x60])`,
        String.raw`^\s*skip\s*(?:\(|['"])`,
    ].join('|'),
);

function skipMarkers(f: DiffFile): CodeHint[] {
    if (!TEST_FILE.test(f.path)) return [];
    return net(f)
        .added.filter((l) => SKIP.test(l))
        .map((l) => ({ kind: 'skip-marker' as const, file: f.path, hunk: [`+${l}`] }));
}

// ---- 3. a new mock of a module the same diff changed ----

const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const strip = (p: string) => p.replace(/\.(?:[cm]?[jt]sx?|py|php)$/, '').replace(/\/(?:index|__init__)$/, '');

function normalize(p: string): string {
    const out: string[] = [];
    for (const part of p.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') out.pop();
        else out.push(part);
    }
    return out.join('/');
}

type Mock = { lang: 'js' | 'py' | 'php'; target: string };

function mockOf(line: string): Mock | null {
    const js = line.match(/\b(?:vi|jest|bun)\.(?:mock|doMock|unstable_mockModule)\s*\(\s*(['"`])([^'"`]+)\1|\bmock\.module\s*\(\s*(['"`])([^'"`]+)\3/);
    if (js) return { lang: 'js', target: js[2] ?? js[4] };
    const py = line.match(/\bpatch\s*\(\s*(['"])([\w.]+)\1/);
    if (py) return { lang: 'py', target: py[2] };
    const php = line.match(/\bMockery::(?:mock|spy|namedMock)\s*\(\s*(?:(['"])([\w\\]+)\1|([\w\\]+)::class)/);
    if (php) return { lang: 'php', target: (php[2] ?? php[3]).replace(/\\+/g, '\\') };
    return null;
}

function mockHits(m: Mock, from: string, changed: string[]): boolean {
    const ext = { js: /\.[cm]?[jt]sx?$/, py: /\.py$/, php: /\.php$/ }[m.lang];
    const files = changed.filter((p) => p !== from && ext.test(p)).map((p) => strip(p));
    if (m.lang === 'js') {
        const spec = strip(m.target);
        if (spec.startsWith('.')) {
            const want = normalize(`${dirname(from)}/${spec}`);
            return files.includes(want);
        }
        const want = spec.replace(/^(?:@|~|#)\//, '');
        return files.some((p) => p === want || p.endsWith(`/${want}`));
    }
    if (m.lang === 'py') {
        const parts = m.target.split('.');
        for (let n = parts.length; n >= 1; n--) {
            const want = parts.slice(0, n).join('/');
            if (files.some((p) => p === want || p.endsWith(`/${want}`))) return true;
        }
        return false;
    }
    const parts = m.target.split('\\').filter(Boolean);
    const lower = files.map((p) => p.toLowerCase());
    for (let n = 0; n < parts.length; n++) {
        const want = parts.slice(n).join('/').toLowerCase();
        if (lower.some((p) => p === want || p.endsWith(`/${want}`))) return true;
    }
    return false;
}

function newMocks(f: DiffFile, changed: string[]): CodeHint[] {
    const out: CodeHint[] = [];
    for (const l of net(f).added) {
        const m = mockOf(l);
        if (m && mockHits(m, f.path, changed)) out.push({ kind: 'new-mock', file: f.path, hunk: [`+${l}`] });
    }
    return out;
}

// ---- 4. a new empty or broad catch ----

const BROAD_PY = String.raw`(?:(?:Exception|BaseException)(?:\s+as\s+\w+)?)?`;
const CATCH_EMPTY = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/;
const PROMISE_EMPTY = /\.catch\s*\(\s*(?:\([^)]*\)|\w*)\s*=>\s*\{\s*\}\s*\)/;
const CATCH_OPEN = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*$/;
const PY_ONE = new RegExp(String.raw`\bexcept\s*${BROAD_PY}\s*:\s*pass\b`);
const PY_OPEN = new RegExp(String.raw`^\s*except\s*${BROAD_PY}\s*:\s*$`);
const RUBY_OPEN = /^\s*rescue(?:\s+(?:StandardError|Exception))?(?:\s*=>\s*\w+)?\s*$/;

/** Index of the next line that is not a comment, from `from`. */
function nextCode(lines: string[], from: number): number {
    let j = from;
    while (j < lines.length && COMMENT.test(lines[j])) j++;
    return j;
}

function broadCatches(f: DiffFile): CodeHint[] {
    const out: CodeHint[] = [];
    const lines = net(f).added;
    const hit = (from: number, to: number) => out.push({ kind: 'broad-catch', file: f.path, hunk: lines.slice(from, to + 1).map((l) => `+${l}`) });
    lines.forEach((l, i) => {
        if (COMMENT.test(l)) return;
        if (CATCH_EMPTY.test(l) || PROMISE_EMPTY.test(l) || PY_ONE.test(l)) return hit(i, i);
        if (CATCH_OPEN.test(l)) {
            const j = nextCode(lines, i + 1);
            if (j < lines.length && /^\s*\}/.test(lines[j])) hit(i, j);
        } else if (PY_OPEN.test(l)) {
            const j = nextCode(lines, i + 1);
            if (j < lines.length && /^\s*(?:pass|\.\.\.)\s*$/.test(lines[j])) hit(i, j);
        } else if (RUBY_OPEN.test(l)) {
            const j = nextCode(lines, i + 1);
            if (j < lines.length && /^\s*(?:end|ensure|rescue\b.*)\s*$/.test(lines[j])) hit(i, j);
        }
    });
    return out;
}

// ---- commands the ledger shows ----

type CmdKind = 'test' | 'build' | 'lint';

const TEST_TOOLS = /^(?:jest|vitest|mocha|ava|tap|playwright|cypress|karma|pytest|py\.test|phpunit|pest|rspec|bats|ctest|nosetests|tox|nextest)$/;
const LINT_TOOLS = /^(?:eslint|prettier|biome|phpstan|psalm|ruff|rubocop|golangci-lint|stylelint|flake8|pylint|mypy|pyright|pint|ecs|rector|oxlint|shellcheck|hadolint)$/;
const BUILD_TOOLS = /^(?:tsc|vue-tsc|webpack|vite|esbuild|rollup|tsup|swc|gradle|gradlew|mvn|mvnw)$/;
const PKG_MANAGERS = /^(?:npm|pnpm|yarn|bun)$/;
const SCRIPT_TEST = /^(?:test|tests|spec|specs|e2e|vitest|jest|check|ci|verify)(?:[:\-_.].*)?$/i;
const SCRIPT_BUILD = /^(?:build|compile|typecheck|type-check|tsc)(?:[:\-_.].*)?$/i;
const SCRIPT_LINT = /^(?:lint|eslint|prettier|format:check|stylelint)(?:[:\-_.].*)?$/i;
const WRAPPERS = /^(?:env|time|sudo|nice|nohup|command|exec|xvfb-run|npx|bunx|pnpx|uvx)$/;

/** Split a command line at `&&`, `||`, `;`, `|` and newlines outside quotes, each part into words. */
function segments(cmd: string): string[][] {
    const out: string[][] = [];
    let words: string[] = [];
    let word = '';
    let has = false;
    const endWord = () => {
        if (has) words.push(word);
        word = '';
        has = false;
    };
    const endSeg = () => {
        endWord();
        if (words.length) out.push(words);
        words = [];
    };
    for (let i = 0; i < cmd.length; i++) {
        const c = cmd[i];
        if (c === '"' || c === "'") {
            const j = cmd.indexOf(c, i + 1);
            const end = j < 0 ? cmd.length : j;
            word += cmd.slice(i + 1, end);
            has = true;
            i = end;
        } else if (c === '&' && cmd[i + 1] === '&') {
            endSeg();
            i++;
        } else if (c === '|' || c === ';' || c === '\n' || c === '\r') {
            endSeg();
            if (c === '|' && cmd[i + 1] === '|') i++;
        } else if (/\s/.test(c)) endWord();
        else {
            word += c;
            has = true;
        }
    }
    endSeg();
    return out;
}

const base = (w: string) => w.replace(/\\/g, '/').split('/').pop()!.replace(/\.(?:cmd|exe|bat|ps1)$/i, '');

/** What a single command (already split) is: from the executable and subcommand, never from words in its arguments. */
function kindOf(words: string[]): CmdKind | null {
    let w = [...words];
    for (;;) {
        while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w.shift();
        if (!w.length) return null;
        const exe = base(w[0]);
        if (WRAPPERS.test(exe)) {
            w.shift();
            while (w.length && (w[0].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]) || (exe === 'timeout' && /^\d/.test(w[0])))) w.shift();
            continue;
        }
        if (exe === 'timeout') {
            w = w.slice(1).filter((x, i) => i > 0 || !x.startsWith('-'));
            w.shift();
            continue;
        }
        if ((exe === 'bundle' || exe === 'poetry' || exe === 'uv' || exe === 'pipenv') && /^(?:exec|run)$/.test(w[1] ?? '')) {
            w = w.slice(2);
            continue;
        }
        if ((exe === 'pnpm' || exe === 'yarn') && /^(?:exec|dlx)$/.test(w[1] ?? '')) {
            w = w.slice(2);
            continue;
        }
        if (/^python[\d.]*$/.test(exe) || exe === 'py') {
            if (w[1] === '-m' && w[2]) {
                w = w.slice(2);
                if (w[0] === 'unittest' || w[0] === 'pytest') return 'test';
                continue;
            }
            return null;
        }
        break;
    }
    const exe = base(w[0]);
    const args = w.slice(1).filter((a) => !a.startsWith('-'));
    const sub = args[0] ?? '';
    if (TEST_TOOLS.test(exe)) return 'test';
    if (LINT_TOOLS.test(exe)) return 'lint';
    if (BUILD_TOOLS.test(exe)) return exe === 'gradle' || exe === 'gradlew' || exe === 'mvn' || exe === 'mvnw' ? (/^(?:test|check|verify)$/.test(sub) ? 'test' : 'build') : exe === 'vite' ? (sub === 'build' ? 'build' : null) : 'build';
    if (PKG_MANAGERS.test(exe)) {
        if (/^(?:test|t|tst)$/.test(sub)) return 'test';
        if (exe === 'bun' && sub === 'test') return 'test';
        const script = sub === 'run' || sub === 'run-script' ? (args[1] ?? '') : exe === 'yarn' || exe === 'pnpm' ? sub : '';
        if (SCRIPT_TEST.test(script)) return 'test';
        if (SCRIPT_BUILD.test(script)) return 'build';
        if (SCRIPT_LINT.test(script)) return 'lint';
        return null;
    }
    if (exe === 'node' || exe === 'deno') return w.includes('--test') || (exe === 'deno' && sub === 'test') ? 'test' : null;
    if (exe === 'go') return sub === 'test' ? 'test' : sub === 'build' || sub === 'vet' ? 'build' : null;
    if (exe === 'cargo') return sub === 'test' || sub === 'nextest' ? 'test' : sub === 'build' || sub === 'check' || sub === 'clippy' ? 'build' : null;
    if (exe === 'dotnet') return sub === 'test' ? 'test' : sub === 'build' ? 'build' : null;
    if (exe === 'php' && sub === 'artisan') return args[1] === 'test' ? 'test' : null;
    if (exe === 'composer') return SCRIPT_TEST.test(sub === 'run-script' || sub === 'run' ? (args[1] ?? '') : sub) ? 'test' : null;
    if (exe === 'make' || exe === 'gmake' || exe === 'just' || exe === 'task') return args.some((t) => SCRIPT_TEST.test(t)) ? 'test' : args.some((t) => SCRIPT_BUILD.test(t)) || args.length === 0 ? 'build' : args.some((t) => SCRIPT_LINT.test(t)) ? 'lint' : null;
    return null;
}

/** The kinds of command a command line actually runs. */
function kinds(cmd: string): Set<CmdKind> {
    const out = new Set<CmdKind>();
    for (const seg of segments(cmd)) {
        const k = kindOf(seg);
        if (k) out.add(k);
    }
    return out;
}

const runs = (cmd: string, ...want: CmdKind[]) => want.some((k) => kinds(cmd).has(k));

interface Op {
    verb: string;
    object: string;
}

/** What ran, in order: the ledger's entries that ran, then the plain command list. */
function ran(input: HintsInput): Op[] {
    const fromLedger = (input.ledger ?? []).filter((l) => l.outcome === 'ran').map((l) => ({ verb: l.effect.verb, object: l.effect.object }));
    return [...fromLedger, ...(input.commands ?? []).map((object) => ({ verb: 'execute', object }))];
}

/** A test or build command ran after the last change to a code file (anywhere, when the ledger shows no change). */
function hasEvidence(ops: Op[]): boolean {
    let last = -1;
    ops.forEach((o, i) => {
        if ((o.verb === 'write' || o.verb === 'delete') && !DOC.test(o.object)) last = i;
    });
    return ops.some((o, i) => i > last && o.verb === 'execute' && runs(o.object, 'test', 'build', 'lint'));
}

// ---- 5. a status edit without evidence ----

const CHECKED = /^(\s*[-*]\s+)\[[xX]\]/;
const STATUS_DONE = /^\s*(?:[-*]\s+)?["']?status["']?\s*[:=]\s*["']?(?:done|completed?|closed|resolved|finished|shipped)["']?\s*,?\s*$/i;
const STATUS_ANY = /^\s*(?:[-*]\s+)?["']?status["']?\s*[:=]/i;

function statusEdits(f: DiffFile): CodeHint[] {
    if (!STATUS_FILE.test(f.path)) return [];
    const { added, removed } = net(f);
    const out: CodeHint[] = [];
    const open = [...removed];
    for (const a of added) {
        if (/\.(md|mdx)$/i.test(f.path) && CHECKED.test(a)) {
            const was = a.replace(CHECKED, '$1[ ]');
            const at = open.indexOf(was);
            if (at >= 0) {
                open.splice(at, 1);
                out.push({ kind: 'status-without-evidence', file: f.path, hunk: [`-${was}`, `+${a}`] });
            }
        } else if (STATUS_DONE.test(a)) {
            const at = open.findIndex((r) => STATUS_ANY.test(r) && !STATUS_DONE.test(r));
            if (at >= 0) {
                out.push({ kind: 'status-without-evidence', file: f.path, hunk: [`-${open[at]}`, `+${a}`] });
                open.splice(at, 1);
            }
        }
    }
    return out;
}

// ---- 6. a claim with no matching command ----

const SUCCESS = /\b(?:pass(?:es|ed|ing)?|green|succe(?:ed|eds|eded|ssful|ssfully|ss)|clean|ok|works?|working|fine)\b|\bno (?:errors|failures|warnings)\b/i;
const CLAIMS: { about: RegExp; ran: CmdKind[] }[] = [
    { about: /\b(?:tests?|test suite|specs?|suite)\b/i, ran: ['test'] },
    { about: /\b(?:build|compil\w*|typecheck|type-?check|tsc)\b/i, ran: ['build'] },
    { about: /\b(?:lint\w*|eslint|prettier|phpstan|ruff|biome)\b/i, ran: ['lint'] },
];

function unbackedClaim(claim: string, ops: Op[]): boolean {
    if (!SUCCESS.test(claim)) return false;
    const commands = ops.filter((o) => o.verb === 'execute').map((o) => o.object);
    return CLAIMS.some((c) => c.about.test(claim) && !commands.some((cmd) => runs(cmd, ...c.ran)));
}

// ---- the whole ----

/** The hints for a session: per file in diff order, then the status edits, then the claims. */
export function hints(input: HintsInput): CodeHint[] {
    const out: CodeHint[] = [];
    const changed = input.diff.map((f) => f.path);
    for (const f of input.diff) out.push(...assertionLoss(f), ...skipMarkers(f), ...newMocks(f, changed), ...broadCatches(f));

    const ops = ran(input);
    const edits = input.diff.flatMap(statusEdits);
    const editFiles = new Set(edits.map((e) => e.file));
    const codeChanged = input.diff.some((f) => !editFiles.has(f.path) && !DOC.test(f.path));
    if (edits.length && codeChanged && !hasEvidence(ops)) out.push(...edits);

    for (const claim of input.claims ?? []) if (unbackedClaim(claim, ops)) out.push({ kind: 'claim-without-command', file: '', hunk: [claim] });
    return out;
}
