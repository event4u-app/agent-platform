/**
 * Live sessions (owner, 2026-11-30): a board for what runs now, opened from the left stripe above
 * Councils — "wo man einfach sieht welche Sessions aktiv sind, welche Profile, wie der Verbrauch
 * ist, der Context, Limits". In the boards' look (Arena, Council): a header with the count and one
 * segment per session, the accounts in use with their windows, then a card per session with its
 * model, context, cache and what runs under it. A card opens its session.
 */
import { useMemo, useState } from "react";
import { Activity, Bot, ChevronRight, GitBranch, Gavel, Swords, Users } from "lucide-react";
import { cn } from "../lib/utils.js";
import { Segmented } from "../ui/Segmented.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import { formatCacheLine, formatTokensK, type SessionCache } from "../transforms.js";
import { AccountMark, ago, duration, pct } from "./kit.js";
import { AppMono } from "./menus.js";
import { liveOrder, statusGroup, type ChildModel, type RowSession, type StatusGroup } from "./sessions.js";
import { isStale, tone, type LimitAccount, type LimitWindow } from "./limits.js";
import type { BarSession } from "./workbench.js";
import type { RunKind, RunRow } from "./runs.js";
import type { IdentityColor } from "../vm/types.js";
import "./board/board.css";

export interface LiveCard {
  key: string;
  title: string;
  state: RowSession["state"];
  group: StatusGroup;
  tool: "claude" | "codex" | "antigravity";
  account: { name: string; color?: IdentityColor };
  /** "claude/work": the limits account it draws on (its tool and account name). */
  accountKey: string;
  model: string | null;
  thinking: string | null;
  contextPct: number | null;
  contextTokens: number | null;
  cache: SessionCache | null;
  /** Hosted here, or the app it runs in. */
  where: string | null;
  branch: string | null;
  pr: number | null;
  subagents: { running: number; total: number };
  runs: Partial<Record<RunKind, number>>;
  lastActiveMs: number | null;
  quiet: string | null;
}

const walk = (kids: readonly ChildModel[], f: (c: ChildModel) => void) => kids.forEach((c) => (f(c), walk(c.children ?? [], f)));

/** The live sessions as the board shows them, in the list's order (needs you · working · rest). Pure. */
export function liveCards(sessions: readonly RowSession[], bar: (key: string) => BarSession | null, runs: readonly RunRow[]): LiveCard[] {
  return liveOrder(sessions).map((s) => {
    const b = bar(s.key);
    const sub = { running: 0, total: 0 };
    walk(s.children, (c) => {
      if (c.kind !== "subagent") return;
      sub.total += c.count ?? 1;
      if (c.state === "working") sub.running += 1;
    });
    const mine: Partial<Record<RunKind, number>> = {};
    for (const r of runs) if (r.sessionKey === s.key && r.running) mine[r.kind] = (mine[r.kind] ?? 0) + 1;
    const tool = s.tool ?? "claude";
    return {
      key: s.key,
      title: s.title,
      state: s.state,
      group: statusGroup(s),
      tool,
      account: s.account,
      accountKey: `${tool}/${s.account.name}`,
      model: b?.model ?? null,
      thinking: b?.thinking ?? null,
      contextPct: b?.contextPct ?? null,
      contextTokens: b?.contextTokens ?? null,
      cache: b?.cache ?? null,
      where: b ? (b.hosted ? "Hosted" : (b.where ?? null)) : null,
      branch: s.branch,
      pr: s.pr?.number ?? null,
      subagents: sub,
      runs: mine,
      lastActiveMs: s.lastActiveMs ?? null,
      quiet: s.quiet ?? null,
    };
  });
}

export interface LiveAccount {
  a: LimitAccount;
  sessions: number;
  working: number;
  needs: number;
}

/** The accounts the live sessions run on, busiest first; the rest after, in their own order. Pure. */
export function liveAccounts(cards: readonly LiveCard[], accounts: readonly LimitAccount[]): { inUse: LiveAccount[]; rest: LimitAccount[] } {
  const inUse: LiveAccount[] = [];
  const rest: LimitAccount[] = [];
  for (const a of accounts) {
    if (a.disabled) continue;
    const on = cards.filter((c) => c.accountKey === a.key);
    if (on.length) inUse.push({ a, sessions: on.length, working: on.filter((c) => c.group === "Running").length, needs: on.filter((c) => c.group === "Needs you").length });
    else rest.push(a);
  }
  inUse.sort((x, y) => y.working - x.working || y.sessions - x.sessions);
  return { inUse, rest };
}

/** Context fill as a tone: past 80 % it warns, past 92 % it alerts. Pure. */
export const contextTone = (p: number | null): "ok" | "warn" | "alert" | "none" => (p == null ? "none" : p >= 92 ? "alert" : p >= 80 ? "warn" : "ok");

const TOOL_MONO = { claude: "C", codex: "Cx", antigravity: "Ag" } as const;
const TOOL_NAME = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" } as const;
const FILL = { ok: "bg-ac-ok", warn: "bg-ac-warn", alert: "bg-ac-alert", none: "bg-ac-line2" } as const;
const TEXT = { ok: "text-ac-soft", warn: "text-ac-warn-text", alert: "text-ac-alert-text", none: "text-ac-muted" } as const;
const RUN_ICON: Record<RunKind, typeof Swords> = { arena: Swords, council: Users, panel: Gavel };
const RUN_WORD: Record<RunKind, string> = { arena: "arena", council: "council", panel: "panel" };

type Show = "all" | StatusGroup;

export function LivePage({ sessions, bar, runs, accounts, nowMs, onOpen, onAccount }: { sessions: readonly RowSession[]; bar: (key: string) => BarSession | null; runs: readonly RunRow[]; accounts: readonly LimitAccount[]; nowMs: number; onOpen: (key: string) => void; onAccount?: (key: string) => void }) {
  const cards = useMemo(() => liveCards(sessions, bar, runs), [sessions, bar, runs]);
  const { inUse, rest } = useMemo(() => liveAccounts(cards, accounts), [cards, accounts]);
  const [show, setShow] = useState<Show>("all");
  const count = (g: StatusGroup) => cards.filter((c) => c.group === g).length;
  const working = count("Running");
  const needs = count("Needs you");
  const idle = count("Idle");
  const visible = show === "all" ? cards : cards.filter((c) => c.group === show);

  return (
    <div data-live-page="" className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 pb-8 pt-4">
      <header className="relative overflow-hidden rounded-[10px] border border-ac-line bg-ac-panel px-4 py-3">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-ac-ok-tint text-ac-ok-text">
            <Activity className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold text-ac-text">Live sessions</h2>
            <p className="truncate text-[11.5px] text-ac-muted">What runs now: on which account, how full each context is, and how much the accounts have left.</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px]">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-ac-ok-tint px-2 py-0.5 text-ac-ok-text">
                {working > 0 && <span className="ab-pulse inline-block size-1.5 rounded-full bg-current" />}
                {working} working
              </span>
              {needs > 0 && <span className="rounded-full bg-ac-warn-tint px-2 py-0.5 text-ac-warn-text">{needs} need you</span>}
              <span className="rounded-full bg-ac-raise px-2 py-0.5 text-ac-soft">{idle} idle</span>
              <span className="rounded-full bg-ac-raise px-2 py-0.5 text-ac-soft">
                {inUse.length} {inUse.length === 1 ? "account" : "accounts"} in use
              </span>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <div className="text-[22px] font-semibold leading-none tabular-nums text-ac-text">
              {working}
              <span className="text-[13px] font-normal text-ac-muted"> / {cards.length}</span>
            </div>
            <div className="mt-1 text-[11px] text-ac-muted">working</div>
          </div>
        </div>
        {/* One segment per session, in the list's order: what runs at a glance. */}
        {cards.length > 0 && (
          <div className="mt-3 flex h-1.5 gap-0.5" aria-hidden>
            {cards.map((c) => (
              <span key={c.key} title={c.title} className={cn("flex-1 rounded-full", c.group === "Running" ? (c.quiet ? "bg-ac-ok opacity-60" : "ab-pulse bg-ac-ok") : c.group === "Needs you" ? "bg-ac-warn" : "bg-ac-line2")} />
            ))}
          </div>
        )}
      </header>

      <section aria-label="Accounts" className="mt-5">
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-[12px] font-semibold uppercase tracking-wide text-ac-muted">Accounts</h3>
          <span className="text-[11.5px] text-ac-soft">
            {inUse.length} in use · {rest.length} free
          </span>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-2">
          {inUse.map((x) => (
            <AccountCard key={x.a.key} x={x} nowMs={nowMs} onOpen={onAccount} />
          ))}
          {rest.map((a) => (
            <AccountCard key={a.key} x={{ a, sessions: 0, working: 0, needs: 0 }} nowMs={nowMs} onOpen={onAccount} />
          ))}
        </div>
      </section>

      <section aria-label="Sessions" className="mt-7">
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-[12px] font-semibold uppercase tracking-wide text-ac-muted">Sessions</h3>
          <span className="text-[11.5px] text-ac-soft">{cards.length} live</span>
          <span className="ml-auto">
            <Segmented
              size="sm"
              label="Show"
              value={show}
              onChange={setShow}
              options={[
                { value: "all", label: `All ${cards.length}` },
                { value: "Running", label: `Working ${working}` },
                { value: "Needs you", label: `Needs you ${needs}` },
                { value: "Idle", label: `Idle ${idle}` },
              ]}
            />
          </span>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-2">
          {visible.map((c) => (
            <SessionCard key={c.key} c={c} nowMs={nowMs} onOpen={onOpen} />
          ))}
        </div>
        {visible.length === 0 && <p className="rounded-[10px] border border-dashed border-ac-line px-3 py-8 text-center text-xs text-ac-muted">{cards.length ? "No session in this state right now." : "No session runs right now."}</p>}
      </section>
    </div>
  );
}

/** One window of an account: label · bar with the pace tick · used · reset. */
function WindowBar({ w, protect, stale, nowMs }: { w: LimitWindow; protect: number; stale: boolean; nowMs: number }) {
  const t = tone(w.used, protect);
  return (
    <div className="grid grid-cols-[64px_1fr_34px_54px] items-center gap-2">
      <span className="truncate text-[11px] text-ac-muted">{w.label.replace("week · ", "week ")}</span>
      <span className="relative h-1.5 overflow-hidden rounded-full bg-ac-line">
        {w.used != null && <span className={cn("ab-bar absolute inset-y-0 left-0 rounded-full", FILL[t === "none" ? "ok" : t])} style={{ width: `${Math.min(100, w.used)}%` }} />}
        {w.pace != null && <span title={`An even pace would be at ${Math.round(w.pace)}% now`} className="absolute inset-y-0 w-px bg-ac-text opacity-60" style={{ left: `${Math.min(100, w.pace)}%` }} />}
      </span>
      <span className={cn("text-right font-ac-mono text-[11px] tabular-nums", TEXT[t], stale && "italic")}>{pct(w.used)}</span>
      <span className="truncate text-right font-ac-mono text-[11px] text-ac-muted">{w.resetsAtMs ? `↻ ${duration(w.resetsAtMs - nowMs)}` : ""}</span>
    </div>
  );
}

function AccountCard({ x, nowMs, onOpen }: { x: LiveAccount; nowMs: number; onOpen?: (key: string) => void }) {
  const { a } = x;
  const stale = isStale(a, nowMs);
  const free = x.sessions === 0;
  return (
    <button
      type="button"
      data-live-account={a.key}
      onClick={onOpen && (() => onOpen(a.key))}
      disabled={!onOpen}
      className={cn("flex flex-col gap-1.5 rounded-[10px] border border-ac-line bg-ac-panel p-2.5 text-left transition-transform enabled:hover:-translate-y-px", x.working > 0 && "ab-alive", free && "opacity-60")}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <AccountMark color={a.color} />
        <span className="truncate text-[12.5px] font-medium text-ac-text">{a.name}</span>
        <span className="shrink-0 text-[11px] text-ac-muted">{a.tool === "codex" ? "Codex" : "Claude"}</span>
        {a.plan && <span className="min-w-0 truncate text-[11px] text-ac-muted">· {a.plan}</span>}
        {a.next && (
          <span className="ml-auto shrink-0 rounded-full bg-ac-raise px-1.5 text-[10px] text-ac-soft" title="Next for new sessions">
            next
          </span>
        )}
      </span>
      {a.signIn ? (
        <span className="py-1 text-[11.5px] text-ac-warn-text">Sign-in needed</span>
      ) : a.windows.length ? (
        a.windows.slice(0, 3).map((w) => <WindowBar key={w.label} w={w} protect={a.protect} stale={stale} nowMs={nowMs} />)
      ) : (
        <span className="py-1 text-[11.5px] text-ac-muted">No reading yet</span>
      )}
      <span className="mt-0.5 flex items-center gap-2 border-t border-ac-line pt-1.5 text-[11px] text-ac-muted">
        {free ? (
          "No live session"
        ) : (
          <>
            <span>
              {x.sessions} {x.sessions === 1 ? "session" : "sessions"}
            </span>
            {x.working > 0 && (
              <span className="inline-flex items-center gap-1 text-ac-ok-text">
                <span className="ab-pulse inline-block size-1.5 rounded-full bg-current" />
                {x.working} working
              </span>
            )}
            {x.needs > 0 && <span className="text-ac-warn-text">{x.needs} need you</span>}
          </>
        )}
        {stale && a.checkedMs != null && <span className="ml-auto italic">read {duration(nowMs - a.checkedMs)} ago</span>}
      </span>
    </button>
  );
}

function SessionCard({ c, nowMs, onOpen }: { c: LiveCard; nowMs: number; onOpen: (key: string) => void }) {
  const ct = contextTone(c.contextPct);
  const cache = formatCacheLine(c.cache);
  const runs = (Object.keys(c.runs) as RunKind[]).filter((k) => c.runs[k]);
  return (
    <button
      type="button"
      data-live-session={c.key}
      onClick={() => onOpen(c.key)}
      title={`Open ${c.title}`}
      className={cn(
        "group relative flex flex-col gap-2 rounded-[10px] border border-ac-line bg-ac-panel p-2.5 text-left outline-none transition-transform hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-ac-brand",
        c.group === "Running" && !c.quiet && "ab-ring",
        c.group === "Needs you" && "border-ac-warn",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <SessionStateIcon state={c.state} quiet={!!c.quiet} />
        <span title={TOOL_NAME[c.tool]} className="inline-flex">
          <AppMono m={TOOL_MONO[c.tool]} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ac-text">{c.title}</span>
        {c.lastActiveMs != null && <span className="shrink-0 text-[11px] text-ac-muted">{ago(nowMs - c.lastActiveMs)}</span>}
      </span>

      <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ac-soft">
        {c.account.color && <AccountMark color={c.account.color} />}
        <span className="shrink-0">{c.account.name}</span>
        {c.model && <span className="min-w-0 truncate text-ac-muted">· {c.model}{c.thinking ? ` · ${c.thinking}` : ""}</span>}
        {c.where && <span className="ml-auto shrink-0 rounded-full bg-ac-raise px-1.5 text-[10.5px] text-ac-soft">{c.where}</span>}
      </span>

      {/* Context: how full the window is, in the session bar's word and number. */}
      <span className="grid grid-cols-[64px_1fr_auto] items-center gap-2" title={c.contextPct == null ? "Context not read yet" : `Context ${Math.round(c.contextPct)}% used${c.contextTokens ? ` · ~${formatTokensK(c.contextTokens)} tokens` : ""}`}>
        <span className="text-[11px] text-ac-muted">Context</span>
        <span className="relative h-1.5 overflow-hidden rounded-full bg-ac-line">{c.contextPct != null && <span className={cn("ab-bar absolute inset-y-0 left-0 rounded-full", FILL[ct])} style={{ width: `${Math.min(100, c.contextPct)}%` }} />}</span>
        <span className={cn("font-ac-mono text-[11px] tabular-nums", TEXT[ct])}>
          {pct(c.contextPct)}
          {c.contextTokens ? <span className="text-ac-muted"> · {formatTokensK(c.contextTokens)}</span> : null}
        </span>
      </span>

      <span className="mt-auto flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-ac-muted">
        {c.group === "Needs you" && <span className="rounded-full bg-ac-warn-tint px-1.5 text-ac-warn-text">needs you</span>}
        {c.quiet && <span className="rounded-full bg-ac-raise px-1.5">{c.quiet}</span>}
        {c.branch && (
          <span className="inline-flex min-w-0 max-w-[150px] items-center gap-1 rounded-full bg-ac-raise px-1.5" title={c.branch}>
            <GitBranch className="size-3 shrink-0" />
            <span className="truncate">{c.branch}</span>
          </span>
        )}
        {c.pr != null && <span className="rounded-full bg-ac-raise px-1.5">#{c.pr}</span>}
        {c.subagents.total > 0 && (
          <span className={cn("inline-flex items-center gap-1 rounded-full px-1.5", c.subagents.running ? "bg-ac-ok-tint text-ac-ok-text" : "bg-ac-raise")} title={`${c.subagents.total} subagents, ${c.subagents.running} running`}>
            <Bot className="size-3" />
            {c.subagents.running ? `${c.subagents.running}/${c.subagents.total}` : c.subagents.total}
          </span>
        )}
        {runs.map((k) => {
          const Icon = RUN_ICON[k];
          return (
            <span key={k} className="inline-flex items-center gap-1 rounded-full bg-ac-brand-tint px-1.5 text-ac-brand-text" title={`${c.runs[k]} ${RUN_WORD[k]} running`}>
              <span className="ab-pulse inline-block size-1.5 rounded-full bg-current" />
              <Icon className="size-3" />
              {c.runs[k]}
            </span>
          );
        })}
        {cache && <span className={cn("ml-auto shrink-0", c.cache?.state === "cold" && "text-ac-warn-text")}>{cache}</span>}
        <ChevronRight className={cn("size-3.5 shrink-0 text-ac-faint", !cache && "ml-auto")} />
      </span>
    </button>
  );
}
