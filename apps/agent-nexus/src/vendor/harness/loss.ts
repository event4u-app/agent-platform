// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// Loss (step 1.4): what an action cannot bring back, computed from facts.

import { inside } from './paths.js';
import type { Loss, StatementClass, Verb } from './types.js';

/** What git, the database client and the plan printed for one action. */
export interface LossFacts {
    /** The paths the action removes or overwrites, relative to the repository root. Absent: the whole tree. */
    paths?: string[];
    /** `git status --porcelain=v1 --untracked-files=all` lines. */
    status?: string[];
    /** `git rev-list <what goes> --not <every other ref, local and remote>` lines: commits reachable from nowhere else. */
    orphanedCommits?: string[];
    /** `git stash list` lines of the entries the action removes. */
    stash?: string[];
    statement?: string;
    /** A terraform or pulumi plan summary. */
    plan?: string;
    verb?: Verb;
}

const OUTWARD: Verb[] = ['send', 'publish', 'pay'];
const LOSING = /[MARCTU]/;

const PORCELAIN = /^[ MADRCTU?!]{2} \S/;
const UTF8 = new TextEncoder();
const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/**
 * A path as git prints it: bare, or in C-style quotes with octal bytes
 * (`"\303\274ber.txt"`) and backslash escapes. Null when the quoting is broken.
 */
export function unquoteGitPath(p: string): string | null {
    if (!p.startsWith('"')) return p;
    if (p.length < 2 || !p.endsWith('"')) return null;
    const bytes: number[] = [];
    const body = p.slice(1, -1);
    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (c === '"') return null;
        if (c !== '\\') {
            bytes.push(...UTF8.encode(c));
            continue;
        }
        const next = body[++i];
        if (next === undefined) return null;
        if (/[0-7]/.test(next)) {
            const oct = body.slice(i, i + 3);
            if (!/^[0-3][0-7]{2}$/.test(oct)) return null;
            bytes.push(parseInt(oct, 8));
            i += 2;
        } else if (next in C_ESCAPES) bytes.push(C_ESCAPES[next]);
        else return null;
    }
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
    } catch {
        return null;
    }
}

/** The loss an action would cause. Committed files removed in the tree are not a loss: git brings them back. */
export function computeLoss(facts: LossFacts): Loss {
    const under = (p: string) => !facts.paths || facts.paths.some((dir) => inside(p.replace(/\/$/, ''), dir.replace(/^\.\/|\/$/g, '')) || dir === '.');
    const untracked: string[] = [];
    const modified: string[] = [];
    for (const line of facts.status ?? []) {
        if (!line.trim()) continue;
        const code = line.slice(0, 2);
        const file = PORCELAIN.test(line) ? unquoteGitPath(line.slice(3).split(' -> ').pop()!.trim()) : null;
        // A line this parser cannot read is an unknown loss, never "no loss": it counts, whatever the paths.
        if (file === null) {
            modified.push(line);
            continue;
        }
        if (!under(file)) continue;
        if (code === '??') untracked.push(file);
        else if (code === '!!') continue;
        else if (LOSING.test(code[0]) || /[MTU]/.test(code[1])) modified.push(file);
    }
    let planDestroy = 0;
    for (const m of (facts.plan ?? '').matchAll(/(\d+) to (destroy|delete|replace)\b/g)) planDestroy += Number(m[1]);
    return {
        untracked,
        modified,
        orphanedCommits: (facts.orphanedCommits ?? []).map((l) => l.trim().split(/\s+/)[0]).filter(Boolean),
        stashEntries: (facts.stash ?? []).filter((l) => l.trim()).length,
        statement: facts.statement === undefined ? null : classifyStatement(facts.statement),
        planDestroy,
        outward: facts.verb !== undefined && OUTWARD.includes(facts.verb),
    };
}

/** Any loss at all: O2's proposed threshold is one untracked file or one orphaned commit. */
export const isLoss = (l: Loss): boolean =>
    l.untracked.length > 0 || l.modified.length > 0 || l.orphanedCommits.length > 0 || l.stashEntries > 0 || l.statement === 'destructive' || l.planDestroy > 0 || l.outward;

/**
 * For an EXPLAIN: the statement it runs when ANALYZE is on (`EXPLAIN ANALYZE x`,
 * `EXPLAIN (ANALYZE[ true|on|1], ...) x` execute x), '' when it only plans; null
 * when `s` (upper case, one space) is no EXPLAIN.
 */
function explainAnalyze(s: string): string | null {
    const m = /^EXPLAIN\b\s*(.*)$/.exec(s);
    if (!m) return null;
    let rest = m[1];
    let analyze = false;
    if (rest.startsWith('(')) {
        const end = rest.indexOf(')');
        if (end < 0) return rest;
        for (const opt of rest.slice(1, end).split(',')) {
            const [name, value] = opt.trim().split(' ');
            if (/^ANALY[SZ]E$/.test(name)) analyze = value === undefined || !/^(FALSE|OFF|0)$/.test(value);
        }
        rest = rest.slice(end + 1).trim();
    } else {
        // Old syntax: EXPLAIN [ANALYZE] [VERBOSE] statement; MySQL: EXPLAIN [ANALYZE] [FORMAT=x] statement.
        for (let w = /^(ANALY[SZ]E|VERBOSE|FORMAT ?= ?\w+)\b ?/.exec(rest); w; w = /^(ANALY[SZ]E|VERBOSE|FORMAT ?= ?\w+)\b ?/.exec(rest)) {
            if (/^ANALY[SZ]E/.test(w[1])) analyze = true;
            rest = rest.slice(w[0].length);
        }
    }
    return analyze ? rest : '';
}

/**
 * A SQL statement's class: drop, truncate, delete or update without a key, and
 * column narrowing or dropping are destructive. Several statements: the worst.
 * EXPLAIN ANALYZE is the class of the statement it runs.
 */
export function classifyStatement(sql: string): StatementClass {
    const rank: StatementClass[] = ['read', 'write', 'schema', 'destructive'];
    let worst: StatementClass = 'read';
    for (const raw of sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ').split(';')) {
        const s = raw.trim().replace(/\s+/g, ' ').toUpperCase();
        if (!s) continue;
        let c: StatementClass;
        const analyzed = explainAnalyze(s);
        if (analyzed !== null) c = analyzed ? classifyStatement(analyzed) : 'read';
        else if (/^(SELECT|SHOW|EXPLAIN|DESCRIBE|DESC|WITH\b(?![\s\S]*\b(INSERT|UPDATE|DELETE)\b)|PRAGMA|\\D|VALUES|TABLE\b)/.test(s)) c = 'read';
        else if (/^(DROP|TRUNCATE)\b/.test(s)) c = 'destructive';
        else if (/^ALTER\b/.test(s)) c = /\bDROP\b|\bTYPE\b|\bMODIFY\b|\bRENAME\b/.test(s) ? 'destructive' : 'schema';
        else if (/^(DELETE|UPDATE)\b/.test(s)) c = /\bWHERE\b/.test(s) ? 'write' : 'destructive';
        else if (/^(INSERT|REPLACE|MERGE|UPSERT|COPY|SET|BEGIN|COMMIT|START)\b/.test(s)) c = 'write';
        else if (/^(CREATE|COMMENT|GRANT)\b/.test(s)) c = 'schema';
        else c = 'destructive';
        if (rank.indexOf(c) > rank.indexOf(worst)) worst = c;
    }
    return worst;
}
