import { fold } from "./grammar.js";

export interface TargetSession {
  key: string;
  name: string;
  project: string;
  waiting: boolean;
  lastAskedAt?: number;
}

export interface TargetContext {
  sessions: TargetSession[];
  openKey?: string;
}

export type TargetPick =
  | { target: string; via: "named" | "asker" | "open" }
  | { ask: string[] }
  | { none: true };

const NOISE = new Set(["the", "die", "der", "das", "dem", "den", "session", "sitzung", "projekt", "project", "mein", "meine", "my"]);
const MIN_SCORE = 0.75;
const AMBIGUITY_BAND = 0.15;

function tokens(s: string): string[] {
  return fold(s).replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
}

function spokenTokens(s: string): string[] {
  const all = tokens(s);
  const kept = all.filter((t) => !NOISE.has(t));
  return kept.length ? kept : all;
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length]!;
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 0 : 1 - levenshtein(a, b) / max;
}

/** 1 exact, 0.85 one whole word of the label, 0.8 a word prefix, else string similarity. */
function scoreLabel(spoken: string[], label: string): number {
  const lt = tokens(label);
  if (!spoken.length || !lt.length) return 0;
  const s = spoken.join(" ");
  const l = lt.join(" ");
  if (s === l) return 1;
  if (spoken.every((t) => lt.includes(t))) return 0.85;
  if (spoken.every((t) => lt.some((w) => w.length > t.length && w.startsWith(t) && t.length >= 3))) return 0.8;
  const joined = similarity(s.replace(/\s/g, ""), l.replace(/\s/g, ""));
  return joined;
}

function scoreSession(spoken: string[], s: TargetSession): number {
  return Math.max(scoreLabel(spoken, s.name), scoreLabel(spoken, s.project), scoreLabel(spoken, `${s.project} ${s.name}`));
}

/**
 * Picks the one session a sentence is about. A named session wins; with no name it is the
 * session that asked last, then the open one. Two similar names yield a question, never a guess.
 * A name that matches nothing yields none instead of falling back, and never all sessions.
 */
export function pickTarget(spoken: string | null, ctx: TargetContext): TargetPick {
  const sessions = ctx.sessions;
  const named = spoken !== null && tokens(spoken).length > 0;
  if (named) {
    const words = spokenTokens(spoken!);
    const scored = sessions
      .map((s) => ({ s, score: scoreSession(words, s) }))
      .filter((x) => x.score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score);
    if (!scored.length) return { none: true };
    const best = scored[0]!.score;
    const close = scored.filter((x) => x.score >= best - AMBIGUITY_BAND);
    if (close.length > 1) return { ask: close.map((x) => x.s.key) };
    return { target: close[0]!.s.key, via: "named" };
  }

  const askers = sessions.filter((s) => s.waiting && s.lastAskedAt !== undefined);
  if (askers.length) {
    const latest = Math.max(...askers.map((s) => s.lastAskedAt!));
    const tied = askers.filter((s) => s.lastAskedAt === latest);
    if (tied.length > 1) return { ask: tied.map((s) => s.key) };
    return { target: tied[0]!.key, via: "asker" };
  }
  if (ctx.openKey !== undefined && sessions.some((s) => s.key === ctx.openKey)) {
    return { target: ctx.openKey, via: "open" };
  }
  return { none: true };
}
