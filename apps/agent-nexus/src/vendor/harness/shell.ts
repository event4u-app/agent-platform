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
}

export interface Lexed {
    segments: Segment[];
    unknown?: string;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

export function lex(command: string): Lexed {
    const segments: Segment[] = [];
    let words: string[] = [];
    let writes: string[] = [];
    let word = '';
    let inWord = false;
    let piped = false;
    let redirect: 'out' | 'in' | null = null;
    let heredoc: string | null = null;
    let pendingHeredoc: string | null = null;

    const endWord = () => {
        if (!inWord) return;
        if (redirect === 'out') {
            if (!word.startsWith('&')) writes.push(word);
        } else if (redirect === 'in') {
            if (pendingHeredoc === '') pendingHeredoc = word.replace(/^-/, '');
        } else words.push(word);
        redirect = null;
        word = '';
        inWord = false;
    };
    const endSegment = (nextPiped: boolean) => {
        endWord();
        if (words.length || writes.length) {
            const env: Record<string, string> = {};
            while (words.length && ASSIGNMENT.test(words[0])) {
                const [name, ...rest] = words.shift()!.split('=');
                env[name] = rest.join('=');
            }
            segments.push({ env, words, writes, piped });
        }
        words = [];
        writes = [];
        piped = nextPiped;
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
        if (c === '\\') {
            // A backslash-newline is a line continuation: bash removes both and joins the word.
            if (next === '\n') {
                i++;
                continue;
            }
            word += next ?? '';
            inWord = true;
            i++;
            continue;
        }
        if (c === "'") {
            const end = command.indexOf("'", i + 1);
            if (end < 0) return { segments, unknown: 'unterminated quote' };
            word += command.slice(i + 1, end);
            inWord = true;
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
                if (command[j] === '`' || (command[j] === '$' && command[j + 1] === '(')) return { segments, unknown: 'command substitution' };
                word += command[j];
            }
            if (j >= command.length) return { segments, unknown: 'unterminated quote' };
            inWord = true;
            i = j;
            continue;
        }
        if (c === '`' || (c === '$' && next === '(')) return { segments, unknown: 'command substitution' };
        if ((c === '<' || c === '>') && next === '(') return { segments, unknown: 'process substitution' };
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
