// Allow/deny directives for the source-file secret gate (scripts/check-secrets.mjs),
// in the style of PHPStan's ignore comments: a directive names the rules it mutes
// and why, and one that mutes nothing fails like PHPStan's
// reportUnmatchedIgnoredErrors. The grammar, with its precedence, is in
// packages/secret-guard/README.md, "Directives in source files"; it is not
// repeated here, because this file is scanned by the gate it implements.
//
// Not in src/: products vendor src/ for their write guard, and that guard
// deliberately ignores every marker (store-bound text is not an audited source).
//
// Smuggling: a directive is read only in comment position: an opener at line
// start, after whitespace or after closing punctuation, with balanced quotes
// before it. Its reason may hold no quote character (`"`, `'`, a backtick, `$$`),
// so a directive whose text closes a string (`r#"<key> // … -- x"#`) is refused.
// A block comment ends at its closer; a second comment on the line is read too.
// Next-line forms stand on a comment-only line, file forms in the leading
// comment block within the first lines. Markdown reads only HTML comments.
// Messages never repeat what was written in a rule slot: it could be the secret.
// What stays open: a comment-looking line inside a multi-line string (template
// literal, heredoc, YAML block) reads as a comment.

import { EGRESS_RULES } from '../src/egress_rules.ts';

/** Rule ids a directive may name: the detector's credential rules plus its entropy layer. */
export const KNOWN_RULES: ReadonlySet<string> = new Set([
    ...EGRESS_RULES.filter((r) => r.class === 'credential').map((r) => r.rule),
    'entropy',
]);

/** A file-wide directive must stand in the leading comment block, within this many lines. */
export const HEADER_LINES = 10;

export type DirectiveKind =
    | 'allow-next-line'
    | 'allow-line'
    | 'allow-file'
    | 'allow-bare'
    | 'deny-next-line'
    | 'deny-line'
    | 'deny-file';

export interface Directive {
    readonly kind: DirectiveKind;
    /** 1-based line the directive is written on. */
    readonly line: number;
    /** 1-based line it acts on, or `file`. */
    readonly target: number | 'file';
    /** Rule ids it mutes; empty for deny and bare forms. */
    readonly rules: readonly string[];
    readonly reason: string;
}

export type ProblemType = 'malformed' | 'unknown-rule' | 'unknown-directive' | 'misplaced' | 'in-string';

export interface DirectiveProblem {
    readonly type: ProblemType;
    readonly line: number;
    readonly message: string;
    /** True when the broken directive was meant as a deny (reported even in a skipped file). */
    readonly deny: boolean;
}

export interface ParseOptions {
    readonly path?: string;
}

const NAMES: Readonly<Record<string, DirectiveKind>> = {
    'secret-allow-next-line': 'allow-next-line',
    'secret-allow-line': 'allow-line',
    'secret-allow-file': 'allow-file',
    'secret-allow': 'allow-bare',
    'secret-deny-next-line': 'deny-next-line',
    'secret-deny-line': 'deny-line',
    'secret-deny-file': 'deny-file',
};

const MARKDOWN = /\.(md|mdx|markdown)$/i;
// `//`, `/*` and `<!--` open after line start, whitespace or closing punctuation
// (`;// …`), never after `:` or a word (`https://…`, `a//b`); `#` and `--` only
// at line start or after whitespace (`r#"…"`, `a--b`). Groups: 1 prefix, 2
// opener, 3 prefix, 4 opener, 5 name.
const ANY_OPENER = /(?:(^|[\s;,)}\]>])(\/\/+|\/\*+|<!--)|(^|\s)(#+|--))[ \t]*(secret-(?:allow|deny)[\w-]*)/g;
const HTML_OPENER = /(^|\s)(<!--)()()[ \t]*(secret-(?:allow|deny)[\w-]*)/g;
const COMMENT_ONLY = /^\s*(?:\/\/+|#+|\/\*+|<!--|--|\*)\s*secret-/;
const HTML_COMMENT_ONLY = /^\s*<!--\s*secret-/;
// A line that may stand in a file's leading comment block.
const HEADER_LINE = /^\s*(?:$|#!|\/\/|#|\/\*|\*|<!--|-->|--)/;
const QUOTES = /["'`]|\$\$/;
const RULE_ID = /^[a-z0-9][a-z0-9-]*$/;

/** Turns every marker into a same-length non-marker, so the detector's own line mute never fires. */
export function defuse(text: string): string {
    return text.replace(/secret-allow/gi, 'secret_allow');
}

/** True when every quote kind before `end` is balanced (backslash escapes skipped). */
function quotesBalanced(line: string, end: number): boolean {
    let open: string | null = null;
    for (let i = 0; i < end; i++) {
        const c = line[i];
        if (c === '\\') {
            i++;
            continue;
        }
        if (open === null) {
            if (c === '"' || c === "'" || c === '`') open = c;
        } else if (c === open) {
            open = null;
        }
    }
    return open === null;
}

interface Hit {
    readonly start: number;
    readonly end: number;
    readonly opener: string;
    readonly name: string;
}

/** Every directive and every malformed one in `text`. Pure. */
export function parseDirectives(
    text: string,
    opts: ParseOptions = {},
): { directives: Directive[]; problems: DirectiveProblem[] } {
    const md = opts.path !== undefined && MARKDOWN.test(opts.path);
    const openerRx = md ? HTML_OPENER : ANY_OPENER;
    const commentOnly = md ? HTML_COMMENT_ONLY : COMMENT_ONLY;
    const lines = text.split(/\r\n|\r|\n/);
    const directives: Directive[] = [];
    const problems: DirectiveProblem[] = [];
    let inHeader = true;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] as string;
        const lineNo = i + 1;
        inHeader = inHeader && lineNo <= HEADER_LINES && HEADER_LINE.test(line);
        if (!/secret-(?:allow|deny)/.test(line)) continue;

        const hits: Hit[] = [];
        let inString = false;
        openerRx.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = openerRx.exec(line)) !== null) {
            const start = m.index + (m[1] ?? m[3] ?? '').length;
            if (!quotesBalanced(line, start)) {
                inString = true;
                continue;
            }
            hits.push({ start, end: m.index + m[0].length, opener: (m[2] ?? m[4]) as string, name: m[5] as string });
        }
        if (hits.length === 0 && inString) {
            problems.push({
                type: 'in-string',
                line: lineNo,
                message: 'a secret directive inside a string literal is not honoured; put it in a comment',
                deny: false,
            });
        }
        const isCommentOnly = commentOnly.test(line);

        hits.forEach((hit, h) => {
            const deny = hit.name.startsWith('secret-deny');
            const problem = (type: ProblemType, message: string): void => {
                problems.push({ type, line: lineNo, message, deny });
            };
            let rest = line.slice(hit.end, hits[h + 1]?.start ?? line.length);
            const closer = hit.opener.startsWith('/*') ? '*/' : hit.opener === '<!--' ? '-->' : null;
            if (closer !== null && rest.includes(closer)) rest = rest.slice(0, rest.indexOf(closer));
            rest = rest.replace(/\s+$/, '');

            const kind = NAMES[hit.name];
            if (kind === undefined) {
                problem('unknown-directive', 'unknown directive name; use secret-allow-next-line, -line, -file or secret-deny-next-line, -line, -file');
                return;
            }

            if (kind === 'allow-bare') {
                if (QUOTES.test(rest)) {
                    problem('in-string', 'a bare `secret-allow` followed by a quote may close a string; not honoured');
                    return;
                }
                directives.push({ kind, line: lineNo, target: lineNo, rules: [], reason: rest.replace(/^[\s:]+/, '').trim() });
                return;
            }

            if (deny) {
                const dm = /^(?:\s+--(?:\s+(.*))?)?$/.exec(rest);
                if (dm === null) {
                    problem('malformed', `\`${hit.name}\` takes no rule ids, only an optional \`-- <reason>\``);
                    return;
                }
                if (!placementOk(kind, isCommentOnly, inHeader, hit.name, problem)) return;
                directives.push({ kind, line: lineNo, target: targetOf(kind, lineNo), rules: [], reason: (dm[1] ?? '').trim() });
                return;
            }

            const am = /^\s+(.*?)\s+--(?:\s+(.*))?$/.exec(rest);
            const ids = am === null ? '' : (am[1] as string).trim();
            const reason = am === null ? '' : (am[2] ?? '').trim();
            if (am === null || ids === '' || ids.startsWith('--') || reason === '') {
                problem('malformed', `\`${hit.name}\` needs a rule id and a reason: \`${hit.name} <rule-id>[,<rule-id>] -- <reason>\``);
                return;
            }
            if (QUOTES.test(reason)) {
                problem('malformed', `\`${hit.name}\`: a reason holds no quote characters (it could close a string)`);
                return;
            }
            const rules = ids.split(',').map((r) => r.trim());
            const bad = rules.findIndex((r) => !RULE_ID.test(r));
            if (bad >= 0) {
                problem('malformed', `\`${hit.name}\`: rule id ${bad + 1} is not a rule id (lowercase letters, digits, \`-\`)`);
                return;
            }
            const unknown = rules.findIndex((r) => !KNOWN_RULES.has(r));
            if (unknown >= 0) {
                problem('unknown-rule', `\`${hit.name}\`: rule id ${unknown + 1} is not a rule of the detector; use the rule the gate printed`);
                return;
            }
            if (!placementOk(kind, isCommentOnly, inHeader, hit.name, problem)) return;
            directives.push({ kind, line: lineNo, target: targetOf(kind, lineNo), rules, reason });
        });
    }
    return { directives, problems };
}

function targetOf(kind: DirectiveKind, lineNo: number): number | 'file' {
    if (kind.endsWith('-file')) return 'file';
    return kind.endsWith('-next-line') ? lineNo + 1 : lineNo;
}

function placementOk(
    kind: DirectiveKind,
    isCommentOnly: boolean,
    inHeader: boolean,
    name: string,
    problem: (type: ProblemType, message: string) => void,
): boolean {
    if (kind.endsWith('-next-line') && !isCommentOnly) {
        problem('misplaced', `\`${name}\` must stand on a line of its own`);
        return false;
    }
    if (kind.endsWith('-file') && (!isCommentOnly || !inHeader)) {
        problem('misplaced', `\`${name}\` must stand in the file's leading comment block, within the first ${HEADER_LINES} lines`);
        return false;
    }
    return true;
}

/** A high-confidence finding of the detector, without its value. */
export interface GateFinding {
    readonly line: number;
    readonly rule: string;
    readonly kind: string;
}

export type ErrorType = 'finding' | 'unused' | ProblemType;

export interface GateMessage {
    readonly type: ErrorType | 'deprecated';
    readonly line: number;
    readonly message: string;
    /** Set on `finding`. */
    readonly rule?: string;
    readonly kind?: string;
}

export interface JudgeInput {
    readonly text: string;
    readonly path: string;
    /** High-confidence findings of `scanText(defuse(text), { path })`. */
    readonly findings: readonly GateFinding[];
    /** The same without the path hint (an `.example` path demotes); used on deny-covered lines. */
    readonly unhintedFindings?: readonly GateFinding[];
    /** True when a `.secret-allow` entry covers this line of this file. */
    readonly listed?: (line: number) => boolean;
    /** True when the gate skips this file by path; only deny-covered lines are then judged. */
    readonly excluded?: boolean;
}

/** Errors fail the gate; warnings are printed and do not. */
export interface Judgement {
    readonly errors: GateMessage[];
    readonly warnings: GateMessage[];
}

/** Applies the directives of one file to its findings. Pure. */
export function judgeFile(input: JudgeInput): Judgement {
    const { directives, problems } = parseDirectives(input.text, { path: input.path });
    const denyFile = directives.some((d) => d.kind === 'deny-file');
    const deniedLines = new Set(
        directives.filter((d) => d.kind === 'deny-line' || d.kind === 'deny-next-line').map((d) => d.target as number),
    );
    const isDenied = (line: number): boolean => denyFile || deniedLines.has(line);

    // A skipped file reports only what was meant as a deny; a string mention is no directive.
    const toError = (p: DirectiveProblem): GateMessage => ({ type: p.type, line: p.line, message: p.message });
    const denyProblems = problems.filter((p) => p.deny && p.type !== 'in-string').map(toError);
    if (input.excluded === true && !denyFile && deniedLines.size === 0) {
        return { errors: denyProblems, warnings: [] };
    }

    const errors: GateMessage[] = input.excluded === true ? denyProblems : problems.map(toError);
    const warnings: GateMessage[] = [];
    const allows = directives.filter((d) => d.kind.startsWith('allow-') && d.kind !== 'allow-bare');
    const used = new Map<Directive, Set<string>>(allows.map((d) => [d, new Set<string>()]));
    const bare = directives.filter((d) => d.kind === 'allow-bare');
    const bareMuted = new Map<Directive, string[]>(bare.map((d) => [d, []]));

    const judged = [
        ...input.findings.filter((f) => !isDenied(f.line)),
        ...(input.unhintedFindings ?? input.findings).filter((f) => isDenied(f.line)),
    ];
    for (const f of judged) {
        if (input.excluded === true && !isDenied(f.line)) continue;
        if (isDenied(f.line)) {
            errors.push(findingMessage(f));
            continue;
        }
        const allow = allows.find((d) => (d.target === 'file' || d.target === f.line) && d.rules.includes(f.rule));
        if (allow !== undefined) {
            used.get(allow)?.add(f.rule);
            continue;
        }
        const b = bare.find((d) => d.target === f.line);
        if (b !== undefined) {
            bareMuted.get(b)?.push(f.rule);
            continue;
        }
        if (input.listed?.(f.line) === true) continue;
        errors.push(findingMessage(f));
    }

    for (const d of allows) {
        const hit = used.get(d) as Set<string>;
        const idle = d.rules.filter((r) => !hit.has(r));
        if (idle.length === 0) continue;
        const where = d.target === 'file' ? 'this file' : `line ${d.target}`;
        errors.push({
            type: 'unused',
            line: d.line,
            message: `unused directive: ${idle.join(', ')} found nothing on ${where}; remove ${idle.length === d.rules.length ? 'the directive' : 'those rule ids'}`,
        });
    }
    for (const d of bare) {
        const muted = bareMuted.get(d) as string[];
        warnings.push({
            type: 'deprecated',
            line: d.line,
            message: `deprecated bare \`secret-allow\` mutes every rule on its line (muted: ${
                muted.length > 0 ? [...new Set(muted)].join(', ') : 'nothing'
            }); write \`secret-allow-line <rule-id> -- <reason>\``,
        });
    }
    errors.sort((a, b) => a.line - b.line || a.type.localeCompare(b.type));
    return { errors, warnings };
}

function findingMessage(f: GateFinding): GateMessage {
    return { type: 'finding', line: f.line, rule: f.rule, kind: f.kind, message: `${f.rule} (${f.kind})` };
}
