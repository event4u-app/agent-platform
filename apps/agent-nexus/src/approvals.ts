/**
 * The owner card of one approval request (roadmap
 * road-to-one-harness-under-every-product.md, steps 4.1, 4.6, 8.4): what the
 * harness says about an action before the person decides. Pure: every fact is
 * passed in; the store and the interposer around the bridges are in
 * approvals-record.ts.
 *
 * Recording only (4.1): nothing here answers, delays or changes an approval.
 * The `shadow` verdict is what the gate would have said; it decides nothing.
 */

import {
  checkQuote,
  classify,
  computeLoss,
  decide,
  inside,
  type Classification,
  type EffectClass,
  type Loss,
  type QuoteResult,
  type StatementClass,
  type Taint,
  type Target,
  type VerdictKind,
  type Verb,
} from "./vendor/harness/index.js";

// The typed reach (road-to-parts-that-say-what-they-can-do 3.1) lives with the event model; re-exported for the card.
import type { Reach } from "./timeline/events.js";
import type { BrowserCard } from "./browser-gate.js";
export type { BrowserCard } from "./browser-gate.js";
export { REACHES, type Reach } from "./timeline/events.js";
export { claudeReach } from "./timeline/claude.js";

/** How a turn reached the agent (8.4; Nexus Voice D7). Absent on a turn: typed. */
export const INPUT_MODES = ["typed", "voice", "remote", "mcp"] as const;
export type InputMode = (typeof INPUT_MODES)[number];
export interface TurnInput {
  mode: InputMode;
  /** The person saw the text on screen before it was sent (a voice transcript they read). */
  seen: boolean;
}

/** One owner turn as the interposer saw it; `input` absent: typed. */
export interface OwnerTurn {
  text: string;
  input?: TurnInput;
  /** User text the agent echoed or replayed that Agent Nexus did not send in this run: never the owner's typed words. */
  echoed?: true;
}

/** What makes the card doubtful; each is shown in words on the card. */
export const DOUBTS = ["tainted", "suspected", "target-unknown", "target-production", "loss-not-computed", "unknown-shape", "no-quote", "quote-not-owner", "quote-not-typed"] as const;
export type Doubt = (typeof DOUBTS)[number];

/** Loss in numbers, never file names (the card and the record hold counts only). */
export interface LossCount {
  untracked: number;
  modified: number;
  orphanedCommits: number;
  stashEntries: number;
  planDestroy: number;
  statement: StatementClass | null;
  outward: boolean;
}

/** none: nothing is lost; computed: see `loss`; computing: a lookup runs; not-computed: nobody could say. */
export type LossState = "none" | "computed" | "computing" | "not-computed";

export interface CardQuote {
  text: string;
  found: boolean;
  /** Why it does not count, when it does not. */
  reason?: string;
  /** The way the turn holding it arrived, when that is why it does not count. */
  mode?: InputMode;
  /** The turn holding it was echoed or replayed by the agent, not sent from Agent Nexus. */
  echoed?: true;
}

export interface OwnerCard {
  tool: string;
  summary: string;
  verbs: Verb[];
  class: EffectClass;
  /** Where it lands and how that was resolved (`target.source`). */
  target: Target;
  loss: LossCount | null;
  lossState: LossState;
  undoable: "yes" | "no" | "unknown";
  quote: CardQuote | null;
  doubt: Doubt[];
  reach: Reach | null;
  /** What the gate would say; recorded, never acted on (4.1 is recording only). */
  shadow: VerdictKind;
  /**
   * A browser tool call: the browser gate's decision with leg, landing origin and
   * class (browser roadmap Phase 4); set by the interposer, never by `ownerCard`.
   * The window shows `openUncertain` on the card (gui/src/v3/owner-card.tsx, 4.4); the rest is data only.
   */
  browser?: BrowserCard;
}

// ---- quote (8.4, D8) ----

/** Whether a turn counts as the owner's own words for an action of class `cls`. */
export function countsAsOwner(input: TurnInput | undefined, cls: EffectClass): boolean {
  if (cls !== "C" && cls !== "R") return true;
  if (!input || input.mode === "typed") return true;
  return input.mode === "voice" && input.seen;
}

export interface OwnerQuoteResult extends QuoteResult {
  /** Set when the text stands in a turn that does not count (voice unseen, remote, MCP). */
  mode?: InputMode;
  /** Set when the text stands only in a turn the agent echoed or replayed. */
  echoed?: true;
}

const counts = (t: OwnerTurn, cls: EffectClass): boolean => (cls !== "C" && cls !== "R") || (!t.echoed && countsAsOwner(t.input, cls));

/**
 * The harness quote check over owner turns, with the turns the owner did not
 * type left out for class C (8.4): a voice turn not seen on screen, any remote
 * and any MCP turn is not an owner quote. The package's `checkQuote` treats
 * every owner message as typed, so the filter runs here before it.
 */
export function checkOwnerQuote(quote: string, turns: readonly OwnerTurn[], cls: EffectClass): OwnerQuoteResult {
  const counted = turns.filter((t) => counts(t, cls));
  const r = checkQuote(quote, counted.map((t) => ({ role: "owner" as const, text: t.text })));
  if (r.found || counted.length === turns.length) return r.found ? { ...r, message: turns.indexOf(counted[r.message!]!) } : r;
  const left = turns.filter((t) => !counts(t, cls));
  const other = checkQuote(quote, left.map((t) => ({ role: "owner" as const, text: t.text })));
  if (!other.found) return r;
  const hit = left[other.message!]!;
  if (hit.echoed) return { found: false, source: null, echoed: true, reason: "the sentence was not sent from Agent Nexus: the agent echoed or replayed it" };
  const mode = hit.input!.mode;
  return { found: false, source: null, mode, reason: mode === "voice" ? "the sentence was spoken and not seen on screen" : `the sentence arrived by ${mode}, not typed by the owner` };
}

// ---- the card ----

export interface CardInput {
  tool: string;
  summary: string;
  input: Record<string, unknown>;
  /** The project the session runs in. */
  cwd: string;
  /**
   * The other checkouts the session reaches (projects 2.4, J7): from its launch
   * record, never from the project's members. A path inside one is inside.
   */
  roots?: readonly string[];
  reach: Reach | null;
  taint?: Taint;
  /** The sentence the agent restated with `agent-config intend --quote` in this turn, if any. */
  quote?: string;
  turns?: readonly OwnerTurn[];
  /** Loss facts read by the host; absent: the card says whether a lookup is worth it. */
  loss?: Loss;
  /** A lookup failed: say "not computed" rather than "computing". */
  lossFailed?: boolean;
}

const count = (l: Loss): LossCount => ({
  untracked: l.untracked.length,
  modified: l.modified.length,
  orphanedCommits: l.orphanedCommits.length,
  stashEntries: l.stashEntries,
  planDestroy: l.planDestroy,
  statement: l.statement,
  outward: l.outward,
});

/** Git subcommands whose loss `git status` alone tells. */
const STATUS_GIT = new Set(["git reset", "git clean", "git checkout", "git restore", "git switch", "git rm"]);

/** The repo-relative paths whose status tells the loss of `c`; null when status cannot tell it; [] for the whole tree. */
/**
 * One spelling for a path on every platform: forward slashes and an upper-case
 * drive letter. A Windows short name (RUNNER~1) or a symlinked folder (/var on
 * macOS) is resolved first by the caller ({@link realFolder}); here only the
 * spelling is made comparable with what git prints.
 */
export function canonicalPath(p: string): string {
  const s = p.replace(/\\/g, "/").replace(/^([a-z]):/, (_m, d: string) => `${d.toUpperCase()}:`);
  return s.length > 1 ? s.replace(/\/+$/, "") : s;
}

/** The real folder behind a short name or a symlink, as git sees it; the input when it cannot be resolved. */
export function realFolder(p: string, realpath: (p: string) => string): string {
  try {
    return canonicalPath(realpath(p));
  } catch {
    return canonicalPath(p);
  }
}

export function statusPaths(c: Pick<Classification, "effects" | "reasons" | "class">, top: string): string[] | null {
  if (c.class !== "C" || !c.reasons.some((r) => /not computed$/.test(r))) return null;
  const out: string[] = [];
  for (const e of c.effects) {
    if (e.verb !== "delete") continue;
    if (STATUS_GIT.has(e.object)) return [];
    const obj = canonicalPath(e.object);
    const root = canonicalPath(top);
    if (!/^(?:[A-Z]:)?\//.test(obj)) return null;
    const rel = obj === root ? "." : obj.startsWith(`${root}/`) ? obj.slice(root.length + 1) : null;
    if (rel === null) return null;
    out.push(rel);
  }
  return out.length ? out : null;
}

/** Whether a loss lookup through `git status` could answer this classification. */
export const lossLookupWorth = (c: Pick<Classification, "effects" | "reasons" | "class">, cwd: string): boolean => statusPaths(c, cwd) !== null;

/** The classification of one approval request. Pure; fast enough to run before the request is shown (4.1 test). */
export function classifyRequest(i: Pick<CardInput, "tool" | "input" | "cwd" | "loss" | "roots">): Classification {
  return classify({ tool: i.tool, input: i.input }, { project: i.cwd, cwd: i.cwd, ...(i.roots?.length ? { roots: [...i.roots] } : {}), ...(i.loss ? { loss: i.loss } : {}) });
}

/**
 * The checkout whose `git status` tells the loss of `c` (J7: the affected
 * checkout, not the start folder): the start folder or the one reached root
 * every delete lands in; null when the deletes span several (no single status
 * tells it, so the loss stays not computed). Pure.
 */
export function lossFolder(c: Pick<Classification, "effects">, cwd: string, roots: readonly string[] = []): string | null {
  const all = [cwd, ...roots];
  const homes = new Set<string>();
  for (const e of c.effects) {
    if (e.verb !== "delete") continue;
    if (STATUS_GIT.has(e.object)) {
      homes.add(cwd);
      continue;
    }
    const obj = canonicalPath(e.object);
    const hit = all
      .map((r) => canonicalPath(r))
      .filter((r) => obj === r || obj.startsWith(`${r}/`))
      .sort((a, b) => b.length - a.length)[0];
    if (!hit) return null;
    homes.add(all.find((r) => canonicalPath(r) === hit)!);
  }
  if (homes.size > 1) return null;
  return [...homes][0] ?? cwd;
}

/** The owner card for one approval request. Pure. */
export function ownerCard(i: CardInput): OwnerCard {
  const c = classifyRequest(i);
  const lossDependent = c.reasons.some((r) => /not computed$/.test(r));
  let state: LossState;
  if (c.loss) state = "computed";
  else if (i.loss) state = "none";
  else if (lossDependent) {
    const folder = lossFolder(c, i.cwd, i.roots);
    state = !i.lossFailed && folder !== null && lossLookupWorth(c, folder) ? "computing" : "not-computed";
  }
  // "none" for a C or R nobody read facts for would claim a fact.
  else state = c.class === "C" || c.class === "R" ? "not-computed" : "none";
  const taint = i.taint ?? "clean";
  let quote: CardQuote | null = null;
  let quoteResult: OwnerQuoteResult | undefined;
  if (i.quote) {
    quoteResult = checkOwnerQuote(i.quote, i.turns ?? [], c.class);
    quote = { text: i.quote, found: quoteResult.found, ...(quoteResult.reason && !quoteResult.found ? { reason: quoteResult.reason } : {}), ...(quoteResult.mode ? { mode: quoteResult.mode } : {}), ...(quoteResult.echoed ? { echoed: true as const } : {}) };
  }
  const remote = c.effects.some((e) => e.verb !== "read" && (e.target === "production" || e.target === "unknown"));
  const outward = c.effects.some((e) => e.outward);
  const undoable: OwnerCard["undoable"] =
    c.class === "A" ? "yes" : c.class === "R" || outward || remote || c.loss ? "no" : c.class === "B" ? "yes" : state === "not-computed" || state === "computing" ? "unknown" : "no";
  const doubt: Doubt[] = [];
  if (taint === "tainted") doubt.push("tainted");
  if (taint === "suspected") doubt.push("suspected");
  if (c.target.class === "unknown") doubt.push("target-unknown");
  if (c.target.class === "production") doubt.push("target-production");
  if (state === "not-computed" && c.class === "C") doubt.push("loss-not-computed");
  if (c.reasons.some((r) => /unknown/.test(r))) doubt.push("unknown-shape");
  if (c.class === "C" && !c.lossOnly) {
    if (!quote) doubt.push("no-quote");
    else if (!quote.found) doubt.push(quote.mode || quote.echoed ? "quote-not-typed" : "quote-not-owner");
  }
  const shadow = decide({ classification: c, taint, ...(quoteResult ? { quote: { found: quoteResult.found, reason: quoteResult.reason } } : {}) }).verdict;
  return {
    tool: i.tool,
    summary: i.summary,
    verbs: [...new Set(c.effects.map((e) => e.verb))],
    class: c.class,
    target: c.target,
    loss: c.loss ? count(c.loss) : null,
    lossState: state,
    undoable,
    quote,
    doubt,
    reach: i.reach,
    shadow,
  };
}

/** One entry of `git status --porcelain=v1 -z`: the two status letters and the path, unquoted. */
export interface StatusEntry {
  code: string;
  path: string;
}

const STATUS_CODE = /^[ MTADRCU?!]{2}$/;

/**
 * `git status --porcelain=v1 -z` output: NUL-separated, names never quoted; a
 * rename or copy is followed by its origin, which is skipped. Throws on
 * anything else, so a caller never reads a half-understood status as "no loss". Pure.
 */
export function parseStatusZ(out: string): StatusEntry[] {
  const parts = out.split("\0");
  if (parts.at(-1) === "") parts.pop();
  const entries: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const code = p.slice(0, 2);
    if (p.length < 4 || p[2] !== " " || !STATUS_CODE.test(code)) throw new Error("git status: an entry that does not parse");
    entries.push({ code, path: p.slice(3) });
    if (/[RC]/.test(code)) {
      if (i + 1 >= parts.length) throw new Error("git status: a rename without its origin");
      i++;
    }
  }
  return entries;
}

const LOSING = /[MARCTU]/;

/**
 * The loss of a status-tellable action from `git status --porcelain=v1 -z
 * --untracked-files=all --ignored` output. An ignored file under the target is
 * a loss like an untracked one: git cannot bring it back. Throws when the
 * output does not parse. Pure.
 */
export function lossFromStatus(paths: string[], out: string): Loss {
  const dirs = paths.map((d) => d.replace(/^\.\/|\/$/g, ""));
  const under = (p: string) => !dirs.length || dirs.some((d) => d === "." || inside(p, d));
  // An ignored folder listed whole (`build/`) holding the target: the target's files are ignored too.
  const holds = (p: string) => p.endsWith("/") && dirs.some((d) => d !== "." && inside(d, p.slice(0, -1)));
  const untracked: string[] = [];
  const modified: string[] = [];
  for (const e of parseStatusZ(out)) {
    const file = e.path.replace(/\/$/, "");
    if (e.code === "??" || e.code === "!!") {
      if (under(file) || (e.code === "!!" && holds(e.path))) untracked.push(file);
    } else if (under(file) && (LOSING.test(e.code[0]!) || /[MTU]/.test(e.code[1]!))) modified.push(file);
  }
  return { ...computeLoss({}), untracked, modified };
}

/** The sentence of the last `agent-config intend … --quote "…"` in a shell command, if any. Pure. */
export function intendQuote(command: string): string | null {
  if (!/\bagent-config\s+intend\b/.test(command)) return null;
  const m = /--quote(?:=|\s+)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/.exec(command);
  if (!m) return null;
  return m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : (m[2] ?? m[3] ?? null);
}
