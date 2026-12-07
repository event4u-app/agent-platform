// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// Later production effects (step 2.7, D10): what an outgoing change carries
// that destroys once it reaches production — a migration that drops, renames
// or truncates, an infrastructure change that destroys, a pushed tag a deploy
// may start from. Destructive work runs unasked in development; this is what
// the push or merge that sends it on is asked about. Pure: the host reads the
// change from git (`parseDiff` takes git's patch) and passes it in.
//
// Fail closed: a change this module cannot read (a cut-off patch, a binary
// migration, a renamed migration whose content is not in the patch, input of
// the wrong shape) is an `unreadable` effect, asked like any other, never an
// empty list.

import { classifyStatement, splitSql, unquoteGitPath } from './loss.js';

export const LATER_KINDS = ['migration', 'infra', 'deploy-tag', 'unreadable'] as const;
export type LaterKind = (typeof LATER_KINDS)[number];

/** One file of an outgoing change: the lines it adds and removes. */
export interface ChangedFile {
    path: string;
    status: 'A' | 'M' | 'D';
    added: string[];
    removed: string[];
    /** git showed no text for it. */
    binary?: boolean;
    /** Its patch was cut off or broken: what it adds is not all known. */
    truncated?: boolean;
    /** git paired it with this path as a rename: only the changed lines are in the patch. */
    renamedFrom?: string;
}

export interface OutgoingChange {
    files: ChangedFile[];
    /** Tag refs the push sends (`refs/tags/…`). */
    tags?: string[];
    /** What the reader could not read, said in words. */
    unreadable?: string[];
}

export interface LaterEffect {
    kind: LaterKind;
    /** The file it is in, made printable; '' for a tag or the whole change. */
    file: string;
    /** The statements or lines to show, made printable. */
    show: string[];
    reason: string;
}

const MAX_SHOWN = 300;

/**
 * `s` safe to print on a terminal or in a page: control characters (C0 but tab,
 * DEL, C1), bidi overrides and isolates, and line and paragraph separators
 * become visible `\uXXXX` text; at most `max` characters.
 */
export function printable(s: string, max = MAX_SHOWN): string {
    const out = String(s).replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    return out.length > max ? out.slice(0, max) : out;
}

// ---- where a file belongs ----

const SQL_FILE = /\.sql$/i;
/** golang-migrate's `.down.sql`, Flyway's undo `U<n>__`: they run on rollback only. */
const DOWN_FILE = /(\.|_|\/)down\.sql$|(^|\/)U\d+(_\d+)*__[^/]*\.sql$/i;
const MIGRATION_PATH = /(^|\/)(migrations?|migrate|alembic|liquibase|flyway|changelogs?)\//i;
const MIGRATION_NAME = /(^|\/)[^/]*migration[^/]*$/i;
const CODE_FILE = /\.(php|rb|py|js|mjs|cjs|ts|mts|cts|jsx|tsx|java|kt|cs|go|ex|exs|scala)$/i;
const TF_FILE = /\.tf$/i;

const isMigration = (p: string) => MIGRATION_PATH.test(p) || MIGRATION_NAME.test(p);
const relevant = (p: string) => SQL_FILE.test(p) || TF_FILE.test(p) || isMigration(p);

/** Named by one framework only: found in any code file, whatever its path. */
const STRONG: RegExp[] = [
    /\bSchema::\s*(drop|dropIfExists|dropColumns?|rename)\s*\(/,
    /\b(remove_columns?|drop_table|drop_join_table|rename_column|rename_table|remove_reference|remove_belongs_to|remove_timestamps|change_column)\b/,
    /\bmigrations\.(RemoveField|DeleteModel|RenameField|RenameModel|RemoveConstraint)\b/,
    /\bop\.(drop_column|drop_table|rename_table)\s*\(/,
    /\bop\.alter_column\s*\([^)]*\bnew_column_name\s*=/,
    /->\s*(dropColumns?|renameColumn|dropMorphs|dropNullableMorphs|dropTimestamps(Tz)?|dropSoftDeletes(Tz)?|dropRememberToken|dropConstrainedForeignId)\s*\(/,
];
/** Common words elsewhere (a string's truncate): counted in a migration's file only. */
const GENERIC: RegExp[] = [
    /[.>]\s*(dropColumns?|dropTable(IfExists)?|renameColumn|renameTable|removeColumn|truncate|dropSchema)\s*\(/,
    /\b(batch_op|op)\.(drop_column|drop_table)\s*\(/,
    /\b(RemoveField|DeleteModel|RenameField|RenameModel)\s*\(/,
    /\bt\.(remove|rename)\b/,
];
const SQL_LEAD = /^(DROP|TRUNCATE|ALTER|DELETE|UPDATE|RENAME)\b/i;
const SQL_WORDS = /\b(DROP|TRUNCATE|RENAME)\b/i;
/** A method's definition: its name says whether what follows runs on the way up. */
const DEFINITION = /\b(?:function|def)\s+([A-Za-z_]\w*)|\bexports\.(\w+)\s*=|^\s*(?:public\s+|private\s+|protected\s+|static\s+|async\s+)*([A-Za-z_]\w*)\s*\([^)]*\)\s*(?::\s*[\w<>[\]| ]+)?\s*\{/;
const DOWN_NAME = /^(down|downgrade|rollback|revert)$/i;
/** A call of the down method (not its definition): then its body runs on the way up too. */
const CALLS_DOWN = /(?:->|\.|self\.|this\.|::)\s*(down|downgrade|rollback)\s*\(|^\s*(down|downgrade)\s*\(\s*\)/;

const strings = (line: string): string[] => [...line.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');

/** The SQL statements in `text` that destroy, with the ones the check cannot read. */
function destructiveSql(text: string): { show: string; readable: boolean }[] {
    const out: { show: string; readable: boolean }[] = [];
    for (const st of splitSql(text).statements) {
        if (classifyStatement(st.raw) !== 'destructive') continue;
        const readable = SQL_LEAD.test(st.masked.trim()) || SQL_WORDS.test(st.raw);
        out.push({ show: `${st.raw}${st.ended ? ';' : ''}`, readable });
    }
    return out;
}

/**
 * A call split over lines (`Schema::drop` then `('orders')`, `$table->` then
 * `dropColumn(…)`) joined back into one line, so each matcher sees the name
 * and its `(` together.
 */
function joinCalls(lines: string[]): string[] {
    const out: string[] = [];
    for (const line of lines) {
        const prev = out.length ? out[out.length - 1] : undefined;
        if (prev !== undefined && (/^\s*\(/.test(line) || /(->|::|[\w)\]]\.)\s*$/.test(prev))) out[out.length - 1] = `${prev.trimEnd()}${line.trim()}`;
        else out.push(line);
    }
    return out;
}

function migrationEffects(f: ChangedFile): LaterEffect[] {
    const file = printable(f.path);
    const out: LaterEffect[] = [];
    const seen = new Set<string>();
    const add = (kind: LaterKind, line: string, reason: string) => {
        const show = printable(line.trim());
        if (seen.has(show)) return;
        seen.add(show);
        out.push({ kind, file, show: [show], reason });
    };
    if (SQL_FILE.test(f.path)) {
        if (DOWN_FILE.test(f.path)) return [];
        for (const s of destructiveSql(f.added.join('\n')))
            add(s.readable ? 'migration' : 'unreadable', s.show, s.readable ? 'a migration that drops, renames or truncates' : 'a migration statement the check cannot read');
        return out;
    }
    if (!CODE_FILE.test(f.path)) return [];
    const migration = isMigration(f.path);
    const lines = joinCalls(f.added);
    const downRuns = lines.some((l) => CALLS_DOWN.test(l) && !/\b(function|def)\s+(down|downgrade|rollback)\b/.test(l));
    let inDown = false;
    for (const line of lines) {
        const def = DEFINITION.exec(line);
        const name = def ? (def[1] ?? def[2] ?? def[3]) : undefined;
        if (name && !/^(if|elseif|for|foreach|while|until|unless|switch|catch|with|return|function)$/.test(name)) inDown = DOWN_NAME.test(name) && !downRuns;
        if (inDown) continue;
        // A single-line method (`function down() { … }`) is decided by its own name too.
        const rules = migration ? [...STRONG, ...GENERIC] : STRONG;
        if (rules.some((r) => r.test(line))) {
            add('migration', line, 'a migration that drops, renames or truncates');
            continue;
        }
        if (!migration) continue;
        // Raw SQL in a migration: a quoted string, or a heredoc's bare line.
        const bare = line.trim().replace(/^['"`]+|['"`,;)]+$/g, '');
        for (const text of [...strings(line), ...(SQL_LEAD.test(bare) ? [bare] : [])]) {
            if (!SQL_LEAD.test(text.trim())) continue;
            if (destructiveSql(text).length) {
                add('migration', line, 'a migration that drops, renames or truncates');
                break;
            }
        }
    }
    return out;
}

const RESOURCE = /^\s*(resource|module)\s+"([^"]+)"(?:\s+"([^"]+)")?/;

/**
 * An HCL line without its comments (`#`, `//`, `/* … *\/` closed on the line);
 * a `#` or `//` inside a string stays. A block comment left open is cut to the
 * line's end only: the next added line need not follow it in the file, so
 * nothing after it is taken for a comment (fail closed).
 */
function hclCode(line: string): string {
    let out = '';
    for (let i = 0; i < line.length; ) {
        const c = line[i];
        if (c === '"') {
            let j = i + 1;
            while (j < line.length && line[j] !== '"') j += line[j] === '\\' ? 2 : 1;
            out += line.slice(i, j + 1);
            i = j + 1;
            continue;
        }
        if (c === '#' || (c === '/' && line[i + 1] === '/')) break;
        if (c === '/' && line[i + 1] === '*') {
            const close = line.indexOf('*/', i + 2);
            if (close < 0) break;
            out += ' ';
            i = close + 2;
            continue;
        }
        out += c;
        i++;
    }
    return out;
}

/** A terraform module is its directory: an address means something only inside it. */
const moduleDir = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const keyIn = (p: string, id: string) => `${moduleDir(p)}\u0000${id}`;
const resourceId = (m: RegExpExecArray) => (m[1] === 'module' ? `module.${m[2]}` : `${m[2]}.${m[3] ?? ''}`);

function infraEffects(f: ChangedFile, movedOrAdded: Set<string>): LaterEffect[] {
    const out: LaterEffect[] = [];
    for (const line of f.removed) {
        const m = RESOURCE.exec(hclCode(line));
        if (!m) continue;
        if (movedOrAdded.has(keyIn(f.path, resourceId(m)))) continue;
        out.push({ kind: 'infra', file: printable(f.path), show: [printable(line.trim())], reason: m[1] === 'module' ? 'a removed module: its resources are destroyed' : 'a removed resource: it is destroyed' });
    }
    for (const line of f.added) {
        const code = hclCode(line);
        if (/^\s*count\s*=\s*0\s*$/.test(code) || /^\s*for_each\s*=\s*(\{\s*\}|\[\s*\]|toset\(\s*\[\s*\]\s*\))\s*$/.test(code))
            out.push({ kind: 'infra', file: printable(f.path), show: [printable(line.trim())], reason: 'a resource set to none: it is destroyed' });
    }
    return out;
}

const byPath = (a: ChangedFile, b: ChangedFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const unreadable = (file: string, reason: string): LaterEffect => ({ kind: 'unreadable', file: printable(file), show: [], reason });

/** The later production effects of an outgoing change, in a stable order: files by path, then tags. */
export function laterEffects(change: OutgoingChange | null | undefined): LaterEffect[] {
    if (!change || typeof change !== 'object' || !Array.isArray(change.files) || (change.tags !== undefined && !Array.isArray(change.tags)))
        return [unreadable('', 'the outgoing change could not be read')];
    if (change.unreadable !== undefined && !Array.isArray(change.unreadable)) return [unreadable('', 'the outgoing change could not be read')];
    const out: LaterEffect[] = (change.unreadable ?? []).map((why) => unreadable('', printable(String(why))));
    // Checked before sorting: an entry of the wrong shape is unreadable, never a throw.
    const files: ChangedFile[] = [];
    for (const f of change.files as unknown[]) {
        const c = f as ChangedFile | null;
        if (!c || typeof c !== 'object' || typeof c.path !== 'string' || !Array.isArray(c.added) || !Array.isArray(c.removed)) out.push(unreadable('', 'a changed file could not be read'));
        else files.push(c);
    }
    files.sort(byPath);
    // A resource added again in the same module directory, or named by a `moved` block there, was moved, not destroyed.
    const kept = new Set<string>();
    for (const f of files) {
        if (!TF_FILE.test(f.path)) continue;
        for (const line of f.added) {
            const code = hclCode(String(line));
            const m = RESOURCE.exec(code);
            if (m) kept.add(keyIn(f.path, resourceId(m)));
            const from = /^\s*from\s*=\s*([\w.-]+)/.exec(code);
            if (from) kept.add(keyIn(f.path, from[1].replace(/\[.*$/, '')));
        }
    }
    for (const f of files) {
        if (f.truncated) {
            out.push(unreadable(f.path, 'its patch is cut off or broken: what it adds is not known'));
            continue;
        }
        if (f.binary) {
            if (relevant(f.path)) out.push(unreadable(f.path, 'a migration or infrastructure file git shows no text for'));
            continue;
        }
        if (f.renamedFrom !== undefined && relevant(f.path)) {
            out.push(unreadable(f.path, `renamed from ${printable(f.renamedFrom)}: its whole content is not in the patch (read it with --no-renames)`));
            continue;
        }
        if (TF_FILE.test(f.path)) out.push(...infraEffects(f, kept));
        else out.push(...migrationEffects(f));
    }
    for (const tag of [...(change.tags ?? [])].map(String).sort())
        out.push({ kind: 'deploy-tag', file: '', show: [printable(tag)], reason: 'a tag is pushed: a release or deploy may start from it' });
    return out;
}

// ---- git's patch ----

/** git's rename header: the source path follows it. */
const RENAME_FROM = 'rename' + ' from' + ' ';
const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
/** The extended header lines git prints between `diff --git` and the first hunk. */
const HEADER = /^(index |old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |copy from |copy to |rename to )/;

/** A path on a `---`/`+++` line or in `diff --git`, without its `a/`/`b/` prefix; null when its quoting is broken. */
function patchPath(raw: string): string | null {
    const p = unquoteGitPath(raw.replace(/\t.*$/, '').trim());
    if (p === null) return null;
    return p.replace(/^[ab]\//, '');
}

/** The b-side path of a `diff --git a/X b/X` header (without renames both sides are the same). */
function headerPath(rest: string): string | null {
    if (rest.startsWith('"')) {
        const m = /^("(?:[^"\\]|\\.)*")\s+("(?:[^"\\]|\\.)*"|\S.*)$/.exec(rest);
        return m ? patchPath(m[2]) : null;
    }
    if ((rest.length - 1) % 2 === 0) {
        const half = (rest.length - 1) / 2;
        const a = rest.slice(0, half);
        const b = rest.slice(half + 1);
        if (a.startsWith('a/') && b.startsWith('b/') && a.slice(2) === b.slice(2)) return b.slice(2);
    }
    const m = / b\/(.*)$/.exec(rest);
    return m ? m[1] : null;
}

/**
 * git's patch (`git diff`, `git log -p --format=`) as the files it changes. A
 * hunk shorter than its header says, at the end or before the next file, marks
 * the file cut off; so does any other line in a file's section that is no
 * header and no hunk (a broken hunk header, a line past a hunk's count). Text
 * that is no patch is named in `unreadable`.
 */
export function parseDiff(text: string): Required<Pick<OutgoingChange, 'files' | 'unreadable'>> {
    const files: ChangedFile[] = [];
    const bad: string[] = [];
    let cur: ChangedFile | null = null;
    /** The current file has had a hunk: its `---`/`+++` lines are behind it. */
    let hunks = false;
    let oldLeft = 0;
    let newLeft = 0;
    const closeHunk = () => {
        if (cur && (oldLeft > 0 || newLeft > 0)) cur.truncated = true;
        oldLeft = newLeft = 0;
    };
    const rows = String(text ?? '').split('\n').map((l) => l.replace(/\r$/, ''));
    if (rows.length && rows[rows.length - 1] === '') rows.pop();
    for (const row of rows) {
        if (oldLeft > 0 || newLeft > 0) {
            if (row.startsWith('+')) {
                cur!.added.push(row.slice(1));
                newLeft--;
                continue;
            }
            if (row.startsWith('-')) {
                cur!.removed.push(row.slice(1));
                oldLeft--;
                continue;
            }
            if (row.startsWith(' ') || row === '') {
                oldLeft--;
                newLeft--;
                continue;
            }
            if (row.startsWith('\\')) continue;
            closeHunk();
        }
        if (row.startsWith('diff --git ')) {
            closeHunk();
            const p = headerPath(row.slice('diff --git '.length));
            if (p === null) {
                bad.push(`a patch header could not be read: ${printable(row)}`);
                cur = null;
                continue;
            }
            cur = { path: p, status: 'M', added: [], removed: [] };
            hunks = false;
            files.push(cur);
            continue;
        }
        if (row.startsWith('\\')) continue;
        if (!cur) {
            if (row.trim()) bad.push(`text that is no patch: ${printable(row, 80)}`);
            continue;
        }
        // A binary patch's data lines follow it up to the next file.
        if (cur.binary || row.trim() === '') continue;
        const h = HUNK.exec(row);
        if (h) {
            hunks = true;
            oldLeft = h[1] === undefined ? 1 : Number(h[1]);
            newLeft = h[2] === undefined ? 1 : Number(h[2]);
            continue;
        }
        const header = !hunks && (HEADER.test(row) || row.startsWith(RENAME_FROM) || row.startsWith('Binary files ') || row === 'GIT binary patch' || row.startsWith('--- ') || row.startsWith('+++ '));
        if (!header) {
            cur.truncated = true;
            continue;
        }
        if (row.startsWith('new file mode')) cur.status = 'A';
        else if (row.startsWith('deleted file mode')) cur.status = 'D';
        else if (row.startsWith(RENAME_FROM)) cur.renamedFrom = unquoteGitPath(row.slice(RENAME_FROM.length)) ?? row.slice(RENAME_FROM.length);
        else if (row.startsWith('rename to ')) {
            const to = unquoteGitPath(row.slice('rename to '.length));
            if (to !== null) cur.path = to;
        } else if (row.startsWith('Binary files ') || row === 'GIT binary patch') cur.binary = true;
        else if (row.startsWith('--- ')) {
            if (row.slice(4).trim() === '/dev/null') cur.status = 'A';
        } else if (row.startsWith('+++ ')) {
            const rest = row.slice(4).trim();
            if (rest === '/dev/null') cur.status = 'D';
            else {
                const p = patchPath(rest);
                if (p === null) bad.push(`a path could not be read: ${printable(rest)}`);
                else cur.path = p;
            }
        }
    }
    closeHunk();
    return { files, unreadable: bad };
}
