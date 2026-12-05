// Generated from packages/agent-core by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * Session refs (road-to-one-session-behind-every-door Phase 2, S-D5): a session
 * is named by `last` (the newest of this folder), a unique id prefix, or its
 * title. More than one match is a numbered list and a refusal, never a guess;
 * `last` is taken only at the keyboard. Pure: the host gathers the sessions
 * (Agent Nexus: src/commands/session-ref.ts) and says whether a person is at
 * the keyboard.
 */

/** What the continue decision reads of an input lease (Agent Nexus: src/host/lease.ts). */
export interface LeaseFacts {
  holder: { id: string; kind: string };
  acquiredAt: string;
}

export interface RefCandidate {
  /** ADR-007 key: provider/account/sessionId. */
  key: string;
  provider: string;
  account: string;
  sessionId: string;
  /** The folder the session works in, when known. */
  cwd: string | null;
  title: string | null;
  /** Last activity, epoch ms. */
  activeMs: number;
  /** Agent Nexus hosts it (its tmux host). */
  hosted?: boolean;
}

export interface RefContext {
  /** This folder, spelled as the candidates' `cwd` is. */
  folder: string;
  /** A person types here (stdin is a terminal). */
  interactive: boolean;
}

export type RefResult =
  /** Leave the argument as typed: the command has its own rule for it. */
  | { kind: "pass" }
  /** One session; several entries only when one id sits in several accounts (shared history). Newest first. */
  | { kind: "match"; matches: RefCandidate[] }
  | { kind: "ambiguous"; matches: RefCandidate[] }
  | { kind: "none"; reason: string }
  | { kind: "refused"; reason: string };

const FULL_KEY = /^(claude|codex|antigravity)\/[^/]+\/[^/]+$/;

/** A full ADR-007 key names its session already: no lookup needed. */
export const isFullKey = (ref: string): boolean => FULL_KEY.test(ref);
const ID_SHAPE = /^[A-Za-z0-9-]{4,64}$/;

const newestFirst = (a: RefCandidate, b: RefCandidate) => b.activeMs - a.activeMs;

/** The sessions of `folder`, newest first. */
export function folderSessions(cands: readonly RefCandidate[], folder: string): RefCandidate[] {
  return cands.filter((c) => c.cwd === folder).sort(newestFirst);
}

/** One session (one id), several sessions, or none. */
function judge(matches: RefCandidate[]): RefResult | null {
  if (matches.length === 0) return null;
  const sorted = [...matches].sort(newestFirst);
  return new Set(sorted.map((m) => m.sessionId)).size === 1 ? { kind: "match", matches: sorted } : { kind: "ambiguous", matches: sorted };
}

export function resolveRef(ref: string, cands: readonly RefCandidate[], ctx: RefContext): RefResult {
  if (ref === "last") {
    if (!ctx.interactive) {
      return { kind: "refused", reason: "`last` is taken only at the keyboard; a script names the session by its id or key (agent-nexus sessions --json lists them)" };
    }
    const newest = folderSessions(cands, ctx.folder)[0];
    return newest ? { kind: "match", matches: [newest] } : { kind: "none", reason: `no session has run in ${ctx.folder} yet` };
  }
  if (FULL_KEY.test(ref)) return { kind: "pass" };
  if (ID_SHAPE.test(ref)) {
    const lower = ref.toLowerCase();
    const byId = judge(cands.filter((c) => c.sessionId.toLowerCase() === lower)) ?? judge(cands.filter((c) => c.sessionId.toLowerCase().startsWith(lower)));
    if (byId) return byId;
  }
  const want = ref.trim().toLowerCase();
  if (want) {
    const titled = cands.filter((c) => c.title);
    const byTitle = judge(titled.filter((c) => c.title!.toLowerCase() === want)) ?? judge(titled.filter((c) => c.title!.toLowerCase().includes(want)));
    if (byTitle) return byTitle;
  }
  // Nothing matches: the command's own rule speaks — the vault may know an id, and
  // its validator refuses a malformed one (a traversal id never reaches the disk).
  return { kind: "pass" };
}

function ago(ms: number, now: number): string {
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** Numbered lines, newest first: key, title, folder, last activity. */
export function numberedList(matches: readonly RefCandidate[], now = Date.now()): string {
  return matches.map((m, i) => `  ${i + 1}. ${m.key}${m.title ? `  ${m.title}` : ""}${m.cwd ? `  ${m.cwd}` : ""}  ${ago(m.activeMs, now)}`).join("\n");
}

/** What an ambiguous ref prints before the command refuses. */
export function ambiguousText(ref: string, matches: readonly RefCandidate[], now = Date.now()): string {
  return `"${ref}" matches ${matches.length} sessions; name one by its id or key:\n${numberedList(matches, now)}`;
}

/** The picker's answer: a number in range, else null. */
export function pickFrom<T>(list: readonly T[], answer: string): T | null {
  const t = answer.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= list.length ? list[n - 1]! : null;
}

export interface RunningFacts {
  /** Agent Nexus hosts it and its program is alive. */
  hostedAlive: boolean;
  /** Its input lease, if any. */
  lease: LeaseFacts | null;
  leaseStale: boolean;
  /** A live process of the provider names this session (outside Agent Nexus). */
  livePid: number | null;
}

export type ContinueAction = { do: "attach" } | { do: "start" } | { do: "refuse"; reason: string };

/**
 * Already running → attach, never a second start (2.4). A chat holds its
 * session for good (OQ-S4 answered never, ADR-009): refused with its holder
 * named; the terminal takes the session between turns, once the chat closes.
 */
export function continueAction(key: string, f: RunningFacts): ContinueAction {
  if (f.lease && !f.leaseStale && f.lease.holder.id.startsWith("bridge:")) {
    return {
      do: "refuse",
      reason: `${key} is open in the chat window of Agent Nexus (held by ${f.lease.holder.kind} ${f.lease.holder.id} since ${f.lease.acquiredAt}); a chat keeps its session, so it continues here between turns, once that chat is closed`,
    };
  }
  if (f.hostedAlive) return { do: "attach" };
  if (f.livePid !== null) {
    return { do: "refuse", reason: `${key} runs in another terminal (pid ${f.livePid}); never a second start. Continue it there, or take it over here: agent-nexus host adopt ${key}` };
  }
  return { do: "start" };
}

/** The tool's own arguments that continue `c` (Claude `--resume`, Codex `resume`), then `passthrough`. */
export function continueArgs(c: RefCandidate, passthrough: readonly string[]): string[] {
  if (c.provider === "claude") return ["--resume", c.sessionId, ...passthrough];
  if (c.provider === "codex") return ["resume", c.sessionId, ...passthrough];
  throw new Error(`continuing a session works for claude and codex, not ${c.provider}`);
}

export interface ContinuePick {
  mode: "continue" | "resume";
  ref?: string;
  /** What follows `--`: the tool's own flags. */
  passthrough?: string[];
}

/**
 * `run -c` / `run -r [ref]` (2.2, 2.3): read only in front of an account name,
 * so `run work -c` keeps handing `-c` to the tool as before. `args` is what
 * `run` has left after its own flags, `--` still in it.
 */
export function parseContinueFlags(args: readonly string[]): ContinuePick | null {
  const flag = args[0];
  if (flag !== "-c" && flag !== "-r") return null;
  const end = args.indexOf("--");
  const before = end < 0 ? args.slice(1) : args.slice(1, end);
  const after = end < 0 ? [] : args.slice(end + 1);
  const pick: ContinuePick = { mode: flag === "-c" ? "continue" : "resume" };
  if (flag === "-r" && before.length > 0 && !before[0]!.startsWith("-")) pick.ref = before.shift()!;
  if (before.length > 0) throw new Error(`${flag} takes the account of the session; put the tool's own flags after --`);
  if (after.length > 0) pick.passthrough = after;
  return pick;
}
