/**
 * Live sessions (owner, 2026-11-30): a board for what runs now, opened from the left stripe above
 * Councils — "wo man einfach sieht welche Sessions aktiv sind, welche Profile, wie der Verbrauch
 * ist, der Context". In the boards' look (Arena, Council): a header with the count and one segment
 * per session, then a card per session — every card the same rows, nothing wraps. A click opens the
 * session's info in a flyout (context, tokens so far, how long it runs, messages, tools, files,
 * git); its footer opens the session (owner, 2026-11-30, second round: no accounts section).
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Activity, Bot, Flame, Gavel, GitBranch, Minimize2, Snowflake, Swords, Users, X } from "lucide-react";
import { cn } from "../lib/utils.js";
import { Segmented } from "../ui/Segmented.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import { t, tp } from "../i18n/index.js";
import { formatCacheLine, formatTokensK, type SessionCache } from "../transforms.js";
import { AccountMark, Act, ago, duration, pct } from "./kit.js";
import { AppMono } from "./menus.js";
import { liveOrder, statusGroup, type ChildModel, type RowSession, type StatusGroup } from "./sessions.js";
import type { BarSession } from "./workbench.js";
import type { RunKind, RunRow } from "./runs.js";
import type { AsEvent } from "./timeline.js";
import type { IdentityColor } from "../vm/types.js";
import "./board/board.css";
import { CheckoutList } from "./checkout-sections.js";
import type { Checkout } from "./checkouts.js";

export interface LiveCard {
  key: string;
  title: string;
  state: RowSession["state"];
  group: StatusGroup;
  tool: "claude" | "codex" | "antigravity";
  account: { name: string; color?: IdentityColor };
  model: string | null;
  thinking: string | null;
  contextPct: number | null;
  contextTokens: number | null;
  windowTokens: number | null;
  cache: SessionCache | null;
  /** Hosted here, or the app it runs in. */
  where: string | null;
  branch: string | null;
  worktree: boolean;
  changed: number | null;
  ahead: number | null;
  behind: number | null;
  cwd: string | null;
  /** The checkouts the session reaches, when several (4.2); absent: one. */
  checkouts?: Checkout[];
  pr: { number: number; ci: string } | null;
  subagents: { running: number; total: number };
  runs: Partial<Record<RunKind, number>>;
  startedMs: number | null;
  lastActiveMs: number | null;
  quiet: string | null;
  /** How often the context was cleared in this conversation (0: never). */
  clears: number;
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
    return {
      key: s.key,
      title: s.title,
      state: s.state,
      group: statusGroup(s),
      tool: s.tool ?? "claude",
      account: s.account,
      model: b?.model ?? null,
      thinking: b?.thinking ?? null,
      contextPct: b?.contextPct ?? null,
      contextTokens: b?.contextTokens ?? null,
      windowTokens: b?.windowTokens ?? null,
      cache: b?.cache ?? null,
      where: b ? (b.hosted ? "Hosted" : (b.where ?? null)) : null,
      branch: b?.place?.branch ?? s.branch,
      worktree: !!b?.place?.worktree,
      changed: b?.place?.changed ?? null,
      ahead: b?.place?.ahead ?? null,
      behind: b?.place?.behind ?? null,
      cwd: b?.place?.cwd ?? null,
      ...(b?.place?.checkouts ? { checkouts: b.place.checkouts } : {}),
      pr: s.pr ? { number: s.pr.number, ci: s.pr.ci } : null,
      subagents: sub,
      runs: mine,
      startedMs: b?.startedMs ?? null,
      lastActiveMs: s.lastActiveMs ?? null,
      quiet: s.quiet ?? null,
      clears: s.clears ?? 0,
    };
  });
}

export interface ConversationStats {
  prompts: number;
  replies: number;
  tools: number;
  toolsFailed: number;
  files: number;
  added: number;
  removed: number;
  subagents: number;
  compactions: number;
  errors: number;
  /** Time the agent spent in its turns, where the transcript records it. */
  workMs: number | null;
  /** The latest cost a host stated: Claude and ACP report the session's total so far, so it is never summed. */
  costUsd: number | null;
  /** Summed over the messages; null when the transcript reports none (Codex, an older one). */
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
}

/** What a session's whole conversation adds up to, for its info. Pure. */
export function conversationStats(events: readonly AsEvent[]): ConversationStats {
  const s: ConversationStats = { prompts: 0, replies: 0, tools: 0, toolsFailed: 0, files: 0, added: 0, removed: 0, subagents: 0, compactions: 0, errors: 0, workMs: null, costUsd: null, tokens: null };
  const paths = new Set<string>();
  const replies = new Set<string>();
  for (const e of events) {
    if (e.t === "message") {
      if (e.role === "user") s.prompts += 1;
      // One reply can be several text blocks of one message: counted once.
      else replies.add(e.id.split(":")[0]);
    } else if (e.t === "tool.started") s.tools += 1;
    else if (e.t === "tool.finished" && !e.ok) s.toolsFailed += 1;
    else if (e.t === "diff") {
      if (e.path) paths.add(e.path);
      s.added += e.added;
      s.removed += e.removed;
    } else if (e.t === "subagent.started") s.subagents += 1;
    else if (e.t === "notice" && e.kind === "compacted") s.compactions += 1;
    else if (e.t === "error") s.errors += 1;
    else if (e.t === "turn.end") {
      if (e.durationMs != null) s.workMs = (s.workMs ?? 0) + e.durationMs;
      if (e.costUsd != null) s.costUsd = e.costUsd;
    } else if (e.t === "usage") {
      const t = (s.tokens ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      t.input += e.input;
      t.output += e.output;
      t.cacheRead += e.cacheRead;
      t.cacheWrite += e.cacheWrite;
    }
  }
  s.replies = replies.size;
  s.files = paths.size;
  return s;
}

/** Context fill as a tone: past 80 % it warns, past 92 % it alerts. Pure. */
export const contextTone = (p: number | null): "ok" | "warn" | "alert" | "none" => (p == null ? "none" : p >= 92 ? "alert" : p >= 80 ? "warn" : "ok");

const TOOL_MONO = { claude: "C", codex: "Cx", antigravity: "Ag" } as const;
const TOOL_NAME = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" } as const;
const FILL = { ok: "bg-ac-ok", warn: "bg-ac-warn", alert: "bg-ac-alert", none: "bg-ac-line2" } as const;
const TEXT = { ok: "text-ac-soft", warn: "text-ac-warn-text", alert: "text-ac-alert-text", none: "text-ac-muted" } as const;
const RUN_ICON: Record<RunKind, typeof Swords> = { arena: Swords, council: Users, panel: Gavel };
const groupWord = (g: StatusGroup) => t(g === "Needs you" ? "live.groupNeeds" : g === "Running" ? "live.groupWorking" : "live.groupIdle");
/** `where` as the card shows it: "Hosted" is this app's own marker, anything else is already the shown name. */
const whereText = (w: string) => (w === "Hosted" ? t("live.hosted") : w === t("v3app.yourTerminal") ? t("v3app.yourTerminalAlone") : w);

type Show = "all" | StatusGroup;

/** `read`: the session's whole conversation, for the numbers in its info; absent: the info leaves them out. */
export function LivePage({ sessions, bar, runs, nowMs, onOpen, read }: { sessions: readonly RowSession[]; bar: (key: string) => BarSession | null; runs: readonly RunRow[]; nowMs: number; onOpen: (key: string) => void; read?: (key: string) => Promise<readonly AsEvent[]> }) {
  const cards = useMemo(() => liveCards(sessions, bar, runs), [sessions, bar, runs]);
  const [show, setShow] = useState<Show>("all");
  const [picked, setPicked] = useState<string | null>(null);
  const count = (g: StatusGroup) => cards.filter((c) => c.group === g).length;
  const working = count("Running");
  const needs = count("Needs you");
  const idle = count("Idle");
  const visible = show === "all" ? cards : cards.filter((c) => c.group === show);
  const open = cards.find((c) => c.key === picked) ?? null;

  return (
    <div data-live-page="" className="relative flex min-h-0 min-w-0 flex-1">
      <div data-live-scroll="" className="min-w-0 flex-1 overflow-y-auto px-5 pb-8 pt-4">
        <header className="relative overflow-hidden rounded-[10px] border border-ac-line bg-ac-panel px-4 py-3">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-ac-ok-tint text-ac-ok-text">
              <Activity className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-[14px] font-semibold text-ac-text">{t("live.title")}</h2>
              <p className="truncate text-[11.5px] text-ac-muted">{t("live.subtitle")}</p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px]">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-ac-ok-tint px-2 py-0.5 text-ac-ok-text">
                  {working > 0 && <span className="ab-pulse inline-block size-1.5 rounded-full bg-current" />}
                  {tp("live.working", working)}
                </span>
                {needs > 0 && <span className="rounded-full bg-ac-warn-tint px-2 py-0.5 text-ac-warn-text">{tp("live.needYou", needs)}</span>}
                <span className="rounded-full bg-ac-raise px-2 py-0.5 text-ac-soft">{t("live.idleCount", { count: idle })}</span>
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-[22px] font-semibold leading-none tabular-nums text-ac-text">
                {working}
                <span className="text-[13px] font-normal text-ac-muted"> / {cards.length}</span>
              </div>
              <div className="mt-1 text-[11px] text-ac-muted">{t("live.workingLabel")}</div>
            </div>
          </div>
          {/* One segment per session, in the list's order: what runs at a glance. */}
          {cards.length > 0 && (
            <div className="mt-3 flex h-1.5 gap-0.5" aria-hidden>
              {cards.map((c) => (
                <span key={c.key} className={cn("flex-1 rounded-full", c.group === "Running" ? (c.quiet ? "bg-ac-ok opacity-60" : "ab-pulse bg-ac-ok") : c.group === "Needs you" ? "bg-ac-warn" : "bg-ac-line2")} />
              ))}
            </div>
          )}
        </header>

        <section aria-label={t("live.sessions")} className="mt-5">
          <div className="mb-2 flex items-center gap-2">
            <h3 className="text-[12px] font-semibold uppercase tracking-wide text-ac-muted">{t("live.sessions")}</h3>
            <span className="text-[11.5px] text-ac-soft">{t("live.liveCount", { count: cards.length })}</span>
            <span className="ml-auto">
              <Segmented
                size="sm"
                label={t("live.show")}
                value={show}
                onChange={setShow}
                options={[
                  { value: "all", label: t("live.filterAll", { count: cards.length }) },
                  { value: "Running", label: t("live.filterWorking", { count: working }) },
                  { value: "Needs you", label: t("live.filterNeeds", { count: needs }) },
                  { value: "Idle", label: t("live.filterIdle", { count: idle }) },
                ]}
              />
            </span>
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-2">
            {visible.map((c) => (
              <SessionCard key={c.key} c={c} nowMs={nowMs} picked={c.key === picked} onPick={() => setPicked((k) => (k === c.key ? null : c.key))} />
            ))}
          </div>
          {visible.length === 0 && <p className="rounded-[10px] border border-dashed border-ac-line px-3 py-8 text-center text-xs text-ac-muted">{cards.length ? t("live.noneInState") : t("live.noneRunning")}</p>}
        </section>
      </div>
      {open && <SessionInfo key={open.key} c={open} nowMs={nowMs} read={read} onClose={() => setPicked(null)} onOpen={() => onOpen(open.key)} />}
    </div>
  );
}

/** The cache as one small mark: warm, cold (the next turn re-sends), compacted; its line on hover. */
function CacheMark({ cache }: { cache: SessionCache | null }) {
  if (!cache || cache.state === "unknown") return null;
  const line = formatCacheLine(cache);
  const Icon = cache.state === "warm" ? Flame : cache.state === "cold" ? Snowflake : Minimize2;
  return (
    <span title={line} aria-label={line} className={cn("ml-auto inline-flex shrink-0 items-center", cache.state === "warm" ? "text-ac-ok-text" : cache.state === "cold" ? "text-ac-warn-text" : "text-ac-muted")}>
      <Icon className="size-3.5" />
    </span>
  );
}

function SessionCard({ c, nowMs, picked, onPick }: { c: LiveCard; nowMs: number; picked: boolean; onPick: () => void }) {
  const ct = contextTone(c.contextPct);
  const runs = (Object.keys(c.runs) as RunKind[]).filter((k) => c.runs[k]);
  return (
    <button
      type="button"
      data-live-session={c.key}
      aria-pressed={picked}
      onClick={onPick}
      title={t("live.cardTitle", { title: c.title })}
      className={cn(
        "relative flex flex-col gap-2 rounded-[10px] border border-ac-line bg-ac-panel p-2.5 text-left outline-none transition-transform hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-ac-brand",
        c.group === "Running" && !c.quiet && "ab-ring",
        c.group === "Needs you" && "border-ac-warn",
        picked && "ring-2 ring-ac-brand",
      )}
    >
      {/* Four rows on every card, each one line: the cards in a row line up. */}
      <span className="flex h-5 min-w-0 items-center gap-2">
        <SessionStateIcon state={c.state} quiet={!!c.quiet} />
        <span title={TOOL_NAME[c.tool]} className="inline-flex">
          <AppMono m={TOOL_MONO[c.tool]} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ac-text">{c.title}</span>
        {c.lastActiveMs != null && <span className="shrink-0 whitespace-nowrap text-[11px] text-ac-muted">{ago(nowMs - c.lastActiveMs)}</span>}
      </span>

      <span className="flex h-5 min-w-0 items-center gap-1.5 whitespace-nowrap text-[11.5px] text-ac-soft">
        {c.account.color && <AccountMark color={c.account.color} />}
        <span className="shrink-0">{c.account.name}</span>
        <span className="min-w-0 flex-1 truncate text-ac-muted">{c.model ? `· ${c.model}${c.thinking ? ` · ${c.thinking}` : ""}` : ""}</span>
        {c.where && <span className="shrink-0 rounded-full bg-ac-raise px-1.5 text-[11px] text-ac-soft">{whereText(c.where)}</span>}
      </span>

      <span className="grid h-5 grid-cols-[52px_1fr_auto] items-center gap-2 whitespace-nowrap">
        <span className="text-[11px] text-ac-muted">{t("live.context")}</span>
        {c.contextPct == null ? (
          <span className="col-span-2 text-[11px] text-ac-faint">{t("live.notReadYet")}</span>
        ) : (
          <>
            <span className="relative h-1.5 overflow-hidden rounded-full bg-ac-line">
              <span className={cn("ab-bar absolute inset-y-0 left-0 rounded-full", FILL[ct])} style={{ width: `${Math.min(100, c.contextPct)}%` }} />
            </span>
            <span className={cn("font-ac-mono text-[11px] tabular-nums", TEXT[ct])}>
              {pct(c.contextPct)}
              {c.contextTokens ? <span className="text-ac-muted"> · {formatTokensK(c.contextTokens)}</span> : null}
            </span>
          </>
        )}
      </span>

      <span className="flex h-5 min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11px] text-ac-muted">
        {c.group === "Needs you" && <span className="shrink-0 rounded-full bg-ac-warn-tint px-1.5 text-ac-warn-text">{t("live.needsYouBadge")}</span>}
        {c.branch && (
          <span className="inline-flex min-w-0 shrink items-center gap-1 rounded-full bg-ac-raise px-1.5" title={c.branch}>
            <GitBranch className="size-3 shrink-0" />
            <span className="truncate">{c.branch}</span>
          </span>
        )}
        {c.pr != null && <span className="shrink-0 rounded-full bg-ac-raise px-1.5">#{c.pr.number}</span>}
        {c.subagents.total > 0 && (
          <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-1.5", c.subagents.running ? "bg-ac-ok-tint text-ac-ok-text" : "bg-ac-raise")} title={tp("live.subagentsTitle", c.subagents.total, { running: c.subagents.running })}>
            <Bot className="size-3" />
            {c.subagents.running ? `${c.subagents.running}/${c.subagents.total}` : c.subagents.total}
          </span>
        )}
        {runs.map((k) => {
          const Icon = RUN_ICON[k];
          return (
            <span key={k} className="inline-flex shrink-0 items-center gap-1 rounded-full bg-ac-brand-tint px-1.5 text-ac-brand-text" title={tp(`live.runRunning.${k}`, c.runs[k]!)}>
              <Icon className="size-3" />
              {c.runs[k]}
            </span>
          );
        })}
        <CacheMark cache={c.cache} />
      </span>
    </button>
  );
}

/** A label and its value, one line. */
function Fact({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="grid min-h-[22px] min-w-0 grid-cols-[112px_minmax(0,1fr)] items-center gap-2 text-[12px]" title={title}>
      <dt className="text-ac-muted">{label}</dt>
      <dd className="min-w-0 truncate text-ac-text">{children}</dd>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-t border-ac-line px-4 py-3 first:border-t-0">
      <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{title}</h4>
      <dl>{children}</dl>
    </section>
  );
}

const n = (v: number) => v.toLocaleString("en-US");
/** Tokens short: 980, 42.1k, 4.25M. Pure. */
export const tokensShort = (v: number) => (v >= 1_000_000 ? `${+(v / 1_000_000).toFixed(2)}M` : v >= 1_000 ? `${+(v / 1_000).toFixed(1)}k` : String(v));
/** A PR's CI state in words: the three the CLI reports, anything else as it comes. */
const ciState = (ci: string) => (ci === "FAILURE" ? t("live.ciFailing") : ci === "SUCCESS" ? t("live.ciSuccess") : ci === "PENDING" ? t("live.ciPending") : ci.toLowerCase());
const usd = (v: number) => `$${v < 1 ? v.toFixed(3) : v.toFixed(2)}`;

/** The session's details, beside the cards; the footer opens it. Esc closes. */
function SessionInfo({ c, nowMs, read, onClose, onOpen }: { c: LiveCard; nowMs: number; read?: (key: string) => Promise<readonly AsEvent[]>; onClose: () => void; onOpen: () => void }) {
  const [stats, setStats] = useState<ConversationStats | "loading" | "failed" | null>(read ? "loading" : null);
  useEffect(() => {
    if (!read) return;
    let alive = true;
    read(c.key).then(
      (ev) => alive && setStats(conversationStats(ev)),
      () => alive && setStats("failed"),
    );
    return () => void (alive = false);
  }, [c.key, read]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const ct = contextTone(c.contextPct);
  const st = typeof stats === "object" ? stats : null;
  const runs = (Object.keys(c.runs) as RunKind[]).filter((k) => c.runs[k]);
  return (
    // Beside the cards, not over them: the grid narrows and every card stays in view.
    <div role="dialog" aria-label={t("live.detailsLabel", { title: c.title })} className="flex w-[380px] shrink-0 flex-col border-l border-ac-line bg-ac-panel">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-ac-line px-4">
        <SessionStateIcon state={c.state} quiet={!!c.quiet} />
        <AppMono m={TOOL_MONO[c.tool]} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ac-text" title={c.title}>
          {c.title}
        </span>
        <button type="button" aria-label={t("common.close")} title={t("live.closeTip")} onClick={onClose} className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-ac-muted hover:bg-ac-raise hover:text-ac-text">
          <X className="size-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Group title={t("live.groupSession")}>
          <Fact label={t("live.status")}>
            <span className={c.group === "Needs you" ? "text-ac-warn-text" : c.group === "Running" ? "text-ac-ok-text" : undefined}>{groupWord(c.group)}</span>
            {c.quiet && <span className="text-ac-muted"> · {c.quiet}</span>}
          </Fact>
          <Fact label={t("live.account")}>
            <span className="inline-flex items-center gap-1.5">
              {c.account.color && <AccountMark color={c.account.color} />}
              {c.account.name} <span className="text-ac-muted">· {TOOL_NAME[c.tool]}</span>
            </span>
          </Fact>
          <Fact label={t("live.model")}>{c.model ? `${c.model}${c.thinking ? ` · ${c.thinking}` : ""}` : <span className="text-ac-muted">{t("live.notKnown")}</span>}</Fact>
          {c.where && <Fact label={t("live.runsIn")}>{whereText(c.where)}</Fact>}
          <Fact label={t("live.runningFor")}>{c.startedMs != null ? `${duration(nowMs - c.startedMs)}` : <span className="text-ac-muted">{t("live.notKnown")}</span>}</Fact>
          <Fact label={t("live.lastActivity")}>{c.lastActiveMs != null ? ago(nowMs - c.lastActiveMs) : <span className="text-ac-muted">{t("live.notKnown")}</span>}</Fact>
        </Group>

        <Group title={t("live.context")}>
          {c.contextPct == null ? (
            <p className="py-[3px] text-[12px] text-ac-muted">{t("live.notReadYetSentence")}</p>
          ) : (
            <>
              <div className="mb-1.5 mt-0.5 flex items-center gap-2">
                <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-ac-line">
                  <span className={cn("ab-bar absolute inset-y-0 left-0 rounded-full", FILL[ct])} style={{ width: `${Math.min(100, c.contextPct)}%` }} />
                </span>
                <span className={cn("font-ac-mono text-[12px] tabular-nums", TEXT[ct])}>{pct(c.contextPct)}</span>
              </div>
              {c.contextTokens != null && (
                <Fact label={t("live.inUse")}>
                  {t("live.tokens", { count: n(c.contextTokens) })}{c.windowTokens ? <span className="text-ac-muted"> {t("live.ofWindow", { window: tokensShort(c.windowTokens) })}</span> : null}
                </Fact>
              )}
            </>
          )}
          {c.cache && c.cache.state !== "unknown" && <Fact label={t("live.cache")}>{formatCacheLine(c.cache)}</Fact>}
        </Group>

        {read && (
          <Group title={t("live.conversation")}>
            {stats === "loading" ? (
              <p className="py-[3px] text-[12px] text-ac-muted">{t("live.reading")}</p>
            ) : stats === "failed" ? (
              <p className="py-[3px] text-[12px] text-ac-muted">{t("live.readFailed")}</p>
            ) : st ? (
              <>
                <Fact label={t("live.yourMessages")}>{n(st.prompts)}</Fact>
                <Fact label={t("live.replies")}>{n(st.replies)}</Fact>
                <Fact label={t("live.toolCalls")}>
                  {n(st.tools)}
                  {st.toolsFailed > 0 && <span className="text-ac-alert-text"> · {t("live.failed", { count: n(st.toolsFailed) })}</span>}
                </Fact>
                <Fact label={t("live.filesEdited")}>
                  {n(st.files)}
                  {st.files > 0 && (
                    <span className="font-ac-mono text-[11px]">
                      {" "}
                      <span className="text-ac-ok-text">+{n(st.added)}</span> <span className="text-ac-alert-text">−{n(st.removed)}</span>
                    </span>
                  )}
                </Fact>
                {st.subagents > 0 && <Fact label={t("live.subagents")}>{t("live.subagentsStarted", { count: n(st.subagents) })}</Fact>}
                {st.compactions > 0 && <Fact label={t("live.compacted")}>{tp("live.compactedTimes", st.compactions, { count: n(st.compactions) })}</Fact>}
                {c.clears > 0 && <Fact label={t("conversation.info.label")}>{tp("conversation.info.cleared", c.clears, { count: n(c.clears) })}</Fact>}
                {st.errors > 0 && <Fact label={t("live.errors")}><span className="text-ac-alert-text">{n(st.errors)}</span></Fact>}
                {st.workMs != null && <Fact label={t("live.agentAtWork")}>{duration(st.workMs)}</Fact>}
              </>
            ) : null}
          </Group>
        )}

        {read && st && (
          <Group title={t("live.tokensSoFar")}>
            {st.tokens ? (
              <>
                <Fact label={t("live.total")} title={t("live.totalTip")}>
                  <span className="font-medium">{tokensShort(st.tokens.input + st.tokens.output + st.tokens.cacheRead + st.tokens.cacheWrite)}</span>
                </Fact>
                <Fact label={t("live.output")}>{n(st.tokens.output)}</Fact>
                <Fact label={t("live.input")}>{n(st.tokens.input)}</Fact>
                <Fact label={t("live.cacheRead")}>{n(st.tokens.cacheRead)}</Fact>
                <Fact label={t("live.cacheWritten")}>{n(st.tokens.cacheWrite)}</Fact>
                {st.costUsd != null && <Fact label={t("live.cost")}>{usd(st.costUsd)}</Fact>}
              </>
            ) : (
              <p className="py-[3px] text-[12px] text-ac-muted">{c.tool === "claude" ? t("live.noUsageTranscript") : t("live.noUsageTool", { tool: TOOL_NAME[c.tool] })}</p>
            )}
          </Group>
        )}

        <Group title={t("live.work")}>
          <Fact label={t("live.branch")} title={c.branch ?? undefined}>
            {c.branch ?? <span className="text-ac-muted">{t("live.none")}</span>}
            {c.worktree && <span className="text-ac-muted"> · {t("live.worktree")}</span>}
          </Fact>
          {c.changed != null && <Fact label={t("live.changedFiles")}>{n(c.changed)}</Fact>}
          {(c.ahead != null || c.behind != null) && (
            <Fact label={t("live.aheadBehind")}>
              ↑{c.ahead ?? 0} ↓{c.behind ?? 0}
            </Fact>
          )}
          {c.pr && (
            <Fact label={t("live.pullRequest")}>
              #{c.pr.number} <span className={c.pr.ci === "FAILURE" ? "text-ac-alert-text" : "text-ac-muted"}>· {t("live.ci", { state: ciState(c.pr.ci) })}</span>
            </Fact>
          )}
          {c.subagents.total > 0 && (
            <Fact label={t("live.subagents")}>
              {t("live.running", { count: c.subagents.running })} <span className="text-ac-muted">{t("live.ofTotal", { total: c.subagents.total })}</span>
            </Fact>
          )}
          {runs.length > 0 && <Fact label={t("live.runningUnder")}>{runs.map((k) => tp(`live.runUnder.${k}`, c.runs[k]!)).join(" · ")}</Fact>}
          {c.checkouts && (
            <div className="py-1">
              <CheckoutList checkouts={c.checkouts} />
            </div>
          )}
          {c.cwd && (
            <Fact label={t("live.folder")} title={c.cwd}>
              <span className="font-ac-mono text-[11px]">{c.cwd}</span>
            </Fact>
          )}
        </Group>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-ac-line px-4 py-2.5">
        <Act onClick={onClose}>{t("common.close")}</Act>
        <Act kind="accent" onClick={onOpen}>
          {t("live.showSession")}
        </Act>
      </div>
    </div>
  );
}
