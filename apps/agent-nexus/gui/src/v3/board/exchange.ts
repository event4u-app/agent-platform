/**
 * What the arena board draws of a match's recorded exchange (boards-that-show-what-the-run-recorded 2.3–2.6):
 * the step strip's numbers, the effects with their cause, and the parsers and line diff for the text read on
 * demand. Pure — a count the files did not give is never made up.
 */

import type { ArenaExchange } from "../../settings-store.js";
import type { DiffHunk } from "../timeline.js";
import type { BracketMatch, ExchangeFileName, Fatal, Severity } from "./types.js";
import { ANSWER_LINE } from "../../../../src/exchange-rule.js";

/** Whether the exchange (strip, flyout text, effects) shows for a match under the setting. Pure. */
export function exchangeVisible(setting: ArenaExchange, m: BracketMatch): boolean {
  if (setting === "off" || !m.exchange) return false;
  return setting === "live" || !!m.verdict;
}

const SEVERITIES = ["FATAL", "MAJOR", "MINOR"] as const;
// The same forms the CLI counts (NX:src/bracket.ts): marks in front, `ATTACK n [SEV]`, `ATTACK n:` or `ATTACK n.` and an optionally marked token.
const ATTACK_HEAD = /^[ \t#*>_-]*ATTACK\s+(\d+)\s*\[\s*(FATAL|MAJOR|MINOR)\s*\][*_]*\s*(.*)$/i;
// The CLI's counting rule (src/exchange-rule.ts) plus the rest of the line as the answer text.
const ANSWER_HEAD = new RegExp(`${ANSWER_LINE.source}[*_]*[.:]?\\s*(.*)$`, "i");

const linesOf = (text: string): string[] => text.replace(/\r\n?/g, "\n").split("\n");

export interface ParsedAttack {
  n: number;
  severity: Severity;
  title: string;
}

/** The `ATTACK n [SEV] title` headers of an attack file, CRLF-tolerant. No header → empty. Pure. */
export function parseAttacks(text: string): ParsedAttack[] {
  const out: ParsedAttack[] = [];
  for (const l of linesOf(text)) {
    const m = ATTACK_HEAD.exec(l);
    if (m) out.push({ n: Number(m[1]), severity: m[2].toUpperCase() as Severity, title: m[3].trim() });
  }
  return out;
}

export interface ParsedAnswer {
  kind: "concede" | "rebut";
  text: string;
}

/** The `ATTACK n: CONCEDE|REBUT. text` answers of a defence file by attack number; the lines after a header belong to it. Pure. */
export function parseAnswers(text: string): Map<number, ParsedAnswer> {
  const out = new Map<number, ParsedAnswer>();
  let cur: { n: number; kind: ParsedAnswer["kind"]; parts: string[] } | null = null;
  const close = () => {
    if (cur) out.set(cur.n, { kind: cur.kind, text: cur.parts.join("\n").trim() });
    cur = null;
  };
  for (const l of linesOf(text)) {
    const m = ANSWER_HEAD.exec(l);
    if (m) {
      close();
      cur = { n: Number(m[1]), kind: m[2].toUpperCase() === "REBUT" ? "rebut" : "concede", parts: [m[3]] };
    } else if (ATTACK_HEAD.test(l)) close();
    else cur?.parts.push(l);
  }
  close();
  return out;
}

export interface Strip {
  attack: { state: "none" | "counted" | "uncountable"; attacks: number; fatal: number };
  defence: { state: "none" | "counted" | "uncountable"; conceded: number; rebutted: number };
  /** The verdict is recorded. */
  verdict: boolean;
}

/** The step strip's numbers for a match; null without an exchange. A file that is there but gave no count is `uncountable`, never zero. Pure. */
export function stripOf(m: BracketMatch): Strip | null {
  const ex = m.exchange;
  if (!ex) return null;
  const sides = [ex.a, ex.b];
  const attackSides = sides.filter((s) => s.files.attacks);
  const defenceSides = sides.filter((s) => s.files.defence);
  const attack: Strip["attack"] = { state: "none", attacks: 0, fatal: 0 };
  if (attackSides.length) {
    if (attackSides.some((s) => !s.attacks)) attack.state = "uncountable";
    else {
      attack.state = "counted";
      for (const s of attackSides) {
        const c = s.attacks!;
        attack.attacks += SEVERITIES.reduce((n, k) => n + c[k], 0);
        attack.fatal += c.FATAL;
      }
    }
  }
  const defence: Strip["defence"] = { state: "none", conceded: 0, rebutted: 0 };
  if (defenceSides.length) {
    if (defenceSides.some((s) => !s.answers)) defence.state = "uncountable";
    else {
      defence.state = "counted";
      for (const s of defenceSides) {
        defence.conceded += s.answers!.conceded;
        defence.rebutted += s.answers!.rebutted;
      }
    }
  }
  return { attack, defence, verdict: !!m.verdict };
}

export interface ExchangeEffect {
  side: "a" | "b";
  kind: "hit" | "struck" | "knockout";
  /** The file whose content caused it. */
  file: string;
  /** The field of that file, for the verdict. */
  field?: string;
  count?: number;
}

const RULING: Record<Fatal, ExchangeEffect["kind"] | null> = { none: null, rebutted: "struck", upheld: "knockout" };

/** The effects a match's files call for: attacks on a side hit it; the judge's FATAL ruling strikes (rebutted) or knocks out (upheld). Each names its cause. Pure. */
export function exchangeEffects(m: BracketMatch): ExchangeEffect[] {
  const ex = m.exchange;
  if (!ex) return [];
  const out: ExchangeEffect[] = [];
  for (const side of ["a", "b"] as const) {
    const c = ex[side].attacks;
    const count = c ? SEVERITIES.reduce((n, k) => n + c[k], 0) : 0;
    if (count >= 1) out.push({ side, kind: "hit", file: `attacks-on-${side}.md`, count });
    const kind = m.verdict ? RULING[m.verdict.fatal[side]] : null;
    if (kind) out.push({ side, kind, file: "verdict.json", field: `fatal.${side}` });
  }
  return out;
}

export interface ExchangeStep {
  kind: "attacks" | "defence" | "revised" | "verdict";
  side?: "a" | "b";
  /** The recorded file. */
  file: string;
  /** The file's modification time, ISO: when the file was last written, never when a step happened. */
  time: string;
}

const STEP_ORDER: { kind: ExchangeStep["kind"]; side?: "a" | "b" }[] = [
  { kind: "attacks", side: "a" },
  { kind: "attacks", side: "b" },
  { kind: "defence", side: "a" },
  { kind: "defence", side: "b" },
  { kind: "revised", side: "a" },
  { kind: "revised", side: "b" },
  { kind: "verdict" },
];

/** The files a finished match recorded with a time, in file-time order (ties keep the fixed order attacks, defence, revised, verdict). A match without a verdict or an exchange → none. Pure. */
export function exchangeSteps(m: BracketMatch): ExchangeStep[] {
  const ex = m.exchange;
  if (!ex || !m.verdict) return [];
  const out: ExchangeStep[] = [];
  for (const s of STEP_ORDER) {
    if (s.kind === "verdict") {
      if (ex.verdictFileTime) out.push({ kind: "verdict", file: "verdict.json", time: ex.verdictFileTime });
      continue;
    }
    const time = ex[s.side!].fileTimes[s.kind];
    if (time) out.push({ kind: s.kind, side: s.side, file: sideFiles(s.side!)[s.kind], time });
  }
  const at = (x: ExchangeStep) => Date.parse(x.time);
  return out.map((x, i) => ({ x, i })).sort((p, q) => (at(p.x) - at(q.x) || p.i - q.i)).map((p) => p.x);
}

/** The files a match flyout reads, per side, in the order they show. */
export const sideFiles = (side: "a" | "b"): Record<"attacks" | "defence" | "checks" | "original" | "revised", ExchangeFileName> => ({
  attacks: `attacks-on-${side}.md`,
  defence: `defence-${side}.md`,
  checks: `checks-${side}.txt`,
  original: `original-${side}.md`,
  revised: `revised-${side}.md`,
});

/** Beyond this many line pairs the middle is shown as one replaced block instead of aligned (bounds the work). */
const DIFF_CELLS = 4_000_000;
const CONTEXT = 3;

/** A line diff of two texts (CRLF-normalised) as hunks the window's diff renderer draws, with three lines of context. Identical → none. Pure. */
export function lineDiff(before: string, after: string): DiffHunk[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const ma = a.slice(head, a.length - tail);
  const mb = b.slice(head, b.length - tail);
  if (!ma.length && !mb.length) return [];
  // ops over the middle: " " same, "-" removed, "+" added
  const ops: string[] = [];
  if (ma.length * mb.length > DIFF_CELLS) {
    for (const l of ma) ops.push(`-${l}`);
    for (const l of mb) ops.push(`+${l}`);
  } else {
    const w = mb.length + 1;
    const lcs = new Uint32Array((ma.length + 1) * w);
    for (let i = ma.length - 1; i >= 0; i--) for (let j = mb.length - 1; j >= 0; j--) lcs[i * w + j] = ma[i] === mb[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < ma.length && j < mb.length) {
      if (ma[i] === mb[j]) (ops.push(` ${ma[i]}`), i++, j++);
      else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) ops.push(`-${ma[i++]}`);
      else ops.push(`+${mb[j++]}`);
    }
    while (i < ma.length) ops.push(`-${ma[i++]}`);
    while (j < mb.length) ops.push(`+${mb[j++]}`);
  }
  const lead = a.slice(Math.max(0, head - CONTEXT), head).map((l) => ` ${l}`);
  const trail = a.slice(a.length - tail, a.length - tail + CONTEXT).map((l) => ` ${l}`);
  const start = Math.max(0, head - CONTEXT);
  return [{ oldStart: start + 1, newStart: start + 1, lines: [...lead, ...ops, ...trail] }];
}
