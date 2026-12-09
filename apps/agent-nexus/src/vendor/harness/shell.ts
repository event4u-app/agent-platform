// Generated from packages/harness by its bin/vendor.mjs. Do not edit; change the package and re-run.
// A shell command line split into simple commands, enough to classify them.
// Anything this lexer cannot read with certainty (command or process
// substitution, a command name taken from a variable) is reported as unknown,
// and an unknown shape is class C.

export interface Segment {
    /** Leading NAME=value assignments. */
    env: Record<string, string>;
    words: string[];
    /** Files written by > or >> redirections. */
    writes: string[];
    /** The segment reads its stdin from a pipe. */
    piped: boolean;
    /**
     * Per word: read unquoted, so it may be a reserved word. Absent (an argv, a
     * wrapper's inner words): no word is one, `for` runs an executable named `for`.
     */
    bare?: boolean[];
    /** The `( … )` subshells the segment runs in, outermost first, by id: a `cd` or `export` inside one ends with it. */
    frames?: number[];
}

export interface Lexed {
    /** On an unknown shape: the commands read before it (they still run). */
    segments: Segment[];
    unknown?: string;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Reserved words that may stand before a command; `case`/`esac` after them are still at command position. */
const LEADING = new Set(['!', '{', 'then', 'do', 'else', 'elif', 'if', 'while', 'until']);

/** The words after the leading reserved words a command may stand behind. */
const afterLeading = (words: string[], bare: boolean[] | undefined): { words: string[]; bare: boolean[] } => {
    let i = 0;
    while (i < words.length && bare?.[i] && LEADING.has(words[i])) i++;
    return { words: words.slice(i), bare: (bare ?? []).slice(i) };
};

export function lex(command: string): Lexed {
    const segments: Segment[] = [];
    let words: string[] = [];
    let bare: boolean[] = [];
    let writes: string[] = [];
    let word = '';
    let inWord = false;
    /** Part of the word was quoted or escaped: never a reserved word. */
    let quoted = false;
    let piped = false;
    let redirect: 'out' | 'in' | null = null;
    let heredoc: string | null = null;
    let pendingHeredoc: string | null = null;
    // One frame per open `(` (the outermost is the line itself), each with its own open `case` count:
    // a `)` ends a case pattern when its frame has an open case, else it closes the frame.
    const frames: number[] = [0];
    /** The id of each open frame but the line itself, outermost first. */
    const ids: number[] = [];
    let nextId = 1;
    /** Index of the first segment since the last boundary that is not a pipe: where a case pattern begins. */
    let regionStart = 0;
    /** Right after a case header's `in` or an arm's `;;`/`;&`/`;;&`: a `(` here is a pattern's optional opener. */
    let expectPattern = false;

    const atCommand = () => words.every((w, i) => ASSIGNMENT.test(w) || (bare[i] && LEADING.has(w)));
    const endWord = () => {
        if (!inWord) return;
        if (redirect === 'out') {
            if (!word.startsWith('&')) writes.push(word);
        } else if (redirect === 'in') {
            if (pendingHeredoc === '') pendingHeredoc = word.replace(/^-/, '');
        } else {
            const top = frames.length - 1;
            if (!quoted && (word === 'case' || word === 'esac') && atCommand()) {
                if (word === 'case') frames[top]++;
                else if (frames[top] > 0) frames[top]--;
            }
            words.push(word);
            bare.push(!quoted);
            if (!quoted && word === 'in' && frames[top] > 0) {
                const h = afterLeading(words, bare);
                if (h.words.length === 3 && h.words[0] === 'case' && h.bare[0]) expectPattern = true;
            }
        }
        redirect = null;
        word = '';
        inWord = false;
        quoted = false;
    };
    const flush = () => {
        if (words.length || writes.length) {
            const env: Record<string, string> = {};
            while (words.length && ASSIGNMENT.test(words[0])) {
                const [name, ...rest] = words.shift()!.split('=');
                bare.shift();
                env[name] = rest.join('=');
            }
            segments.push({ env, words, writes, piped, bare, frames: [...ids] });
        }
    };
    const endSegment = (nextPiped: boolean) => {
        endWord();
        flush();
        words = [];
        bare = [];
        writes = [];
        piped = nextPiped;
        if (!nextPiped) regionStart = segments.length;
    };
    /** An unknown shape: the commands completed before it are kept (they run before bash meets the rest); a half-read word is not. */
    const fail = (unknown: string): Lexed => {
        flush();
        return { segments, unknown };
    };
    /**
     * A `)` that ends a case pattern: every piece since the last boundary that is
     * not a pipe (`a|b)`) is a pattern, the first may carry the header `case W in P`
     * (behind leading reserved words: `then case x in x)`). Patterns never run, so
     * they are dropped; any other shape is unknown.
     */
    const endPattern = (): boolean => {
        endWord();
        const region = [...segments.slice(regionStart), { env: {}, words, writes, piped, bare }];
        if (!words.length && !writes.length) return false;
        const ok = region.every((s, i) => {
            if (Object.keys(s.env).length || s.writes.length) return false;
            const w = i === 0 ? afterLeading(s.words, s.bare).words : s.words;
            if (i === 0 && w.length === 4 && w[0] === 'case' && w[2] === 'in') return !ASSIGNMENT.test(w[3]);
            return s.words.length === 1 && !ASSIGNMENT.test(s.words[0]);
        });
        if (!ok) return false;
        segments.length = regionStart;
        words = [];
        bare = [];
        writes = [];
        piped = false;
        return true;
    };

    for (let i = 0; i < command.length; i++) {
        const c = command[i];
        const next = command[i + 1];
        if (heredoc !== null) {
            const end = command.indexOf('\n', i);
            const line = command.slice(i, end < 0 ? undefined : end);
            if (line.trim() === heredoc) heredoc = null;
            i = end < 0 ? command.length : end;
            continue;
        }
        if (expectPattern && c !== ' ' && c !== '\t' && c !== '\n' && c !== '(') expectPattern = false;
        if (c === '\\') {
            // A backslash-newline is a line continuation: bash removes both and joins the word.
            if (next === '\n') {
                i++;
                continue;
            }
            word += next ?? '';
            inWord = true;
            quoted = true;
            i++;
            continue;
        }
        if (c === "'") {
            const end = command.indexOf("'", i + 1);
            if (end < 0) return fail('unterminated quote');
            word += command.slice(i + 1, end);
            inWord = true;
            quoted = true;
            i = end;
            continue;
        }
        if (c === '"') {
            let j = i + 1;
            for (; j < command.length && command[j] !== '"'; j++) {
                if (command[j] === '\\') {
                    if (command[j + 1] === '\n') {
                        j++;
                        continue;
                    }
                    word += command[++j] ?? '';
                    continue;
                }
                if (command[j] === '`' || (command[j] === '$' && command[j + 1] === '(')) return fail('command substitution');
                word += command[j];
            }
            if (j >= command.length) return fail('unterminated quote');
            inWord = true;
            quoted = true;
            i = j;
            continue;
        }
        if (c === '`' || (c === '$' && next === '(')) return fail('command substitution');
        if ((c === '<' || c === '>') && next === '(') return fail('process substitution');
        if (c === '\n') {
            endSegment(false);
            if (pendingHeredoc) heredoc = pendingHeredoc;
            pendingHeredoc = null;
            continue;
        }
        if (c === '#' && !inWord) {
            // A comment runs to the end of the line.
            const end = command.indexOf('\n', i);
            i = (end < 0 ? command.length : end) - 1;
            continue;
        }
        if (c === ' ' || c === '\t') {
            endWord();
            continue;
        }
        if (c === ';') {
            endSegment(false);
            // `;;`, `;&` and `;;&` end a case arm: the next pattern may open with `(`.
            if (frames[frames.length - 1] > 0 && (next === ';' || next === '&')) {
                i += next === ';' && command[i + 2] === '&' ? 2 : 1;
                expectPattern = true;
            }
            continue;
        }
        if (c === '(') {
            if (inWord && !quoted && redirect === null && /^[A-Za-z_][A-Za-z0-9_]*=$/.test(word) && atCommand()) {
                // An array assignment `NAME=(…)`: the value runs to its matching `)`, a substitution inside is unknown.
                let depth = 0;
                let j = i + 1;
                for (; j < command.length; j++) {
                    const ch = command[j];
                    if (ch === '\\') j++;
                    else if (ch === "'") {
                        j = command.indexOf("'", j + 1);
                        if (j < 0) return fail('unterminated quote');
                    } else if (ch === '"') {
                        for (j++; j < command.length && command[j] !== '"'; j++) {
                            if (command[j] === '\\') j++;
                            else if (command[j] === '`' || (command[j] === '$' && command[j + 1] === '(')) return fail('command substitution');
                        }
                        if (j >= command.length) return fail('unterminated quote');
                    } else if (ch === '`' || (ch === '$' && command[j + 1] === '(')) return fail('command substitution');
                    else if ((ch === '<' || ch === '>') && command[j + 1] === '(') return fail('process substitution');
                    else if (ch === '(') depth++;
                    else if (ch === ')') {
                        if (depth === 0) break;
                        depth--;
                    }
                }
                if (j >= command.length) return fail('unbalanced parenthesis');
                word += command.slice(i, j + 1);
                i = j;
                continue;
            }
            endWord();
            if (expectPattern) {
                // `case x in (a) …`: the optional opener of a pattern, not a subshell.
                expectPattern = false;
                continue;
            }
            // A subshell, a group or a function's `()`: it ends the words before it like `;`.
            endSegment(false);
            frames.push(0);
            ids.push(nextId++);
            continue;
        }
        if (c === ')') {
            // The word before it may be the `esac` that closes this frame's case.
            endWord();
            if (frames[frames.length - 1] > 0) {
                if (!endPattern()) return fail('case pattern');
            } else if (frames.length > 1) {
                endSegment(false);
                frames.pop();
                ids.pop();
            } else return fail('unbalanced parenthesis');
            continue;
        }
        if (c === '&' && next === '&') {
            endSegment(false);
            i++;
            continue;
        }
        if (c === '|' && next === '|') {
            endSegment(false);
            i++;
            continue;
        }
        if (c === '|') {
            endSegment(true);
            continue;
        }
        if (c === '&' && next === '>') {
            endWord();
            redirect = 'out';
            i += command[i + 2] === '>' ? 2 : 1;
            continue;
        }
        if (c === '&') {
            endSegment(false);
            continue;
        }
        if (c === '>') {
            // 2>, 1> : a lone fd digit before the operator belongs to it.
            if (inWord && /^\d$/.test(word)) {
                word = '';
                inWord = false;
            } else endWord();
            redirect = 'out';
            if (next === '>') i++;
            if (command[i + 1] === '&') {
                // >&2, 2>&1: a descriptor, not a file.
                i++;
                while (/\d/.test(command[i + 1] ?? '')) i++;
                redirect = null;
            }
            continue;
        }
        if (c === '<') {
            endWord();
            redirect = 'in';
            if (next === '<') {
                i++;
                if (command[i + 1] === '<') i++;
                else pendingHeredoc = '';
            }
            continue;
        }
        word += c;
        inWord = true;
    }
    endSegment(false);
    if (frames.length > 1) return { segments, unknown: 'unbalanced parenthesis' };
    return { segments };
}

/** Flags of a word list: short clusters split (-rf → r, f), long ones kept (--force). */
export function flags(words: string[]): Set<string> {
    const out = new Set<string>();
    for (const w of words) {
        if (w === '--') break;
        if (w.startsWith('--')) out.add(w.split('=')[0]);
        else if (/^-[A-Za-z]+$/.test(w)) for (const ch of w.slice(1)) out.add(`-${ch}`);
    }
    return out;
}

/** Positional words (no leading dash), up to and after `--`. */
export function positionals(words: string[]): string[] {
    const out: string[] = [];
    let rest = false;
    for (const w of words) {
        if (rest) out.push(w);
        else if (w === '--') rest = true;
        else if (!w.startsWith('-')) out.push(w);
    }
    return out;
}
