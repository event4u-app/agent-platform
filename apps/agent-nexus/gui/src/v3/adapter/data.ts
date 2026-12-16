/** The 2.11 view model plus the v3 feeds → `V3Data`. Pure: every input is an
 *  argument, so the whole window can be driven from fixtures. Where two
 *  sources disagree about a session, the CLI's `sessions --json` row wins over
 *  the engine's lists (it is the one that read the transcript last). */

import { rowReading, type SeenMarks } from "./unread.js";
import type { SessionRow } from "../../transforms.js";
import { accountId, activityFromEntries } from "../../vm/build.js";
import { ACTIVE_SESSION_STATES, QUIET_SESSION_STATES, sessionFromRow } from "../../vm/build.js";
import { TOOL_LABEL } from "../../vm/rules.js";
import type { Account, IdentityColor, SessionState, ViewModel } from "../../vm/types.js";
import type { NewSessionFacts, NewSessionPlan, ProjectChoice, SheetSession } from "../dialogs.js";
import { STALE_MS, paceFor, type LimitAccount, type LimitWindow } from "../limits.js";
import type { DoneItem, PaletteEntry } from "../overlays.js";
import type { LibraryRow, PageAccount, TableSession } from "../pages.js";
import type { ChangedFile, SummaryFacts } from "../panels.js";
import type { ChangesExtra } from "./feeds.js";
import { childNoun, subagentLabel, type ChildModel, type ChildSource, type ChildTool, type RowSession } from "../sessions.js";
import { runRows } from "../runs.js";
import type { OpenTarget } from "../settings.js";
import type { Appearance } from "../themes/resolve.js";
import { SESSION_MENU, type SessionMenuItem, type V3Data } from "../window.js";
import { THINKING_LEVELS } from "../workbench.js";
import type { BarSession, ModelChoices } from "../workbench.js";
import { modelLabel } from "../model-label.js";
import { checkoutKey, checkoutsOf } from "../checkouts.js";
import { t, tp } from "../../i18n/index.js";
import { shortAge } from "../../ui/format.js";
import { choiceFlags, type ProjectJson, type StartChoice, type TreeDefaultJson } from "../../ipc.js";
import { type RememberedStart } from "../../settings-store.js";
import { answeredElsewhere, cliAccount, requestKind } from "../../vm/switch-requests.js";
import { engineShortfall, parsePr, type EngineHealth, type HistoryRow, type PrFacts } from "./feeds.js";
import type { V3Feeds } from "./useFeeds.js";
import { capabilitiesOf, capsFromStatus, type ProviderCapabilities } from "../../provider-capabilities.js";

export interface AdapterEnv {
  now: number;
  appearance: Appearance;
  prefersDark: boolean;
  focusTerminal: boolean;
  /** Settings › Open in: a session's links open in its account's browser (default off). */
  linksAsAccount?: boolean;
  /** When the engine was first seen down in this run; null while it answers. */
  engineDownSince: number | null;
  plan: NewSessionPlan;
  terminalApp: string;
  /** Changed files per session key, as last read (`changes <s> --json`). */
  changes: ReadonlyMap<string, ChangedFile[]>;
  /** Changed files past the list's cap, per session key (`more` of the same read). */
  changesMore?: ReadonlyMap<string, number>;
  /** Where the changes come from, the Shelf and the stashes, per session key (the same read). */
  changesExtra?: ReadonlyMap<string, ChangesExtra>;
  /** Ask for a session's changed files; the caller dedupes and reads. */
  wantChanges: (key: string) => void;
  /** Sessions this window shows in the chat view (their bridges run here). */
  chats?: ReadonlySet<string>;
  /** The window can stop a hosted session's running turn (`host interrupt`); absent: Stop turn is not offered. */
  canInterrupt?: boolean;
  /** The view picked for a session in the user's own terminal (read-only; chat by default). */
  ownViews?: ReadonlyMap<string, "terminal" | "chat">;
  /** Chats with no session row yet (a new chat before the poll sees it): drawn from these. */
  chatRows?: readonly SessionRow[];
  /** Where a session in the user's own terminal runs, as last read (`focus <s> --where --json`). */
  terminals?: ReadonlyMap<string, SessionTerminal>;
  /** Ask for a session's terminal; the caller dedupes and reads. */
  wantTerminal?: (key: string) => void;
  /** The seen marks (6.3 unread state); absent until read: nothing is unread. */
  seen?: SeenMarks | null;
  /** The session is open in the window: its last reply counts as read. */
  markSeen?: (key: string) => void;
  /** Where a plain start in the plan's folder would go and why (`dir --json`); null until read.
   *  `for` names the tool and folder it was read for: a route read for another one is ignored. */
  route?: { profile: string | null; why: string[]; blocked?: string; ask?: string[]; for?: { tool: string; folder: string } } | null;
  /** `worktree-default status` for the New-session dialog's folder, tagged with that folder; null until read. */
  tree?: (TreeDefaultJson & { for: string }) | null;
  /** The New-session plan as the dialog has it now; the facts follow it. Absent: `plan`. */
  draft?: NewSessionPlan | null;
  /** The user's home folder, for a typed `~/…` folder; null until read. */
  home?: string | null;
  /** Model and thinking a hosted session was restarted on, per key, until a turn on them reaches the transcript. */
  nextTurn?: ReadonlyMap<string, NextTurn>;
  /** The stored projects (`project list --json`); null until read, empty for none (road-to-projects-that-know-their-repositories J1). */
  projects?: readonly ProjectJson[] | null;
}

/** What `host respawn` set for the next turn: the transcript only reports it once that turn ran. */
export interface NextTurn {
  model?: string;
  effort?: string;
}

const effortIn = (r: SessionRow): string | null => (r.context as { effort?: string | null } | null | undefined)?.effort ?? null;

/** The model and thinking a session runs on: what was just chosen for it, else what its last turn reports. */
function runsOn(r: SessionRow, env: AdapterEnv): { modelId: string | null; effort: string | null } {
  const next = env.nextTurn?.get(sessionKey(r));
  return { modelId: next?.model ?? r.context?.model ?? null, effort: next?.effort ?? effortIn(r) };
}

/** True once the transcript reports every part of a change: the change is no longer pending. */
export function nextTurnReached(r: SessionRow | undefined, next: NextTurn): boolean {
  if (!r) return true;
  const model = (r.context?.model ?? "").toLowerCase();
  return (!next.model || model.includes(next.model.toLowerCase())) && (!next.effort || effortIn(r) === next.effort);
}

export { THINKING_LEVELS };

const WEEK_MS = 7 * 86_400_000;

/** The palette command that starts a new session straight in the chat view. */
export const NEW_CHAT = "chat:new";

export const sessionKey = (r: Pick<SessionRow, "provider" | "profile" | "sessionId">) => `${r.provider}/${r.profile}/${r.sessionId}`;

/** Local midnight before `now`. */
/** Claude's model aliases for the next turn (`--model`), with the boards' hints (spec §7.6). */
export const CLAUDE_MODELS: ModelChoices["models"] = [
  { id: "fable", label: "Fable", hint: "the newest model" },
  { id: "opus", label: "Opus", hint: "deepest · uses the most limit" },
  { id: "sonnet", label: "Sonnet", hint: "balanced" },
  { id: "haiku", label: "Haiku", hint: "fast · light on limits" },
];

/** The desktop apps Open in may offer, one per tool. */
const AGENT_APPS = ["claude-desktop", "codex-desktop"];

export function startOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Resolved queue items since local midnight, newest first. Pure. */
export function doneToday(history: readonly HistoryRow[], now: number): DoneItem[] {
  const from = startOfDay(now);
  // An item that came back and was resolved again is one line, at its latest time.
  const seen = new Set<string>();
  return history
    .filter((h) => {
      const t = Date.parse(h.doneAt);
      return Number.isFinite(t) && t >= from && t <= now;
    })
    .sort((a, b) => b.doneAt.localeCompare(a.doneAt))
    .filter((h) => !seen.has(h.id) && !!seen.add(h.id))
    // A screenshot ask keeps its kind: the window words it in its own language, not the CLI's English (review L10).
    .map(({ id, kind, who, what, doneAt, session }) => ({ id, who, what, doneAt, ...(kind === "shot" ? { kind } : {}), ...(session ? { session } : {}) }));
}

/** The window label the limits strip uses for a usage window key. */
export function windowLabel(key: string, label: string): string {
  if (key === "five_hour") return "5h";
  if (key === "seven_day") return "week";
  if (key === "monthly") return "30d";
  if (key.startsWith("weekly_")) return `week · ${label}`;
  return label;
}

/** A rebind lease on an account (3.6): its login lent to a profile, or it runs on another's login. Pure. */
export function leaseOf(a: Pick<Account, "tool" | "name" | "auth">, all: readonly Pick<Account, "tool" | "name" | "auth">[]): LimitAccount["lease"] {
  if (a.auth?.lentTo) return { lentTo: a.auth.lentTo };
  const from = all.find((o) => o.tool === a.tool && o.auth?.lentTo === a.name);
  return from ? { borrowedFrom: from.name } : undefined;
}

/** `plain`: the account a plain start of this tool lands on (`dir --plain`), null when none; undefined until read. */
function limitFields(a: Account, now: number, plain?: string | null, all: readonly Account[] = []): Omit<LimitAccount, "tool"> {
  const windows: LimitWindow[] = a.windows.map((w) => {
    const label = windowLabel(w.key, w.label);
    const resetsAtMs = w.resetsAt ? Date.parse(w.resetsAt) : null;
    return { label, used: w.utilization, resetsAtMs: Number.isFinite(resetsAtMs) ? resetsAtMs : null, pace: paceFor(label, Number.isFinite(resetsAtMs) ? resetsAtMs : null, now) };
  });
  return {
    key: a.id,
    name: a.name,
    color: a.color,
    protect: a.threshold,
    // Where a new plain session starts; under a balance strategy that is not the active profile.
    next: !a.disabled && (plain === undefined ? a.isDefault : plain === a.name),
    signIn: a.state === "signed-out" || a.state === "wrong-account",
    checkedMs: a.checkedAt,
    windows,
    routines: a.routines ?? null,
    identity: a.identity,
    plan: a.plan,
    ...(leaseOf(a, all) ? { lease: leaseOf(a, all) } : {}),
  };
}

function limitAccount(a: Account, now: number, plain?: string | null, all: readonly Account[] = []): LimitAccount | null {
  if (a.tool !== "claude" && a.tool !== "codex") return null;
  return { ...limitFields(a, now, plain, all), tool: a.tool, ...(a.disabled ? { disabled: true as const } : {}) };
}

const fiveH = (a: Account | undefined) => a?.windows.find((w) => w.key === "five_hour")?.utilization ?? null;
const nearLimit = (a: Account | undefined) => !!a && (a.state === "near-limit" || a.state === "limited");

const RUNTIME_SOURCES = new Set(["hook", "host", "program", "transcript"]);

/**
 * A child's state (D4). A child that is a session reads its own runtime — the
 * same function as a root — and a listed child session without one is not live.
 * A subagent keeps running / done. Pure.
 */
function childState(o: Record<string, unknown>, rowOf?: (key: string) => SessionRow | undefined, now?: number): Pick<ChildModel, "state" | "stateSource" | "quiet"> {
  const rt = o.runtime as { state?: unknown; source?: unknown; observedAt?: unknown; unconfirmed?: unknown } | undefined;
  if (rt && (rt.state === "working" || rt.state === "idle" || rt.state === "needs-you")) {
    const quiet = rt.unconfirmed === true && typeof rt.observedAt === "number" && now != null ? quietLabel(rt.observedAt, now) : null;
    return { state: rt.state, stateSource: RUNTIME_SOURCES.has(rt.source as string) ? (rt.source as ChildModel["stateSource"]) : null, ...(quiet ? { quiet } : {}) };
  }
  const own = typeof o.sessionKey === "string" ? rowOf?.(o.sessionKey) : undefined;
  if (own && !own.live) return { state: "done" };
  return { state: o.state === "running" ? "working" : "done" };
}

const CHILD_SOURCES = new Set<ChildSource>(["hook", "files", "lineage", "bridge", "host", "counted", "unknown"]);
const toolOf = (provider: string | undefined): ChildTool => (provider === "codex" ? "codex" : provider === "antigravity" ? "antigravity" : "claude");

/** What a child tree needs beyond the rows: account colours, the Needs-you subjects, the clock. */
export interface ChildContext {
  accountOf?: (provider: string, profile: string) => { color: IdentityColor; nearLimit: boolean } | undefined;
  needing?: ReadonlySet<string>;
  now?: number;
  /** Child sessions listed as rows of their own: not repeated under their parent. */
  skip?: ReadonlySet<string>;
}

/**
 * `sessions --json` children → the tree's child rows, to any depth: a child
 * session's own children come from its own row (`rowOf`), never inferred. An
 * edge back to a session already above is dropped, so a cycle in the input
 * ends instead of looping (3.1). Pure.
 */
export function childrenOf(r: SessionRow, rowOf?: (key: string) => SessionRow | undefined, ctx: ChildContext = {}, above: ReadonlySet<string> = new Set([sessionKey(r)])): ChildModel[] {
  const out: ChildModel[] = [];
  const parentAccount = { name: r.profile, color: ctx.accountOf?.(r.provider, r.profile)?.color ?? ("blue" as IdentityColor), nearLimit: ctx.accountOf?.(r.provider, r.profile)?.nearLimit ?? false };
  const worktree = worktreeOf(r);
  for (const c of r.children ?? []) {
    const o = c as Record<string, unknown>;
    const kind = typeof o.kind === "string" ? o.kind : "other";
    const sessionKeyOf = typeof o.sessionKey === "string" ? o.sessionKey : null;
    if (sessionKeyOf && (above.has(sessionKeyOf) || ctx.skip?.has(sessionKeyOf))) continue;
    const id = typeof o.agentId === "string" ? o.agentId : (sessionKeyOf ?? `${kind}-${out.length}`);
    const label = typeof o.label === "string" ? o.label : typeof o.agentId === "string" ? subagentLabel(o) : typeof o.type === "string" ? o.type : kind;
    const source = CHILD_SOURCES.has(o.source as ChildSource) ? (o.source as ChildSource) : "unknown";
    const identity: Partial<ChildModel> = {};
    let children: ChildModel[] = [];
    if (sessionKeyOf) {
      // A child session's key names its tool and account: `provider/account/id`.
      const [provider, profile] = sessionKeyOf.split("/");
      const a = provider && profile ? ctx.accountOf?.(provider, profile) : undefined;
      identity.tool = toolOf(provider);
      if (profile) identity.account = { name: profile, color: a?.color ?? "blue", nearLimit: a?.nearLimit ?? false };
      const own = rowOf?.(sessionKeyOf);
      if (own) children = childrenOf(own, rowOf, ctx, new Set([...above, sessionKeyOf]));
    } else {
      identity.tool = toolOf(r.provider);
      identity.account = parentAccount;
      if (typeof o.agentId === "string") {
        identity.worktree = worktree(o.agentId);
        // 7.7: what it runs now and its hook times, for its read-only view.
        if (typeof o.doing === "string" && o.state === "running") identity.doing = o.doing;
        const ms = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);
        if (ms(o.startedAt) != null) identity.startedMs = ms(o.startedAt);
        if (ms(o.endedAt) != null) identity.endedMs = ms(o.endedAt);
      }
    }
    const needsYou = !!ctx.needing?.has(id) || children.some((k) => k.needsYou);
    out.push({ id, label, kind, ...childState(o, rowOf, ctx.now), source, ...identity, ...(children.length ? { children } : {}), ...(needsYou ? { needsYou } : {}) });
  }
  const counted = (r.childCount ?? 0) - (r.children ?? []).length;
  if (counted > 0) out.push({ id: `${sessionKey(r)}#counted`, label: "subagents", kind: "subagent", state: "done", source: "counted", count: counted, tool: toolOf(r.provider), account: parentAccount });
  out.push(...boardChildren(r));
  return out;
}

/** The id of a board row: the session's board, opened at `focus` ("arena:<run>", "workflow:<runId>", "council"). Pure. */
export const boardChildId = (key: string, focus: string) => `board:${key}|${focus}`;
/** A board row's session and focus; null for any other id. Pure. */
export function parseBoardChildId(id: string): { key: string; focus: string } | null {
  const m = /^board:([^|]+)\|(.+)$/.exec(id);
  return m ? { key: m[1], focus: m[2] } : null;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * What a session orchestrates, as rows under it: one row per arena (its
 * workflow runs under it), one per other workflow run, one for its councils.
 * A row opens the session's board. Pure.
 */
export function boardChildren(r: SessionRow): ChildModel[] {
  const key = sessionKey(r);
  const live = !!r.live;
  const runs = (r.workflows ?? []).map((w) => w as Record<string, unknown>).filter((w) => str(w.runId));
  const brackets = (r.brackets ?? []).map((b) => b as Record<string, unknown>).filter((b) => str(b.run));
  const runRow = (w: Record<string, unknown>): ChildModel => ({
    id: boardChildId(key, `workflow:${str(w.runId)}`),
    label: `${str(w.name) || str(w.runId)} · ${num(w.done)}/${num(w.total)}${str(w.phase) && w.status === "running" ? ` · ${str(w.phase)}` : ""}`,
    kind: "workflow",
    state: w.status === "running" ? "working" : "done",
    source: "files",
  });
  const out: ChildModel[] = [];
  const claimed = new Set<string>();
  for (const b of brackets) {
    const run = str(b.run);
    // The runs that drive this arena: named after it, or arena/bracket runs when it is the only one.
    const mine = runs.filter((w) => str(w.name).includes(run) || (brackets.length === 1 && /arena|bracket|judge|appeal/i.test(str(w.name))));
    for (const w of mine) claimed.add(str(w.runId));
    const champion = str(b.champion);
    // Its name when it has one (owner, 2026-11-26); the run id stays the row's key.
    const called = str(b.name) || run;
    const label = champion ? `Arena · ${called} · ${str(b.decision) || `${champion} wins`}` : `Arena · ${called} · round ${num(b.round)} · ${num(b.alive)}/${num(b.total)} left`;
    out.push({ id: boardChildId(key, `arena:${run}`), label, kind: "arena-board", state: live && b.phase !== "done" ? "working" : "done", source: "files", ...(mine.length ? { children: mine.map(runRow) } : {}) });
  }
  for (const w of runs) if (!claimed.has(str(w.runId))) out.push(runRow(w));
  if ((r.boards ?? []).includes("council")) out.push({ id: boardChildId(key, "council"), label: r.councilLive ? "Council · live" : "Council", kind: "council-board", state: r.councilLive && live ? "working" : "done", source: "files" });
  return out;
}

/**
 * Work still running under a session: a working child, except a board row
 * itself — a bracket or council can be attached because the transcript names
 * it, so only the runs under it count. Pure.
 */
export const workRunsUnder = (cs: readonly ChildModel[]): boolean =>
  cs.some((c) => (c.state === "working" && c.kind !== "arena-board" && c.kind !== "council-board") || workRunsUnder(c.children ?? []));

/** Summary's "Children" fact: the Children window's noun and count, or "none". Pure. */
const childSummary = (children: ChildModel[]) => (children.length ? childNoun({ children }) : "none");

/** A subagent's worktree name, from the session's record of its children: by its agent id, and by the Task call that started it, which a running Task row already knows. Pure. */
export function worktreeOf(r: SessionRow | undefined): (agentId: string) => string | null {
  const byAgent = new Map<string, string>();
  for (const c of r?.children ?? []) {
    const o = c as Record<string, unknown>;
    const cwd = typeof o.cwd === "string" ? o.cwd : "";
    const m = /[\\/]worktrees[\\/]([^\\/]+)[\\/]?$/.exec(cwd);
    if (!m) continue;
    if (typeof o.agentId === "string") byAgent.set(o.agentId, m[1]);
    if (typeof o.toolUseId === "string") byAgent.set(o.toolUseId, m[1]);
  }
  return (agentId) => byAgent.get(agentId) ?? null;
}

/** Menu entries that do something for this session. Detach has no meaning
 *  outside the attached terminal view, which closing its tab already does;
 *  End and Compact reach only sessions Agent Nexus hosts; Take over only a
 *  session in the user's own terminal, and only with tmux (`host adopt`). Pure. */
export function menuFor(row: SessionRow | undefined, hosted: boolean, hosting: "persistent" | "ephemeral", caps: (provider: string) => ProviderCapabilities = capabilitiesOf([]), working = false): SessionMenuItem[] {
  return SESSION_MENU.filter((item) => {
    if (item === "Detach") return false;
    // `host interrupt` presses the key the provider's window names; the record says which provider has one.
    if (item === "Stop turn") return working && hosted && !!row && caps(row.provider).interrupt;
    if (item === "End…" || item === "Compact") return hosted;
    if (item === "Take over here…") return canTakeOver(row, hosted, hosting);
    if (item === "Hand off…" || item === "Move to another account…") return !!row && caps(row.provider).move;
    return true;
  });
}

/** A Claude or Codex session in the user's own terminal can be taken over into a
 *  hosted window — where tmux hosts sessions; without it `host adopt` refuses. Pure. */
export function canTakeOver(row: SessionRow | undefined, hosted: boolean, hosting: "persistent" | "ephemeral"): boolean {
  return hosting === "persistent" && !!row && !hosted && row.surface !== "desktop-app" && (row.provider === "claude" || row.provider === "codex");
}

/** What `focus <s> --where --json` says about a session in the user's own terminal. */
export interface SessionTerminal {
  running: boolean | null;
  terminal: string | null;
  focusable: boolean;
  why?: string;
}

/** Where a session not hosted here runs, named only as far as it is known, and
 *  whether "Focus terminal" reaches it. Codex names no program per session, so
 *  it is never asked about. Asks for a Claude session's terminal once. */
function externalWhere(r: SessionRow, key: string, here: boolean, env: AdapterEnv): { where: string; focusable: boolean } {
  if (r.surface === "desktop-app") return { where: "Claude Desktop", focusable: false };
  if (here) return { where: "Agent Nexus", focusable: false };
  if (r.provider !== "claude") return { where: t("v3app.yourTerminal"), focusable: false };
  const term = env.terminals?.get(key);
  if (!term) env.wantTerminal?.(key);
  return { where: term?.terminal ?? t("v3app.yourTerminal"), focusable: !!term?.focusable };
}

const prsOf = (r: SessionRow): PrFacts[] => (r.prs ?? []).map(parsePr).filter((p): p is PrFacts => p !== null);
/** True when the session has an open PR: Create PR is then not offered. */
export const hasOpenPr = (r: SessionRow): boolean => prsOf(r).some((p) => p.lifecycle === "OPEN");
/** The session's PR: an open or draft one. A merged or closed PR from the same head is history, not its PR. */
const currentPr = (r: SessionRow): PrFacts | undefined => prsOf(r).find((p) => p.lifecycle === "OPEN" || p.lifecycle === "DRAFT");

/** A Needs-you item the session waits on in its own terminal: a question or an approval, not a limit or a CI run. Pure. */
export const waitsInTerminal = (n: { kind: string }): boolean => n.kind === "question" || n.kind === "approval";

/** The session sits on the branch its PR would go into: the default branch, tracking itself on the remote
 *  (as `pr create` decides its base). Without the CLI's default branch, main or master. Pure. */
function onBaseBranch(g: NonNullable<SessionRow["git"]>): boolean {
  if (!g.branch || !g.upstream) return false;
  if (g.upstream.slice(g.upstream.indexOf("/") + 1) !== g.branch) return false;
  return g.defaultBranch ? g.branch === g.defaultBranch : g.branch === "main" || g.branch === "master";
}

export interface NextStep {
  text: string;
  action: string;
  does: "open-checks" | "open-pr" | "focus";
  /** What the agent is asked to do about it: sent where the app can type, copied elsewhere. */
  prompt?: string;
}

/** A PR page as GitHub names it; anything else is left out of a prompt. Pure. */
const prPage = (url: string | null | undefined): string | null => (url && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(url) ? url : null);

/** The request a failing PR's agent is sent: fixed text and the PR's checks page,
 *  nothing else. Check names are text anyone who can push a workflow controls, so
 *  they never reach the agent; it reads them on that page. Same as `needs fix`. Pure. */
export function ciPrompt(pr: Pick<PrFacts, "number" | "url">): string {
  const page = prPage(pr.url);
  return `CI is failing on PR #${pr.number}${page ? ` (${page}/checks)` : ""}. Find the cause and fix it.`;
}

/** The request a PR with a merge conflict sends its agent. Pure. */
export function conflictPrompt(pr: Pick<PrFacts, "number" | "url">): string {
  const page = prPage(pr.url);
  return `PR #${pr.number} has a merge conflict with its base branch${page ? ` (${page})` : ""}. Bring the branch up to date with its base and resolve the conflict.`;
}

/** Why a hosted Codex session's model and thinking stay as they started: `host respawn` restarts Claude only. */
export const noTerminalWhy = (): string => t("actions.noTerminalWhy");
export const codexRespawnWhy = (): string => t("actions.respawnWhyCodex");

/**
 * Whether "Focus terminal" can bring this session's terminal to the front: only a
 * Claude session in the user's own terminal (`focus` finds it by its process), not
 * one the app hosts or runs as a chat, and only while the Open in › Focus terminal
 * switch is on. Pure.
 */
export const canFocus = (r: { provider: string }, hereOrHosted: boolean, focusTerminal: boolean): boolean => focusTerminal && r.provider === "claude" && !hereOrHosted;

/** The label of a step the agent can be asked to do: sent, or copied for the user to paste. Pure. */
export const promptAction = (canType: boolean) => (canType ? t("v3app.next.sendToAgent") : t("v3app.next.copyPrompt"));

/** The folder's git state as the New-session dialog labels it ("main · clean",
 *  "feat/x · 3 changed"), from the newest session the CLI read there with its git
 *  facts (`sessions --json`). Null for a folder no session ran in, or outside git:
 *  nothing is shown rather than a guess. Pure. */
export function folderGitState(folder: string, rows: readonly SessionRow[]): string | null {
  const here = rows.filter((r) => r.git && (r.cwd === folder || r.git.cwd === folder || r.git.toplevel === folder)).sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.git;
  if (!here) return null;
  const changed = here.changed > 0 ? t("v3app.git.changedCount", { n: here.changed }) : here.dirty ? t("v3app.git.changed") : t("v3app.git.clean");
  return `${here.branch ?? t("v3app.git.detached")} · ${changed}`;
}

/** The session a CI item is about: the one it names, or — from a CLI that named
 *  the item by a session key (older-cli.ts) — that key. Never another session found on the
 *  same PR: a fix sent there would go to work the user did not pick. Pure. */
/**
 * The key a conversation's row is listed under: after a clear the window works on a successor part, but
 * `sessions` carries the whole conversation under its root. Any part key resolves to that row; a key no row
 * names stays as it is.
 */
export function conversationKey(sessions: readonly { key: string; parts?: readonly string[] }[], key: string): string {
  if (sessions.some((x) => x.key === key)) return key;
  return sessions.find((x) => x.parts?.includes(key))?.key ?? key;
}

export function ciSession(n: { subject: string; session?: string }, byKey: ReadonlyMap<string, SessionRow>): SessionRow | undefined {
  return byKey.get(n.session ?? n.subject);
}

/** The one next step for a session, by its PR and git state (spec §6.4). Pure. */
export function nextStep(r: SessionRow, needsYou: boolean): NextStep | null {
  const pr = currentPr(r);
  if (needsYou) return { text: t("v3app.next.waits"), action: t("v3app.next.focusTerminal"), does: "focus" };
  if (pr && pr.lifecycle === "OPEN") {
    if (pr.ci === "FAILURE") return { text: t("v3app.next.ciFailing", { checks: pr.failingChecks.join(", ") || t("v3app.next.checks") }), action: t("v3app.next.openChecks"), does: "open-checks", prompt: ciPrompt(pr) };
    if (pr.mergeable === "CONFLICTING")
      return { text: t("v3app.next.conflict", { number: String(pr.number) }), action: t("v3app.next.openPr"), does: "open-pr", prompt: conflictPrompt(pr) };
    if (pr.review === "CHANGES_REQUESTED") {
      const page = prPage(pr.url);
      return { text: t("v3app.next.changesRequested", { number: String(pr.number) }), action: t("v3app.next.openPr"), does: "open-pr", prompt: `Changes were requested on PR #${pr.number}${page ? ` (${page})` : ""}. Please read the review comments and address them.` };
    }
    return null;
  }
  return null;
}

/** Commits pushed to a GitHub branch no PR was ever made from: the Changes window offers one
 *  (owner, 2026-11-27; no longer a next step above the session). Pure. */
export function commitsWithoutPr(r: SessionRow): { ahead: number; branch: string } | null {
  const g = r.git;
  // Any PR made from this head, merged or closed too, means no new one is offered.
  if (!prsOf(r).length && g && g.branch && g.upstream !== null && (g.ahead ?? 0) > 0 && g.remote?.includes("github.com") && !onBaseBranch(g)) return { ahead: g.ahead!, branch: g.branch };
  return null;
}

function keptText(r: SessionRow): string {
  const k = r.kept as { state?: string; bytes?: number; daysLeft?: number } | undefined;
  if (k?.state === "kept") return t("v3app.kept.kept");
  if (k?.state === "at-risk") return tp("v3app.kept.atRisk", k.daysLeft ?? 0);
  if (k?.state === "lost") return t("v3app.kept.lost");
  return t("v3app.kept.none");
}

function vaultOf(e: { kept: { state: string; bytes?: number; daysLeft?: number } }): LibraryRow["vault"] {
  if (e.kept.state === "kept") return { state: "saved", bytes: e.kept.bytes ?? 0 };
  if (e.kept.state === "at-risk") return { state: "none", cleanupInDays: e.kept.daysLeft ?? null };
  return { state: "unavailable" };
}

const basename = (p: string | null) => (p ? p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p : null);

/**
 * One label per project root: the folder name, or as many trailing path parts
 * as it takes to tell roots apart (`work/api`, `personal/api`). Pure.
 */
export function projectLabels(roots: readonly string[]): Map<string, string> {
  const parts = new Map([...new Set(roots)].map((r) => [r, r.split("/").filter(Boolean)]));
  const tail = (p: string[], n: number) => p.slice(-n).join("/");
  const out = new Map<string, string>();
  for (const [root, p] of parts) {
    let n = 1;
    while (n < p.length && [...parts].some(([o, q]) => o !== root && tail(q, n) === tail(p, n))) n++;
    out.set(root, tail(p, n) || root);
  }
  return out;
}

/** The whole window's data. */
/** The session list holds what was active in the last 24 hours (owner, 2026-11-27); out of it within WEEK_MS: Last 7 days, before that Older. */
const LIST_MS = 24 * 3600_000;
/** The Paused group lists at most this many, most recently alive first. */
const PAUSED_ROWS = 50;

/** What a paused row says about a session the app started that stopped without being closed. Pure. */
export function pausedFacts(r: SessionRow): NonNullable<RowSession["paused"]> {
  const status = r.status === "interrupted" || r.status === "failed" || r.status === "unknown" ? r.status : "paused";
  const launchId = r.launch?.id ?? r.sessionId;
  const error = r.launch?.resumeError ?? (status === "failed" ? r.launch?.failReason : undefined);
  const note =
    status === "interrupted" ? t("sessionList.pausedNote.interrupted")
    : status === "failed" ? t("sessionList.pausedNote.failed")
    : status === "unknown" ? t("sessionList.pausedNote.unknown")
    : r.launch?.resumeError ? t("sessionList.pausedNote.resumeFailed")
    : r.launch?.uncertain ? t("sessionList.pausedNote.mayRun")
    : t("sessionList.pausedNote.notRunning");
  return { status, note, launchId, ...(error ? { error } : {}) };
}

/** "no update in 34m" for a running child session whose host has gone quiet. Pure. */
export function quietLabel(observedAt: number, now: number): string {
  return t("sessionList.quietFor", { age: shortAge(observedAt, now) });
}

/** "5m ago" for a shelf, stash or snapshot; "now" under a minute (never "now ago"). Pure. */
export function relativeAge(at: number, now: number): string {
  return now - at < 60_000 ? t("ui.ago.now") : t("ui.ago.ago", { age: shortAge(at, now) });
}

/** Ready, and what an older running engine cannot do when it cannot do all (1.6). Pure. */
function readyHealth(engine: EngineHealth | null): V3Data["health"] {
  const older = engine ? engineShortfall(engine) : null;
  return older ? { state: "ready", older } : { state: "ready" };
}

export function toV3Data(vmIn: ViewModel, feeds: V3Feeds, env: AdapterEnv): V3Data & { trayAccounts: LimitAccount[] } {
  const now = env.now;
  // One row per account, whatever the reads returned (a reload racing a poll can repeat one).
  const vm: ViewModel = { ...vmIn, accounts: [...new Map(vmIn.accounts.map((a) => [a.id, a])).values()] };
  const capsOf = capabilitiesOf(vm.providers);
  // A Codex rollout the engine matched to a live hosted window takes that window's key, so
  // the window's actions (end, compact, its terminal) reach it and it is listed once.
  const liveHost = new Map((feeds.host?.hosted ?? []).filter((h) => h.alive && h.sessionId).map((h) => [h.key, h]));
  const read = [...(vm.sessionRows ?? []), ...feeds.codexRows].map((r) => {
    const h = r.hostKey ? liveHost.get(r.hostKey) : undefined;
    return h && h.sessionId !== r.sessionId ? { ...r, sessionId: h.sessionId } : r;
  });
  const seen = new Set(read.map(sessionKey));
  // A hosted session started a moment ago has no transcript yet: it still gets a row.
  const hostedOnly: SessionRow[] = (feeds.host?.hosted ?? [])
    .filter((h) => h.alive && !seen.has(h.key) && h.provider && h.account && h.sessionId)
    .map((h) => ({ provider: h.provider as SessionRow["provider"], profile: h.account, sessionId: h.sessionId, projectDir: "", cwd: h.cwd || null, mtimeMs: Date.parse(h.startedAt) || now, live: true, summary: null }));
  const chatOnly = (env.chatRows ?? []).filter((r) => !seen.has(sessionKey(r)) && !hostedOnly.some((h) => sessionKey(h) === sessionKey(r)));
  const rows = [...read, ...hostedOnly, ...chatOnly];
  const byKey = new Map(rows.map((r) => [sessionKey(r), r]));
  // A session that reaches several checkouts (road-to-projects-that-know-their-repositories 4.2, 4.4): each checkout's
  // count is its Changes list's once read (keyed by session and checkout), else its git facts'. Nothing for one checkout.
  const withCheckouts = (r: SessionRow, key: string): { checkouts?: NonNullable<ReturnType<typeof checkoutsOf>> } => {
    const cs = checkoutsOf(r, (toplevel) => {
      const files = env.changes.get(checkoutKey(key, toplevel));
      return files ? files.length + (env.changesMore?.get(checkoutKey(key, toplevel)) ?? 0) : undefined;
    });
    return cs ? { checkouts: cs } : {};
  };
  // A conversation's later parts answer with the row it is listed under (a clear moved the chat to a successor).
  for (const r of read) for (const part of r.conversation?.parts ?? []) if (!byKey.has(part)) byKey.set(part, r);
  const accounts = new Map(vm.accounts.map((a) => [a.id, a]));
  const accountOf = (r: SessionRow) => accounts.get(accountId(r.provider, r.profile));
  const colorOf = (r: SessionRow): IdentityColor => accountOf(r)?.color ?? "blue";
  const hosted = new Map((feeds.host?.hosted ?? []).filter((h) => h.alive).map((h) => [h.key, h]));
  /** The app types into a session it hosts or whose chat runs in this window. */
  const canType = (key: string) => hosted.has(key) || !!env.chats?.has(key);
  const focusOk = (r: SessionRow, key: string) => canFocus(r, canType(key), env.focusTerminal);
  // A verb says what it does here. CI: the fix is sent where the app can type into the
  // session the item names; elsewhere the checks (or, for a conflict, the PR) open.
  // "Focus terminal" only where focusing works; elsewhere the click opens the session.
  const needs = (feeds.needs?.items ?? []).map((n) => {
    if (n.kind === "ci") {
      const r = ciSession(n, byKey);
      return { ...n, verb: r && canType(sessionKey(r)) ? "Fix" : n.ci?.state === "conflict" ? "Open PR" : "Open checks" };
    }
    if (n.verb === "Focus terminal") {
      const r = byKey.get(n.subject);
      return r && focusOk(r, n.subject) ? n : { ...n, verb: "Open session" };
    }
    return n;
  });
  const needing = new Set(needs.map((n) => n.subject));
  /** Sessions waiting in their own terminal: the next step focuses it. */
  const waitingIn = new Set(needs.filter(waitsInTerminal).map((n) => n.subject));
  const stateOf = (r: SessionRow) => sessionFromRow(r, now).state;
  const titleOf = (r: SessionRow) => r.library?.name || (vm.hideSummaries ? null : r.summary) || basename(r.cwd) || r.sessionId.slice(0, 8);
  // The run pages read every listed session, nested or not, ended or not — not the sidebar's 24-hour cut (audit 75, 87, 88).
  const runs = runRows(rows.map((r) => ({ key: sessionKey(r), title: titleOf(r), cwd: r.cwd, bornMs: r.birthtimeMs, children: boardChildren(r), panels: r.panels })));

  // A row stays under its parent only while that parent is listed and runs (or it does not run itself).
  // Otherwise it is a row of its own: a session after /clear, a continuation on another account, or a
  // child whose parent fell out of the list would vanish from every tab while it works or waits on you.
  const nested = (r: SessionRow) => {
    if (!r.parent) return false;
    const p = byKey.get(r.parent);
    return !!p && (p.live || !r.live);
  };
  const promoted = new Set(rows.filter((r) => r.parent && !nested(r)).map(sessionKey));
  const childCtx: ChildContext = { accountOf: (provider, profile) => { const a = accounts.get(accountId(provider, profile)); return a ? { color: a.color, nearLimit: nearLimit(a) } : undefined; }, needing, now, skip: promoted };
  // A session the app started that stopped without being closed: the Paused group, not "done".
  const isPaused = (r: SessionRow) => !r.live && !r.launch?.dismissedAt && (r.status === "paused" || r.status === "interrupted" || r.status === "failed" || r.status === "unknown");
  const roots = rows.filter((r) => !nested(r) && !isPaused(r) && (r.live || r.mtimeMs >= now - LIST_MS));
  // Active (running or idle, active in the last 24 hours), ended or quiet up to a week (Last 7 days), or Older.
  // Something that needs the user or is working never leaves the active list.
  const whenOf = (r: SessionRow, state: string, needsYou: boolean): "active" | "week" | "older" => {
    const quietFor = state === "needs-you" || state === "working" || needsYou ? 0 : now - r.mtimeMs;
    if ((r.live || r.recentlyActive) && quietFor < LIST_MS) return "active";
    return quietFor < WEEK_MS ? "week" : "older";
  };
  // Keys the sidebar files under Last 7 days or Older though they still run, for the table's tabs.
  const endedLive = new Set<string>();
  const toRow = (r: SessionRow): RowSession => {
    const key = sessionKey(r);
    const pr = currentPr(r);
    const own = sessionFromRow(r, now);
    const children = childrenOf(r, (k) => byKey.get(k), childCtx);
    // A turn that ended after starting a background workflow or agents reads idle, and its transcript goes quiet while they work.
    const view = r.live && own.state === "idle" && workRunsUnder(children) ? { ...own, state: "working" as const, stateSource: "children" as const } : own;
    const needsYou = needing.has(key) || children.some((c) => c.needsYou);
    const when = whenOf(r, view.state, needsYou);
    if (when !== "active" && r.live) endedLive.add(key);
    return {
      key,
      ...(r.conversation && r.conversation.parts.length > 1 ? { parts: r.conversation.parts, clears: r.conversation.clears } : {}),
      title: titleOf(r),
      state: view.state,
      stateSource: view.stateSource ?? null,
      quiet: view.quietSince != null ? quietLabel(view.quietSince, now) : null,
      account: { name: r.profile, nearLimit: nearLimit(accountOf(r)), color: colorOf(r) },
      tool: toolOf(r.provider),
      lastActiveMs: r.mtimeMs,
      branch: r.git?.branch ?? null,
      // Why there is no branch; a row the CLI has not read (hosted, no transcript yet) says nothing.
      ...(r.git ? (r.git.branch ? {} : { noBranch: "detached" as const }) : r.git === null ? { noBranch: "none" as const } : {}),
      pr: pr ? { number: pr.number, ci: pr.ci, mergeable: pr.mergeable, lifecycle: pr.lifecycle } : null,
      children,
      // D6: a Needs-you item on this session or any descendant.
      needsYou,
      ...(when === "older" ? { older: true } : when === "week" ? { lastWeek: true } : {}),
      ...rowReading(r, key, env.seen ?? null, vm.hideSummaries, now),
    };
  };
  const sessions: RowSession[] = roots.map(toRow);
  const lastAlive = (r: SessionRow) => Date.parse(r.launch?.lastAliveAt ?? "") || r.mtimeMs;
  const paused: RowSession[] = rows
    .filter(isPaused)
    .sort((a, b) => lastAlive(b) - lastAlive(a))
    .slice(0, PAUSED_ROWS)
    .map((r) => ({ ...toRow(r), paused: pausedFacts(r) }));

  const plainOf = (tool: string) => (tool === "claude" || tool === "codex" ? feeds.plainStart?.[tool] : undefined);
  const limits = vm.accounts.filter((a) => !a.disabled).map((a) => limitAccount(a, now, plainOf(a.tool), vm.accounts)).filter((a): a is LimitAccount => a !== null);
  // The menu bar's list: disabled accounts too when Settings › Show disabled accounts says so. Decisions read `limits`.
  const trayAccounts = vm.trayShowDisabled ? vm.accounts.map((a) => limitAccount(a, now, plainOf(a.tool), vm.accounts)).filter((a): a is LimitAccount => a !== null) : limits;
  // Every account the CLI lists, Antigravity (no usage windows) and disabled ones included.
  const pageAccounts: PageAccount[] = vm.accounts.flatMap((a): PageAccount[] =>
    a.tool === "claude" || a.tool === "codex" || a.tool === "antigravity"
      ? [{ ...limitFields(a, now, plainOf(a.tool), vm.accounts), tool: a.tool, email: a.identity, label: a.label, isDefault: a.isDefault, running: a.liveSessions, disabled: a.disabled, protectOn: a.protection?.enabled ?? true }]
      : [],
  );

  // A project is the repository (its main checkout, from git's common dir, so every worktree joins it), else the folder (D7).
  // Keyed on the full path; labelled by its folder name, with as much of the parent path as tells two apart.
  // A stored project (CLI `sessions --json` `project`, road-to-projects-that-know-their-repositories 1.3) is named
  // as the person named it; a row in several stays unassigned (J3); a row in none is derived as above (AC1).
  const storedOf = (r: SessionRow) => (r.project && "id" in r.project ? r.project : null);
  const rootOf = (r: SessionRow): string | null => storedOf(r)?.member ?? r.git?.repoRoot ?? r.git?.toplevel ?? r.cwd ?? null;
  const labels = projectLabels(rows.filter((r) => !r.project).map(rootOf).filter((d): d is string => !!d));
  const projectOf = (r: SessionRow): string | null => {
    if (r.project) return storedOf(r)?.name ?? null;
    const dir = rootOf(r);
    return dir ? (labels.get(dir) ?? null) : null;
  };
  const table: TableSession[] = rows.map((r) => {
    const pr = currentPr(r);
    return {
      key: sessionKey(r),
      title: titleOf(r),
      state: stateOf(r),
      live: r.live,
      ...(endedLive.has(sessionKey(r)) ? { ended: true } : {}),
      tool: r.provider === "codex" ? "codex" : r.provider === "antigravity" ? "antigravity" : "claude",
      account: { name: r.profile, color: colorOf(r) },
      branch: r.git?.branch ?? null,
      pr: pr ? { number: pr.number, ci: pr.ci, lifecycle: pr.lifecycle } : null,
      model: modelLabel(runsOn(r, env).modelId),
      thinking: runsOn(r, env).effort,
      contextPct: r.context?.pct ?? null,
      lastActiveMs: r.mtimeMs,
      project: projectOf(r),
      projectRoot: rootOf(r),
      projectId: storedOf(r)?.id ?? null,
      worktree: r.git ? { id: r.git.toplevel, branch: r.git.branch, linked: r.git.worktree } : null,
    };
  });

  const library: LibraryRow[] = (feeds.library?.entries ?? []).map((e) => {
    const [provider, profile] = e.key.split("/");
    return {
      key: e.key,
      name: e.name ?? e.summary ?? e.key.split("/").pop()!.slice(0, 8),
      summary: e.summary,
      tags: e.tags,
      color: accounts.get(accountId(provider ?? "claude", profile ?? ""))?.color ?? "blue",
      project: basename(e.cwd),
      branch: e.branch,
      pr: e.pr,
      lastMs: e.lastMs,
      pinned: e.pinned,
      archived: e.archived,
      vault: vaultOf(e),
      transcript: e.canResume,
    };
  });

  const palette: PaletteEntry[] = [
    ...rows.map((r) => ({
      id: sessionKey(r),
      group: "sessions" as const,
      title: titleOf(r),
      meta: [r.profile, r.git?.branch].filter(Boolean).join(" · "),
      state: stateOf(r),
      ...(now - r.mtimeMs > WEEK_MS ? { old: true } : {}),
    })),
    ...rows.flatMap((r) => {
      const pr = currentPr(r);
      return pr ? [{ id: `pr:${sessionKey(r)}`, group: "branches" as const, title: `#${pr.number} ${r.git?.branch ?? ""}`.trim(), meta: r.profile }] : [];
    }),
  ];

  palette.push({ id: NEW_CHAT, group: "commands", title: t("v3app.palette.newChat"), meta: t("v3app.palette.newChatMeta") });

  const targets: OpenTarget[] = (feeds.openTargets?.targets ?? []).map((t) => ({ target: t.target, label: t.label, kind: t.kind, installed: t.installed, app: t.app, launcher: t.launcher }));

  // The dialog's facts follow the plan as it is now: its tool, folder and chosen account.
  const live = env.draft ?? env.plan;
  // The account the CLI's routing picks for this folder; the tool's default account until that is read.
  const route = env.route && (!env.route.for || (env.route.for.tool === live.tool && env.route.for.folder === live.folder)) ? env.route : null;
  const routedName = route?.profile && route.profile.startsWith(`${live.tool}/`) ? route.profile.slice(live.tool.length + 1) : null;
  const routed = routedName ? vm.accounts.find((a) => a.tool === live.tool && a.name === routedName) : undefined;
  const chosen = live.account ? vm.accounts.find((a) => a.tool === live.tool && a.name === live.account) : undefined;
  // A disabled account is never started on (the CLI skips it), so it is never shown as the target.
  const startable = vm.accounts.filter((a) => a.tool === live.tool && !a.disabled);
  const shown = chosen ?? routed ?? startable.find((a) => a.isDefault) ?? startable[0];
  const planLimits = shown ? limitAccount(shown, now, plainOf(shown.tool), vm.accounts) : null;
  const ask = askCandidates(route, vm.accounts, live.tool);
  const accountsOf = (tool: string) => vm.accounts.filter((a) => a.tool === tool && !a.disabled).map((a) => ({ name: a.name, color: a.color }));
  const facts: NewSessionFacts = {
    gitState: folderGitState(live.folder, rows),
    terminalApp: startTerminalName(feeds.openTargets, env.terminalApp),
    // Until `host list` has answered, hosting is not claimed missing (the plan assumes the same).
    hosting: feeds.host?.mode ?? "persistent",
    thinkingLevels: THINKING_LEVELS,
    advisorTools: { claude: capsOf("claude").advisor, codex: capsOf("codex").advisor, antigravity: capsOf("antigravity").advisor },
    addDirTools: { claude: capsOf("claude").addDir, codex: capsOf("codex").addDir, antigravity: capsOf("antigravity").addDir },
    models: { claude: CLAUDE_MODELS.map((m) => ({ id: m.id, label: m.label })), codex: [], antigravity: [] },
    folders: recentFolders(rows),
    home: env.home ?? null,
    accounts: { claude: accountsOf("claude"), codex: accountsOf("codex"), antigravity: accountsOf("antigravity") },
    account: {
      name: shown?.name ?? "—",
      color: shown?.color ?? "blue",
      ...(chosen ? { chosen: true as const } : {}),
      reason: !shown ? `no ${TOOL_LABEL[live.tool]} account to start on` : chosen ? "chosen here" : route?.blocked ? route.blocked : routed ? (route?.why[0] ?? "the folder's rule") : shown?.isDefault ? "the account for plain starts" : "the only account of this tool",
      limits: planLimits ?? { key: "none", tool: live.tool === "codex" ? "codex" : "claude", name: "—", color: "blue", protect: 98, next: false, signIn: false, checkedMs: null, windows: [] },
      // Reasons belong to the routed account; shown beside another one they would mislead.
      why: routed && !chosen ? (route?.why ?? []) : [],
      paceText: null,
    },
    ...(ask ? { ask } : {}),
    ...(!shown ? { noAccount: true as const } : {}),
    // What the start passes: the account chosen here, else none — the CLI routes, as the box shows.
    command: startCommand(live, live.account ?? (ask ? "ask" : null)),
    nowMs: now,
    // Read for this folder only: another folder's default never shows here.
    ...(env.tree && env.tree.for === live.folder ? { tree: { on: env.tree.on, source: env.tree.source, git: env.tree.git }, shared: env.tree.shared } : {}),
    // The stored projects with their members, main first (2.1); none: the dialog offers folders only (J2).
    ...(env.projects?.length ? { projects: env.projects.map(projectChoice) } : {}),
  };

  const health: V3Data["health"] =
    feeds.engine && !feeds.engine.running ? { state: "down", sinceMs: env.engineDownSince ?? now, hostedRunning: feeds.engine.hostedRunning, ...(feeds.engine.elsewhere ? { elsewhere: true as const } : {}) } : readyHealth(feeds.engine);

  return {
    nowMs: now,
    health,
    needs,
    away: feeds.needs?.away ?? null,
    history: doneToday(feeds.needs?.history ?? [], now),
    ownerQuestions: feeds.ownerQuestions ?? null,
    activity: activityFromEntries(feeds.activity ?? []),
    sessions,
    paused,
    runs,
    limits,
    trayAccounts,
    accounts: pageAccounts,
    table,
    library,
    vaultBytes: feeds.library?.vaultBytes ?? 0,
    autoKeep: feeds.library?.autoKeep ?? true,
    tools: vm.tools,
    palette,
    appearance: env.appearance,
    prefersDark: env.prefersDark,
    openIn: {
      targets,
      defaultTarget: feeds.openTargets?.default ?? null,
      lastUsed: feeds.openTargets?.lastUsed ?? null,
      perRepo: feeds.openTargets?.perRepo ?? {},
      terminal: feeds.openTargets?.terminal ?? null,
      terminals: feeds.openTargets?.terminals ?? [],
      focusTerminal: env.focusTerminal,
      linksAsAccount: env.linksAsAccount ?? false,
      terminalSync: feeds.terminalSync?.enabled ?? null,
      // Only the desktop apps of a tool, and only where they are installed (spec §7.7).
      agentApps: vm.surfaces.filter((x) => x.kind === "desktop" && x.detected && AGENT_APPS.includes(x.id)).map((x) => ({ id: x.id, label: x.name, tool: x.tool })),
    },
    ...(env.projects ? { projects: [...env.projects] } : {}),
    agents: { rows: feeds.agents?.agents ?? [], suggestions: feeds.agents?.suggestions ?? [] },
    remote: { remoteControl: feeds.remote?.remoteControlAccounts ?? [], ssh: feeds.remote?.ssh ?? false, ...(feeds.remote ? { doors: feeds.remote.doors, start: feeds.remote.start, refused: feeds.remote.refused } : {}) },
    newSession: { initial: env.plan, facts },
    link: linkFor(vm, now),
    decision: (subject) => decisionFor(subject, vm, rows, now),
    chatHere: (key) => !!env.chats?.has(key),
    bar: (key): BarSession | null => {
      const r = byKey.get(key);
      if (!r) return null;
      const a = accountOf(r);
      return {
        key,
        hosted: hosted.has(key) || !!env.chats?.has(key),
        // Only a tmux window can be joined from the user's terminal; a chat has none.
        attachable: hosted.has(key),
        // Started in the chat: there is no program in a terminal to switch to.
        ...(env.chats?.has(key) && !hosted.has(key) ? { terminalWhy: noTerminalWhy() } : {}),
        ...externalWhere(r, key, hosted.has(key) || !!env.chats?.has(key), env),
        // In the chat too: its popover would offer no model, and thinking only says it was set at the start.
        ...(r.provider === "codex" && (hosted.has(key) || !!env.chats?.has(key)) ? { respawnWhy: codexRespawnWhy() } : {}),
        // v3.1: chat and terminal share one conversation for Claude and Codex.
        chatAvailable: r.provider === "claude" || r.provider === "codex",
        ...(r.trust ? { trust: r.trust } : {}),
        ...(r.browserLeg === "public" ? { browser: { leg: "public" as const, account: r.profile, origins: typeof r.browserOrigins === "number" ? r.browserOrigins : null, ...(r.browserGate === "recorded" || r.browserGate === "advisory" ? { gate: r.browserGate } : {}) } } : {}),
        view: env.chats?.has(key) ? "chat" : hosted.has(key) ? "terminal" : (env.ownViews?.get(key) ?? "chat"),
        account: { name: r.profile, color: colorOf(r), fiveH: fiveH(a), protect: a?.threshold ?? 98 },
        model: modelLabel(runsOn(r, env).modelId),
        modelId: runsOn(r, env).modelId,
        thinking: runsOn(r, env).effort,
        contextPct: r.context?.pct ?? null,
        tool: r.provider,
        contextTokens: r.context?.contextTokens ?? null,
        windowTokens: r.context?.windowTokens ?? null,
        startedMs: r.birthtimeMs ?? null,
        cache: r.cache ?? null,
        repo: r.git?.repoRoot ?? null,
        place: { cwd: r.cwd ?? null, project: projectOf(r), projectRoot: rootOf(r), branch: r.git?.branch ?? null, worktree: !!r.git?.worktree, changed: env.changes.has(key) ? env.changes.get(key)!.length + (env.changesMore?.get(key) ?? 0) : (r.git?.changed ?? null), ahead: r.git?.ahead ?? undefined, behind: r.git?.behind ?? undefined, ...withCheckouts(r, key) },
      };
    },
    models: (key): ModelChoices | null => {
      const r = byKey.get(key);
      if (!r || (r.provider !== "claude" && r.provider !== "codex")) return null;
      const on = runsOn(r, env);
      const id = (on.modelId ?? "").toLowerCase();
      const effort = on.effort;
      // Codex keeps the model its config names; only its reasoning level changes here.
      const models = r.provider === "claude" ? CLAUDE_MODELS : [];
      return {
        models,
        current: models.find((m) => id.includes(m.id))?.id ?? null,
        thinking: THINKING_LEVELS[r.provider],
        currentThinking: effort,
        thinkingWhy: env.chats?.has(key) ? t("v3app.thinkingWhy") : undefined,
      };
    },
    summary: (key): SummaryFacts | null => {
      const r = byKey.get(key);
      if (!r) return null;
      // The open PR, else the newest one made from this head: Summary says its lifecycle.
      const pr = currentPr(r) ?? prsOf(r)[0];
      const a = accountOf(r);
      const n = nextStep(r, waitingIn.has(key) && focusOk(r, key));
      // The Changes list is the authority: once read, the count is its length, so Summary and
      // Changes agree. Before the first read the hooks' count stands in.
      if (r.git) env.wantChanges(key);
      const files = env.changes.get(key);
      return {
        next: n && { text: n.text, action: n.prompt ? promptAction(canType(key)) : n.action },
        pr: pr ? { number: pr.number, url: pr.url, ci: pr.ci, lifecycle: pr.lifecycle, mergeable: pr.mergeable, review: pr.review, failingChecks: pr.failingChecks } : null,
        git: r.git ? { branch: r.git.branch, worktree: r.git.worktree, changed: files ? files.length + (env.changesMore?.get(key) ?? 0) : r.git.changed, ahead: r.git.ahead, behind: r.git.behind } : null,
        ...withCheckouts(r, key),
        limit: nearLimit(a) ? t("v3app.nearLimit", { name: a!.name, pct: fiveH(a) ?? "?" }) : null,
        more: {
          id: r.sessionId,
          host: hosted.has(key) ? t("v3app.hostedByNexus") : r.surface === "desktop-app" ? "Claude Desktop" : t("v3app.yourTerminalAlone"),
          library: keptText(r),
          // The Children window's count and words, so the two never disagree.
          children: childSummary(sessions.find((x) => x.key === key)?.children ?? childrenOf(r, (k) => byKey.get(k), childCtx)),
        },
      };
    },
    changes: (key) => {
      env.wantChanges(key);
      return env.changes.get(key) ?? [];
    },
    changesMore: (key) => env.changesMore?.get(key) ?? 0,
    checkouts: (key) => {
      const r = byKey.get(key);
      return r ? withCheckouts(r, key).checkouts ?? null : null;
    },
    withoutPr: (key) => {
      const r = byKey.get(key);
      return r ? commitsWithoutPr(r) : null;
    },
    changesSource: (key) => {
      const src = env.changesExtra?.get(key)?.source;
      return src?.kind === "local" ? { kind: "local", snapshot: src.snapshot ? relativeAge(src.snapshot, now ?? Date.now()) : null } : { kind: "git" };
    },
    shelves: (key) => (env.changesExtra?.get(key)?.shelves ?? []).map((e) => ({ id: e.id, message: e.message, ago: relativeAge(e.created, now ?? Date.now()), files: e.files, kind: e.kind })),
    stashes: (key) => (env.changesExtra?.get(key)?.stashes ?? []).map((e) => ({ ref: e.ref, message: e.message, ago: relativeAge(e.created, now ?? Date.now()), files: e.files, branch: e.branch })),
    ...(env.markSeen ? { markSeen: env.markSeen } : {}),
    next: (key) => {
      const r = byKey.get(key);
      const n = r ? nextStep(r, waitingIn.has(key) && focusOk(r, key)) : null;
      return n && { text: n.text, action: n.prompt ? promptAction(canType(key)) : n.action };
    },
    menu: (key) => {
      const r = byKey.get(key);
      // Stop turn: a turn running in a tmux window this app hosts (a chat stops its own turn).
      const working = !!env.canInterrupt && hosted.has(key) && !env.chats?.has(key) && !!r && sessionFromRow(r, env.now).state === "working";
      return menuFor(r, hosted.has(key), feeds.host?.mode ?? "ephemeral", capsOf, working);
    },
    // v3.1: "Commit…" opens the Review page, where staged changes are committed.
    commitAvailable: true,
  };
}

type Route = AdapterEnv["route"];

/** Strategy ask: the accounts of `tool` a person picks from, in the CLI's order;
 *  undefined when there is no choice to make. The CLI's own pick is the fallback
 *  for scripts, never for a person. Pure. */
export function askCandidates(route: Route, accounts: readonly Account[], tool: string): { name: string; color: IdentityColor }[] | undefined {
  const found = (route?.ask ?? []).flatMap((name) => accounts.filter((a) => a.tool === tool && a.name === name)).map((a) => ({ name: a.name, color: a.color }));
  return found.length > 1 ? found : undefined;
}

/** Which Claude account a new chat starts on: the routed one, else the default;
 *  under strategy ask, the candidates to ask about instead. Pure. */
export function chatStart(route: Route, accounts: readonly Account[]): { profile: string } | { ask: { name: string; color: IdentityColor }[] } | null {
  // A route read for another tool (the New-session dialog's last pick) says nothing about Claude.
  const own = route?.profile?.startsWith("claude/") ? route : null;
  const ask = askCandidates(own, accounts, "claude");
  if (ask) return { ask };
  const profile = own?.profile ? own.profile.slice("claude/".length) : accounts.find((a) => a.tool === "claude" && a.isDefault)?.name;
  return profile ? { profile } : null;
}

/** Which Claude account a chat started from a session (Investigate link) runs on: that
 *  session's own when it is a Claude account still here and not disabled; else as a new chat. Pure. */
export function chatStartFrom(from: { provider: string; profile: string }, route: Route, accounts: readonly Account[]): ReturnType<typeof chatStart> {
  if (from.provider === "claude" && accounts.some((a) => a.tool === "claude" && a.name === from.profile && !a.disabled)) return { profile: from.profile };
  return chatStart(route, accounts);
}

/** What the New-session dialog opens with: the project's last start, or — on
 *  the first start there — hosted by Agent Nexus (owner, 2026-11-26), your terminal where
 *  there is no tmux to host in. Pure. */
export function initialPlan(folder: string, last: RememberedStart | null, hosting: "persistent" | "ephemeral" = "persistent"): NewSessionPlan {
  const base = { folder, gitState: null, worktree: false };
  if (!last) return { ...base, tool: "claude", model: "opus", thinking: "high", where: hosting === "persistent" ? "hosted" : "terminal" };
  // `host start` refuses without tmux, so a remembered hosted start opens in the user's terminal there.
  return { ...base, ...last, ...(last.where === "hosted" && hosting !== "persistent" ? { where: "terminal" as const } : {}), remembered: true };
}

/** A stored project as the New-session dialog offers it: members main first, each named by its folder. Pure. */
export function projectChoice(p: ProjectJson): ProjectChoice {
  const main = p.members.find((m) => m.main) ?? p.members[0];
  const ordered = main ? [main, ...p.members.filter((m) => m !== main)] : p.members;
  return { id: p.id, name: p.name, revision: p.revision, ...(p.startDefaults ? { defaults: p.startDefaults } : {}), members: ordered.map((m) => ({ path: m.path, name: m.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || m.path, main: m === main, present: m.present })) };
}

/** The project a new session in `folder` opens on (J4): the stored project of the newest session there, if it names one. Pure. */
export function startProjectFor(folder: string, rows: readonly SessionRow[], projects: readonly ProjectJson[] | null | undefined): ProjectJson | null {
  if (!projects?.length) return null;
  const hit = [...rows].sort((a, b) => b.mtimeMs - a.mtimeMs).find((r) => r.cwd === folder && r.project && "id" in r.project);
  const id = hit?.project && "id" in hit.project ? hit.project.id : null;
  return id ? (projects.find((p) => p.id === id) ?? null) : null;
}

/** The model, thinking and worktree a plan starts with — only what its tool takes. Pure. */
export function startChoice(p: NewSessionPlan): StartChoice {
  return {
    ...(p.model && p.tool !== "antigravity" ? { model: p.model } : {}),
    ...(THINKING_LEVELS[p.tool].includes(p.thinking) ? { effort: p.thinking } : {}),
    // Only for a tool whose capability record has an advisor (the built-in table: the same keys the CLI answers).
    ...(p.advisor && capsFromStatus(p.tool, undefined).advisor ? { advisor: p.advisor } : {}),
    // Further members of the project the start reaches (J6): only a tool that takes added folders, only in a project.
    ...(p.project && p.reach?.length && capsFromStatus(p.tool, undefined).addDir ? { reach: p.reach } : {}),
    // Only a choice that differs from the repository default it showed is sent; left at the default, nothing is,
    // and the CLI places the start itself (a folder that is a tree already stays the one: ADR-012 6).
    ...(p.treeDefault !== undefined && p.worktree === p.treeDefault ? {} : p.worktree ? { worktree: true } : p.treeDefault ? { noWorktree: true } : {}),
  };
}

/** The exact command the New-session dialog previews — the one its start runs.
 *  `account`: the one named on it; null lets the CLI route; "ask" marks one still to be chosen. Pure. */
export function startCommand(p: NewSessionPlan, account: string | null | "ask"): string {
  const q = (s: string) => (/^[\w./:@-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
  const choice = choiceFlags(startChoice(p)).map(q);
  const who = account === "ask" ? ["<account>"] : account ? [q(account)] : [];
  if (p.where === "hosted") return ["agent-nexus", "host", "start", ...who, "--provider", p.tool, "--cwd", q(p.folder), ...choice].join(" ");
  return ["agent-nexus", "run", ...who, "--provider", p.tool, "--cwd", q(p.folder), ...choice, "--new-window"].join(" ");
}

/** The terminal `run --new-window` opens: the one set in Settings (the CLI's
 *  pick), Terminal for Warp, which cannot be asked to run a command; `fallback`
 *  until Settings is read. Pure. */
export function startTerminalName(o: V3Feeds["openTargets"], fallback: string): string {
  const id = o?.terminal;
  if (!id) return fallback;
  if (id === "warp") return "Terminal";
  return o.terminals.find((t) => t.id === id)?.name ?? fallback;
}

/** The folder a new session opens on: the newest session's, else home ("~" until home is known). Pure. */
export function lastStartFolder(rows: readonly SessionRow[], home: string | null): string {
  return recentFolders(rows, 1)[0] ?? home ?? "~";
}

/** The folders sessions ran in, newest first. Pure. */
function recentFolders(rows: readonly SessionRow[], limit = 8): string[] {
  const out: string[] = [];
  for (const r of [...rows].sort((a, b) => b.mtimeMs - a.mtimeMs)) {
    if (r.cwd && !out.includes(r.cwd)) out.push(r.cwd);
    if (out.length >= limit) break;
  }
  return out;
}

/** Where a start in `folder` is remembered: the main repository it belongs to —
 *  also from a worktree or a subfolder — as the sessions' git facts know it; the
 *  folder itself when none does. Pure. */
export function startKey(folder: string, rows: readonly SessionRow[]): string {
  const inside = (dir: string) => folder === dir || folder.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
  for (const r of rows) {
    const g = r.git;
    if (g && inside(g.toplevel)) return g.repoRoot ?? g.toplevel;
  }
  return folder;
}

/** The switch requests the window acts on. Pure. */
export function linkFor(vm: ViewModel, now: number): NonNullable<V3Data["link"]> {
  const rows = vm.switchRequests ?? [];
  const asked = rows.filter((r) => r.state === "open" && r.raisedBy === "ac" && Date.parse(r.expiresAt) > now).map((r) => ({ id: r.id, account: r.account }));
  const accounts = [...new Set(rows.map((r) => r.account))];
  const answered = accounts.filter((a) => answeredElsewhere(rows, a.replace("/", ":"), now) !== null);
  return { asked, answered };
}

/** The limit decision sheet for an account subject (`claude/work` or `claude:work`). */
export function decisionFor(subject: string, vm: ViewModel, rows: readonly SessionRow[], now: number) {
  // An account (`claude/work`, `claude:work`) or one session (`claude/work/<id>`): then only that session moves.
  const parts = subject.split("/");
  const only = parts.length === 3 ? subject : null;
  const id = subject.includes(":") ? subject : `${parts[0]}:${parts[1]}`;
  const a = vm.accounts.find((x) => x.id === id);
  if (!a) return null;
  const w = bindingWindow(a);
  if (!w) return null;
  // Only accounts the CLI would itself use: ready (not near or at its limit, signed in) and read recently.
  const others = vm.accounts
    .filter((x) => x.tool === a.tool && x.id !== a.id && !x.disabled && x.state === "ready" && x.checkedAt !== null && now - x.checkedAt <= STALE_MS)
    .sort((x, y) => roomOf(y) - roomOf(x) || x.liveSessions - y.liveSessions);
  const resetsAt = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  const mins = Number.isFinite(resetsAt) ? Math.max(0, Math.round((resetsAt - now) / 60_000)) : null;
  // The account's active sessions only — a turn running; one waiting for the person,
  // idle or long silent is not moved (owner, 2026-12-01). One session picked by name moves whatever its state.
  // A turn that ended while a workflow or agents it started still run reads idle;
  // it is working, as the session list shows it, and spends the account like one.
  const byKey = new Map(rows.map((r) => [sessionKey(r), r]));
  const stateOf = (r: SessionRow): SessionState => {
    const own = sessionFromRow(r, now).state;
    return r.live && QUIET_SESSION_STATES.has(own) && workRunsUnder(childrenOf(r, (k) => byKey.get(k))) ? "working" : own;
  };
  const moving = rows
    .filter((r) => (only ? sessionKey(r) === only : r.live && accountId(r.provider, r.profile) === a.id))
    .map((r) => ({ r, state: stateOf(r) }))
    .filter(({ state }) => only !== null || ACTIVE_SESSION_STATES.has(state));
  const assigned = spreadSessions(
    moving.map(({ r, state }) => ({ key: sessionKey(r), demand: sessionDemand(r, state) })),
    others,
  );
  // An unnamed session goes by its project folder, as in the session list; the id only as a last resort.
  const titleOf = (r: SessionRow) => r.library?.name || (vm.hideSummaries ? null : r.summary) || basename(r.cwd) || r.sessionId.slice(0, 8);
  const sessions: SheetSession[] = moving.map(({ r, state }) => ({ key: sessionKey(r), title: titleOf(r), model: modelLabel(r.context?.model), target: assigned.get(sessionKey(r)) ?? "", state }));
  // A Desktop session runs on Desktop's own login: a rebind of the profile does not move it.
  const alsoOn = rows.filter((r) => r.live && r.surface !== "desktop-app" && accountId(r.provider, r.profile) === a.id).map((r) => ({ key: sessionKey(r), title: titleOf(r) }));
  // The heaviest session's account: the one the sheet names when it names one.
  const heaviest = [...moving].sort((x, y) => sessionDemand(y.r, y.state) - sessionDemand(x.r, x.state))[0];
  const suggestion = (heaviest && assigned.get(sessionKey(heaviest.r))) ?? others[0]?.name ?? "";
  const spread = new Set(sessions.map((s) => s.target)).size > 1;
  return {
    account: a.name,
    tool: a.tool,
    // The sheet also opens from Move at any level; only a near or limited account is "near limit".
    nearLimit: nearLimit(a),
    // The accounts a session can move to, most room first; the picker offers these only.
    targets: others.map((x) => ({ name: x.name, color: x.color, busy: x.liveSessions > 0 })),
    pctUsed: w.utilization ?? 0,
    window: windowLabel(w.key, w.label),
    resetsIn: mins === null ? t("dialogs.sheet.resetsUnknown") : mins >= 60 ? t("dialogs.sheet.resetsHm", { h: Math.floor(mins / 60), m: mins % 60 }) : t("dialogs.sheet.resetsM", { m: mins }),
    sessions,
    alsoOn,
    suggestion,
    suggestionWhy: suggestion ? (spread ? t("dialogs.sheet.whySpread") : t("dialogs.sheet.whyRoom")) : undefined,
    askedByAgentConfig: (vm.switchRequests ?? []).some((r) => r.state === "open" && r.raisedBy === "ac" && r.account === cliAccount(a.id) && Date.parse(r.expiresAt) > now),
    ...paceWording(vm, a, now),
  };
}

const hoursText = (h: number) => (h < 48 ? t("dialogs.sheet.hours", { n: Math.max(1, Math.round(h)) }) : t("dialogs.sheet.days", { n: Math.round(h / 24) }));

/** An open pace request words the sheet (road-to-limits-that-last-the-whole-run
 *  4.2) — unless the account is at its limit, where the limit wording is the true one. */
function paceWording(vm: ViewModel, a: Account, now: number): { pace?: { title: string; sub: string } } {
  if (a.state === "near-limit" || a.state === "limited") return {};
  const r = (vm.switchRequests ?? []).find((x) => requestKind(x) === "pace" && x.state === "open" && x.account === cliAccount(a.id) && Date.parse(x.expiresAt) > now);
  if (!r) return {};
  const to = r.candidates[0];
  const resetMs = r.reason.resetsAt ? Date.parse(r.reason.resetsAt) - now : NaN;
  const reset = Number.isFinite(resetMs) && resetMs > 0 ? t("dialogs.sheet.paceReset", { eta: hoursText(resetMs / 3_600_000) }) : "";
  const spare = to ? t("dialogs.sheet.paceSpare", { name: to.target.split("/")[1] ?? to.target, pct: to.spareAtReset ?? 0 }) : "";
  return { pace: { title: t("dialogs.sheet.paceTitle", { account: a.name, eta: hoursText(r.reason.etaFull ?? 0) }), sub: `${reset}${spare}${t("dialogs.sheet.paceRest")}` } };
}

/** The window that binds an account: the fullest one, the 5h window on a tie (as the limits strip). Pure. */
function bindingWindow(a: Account): Account["windows"][number] | undefined {
  const five = a.windows.find((x) => x.key === "five_hour");
  let best = five ?? a.windows[0];
  for (const x of a.windows) if ((x.utilization ?? -1) > (best?.utilization ?? -1)) best = x;
  return best;
}

/** Percent left on an account: its fullest 5h or week window decides. Pure. */
function roomOf(a: Account): number {
  const used = a.windows.filter((w) => w.key === "five_hour" || w.key === "seven_day").map((w) => w.utilization ?? 0);
  return 100 - Math.max(0, ...used);
}

/** What a session is likely to spend next, relative to the others. Pure.
 *  A guess from what is known now — nothing knows the work still ahead: a turn
 *  in progress spends now, a bigger model and a fuller context cost more per
 *  turn, and helper sessions spend alongside it. */
export function sessionDemand(r: SessionRow, state: SessionState): number {
  const activity = state === "working" ? 3 : state === "needs-you" || state === "waiting" || state === "pause-requested" ? 1.5 : 1;
  const m = (r.context?.model ?? "").toLowerCase();
  const model = m.includes("opus") || m.includes("fable") ? 2 : m.includes("haiku") ? 0.5 : 1;
  const ctx = 1 + Math.min(100, Math.max(0, r.context?.pct ?? 0)) / 100;
  return activity * model * ctx + 0.5 * (r.childCount ?? 0);
}

/** Percent points one unit of demand is assumed to take from an account, and
 *  one session already running there. Both are rough weights, not measurements:
 *  they only make the next pick see that an account has taken on work. */
const POINTS_PER_DEMAND = 10;
const POINTS_PER_RUNNING = 10;

/** Each session to an account: the heaviest first, each to the account with the
 *  most room left after what it already carries. Pure. */
export function spreadSessions(sessions: { key: string; demand: number }[], accounts: Account[]): Map<string, string> {
  const left = new Map(accounts.map((a) => [a.name, roomOf(a) - POINTS_PER_RUNNING * a.liveSessions]));
  const out = new Map<string, string>();
  for (const s of [...sessions].sort((x, y) => y.demand - x.demand)) {
    let best: string | null = null;
    for (const a of accounts) if (best === null || left.get(a.name)! > left.get(best)!) best = a.name;
    if (best === null) break;
    out.set(s.key, best);
    left.set(best, left.get(best)! - POINTS_PER_DEMAND * s.demand);
  }
  return out;
}
