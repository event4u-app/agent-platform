/**
 * An agent-config bracket run ("arena", `/judge bracket`) as the session that
 * drives it sees it: `<cwd>/agents/runtime/bracket/<run>/bracket.json` (the
 * engine rewrites it atomically after every step), the line briefs and
 * outputs next to it, and — while a judge workflow is still out — the
 * verdicts its agents already returned, marked provisional until the engine
 * records them.
 *
 * Reads stay inside `<cwd>/agents/runtime/bracket` once links are followed,
 * a run name that is not plain reads nothing, and every file read is bounded.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { ANSWER_LINE } from "./exchange-rule.js";
import { readConfined } from "./lineage.js";
import { META_BYTES, META_FILE, headingOf, parseRunMeta, resolveNames, setRunField, writeRunMeta, type MetaBy, type RunField } from "./run-names.js";
import type { WorkflowRun } from "./workflows.js";

const RUN_NAME = /^[A-Za-z0-9._-]{1,80}$/;
const LINE_ID = /^L\d{1,4}$/;
const STATE_BYTES = 4 * 1024 * 1024;
const TEXT_BYTES = 512 * 1024;
const RATIONALE_MAX = 1600;
const LOG_KEEP = 80;
/** A match folder agent-config writes: `matches/R1M3/`. */
const MATCH_ID = /^R\d{1,3}M\d{1,3}$/;
/** The files of one match exchange a reader may open (agent-config bracket/roles.ts), and nothing else in its folder. */
export const EXCHANGE_FILES = ["original-a.md", "original-b.md", "attacks-on-a.md", "attacks-on-b.md", "defence-a.md", "defence-b.md", "revised-a.md", "revised-b.md", "checks-a.txt", "checks-b.txt"] as const;
export type ExchangeFileName = (typeof EXCHANGE_FILES)[number];

/** agent-config's rubric: each criterion 0–10, weights sum to 100 (bracket/engine.ts RUBRIC). */
export const RUBRIC = { correctness: 35, requirements: 25, robustness: 20, clarity: 10, efficiency: 10 } as const;
export type Criterion = keyof typeof RUBRIC;
export type Scores = Record<Criterion, number>;
export type Fatal = "none" | "upheld" | "rebutted";

export interface Verdict {
  a: Scores;
  b: Scores;
  fatal: { a: Fatal; b: Fatal };
  pick: "a" | "b";
  seat?: { id?: string; family?: string; billing?: string };
  /** From a judge agent's return, not the engine: the run-specific text fields. */
  checks?: string;
  critique?: string;
}

export type LineStatus = "pending" | "alive" | "eliminated" | "no-output" | "duplicate";

export interface BracketLine {
  id: string;
  lineage: string;
  status: LineStatus;
  attempts: number;
  eliminations: number;
  cards: number;
  lostTo: string[];
  lastLoss: { match: string; upheldFatal: boolean } | null;
  /** The brief's `Approach:` angle. */
  approach?: string;
  /** The line's output before its diff: the rationale it gives. */
  rationale?: string;
  hasOutput: boolean;
  /** A workflow agent writing this line runs now. */
  writing?: { agentId: string; doing?: string };
  /** A workflow agent arguing this line's appeal runs now. */
  appealing?: { agentId: string; doing?: string };
}

export type MatchWorkRole = "attack" | "defend" | "other";

export interface BracketMatch {
  id: string;
  round: number;
  a: string | null;
  b: string | null;
  verdict: Verdict | null;
  winner: string | null;
  loser: string | null;
  notes: string[];
  signals: string[];
  appeal: string | null;
  jury?: { outcome?: string; reason?: string };
  /** A judge's verdict the engine has not recorded yet, with the winner the engine's rule gives it. */
  provisional?: { verdict: Verdict; winner: string | null; agentId: string; notes: string[] };
  /** A judge agent on this match runs now (label `judge:R1M3`). */
  judging?: { agentId: string; doing?: string };
  /** Any other agent on this match runs now: attacking or defending a side, or a label that only names the match. */
  working?: { role: MatchWorkRole; side?: "a" | "b"; agentId: string; doing?: string };
  /** The judge agent's report for a recorded verdict, when the session's workflow kept it. */
  report?: { checks?: string; critique?: string; agentId: string };
  /** What the match folder holds, as counts (never the text); absent when it holds none of the files. */
  exchange?: MatchExchange;
}

export type Severity = "FATAL" | "MAJOR" | "MINOR";

export interface SideExchange {
  /** Which of the side's files exist in matches/<id>/ (a link out of the bracket root does not). */
  files: { original: boolean; attacks: boolean; defence: boolean; revised: boolean; checks: boolean };
  /** Attacks this side took. null: no file yet on an open match, too large, or text without an `ATTACK n [SEV]` header. */
  attacks: Record<Severity, number> | null;
  /** This side's answers, `ATTACK n: CONCEDE|REBUT`; null as for attacks. */
  answers: { conceded: number; rebutted: number } | null;
  /** revised differs from original, line ends aside; null when either is missing or over the byte bound. */
  revisedDiffers: boolean | null;
  /** File modification times, ISO: when a file was last written, not when a step happened. */
  fileTimes: { attacks?: string; defence?: string; revised?: string };
}

export interface MatchExchange {
  a: SideExchange;
  b: SideExchange;
  /** verdict.json's file time, ISO, when present. */
  verdictFileTime?: string;
}

export interface BracketView {
  run: string;
  /** `agents/runtime/bracket/<run>`, relative to the session's cwd. */
  dir: string;
  /** The absolute folder the run was read from (one of the session's cwds): where its exchange files are read. */
  cwd?: string;
  taskTitle?: string;
  /** What a person calls the run: theirs, the agent's, the task's title, else the run id (src/run-names.ts). */
  name?: string;
  nameBy?: MetaBy | "task" | "id";
  /** Once a champion stands: what was chosen, in one line. */
  decision?: string;
  decisionBy?: MetaBy | "line" | "id";
  tier?: string;
  seed?: number;
  round: number;
  auditRate?: number;
  lines: BracketLine[];
  matches: BracketMatch[];
  log: string[];
  /** The one line left alive once no match is open: agent-config's `done`. */
  champion: string | null;
  phase: "generating" | "judging" | "appeals" | "advancing" | "done";
  updatedAt?: string;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Weighted points 0–100, as agent-config totals them. Pure. */
export function total(sc: Scores): number {
  let t = 0;
  for (const k of Object.keys(RUBRIC) as Criterion[]) t += (RUBRIC[k] * sc[k]) / 10;
  return Math.round(t * 100) / 100;
}

/** The winning side by agent-config's rule: an upheld FATAL loses, else points, a tie falls to the pick. Pure. */
export function decide(v: Verdict): { winner: "a" | "b"; notes: string[] } {
  const fa = v.fatal.a === "upheld";
  const fb = v.fatal.b === "upheld";
  if (fa !== fb) return { winner: fa ? "b" : "a", notes: ["upheld FATAL decides"] };
  const ta = total(v.a);
  const tb = total(v.b);
  if (ta === tb) return { winner: v.pick, notes: ["tie on points; pick decides"] };
  const byPoints = ta > tb ? "a" : "b";
  return { winner: byPoints, notes: byPoints !== v.pick ? [`pick ${v.pick} overruled by points (${ta} vs ${tb})`] : [] };
}

function scores(v: unknown): Scores | null {
  const o = obj(v);
  const out = {} as Scores;
  for (const k of Object.keys(RUBRIC) as Criterion[]) {
    const n = o[k];
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 10) return null;
    out[k] = n;
  }
  return out;
}

const fatalOf = (v: unknown): Fatal => (v === "upheld" || v === "rebutted" ? v : "none");

/** A verdict from the engine's file or a judge's return; null when its scores are not the rubric's. Pure. */
export function toVerdict(raw: unknown): Verdict | null {
  const o = obj(raw);
  const a = scores(o.a);
  const b = scores(o.b);
  if (!a || !b) return null;
  const f = obj(o.fatal);
  const v: Verdict = { a, b, fatal: { a: fatalOf(f.a), b: fatalOf(f.b) }, pick: o.pick === "b" ? "b" : "a" };
  const seat = obj(o.seat);
  if (Object.keys(seat).length) v.seat = { id: str(seat.id) || undefined, family: str(seat.family) || undefined, billing: str(seat.billing) || undefined };
  if (str(o.checks)) v.checks = str(o.checks).slice(0, 2000);
  if (str(o.critique)) v.critique = str(o.critique).slice(0, 3000);
  return v;
}

const LINE_STATUSES = new Set<LineStatus>(["pending", "alive", "eliminated", "no-output", "duplicate"]);

/** `bracket.json` as the view needs it, from its text; null when it is not a bracket state. Pure. */
export function parseBracket(text: string, run: string): BracketView | null {
  let s: Json;
  try {
    s = obj(JSON.parse(text));
  } catch {
    return null;
  }
  if (!Array.isArray(s.lines) || !Array.isArray(s.matches)) return null;
  const lines: BracketLine[] = arr(s.lines)
    .map(obj)
    .filter((l) => LINE_ID.test(str(l.id)))
    .map((l) => {
      const loss = obj(l.lastLoss);
      return {
        id: str(l.id),
        lineage: str(l.lineage) || str(l.id),
        status: LINE_STATUSES.has(str(l.status) as LineStatus) ? (str(l.status) as LineStatus) : "pending",
        attempts: num(l.attempts),
        eliminations: num(l.eliminations),
        cards: num(l.cards),
        lostTo: arr(l.lostTo).map(str).filter(Boolean),
        lastLoss: str(loss.match) ? { match: str(loss.match), upheldFatal: loss.upheldFatal === true } : null,
        hasOutput: false,
      };
    });
  const matches: BracketMatch[] = arr(s.matches)
    .map(obj)
    .filter((m) => str(m.id))
    .map((m) => {
      const out: BracketMatch = {
        id: str(m.id),
        round: num(m.round),
        a: strOrNull(m.a),
        b: strOrNull(m.b),
        verdict: m.verdict ? toVerdict(m.verdict) : null,
        winner: strOrNull(m.winner),
        loser: strOrNull(m.loser),
        notes: arr(m.notes).map(str).filter(Boolean),
        signals: arr(m.signals).map(str).filter(Boolean),
        appeal: strOrNull(m.appeal),
      };
      const jury = obj(m.jury);
      if (Object.keys(jury).length) out.jury = { outcome: str(jury.outcome) || undefined, reason: str(jury.reason).slice(0, 600) || undefined };
      return out;
    });
  const view: BracketView = {
    run,
    dir: path.posix.join("agents", "runtime", "bracket", run),
    round: num(s.round),
    lines,
    matches,
    log: arr(s.log).map(str).filter(Boolean).slice(-LOG_KEEP),
    champion: null,
    phase: "judging",
  };
  if (str(s.tier)) view.tier = str(s.tier);
  if (typeof s.seed === "number") view.seed = s.seed;
  if (typeof s.auditRate === "number") view.auditRate = s.auditRate;
  view.phase = phaseOf(view);
  const alive = lines.filter((l) => l.status === "alive");
  if (view.phase === "done" && alive.length === 1) view.champion = alive[0].id;
  return view;
}

const NO_OUTPUT = /^[\s#*>_`-]*NO OUTPUT\b/i;
const ATTACK_HEAD = /^[ \t#*>_-]*ATTACK\s+(\d+)\s*\[\s*(FATAL|MAJOR|MINOR)\s*\]/gim;
/** Every answer line of a defence file: the shared rule (src/exchange-rule.ts), line by line. */
const ANSWER_HEAD = new RegExp(ANSWER_LINE.source, "gim");

/** Nothing was raised: an empty file or one that says NO OUTPUT (agent-config's own wording). Pure. */
const saysNothing = (text: string) => text.trim() === "" || NO_OUTPUT.test(text.trimStart());

/** The attacks in an `attacks-on-<side>.md`, one per attack number, by severity; null for text with no header. CRLF-tolerant. Pure. */
export function parseAttacks(text: string): Record<Severity, number> | null {
  const out: Record<Severity, number> = { FATAL: 0, MAJOR: 0, MINOR: 0 };
  if (saysNothing(text)) return out;
  const seen = new Set<string>();
  for (const m of text.replace(/\r\n?/g, "\n").matchAll(ATTACK_HEAD)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    out[m[2].toUpperCase() as Severity]++;
  }
  return seen.size ? out : null;
}

/** The answers in a `defence-<side>.md`, one per attack number; null for text with no `ATTACK n: CONCEDE|REBUT` line. CRLF-tolerant. Pure. */
export function parseAnswers(text: string): { conceded: number; rebutted: number } | null {
  const out = { conceded: 0, rebutted: 0 };
  if (saysNothing(text)) return out;
  const seen = new Set<string>();
  for (const m of text.replace(/\r\n?/g, "\n").matchAll(ANSWER_HEAD)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    if (m[2].toUpperCase() === "CONCEDE") out.conceded++;
    else out.rebutted++;
  }
  return seen.size ? out : null;
}

/** What the engine's `next` would do now, as a phase name. Pure. */
export function phaseOf(v: Pick<BracketView, "lines" | "matches" | "round">): BracketView["phase"] {
  if (v.lines.some((l) => l.status === "pending")) return "generating";
  const current = v.matches.filter((m) => m.round === v.round);
  if (current.some((m) => m.winner === null)) return "judging";
  if (current.some((m) => m.appeal === "open")) return "appeals";
  return v.lines.filter((l) => l.status === "alive").length <= 1 && v.round > 0 ? "done" : "advancing";
}

/** A brief's `Approach:` angle: the text after it, up to the next heading. Pure. */
export function approachOf(brief: string): string | undefined {
  const m = /^Approach:\s*([\s\S]*?)(?=^#|$(?![\s\S]))/m.exec(brief);
  const text = m?.[1].replace(/^\s*-\s*/gm, "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 400) : undefined;
}

/** A line output's rationale: everything before its first fenced block, without the title. Pure. */
export function rationaleOf(output: string): string | undefined {
  const fence = output.search(/^```/m);
  const head = (fence < 0 ? output : output.slice(0, fence)).replace(/^#.*$/m, "").trim();
  return head ? head.slice(0, RATIONALE_MAX) : undefined;
}

/** Match id and line id named in a workflow label ("judge:R1M3", "line:L004"). Pure. */
export function labelIds(label: string): { match?: string; line?: string } {
  return { match: /\bR\d+M\d+\b/.exec(label)?.[0], line: /\bL\d{1,4}\b/.exec(label)?.[0] };
}

/**
 * The role a label gives its agent on a match: `judge:R1M3`, `attack-a:R1M3`, `defend-b:R1M3`; any other label naming
 * a match is "other" (`judgement-notes:R1M3`, a bare `attack:R1M3`). `side` is the side the label names. Pure.
 */
export function matchRole(label: string): { role: "judge" | MatchWorkRole; side?: "a" | "b" } {
  // Exactly a role agent-config briefs (bracket/roles.ts MatchBriefs), then one of `:` `-` `_` or a space, then the match id.
  const m = /(?:^|[^a-z0-9])(judge|attack-[ab]|defend-[ab])[:\-_ ]\s*R\d+M\d+\b/i.exec(label);
  if (!m) return { role: "other" };
  const [role, side] = m[1].toLowerCase().split("-") as ["judge" | "attack" | "defend", ("a" | "b")?];
  return side ? { role, side } : { role };
}

/**
 * Lay the session's workflow agents over the engine's state: a running judge
 * marks its match (an attacker, a defender or any other agent that names it is marked apart), a judge's return on an unrecorded match becomes a
 * provisional verdict, a running line writer marks its line. The newest run
 * wins for a label. Pure.
 */
export function overlay(view: BracketView, runs: readonly WorkflowRun[]): BracketView {
  const matches = new Map(view.matches.map((m) => [m.id, m]));
  const lines = new Map(view.lines.map((l) => [l.id, l]));
  for (const run of runs) {
    for (const a of run.agents) {
      const { match, line } = labelIds(a.label);
      const m = match ? matches.get(match) : undefined;
      if (m) {
        const { role, side } = matchRole(a.label);
        if (a.state === "running") {
          const who = { agentId: a.agentId, ...(a.doing ? { doing: a.doing } : {}) };
          if (role === "judge") m.judging = who;
          else m.working = { role, ...(side ? { side } : {}), ...who };
        }
        const v = a.state === "done" && role === "judge" ? toVerdict(a.result) : null;
        if (v && m.verdict === null && m.a && m.b) {
          const d = decide(v);
          m.provisional = { verdict: v, winner: d.winner === "a" ? m.a : m.b, agentId: a.agentId, notes: d.notes };
          delete m.judging;
        } else if (v && m.verdict) {
          m.report = { agentId: a.agentId, ...(v.checks ? { checks: v.checks } : {}), ...(v.critique ? { critique: v.critique } : {}) };
        }
        continue;
      }
      const l = line && !match ? lines.get(line) : undefined;
      if (!l || a.state !== "running") continue;
      const what = `${a.label} ${a.phase ?? ""}`;
      const who = { agentId: a.agentId, ...(a.doing ? { doing: a.doing } : {}) };
      if (/appeal/i.test(what)) l.appealing = who;
      else if (/line|gen|write/i.test(what)) l.writing = who;
    }
  }
  return view;
}

function readIn(root: string, file: string, max: number): ReturnType<typeof readConfined> {
  return readConfined(root, file, max);
}

/** `<cwd>/agents/runtime/bracket`, links resolved; null when there is none. */
export function bracketRoot(cwd: string): string | null {
  try {
    const root = fs.realpathSync.native(path.join(cwd, "agents", "runtime", "bracket"));
    return fs.statSync(root).isDirectory() ? root : null;
  } catch {
    return null;
  }
}

/** The run names under a bracket root: plain names whose folder holds a `bracket.json`. */
export function bracketRuns(root: string): string[] {
  try {
    return fs
      .readdirSync(root)
      .filter((n) => RUN_NAME.test(n) && fs.existsSync(path.join(root, n, "bracket.json")))
      .sort();
  } catch {
    return [];
  }
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * One file of a match folder, read only when its real path stays inside that very folder
 * (`<root>/<run>/matches/<match>/`, no link on the way): a link to another match's file — an open match's,
 * from a finished one — or out of the bracket root reads nothing.
 */
function readInMatch(folder: string, name: string, max: number): ReturnType<typeof readConfined> {
  return readConfined(folder, path.join(folder, name), max);
}

/** One side of a match exchange from its folder: reads confined to the match's own folder and bounded; counts only. */
function sideExchange(folder: string, side: "a" | "b", recorded: boolean): SideExchange {
  const read = (name: string) => readInMatch(folder, name, TEXT_BYTES);
  const whole = (r: ReturnType<typeof read>) => (r && r.size <= TEXT_BYTES ? r.text : null);
  const original = read(`original-${side}.md`);
  const attacks = read(`attacks-on-${side}.md`);
  const defence = read(`defence-${side}.md`);
  const revised = read(`revised-${side}.md`);
  const checks = readInMatch(folder, `checks-${side}.txt`, 0);
  // agent-config: a missing attacks or defence file means nothing was raised — known only once the match is recorded.
  const count = <T>(r: ReturnType<typeof read>, parse: (t: string) => T | null): T | null => {
    if (!r) return recorded ? parse("") : null;
    const text = whole(r);
    return text === null ? null : parse(text);
  };
  const o = whole(original);
  const v = whole(revised);
  const fileTimes: SideExchange["fileTimes"] = {};
  if (attacks) fileTimes.attacks = iso(attacks.mtimeMs);
  if (defence) fileTimes.defence = iso(defence.mtimeMs);
  if (revised) fileTimes.revised = iso(revised.mtimeMs);
  return {
    files: { original: !!original, attacks: !!attacks, defence: !!defence, revised: !!revised, checks: !!checks },
    attacks: count(attacks, parseAttacks),
    answers: count(defence, parseAnswers),
    revisedDiffers: o === null || v === null ? null : o.replace(/\r\n?/g, "\n") !== v.replace(/\r\n?/g, "\n"),
    fileTimes,
  };
}

/** A match's exchange from `matches/<id>/`; undefined when the folder holds none of its files. */
function matchExchange(dir: string, m: BracketMatch): MatchExchange | undefined {
  if (!MATCH_ID.test(m.id)) return undefined;
  const folder = path.join(dir, "matches", m.id);
  try {
    if (!fs.statSync(folder).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const recorded = m.verdict !== null;
  const a = sideExchange(folder, "a", recorded);
  const b = sideExchange(folder, "b", recorded);
  const verdict = readInMatch(folder, "verdict.json", 0);
  const any = (s: SideExchange) => Object.values(s.files).some(Boolean);
  if (!any(a) && !any(b) && !verdict) return undefined;
  return { a, b, ...(verdict ? { verdictFileTime: iso(verdict.mtimeMs) } : {}) };
}

/**
 * One run, read from disk and laid over the session's workflow runs; null when it cannot be read.
 * `exchange: false` skips the match folders (the session list needs only the run's state).
 */
export function readBracket(cwd: string, run: string, runs: readonly WorkflowRun[] = [], opts: { exchange?: boolean } = {}): BracketView | null {
  const root = bracketRoot(cwd);
  if (!root || !RUN_NAME.test(run)) return null;
  const dir = path.join(root, run);
  const state = readIn(root, path.join(dir, "bracket.json"), STATE_BYTES);
  if (!state) return null;
  const view = parseBracket(state.text, run);
  if (!view) return null;
  view.updatedAt = new Date(state.mtimeMs).toISOString();
  view.cwd = path.resolve(cwd);
  const task = readIn(root, path.join(dir, "task.md"), 8 * 1024)?.text ?? "";
  const title = /^#\s+(?:Task:\s*)?(.+)$/m.exec(task)?.[1]?.trim();
  if (title) view.taskTitle = title.slice(0, 200);
  for (const l of view.lines) {
    const brief = readIn(root, path.join(dir, "briefs", `${l.id}.md`), 16 * 1024)?.text;
    const approach = brief ? approachOf(brief) : undefined;
    if (approach) l.approach = approach;
    const out = readIn(root, path.join(dir, "lines", `${l.id}.md`), TEXT_BYTES);
    l.hasOutput = !!out && out.size > 0;
    const rationale = out ? rationaleOf(out.text) : undefined;
    if (rationale) l.rationale = rationale;
  }
  const names = resolveNames(parseRunMeta(readIn(root, path.join(dir, META_FILE), META_BYTES)?.text), {
    run,
    taskTitle: view.taskTitle,
    champion: view.champion,
    championHeading: view.champion && LINE_ID.test(view.champion) ? headingOf(readIn(root, path.join(dir, "lines", `${view.champion}.md`), TEXT_BYTES)?.text) : undefined,
  });
  Object.assign(view, names);
  if (opts.exchange !== false)
    for (const m of view.matches) {
      const x = matchExchange(dir, m);
      if (x) m.exchange = x;
    }
  return overlay(view, runs);
}

/**
 * Set or clear a run's name or decision in its `name.json`. Only an existing run (a folder with `bracket.json`)
 * inside the bracket root; returns the error instead of throwing.
 */
export function setRunName(cwd: string, run: string, field: RunField, text: string, by: MetaBy, force = false): { ok: true } | { ok: false; error: string } {
  const root = bracketRoot(cwd);
  if (!root) return { ok: false, error: `no agents/runtime/bracket in ${cwd}` };
  if (!RUN_NAME.test(run)) return { ok: false, error: `${run} is not a run id` };
  const dir = path.join(root, run);
  const state = readIn(root, path.join(dir, "bracket.json"), STATE_BYTES);
  if (!state) return { ok: false, error: `no arena ${run} in ${cwd}` };
  const champion = parseBracket(state.text, run)?.champion ?? null;
  const r = setRunField(parseRunMeta(readIn(root, path.join(dir, META_FILE), META_BYTES)?.text), field, text, by, new Date().toISOString(), { force, champion });
  if (r.error) return { ok: false, error: r.error };
  try {
    writeRunMeta(dir, r.meta);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** A line's full output file, for the detail drawer; null when the line or file is not readable. */
export function readLineOutput(cwd: string, run: string, line: string): string | null {
  const root = bracketRoot(cwd);
  if (!root || !RUN_NAME.test(run) || !LINE_ID.test(line)) return null;
  return readIn(root, path.join(root, run, "lines", `${line}.md`), TEXT_BYTES)?.text ?? null;
}

/**
 * One file of a match exchange, whole, or null: a name outside the fixed set, a match id or run that is not
 * plain, a file that is missing, resolves outside that match's own folder (a link to another match's file or out
 * of the bracket root), or is over the byte bound.
 */
export function readExchangeFile(cwd: string, run: string, match: string, name: string): string | null {
  const root = bracketRoot(cwd);
  if (!root || !RUN_NAME.test(run) || run === "." || run === ".." || !MATCH_ID.test(match)) return null;
  if (!(EXCHANGE_FILES as readonly string[]).includes(name)) return null;
  const r = readInMatch(path.join(root, run, "matches", match), name, TEXT_BYTES);
  return r && r.size <= TEXT_BYTES ? r.text : null;
}

/**
 * `workflows --exchange`: one exchange file, but only of a match whose verdict the engine has recorded.
 * Any agent session on the machine can run the CLI, so an open match's attacks, answers and revisions never
 * leave through it (the app reads those by its main window's own command).
 */
export function recordedExchangeFile(cwd: string, run: string, match: string, name: string): { ok: true; text: string } | { ok: false; error: string } {
  if (!(EXCHANGE_FILES as readonly string[]).includes(name)) return { ok: false, error: `${name} is not an exchange file (${EXCHANGE_FILES.join(", ")})` };
  if (!RUN_NAME.test(run) || run === "." || run === "..") return { ok: false, error: `${run} is not a run id` };
  if (!MATCH_ID.test(match)) return { ok: false, error: `${match} is not a match id` };
  const root = bracketRoot(cwd);
  const state = root ? readIn(root, path.join(root, run, "bracket.json"), STATE_BYTES) : null;
  const view = state ? parseBracket(state.text, run) : null;
  if (!view) return { ok: false, error: `no arena ${run} in ${cwd}` };
  const m = view.matches.find((x) => x.id === match);
  if (!m) return { ok: false, error: `no match ${match} in ${run}` };
  if (m.verdict === null) return { ok: false, error: `${run}/${match}: match still open; its exchange is shown in the app only` };
  const text = readExchangeFile(cwd, run, match, name);
  return text === null ? { ok: false, error: `no readable ${name} in ${run}/${match}` } : { ok: true, text };
}
