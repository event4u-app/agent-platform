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

const unquote = (p: string) => (p.startsWith('"') && p.endsWith('"') ? JSON.parse(p) as string : p);

/** The loss an action would cause. Committed files removed in the tree are not a loss: git brings them back. */
export function computeLoss(facts: LossFacts): Loss {
    const under = (p: string) => !facts.paths || facts.paths.some((dir) => inside(p.replace(/\/$/, ''), dir.replace(/^\.\/|\/$/g, '')) || dir === '.');
    const untracked: string[] = [];
    const modified: string[] = [];
    for (const line of facts.status ?? []) {
        if (line.length < 4) continue;
        const code = line.slice(0, 2);
        const file = unquote(line.slice(3).split(' -> ').pop()!.trim());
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
 * A SQL statement's class: drop, truncate, delete or update without a key, and
 * column narrowing or dropping are destructive. Several statements: the worst.
 */
export function classifyStatement(sql: string): StatementClass {
    const rank: StatementClass[] = ['read', 'write', 'schema', 'destructive'];
    let worst: StatementClass = 'read';
    for (const raw of sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ').split(';')) {
        const s = raw.trim().replace(/\s+/g, ' ').toUpperCase();
        if (!s) continue;
        let c: StatementClass;
        if (/^(SELECT|SHOW|EXPLAIN|DESCRIBE|DESC|WITH\b(?![\s\S]*\b(INSERT|UPDATE|DELETE)\b)|PRAGMA|\\D|VALUES|TABLE\b)/.test(s)) c = 'read';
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
