// The fresh closer (step 6.4, D17): no verdict shopping. A review runs on a
// result state: the hash of the meaning of the net diff plus the ledger. A
// repair that only rewords a comment, respaces a line or re-runs at another
// time is the same state, so no new review starts on it. A finding closes only
// by a new reviewer instance, on a new state, after that instance's review ran
// there, started after the finding was raised, named the finding as resolved,
// and did not raise it again. A negative verdict is never re-run to get
// another; only a run that ended in a recorded technical error may be
// repeated, by a fresh instance.

import type { DiffFile, LedgerEntry } from '../../harness/src/types.ts';
import { sha256Hex } from './canonical.ts';

type CommentStyle = { line: string[]; block: [string, string][]; hashAtWordStart: boolean; docLines: boolean };

const C_LIKE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|go|rs|scala|dart|php|scss|less)$/i;
const CSS = /\.css$/i;
const HASH = /\.(py|rb|sh|bash|zsh|fish|ya?ml|toml|pl|r|cfg|conf|dockerfile|mk|tf)$|(^|\/)(Dockerfile|Makefile)$/i;
const MARKUP = /\.(html?|xml|vue|svelte|svg)$/i;

function styleOf(path: string): CommentStyle | null {
    if (C_LIKE.test(path)) return { line: /\.php$/i.test(path) ? ['//', '#'] : ['//'], block: [['/*', '*/']], hashAtWordStart: /\.php$/i.test(path), docLines: true };
    if (CSS.test(path)) return { line: [], block: [['/*', '*/']], hashAtWordStart: false, docLines: true };
    if (HASH.test(path)) return { line: ['#'], block: [], hashAtWordStart: true, docLines: false };
    if (MARKUP.test(path)) return { line: [], block: [['<!--', '-->']], hashAtWordStart: false, docLines: false };
    // Documents and unknown files: every word is meaning.
    return null;
}

/**
 * One line's meaning: comments removed and spacing outside strings collapsed;
 * strings and code kept as written. Lines are read one at a time, so a block
 * comment's middle line counts as code unless it is a doc line (`* ...`).
 */
export function meaningOfLine(path: string, line: string): string {
    const style = styleOf(path);
    if (!style) return line.replace(/\s+/g, ' ').trim();
    const t = line.trim();
    if (style.docLines && (/^\*(\s|$|\/)/.test(t) || t === '*')) return '';
    let out = '';
    let quote: string | null = null;
    let space = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quote) {
            out += ch;
            if (ch === '\\' && i + 1 < line.length) out += line[++i];
            else if (ch === quote) quote = null;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            if (space && out) out += ' ';
            space = false;
            quote = ch;
            out += ch;
            continue;
        }
        const block = style.block.find(([open]) => line.startsWith(open, i));
        if (block) {
            const end = line.indexOf(block[1], i + block[0].length);
            if (end < 0) break;
            i = end + block[1].length - 1;
            space = true;
            continue;
        }
        const lc = style.line.find((m) => line.startsWith(m, i));
        if (lc) {
            const atWordStart = i === 0 || /\s/.test(line[i - 1]);
            if (lc !== '#' || !style.hashAtWordStart || atWordStart) break;
        }
        if (/\s/.test(ch)) {
            space = true;
            continue;
        }
        if (space && out) out += ' ';
        space = false;
        out += ch;
    }
    return out.trim();
}

const meaningful = (path: string, lines: readonly string[]) => lines.map((l) => meaningOfLine(path, l)).filter(Boolean);

/** sha256 over the meaning of the net diff and the ledger; timestamps are not meaning. */
export function resultStateHash(input: { diff: readonly DiffFile[]; ledger: readonly LedgerEntry[] }): string {
    const diff = [...input.diff]
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((f) => ({ path: f.path, status: f.status, from: f.from ?? null, added: meaningful(f.path, f.added), removed: meaningful(f.path, f.removed) }))
        .filter((f) => f.status !== 'modified' || f.added.length || f.removed.length || f.from);
    const ledger = input.ledger.map((l) => ({ tool: l.tool, effect: l.effect, class: l.class, verdict: l.verdict, outcome: l.outcome, by: l.by ?? null, loss: l.loss ?? null, happened: l.happened ?? null }));
    return sha256Hex({ diff, ledger });
}

export interface Finding {
    id: string;
    text: string;
    raisedBy: string;
    raisedOn: string;
    /** The order the finding was recorded in, against `ReviewRun.startedSeq`. */
    raisedSeq: number;
    /** An earlier finding this one raises again. */
    repeats?: string;
    status: 'open' | 'closed';
    closedBy?: string;
    closedOn?: string;
}

export interface ReviewRun {
    stateHash: string;
    instance: string;
    state: 'requested' | 'negative' | 'positive' | 'error';
    error?: string;
    /** The order the run was requested in; a run started before a finding was raised cannot close it. */
    startedSeq: number;
    /** The findings this review names as resolved. */
    closes?: string[];
}

const sameText = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

export type ReviewAnswer = { start: true } | { start: false; reason: string };

/** The reviews of one run and their findings. Append-only. */
export class ReviewBook {
    #runs: ReviewRun[] = [];
    #findings: Finding[] = [];
    #seq = 0;

    /** Whether a review by this instance may start on this state, and why not. */
    requestRun(r: { stateHash: string; instance: string }): ReviewAnswer {
        if (this.#runs.some((x) => x.instance === r.instance)) return { start: false, reason: `instance ${r.instance} has reviewed before: a review needs a fresh instance` };
        const here = this.#runs.filter((x) => x.stateHash === r.stateHash);
        const last = here.at(-1);
        if (last?.state === 'requested') return { start: false, reason: 'a review of this state is in flight' };
        if (last?.state === 'negative') return { start: false, reason: 'a clean negative verdict on this state is not re-run: verdict shopping; change the result or ask the owner' };
        if (last?.state === 'positive') return { start: false, reason: 'this state is already reviewed: nothing changed' };
        // No run here yet, or the last one ended in a recorded technical error.
        this.#runs.push({ stateHash: r.stateHash, instance: r.instance, state: 'requested', startedSeq: ++this.#seq });
        return { start: true };
    }

    /**
     * The outcome of a requested run. A negative carries its findings (one that
     * raises an earlier finding again names it in `repeats`); an error its
     * technical reason; `closes` names the earlier findings this review found
     * resolved.
     */
    recordRun(r: {
        stateHash: string;
        instance: string;
        outcome: 'negative' | 'positive' | 'error';
        error?: string;
        findings?: { id: string; text: string; repeats?: string }[];
        closes?: string[];
    }): void {
        const run = this.#runs.find((x) => x.instance === r.instance && x.stateHash === r.stateHash && x.state === 'requested');
        if (!run) throw new Error(`a run by ${r.instance} on this state was not requested`);
        const findings = r.findings ?? [];
        if (r.outcome === 'error' && !r.error?.trim()) throw new Error('an error outcome needs its recorded technical error');
        if (r.outcome === 'negative' && !findings.length) throw new Error('a negative verdict carries at least one finding');
        if (r.outcome !== 'negative' && findings.length) throw new Error(`a ${r.outcome} run carries no finding`);
        for (const f of findings) if (this.#findings.some((x) => x.id === f.id)) throw new Error(`finding ${f.id} exists already`);
        const closes = r.closes ?? [];
        if (r.outcome === 'error' && closes.length) throw new Error('an error run closes nothing');
        for (const id of closes) if (!this.#findings.some((x) => x.id === id)) throw new Error(`unknown finding ${id}`);
        for (const f of findings) if (f.repeats !== undefined && !this.#findings.some((x) => x.id === f.repeats)) throw new Error(`finding ${f.id} repeats unknown finding ${f.repeats}`);
        run.state = r.outcome;
        if (r.error) run.error = r.error;
        if (closes.length) run.closes = [...closes];
        for (const f of findings) {
            const finding: Finding = { id: f.id, text: f.text, raisedBy: r.instance, raisedOn: r.stateHash, raisedSeq: ++this.#seq, status: 'open' };
            if (f.repeats !== undefined) finding.repeats = f.repeats;
            this.#findings.push(finding);
        }
    }

    /**
     * Close a finding: a new instance, on a new state, whose completed review ran
     * there, was started after the finding was raised, names the finding in its
     * `closes`, and does not raise it again.
     */
    close(r: { id: string; instance: string; stateHash: string }): { closed: boolean; reason: string } {
        const f = this.#findings.find((x) => x.id === r.id);
        if (!f) return { closed: false, reason: `unknown finding ${r.id}` };
        if (f.status === 'closed') return { closed: false, reason: `finding ${r.id} is already closed` };
        if (r.instance === f.raisedBy) return { closed: false, reason: 'the instance that raised a finding cannot close it' };
        if (r.stateHash === f.raisedOn) return { closed: false, reason: 'the result state is unchanged since the finding was raised' };
        const run = this.#runs.find((x) => x.instance === r.instance && x.stateHash === r.stateHash && (x.state === 'positive' || x.state === 'negative'));
        if (!run) return { closed: false, reason: `no completed review by ${r.instance} on this state` };
        if (run.startedSeq < f.raisedSeq) return { closed: false, reason: `the review by ${r.instance} started before finding ${r.id} was raised` };
        if (!run.closes?.includes(r.id)) return { closed: false, reason: `the review by ${r.instance} does not name finding ${r.id} as resolved` };
        const again = this.#findings.find((x) => x.raisedBy === r.instance && x.raisedOn === r.stateHash && (x.repeats === f.id || sameText(x.text, f.text)));
        if (again) return { closed: false, reason: `the review by ${r.instance} repeats finding ${r.id} as ${again.id}` };
        f.status = 'closed';
        f.closedBy = r.instance;
        f.closedOn = r.stateHash;
        return { closed: true, reason: `closed by ${r.instance} on a new state` };
    }

    findings(): Finding[] {
        return this.#findings.map((f) => ({ ...f }));
    }

    runs(): ReviewRun[] {
        return this.#runs.map((r) => ({ ...r, ...(r.closes ? { closes: [...r.closes] } : {}) }));
    }
}
