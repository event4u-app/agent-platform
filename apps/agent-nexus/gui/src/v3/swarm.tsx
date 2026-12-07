/**
 * Swarms (owner, 2026-12-02): one message handed to several agents at once,
 * each its own hosted session (optionally in its own worktree), on accounts the
 * CLI spreads by remaining limit and model cost. The New-session dialog has a
 * New swarm view (`SwarmFields`); the Swarms page lists the recent swarms and
 * runs a council, an arena or a panel over a swarm's results. Data and actions
 * come in as props; nothing here starts anything itself.
 */

import { useEffect, useState } from "react";
import { ExternalLink, Gavel, Minus, Network, Plus, Swords, Trash2, Users } from "lucide-react";

import { cn } from "../lib/utils.js";
import { Button, IconButton } from "../ui/Button.js";
import { Segmented } from "../ui/Segmented.js";
import { ago } from "../ui/format.js";
import { t, tp } from "../i18n/index.js";
import type { SwarmJson, SwarmLiveState, SwarmMode, SwarmPlacementJson, SwarmStatusJson } from "../ipc.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import type { SessionState } from "../vm/types.js";
import { CheckBox, Label } from "./kit.js";
import { PageBody } from "./pages.js";

export type SwarmTool = "claude" | "codex";
export const SWARM_TOOLS: readonly SwarmTool[] = ["claude", "codex"];
const TOOL_NAME: Record<SwarmTool, string> = { claude: "Claude", codex: "Codex" };

export interface SwarmMemberPlan {
  tool: SwarmTool;
  model: string;
  effort: string;
}

/** What the New swarm view starts. */
export interface SwarmStart {
  folder: string;
  worktree: boolean;
  /** The repository default the dialog showed: unticked where it is on starts the members in the folder (`--no-worktree`). */
  treeDefault?: boolean;
  prompt: string;
  members: SwarmMemberPlan[];
}

/** The swarm view's own choices; the folder and the worktree box are the dialog's. */
export interface SwarmDraft {
  /** `tool:model` ("" model: the tool's default) → how many agents run it. */
  picks: Record<string, number>;
  thinking: Record<SwarmTool, string>;
  prompt: string;
}

export const MAX_MEMBERS = 12;

export interface SwarmOption {
  key: string;
  tool: SwarmTool;
  model: string;
  label: string;
}

/** Every tool · model the view offers: each tool's default, then its models. Pure. */
export function swarmOptions(models: Record<SwarmTool, { id: string; label: string }[]>): SwarmOption[] {
  return SWARM_TOOLS.flatMap((tool) => [{ key: `${tool}:`, tool, model: "", label: t("swarm.dialog.default", { tool: TOOL_NAME[tool] }) }, ...models[tool].map((m) => ({ key: `${tool}:${m.id}`, tool, model: m.id, label: `${TOOL_NAME[tool]} · ${m.label}` }))]);
}

/** The members a draft starts, one per agent, in the order offered. Pure. */
export function swarmMembers(d: SwarmDraft, options: readonly SwarmOption[]): SwarmMemberPlan[] {
  return options.flatMap((o) => Array.from({ length: Math.max(0, d.picks[o.key] ?? 0) }, () => ({ tool: o.tool, model: o.model, effort: d.thinking[o.tool] ?? "" })));
}

/** The New swarm view's `swarm start --dry-run` (1.8): read, failed, or not yet back. */
export type PlacementView = { state: "loading" } | { state: "failed"; error: string } | { state: "ready"; members: SwarmPlacementJson[] };

/** What a placement read takes: the dialog's folder and the agents as picked now. Starts nothing. */
export type PlaceSwarm = (o: { folder: string; members: SwarmMemberPlan[] }) => Promise<SwarmPlacementJson[]>;

/** Reads where each agent would start whenever the folder or the agents change, a moment after the last change;
 *  an answer to an earlier pick is dropped. No `place`, or no agent: nothing is read. */
export function usePlacement(place: PlaceSwarm | undefined, folder: string, members: readonly SwarmMemberPlan[], delayMs = 250): PlacementView | null {
  const [view, setView] = useState<PlacementView | null>(null);
  const ask = JSON.stringify([folder, members]);
  useEffect(() => {
    if (!place || members.length === 0) return void setView(null);
    let live = true;
    setView({ state: "loading" });
    const timer = setTimeout(() => {
      place({ folder, members: [...members] }).then(
        (m) => live && setView({ state: "ready", members: m }),
        (e: unknown) => live && setView({ state: "failed", error: e instanceof Error ? e.message.split("\n")[0]! : String(e) }),
      );
    }, delayMs);
    return () => ((live = false), clearTimeout(timer));
    // `ask` stands for folder and members by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, ask, delayMs]);
  return view;
}

const memberName = (tool: SwarmTool, model: string, options: readonly SwarmOption[]) => options.find((o) => o.tool === tool && o.model === model)?.label ?? (model ? `${TOOL_NAME[tool]} · ${model}` : t("swarm.dialog.default", { tool: TOOL_NAME[tool] }));

function placedText(p: SwarmPlacementJson): string {
  if (p.error) return t("swarm.place.error", { error: p.error });
  if (p.placed === "shared") return t("swarm.place.shared", { tool: TOOL_NAME[p.tool] });
  if (p.placed === "asked") return t("swarm.place.asked", { candidates: (p.candidates ?? []).join(", ") });
  return t("swarm.place.best");
}

/** The dry-run per agent: name, account, how it was found. */
function Placement({ view, options }: { view: PlacementView; options: readonly SwarmOption[] }) {
  if (view.state === "loading") return <p className="mt-2 text-[11.5px] text-ac-muted">{t("swarm.place.loading")}</p>;
  if (view.state === "failed") return <p className="mt-2 text-[11.5px] text-ac-alert-text">{t("swarm.place.failed", { error: view.error })}</p>;
  return (
    <ul aria-label={t("swarm.place.list")} className="mt-2 space-y-1">
      {view.members.map((p, i) => (
        <li key={i} data-placed={p.error ? "error" : (p.placed ?? "best")} className="flex items-center gap-2 text-[11.5px]">
          <span className="w-[160px] shrink-0 truncate text-ac-text">{memberName(p.tool, p.model, options)}</span>
          <span className="w-[110px] shrink-0 truncate font-ac-mono text-ac-soft">{p.account ?? t("swarm.page.noAccount")}</span>
          <span className={cn("min-w-0 flex-1 truncate", p.error ? "text-ac-alert-text" : p.placed === "asked" || p.placed === "shared" ? "text-ac-warn-text" : "text-ac-muted")}>{placedText(p)}</span>
        </li>
      ))}
    </ul>
  );
}

const total = (d: SwarmDraft) => Object.values(d.picks).reduce((a, n) => a + Math.max(0, n), 0);

/** The New swarm view: which agents, their thinking, the shared message. */
export function SwarmFields({ draft, set, options, thinkingLevels, hostable, placement }: { draft: SwarmDraft; set: (d: SwarmDraft) => void; options: readonly SwarmOption[]; thinkingLevels: Record<SwarmTool, string[]>; hostable: boolean; placement?: PlacementView | null }) {
  const count = total(draft);
  const pick = (key: string, n: number) => {
    // Never past the cap: a newly ticked model waits until another one is fewer.
    if (n > (draft.picks[key] ?? 0) && count >= MAX_MEMBERS) return;
    const next = { ...draft.picks };
    if (n <= 0) delete next[key];
    else next[key] = n;
    set({ ...draft, picks: next });
  };
  const usedTools = SWARM_TOOLS.filter((tool) => options.some((o) => o.tool === tool && (draft.picks[o.key] ?? 0) > 0) && thinkingLevels[tool].length > 0);
  return (
    <>
      <div className="mt-4">
        <Label aside={tp("swarm.dialog.membersAside", count)}>{t("swarm.dialog.members")}</Label>
        <div role="group" aria-label={t("swarm.dialog.members")} className="grid grid-cols-2 gap-1.5">
          {options.map((o) => {
            const n = draft.picks[o.key] ?? 0;
            return (
              <div key={o.key} data-swarm-option={o.key} className={cn("flex h-8 items-center gap-2 rounded-md border px-2", n > 0 ? "border-ac-brand-line bg-ac-brand-tint" : "border-ac-line")}>
                <CheckBox size={14} checked={n > 0} onChange={() => pick(o.key, n > 0 ? 0 : 1)} label={o.label} />
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-ac-text">{o.label}</span>
                {n > 0 && (
                  <span className="inline-flex shrink-0 items-center gap-0.5">
                    <IconButton label={t("swarm.dialog.fewer", { model: o.label })} className="size-5 [&_svg]:size-3" onClick={() => pick(o.key, n - 1)}>
                      <Minus />
                    </IconButton>
                    <span className="w-4 text-center font-ac-mono text-[11.5px] text-ac-text">{n}</span>
                    <IconButton label={t("swarm.dialog.more", { model: o.label })} className="size-5 [&_svg]:size-3" disabled={count >= MAX_MEMBERS} onClick={() => pick(o.key, n + 1)}>
                      <Plus />
                    </IconButton>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {usedTools.map((tool) => (
        <div key={tool} className="mt-4">
          <Label>{t("swarm.dialog.thinking", { tool: TOOL_NAME[tool] })}</Label>
          <Segmented label={t("swarm.dialog.thinking", { tool: TOOL_NAME[tool] })} size="sm" fill value={draft.thinking[tool]} onChange={(v) => set({ ...draft, thinking: { ...draft.thinking, [tool]: v } })} options={thinkingLevels[tool].map((l) => ({ value: l, label: l[0]!.toUpperCase() + l.slice(1) }))} />
        </div>
      ))}
      <div className="mt-4">
        <Label>{t("swarm.dialog.accounts")}</Label>
        <p className="rounded-[10px] border border-ac-line bg-ac-bg px-3 py-2.5 text-[11.5px] leading-snug text-ac-muted">{t("swarm.dialog.accountsDetail")}</p>
        {placement && <Placement view={placement} options={options} />}
      </div>
      <div className="mt-4">
        <Label aside={t("swarm.dialog.promptAside")}>{t("swarm.dialog.prompt")}</Label>
        <textarea
          aria-label={t("swarm.dialog.prompt")}
          placeholder={t("swarm.dialog.promptPlaceholder")}
          value={draft.prompt}
          rows={5}
          onChange={(e) => set({ ...draft, prompt: e.target.value })}
          className="w-full resize-y rounded-md border border-ac-line2 bg-ac-bg px-2.5 py-2 text-[12.5px] text-ac-text outline-none placeholder:text-ac-faint focus:border-ac-brand-line"
        />
      </div>
      {!hostable && (
        <p role="alert" className="mt-3 rounded-[10px] border border-ac-alert bg-ac-alert-tint px-3 py-2 text-[12px] text-ac-alert-text">
          {t("swarm.dialog.needsTmux")}
        </p>
      )}
    </>
  );
}

/** Can the draft start: agents ticked, a message, a folder, hosting. Pure. */
export function swarmReady(d: SwarmDraft, hostable: boolean, folder: string): boolean {
  const n = total(d);
  return hostable && n > 0 && n <= MAX_MEMBERS && d.prompt.trim().length > 0 && folder !== "~";
}

// ---------- the Swarms page ----------

const MODE_ICON: Record<SwarmMode, typeof Users> = { council: Users, arena: Swords, panel: Gavel };
const MODES: readonly SwarmMode[] = ["council", "arena", "panel"];
const modeLabel = (m: SwarmMode) => (m === "council" ? t("swarm.mode.council") : m === "arena" ? t("swarm.mode.arena") : t("swarm.mode.panel"));
const modeDetail = (m: SwarmMode) => (m === "council" ? t("swarm.mode.councilDetail") : m === "arena" ? t("swarm.mode.arenaDetail") : t("swarm.mode.panelDetail"));
const LIVE_LABEL: Record<SwarmLiveState, () => string> = {
  working: () => t("swarm.live.working"),
  "needs-you": () => t("swarm.live.needsYou"),
  done: () => t("swarm.live.done"),
  "turn-failed": () => t("swarm.live.turnFailed"),
  gone: () => t("swarm.live.gone"),
};

/** A member's live state as the session list draws its session: a finished or failed turn in a live window is idle, a member with no window is done. Pure. */
export function liveDot(s: SwarmLiveState): SessionState {
  return s === "working" ? "working" : s === "needs-you" ? "needs-you" : s === "gone" ? "done" : "idle";
}

type LiveMember = SwarmStatusJson["members"][number];

/** The members of every read swarm that wait for the owner, with their swarm. Pure. */
export function waitingMembers(swarms: readonly SwarmJson[], status: Readonly<Record<string, SwarmStatusJson>>): { swarm: SwarmJson; m: LiveMember }[] {
  return swarms.flatMap((s) => (status[s.id]?.members ?? []).filter((m) => m.state === "needs-you").map((m) => ({ swarm: s, m })));
}

const stateLabel = (s: "planned" | "started" | "failed") => (s === "started" ? t("swarm.page.state.started") : s === "failed" ? t("swarm.page.state.failed") : t("swarm.page.state.planned"));

export interface SwarmsPageProps {
  swarms: readonly SwarmJson[] | null;
  error?: string | null;
  /** The CLI has no `swarm` (older-cli.ts): no swarm to show, none to start. */
  lacking?: boolean;
  nowMs: number;
  /** Sessions that still exist, by key: their members open; others show only their facts. */
  open: (key: string) => void;
  exists?: (key: string) => boolean;
  onNew: () => void;
  onCompare: (id: string, mode: SwarmMode, note: string) => Promise<void>;
  onRemove: (id: string) => void;
  /** `swarm status --json` per swarm id, read now (2.1); absent for a swarm: its stored member states show. */
  status?: Readonly<Record<string, SwarmStatusJson>>;
  /** The task per swarm id, as read from a member's transcript (1.1); never stored. Absent: no task line. */
  tasks?: Readonly<Record<string, string>>;
}

export function SwarmsPage({ swarms, error, lacking = false, nowMs, open, exists = () => true, onNew, onCompare, onRemove, status = {}, tasks = {} }: SwarmsPageProps) {
  const waiting = swarms ? waitingMembers(swarms, status) : [];
  return (
    <PageBody
      title={t("swarm.page.title")}
      sub={t("swarm.page.sub")}
      actions={
        lacking ? undefined : (
          <Button variant="secondary" size="sm" onClick={onNew}>
            <Plus /> {t("swarm.page.new")}
          </Button>
        )
      }
    >
      {lacking && <p className="py-8 text-center text-xs text-ac-muted">{t("swarm.page.lacking")}</p>}
      {error && (
        <p role="alert" className="mb-3 rounded-[10px] border border-ac-alert bg-ac-alert-tint px-3 py-2 text-[12px] text-ac-alert-text">
          {t("swarm.page.loadError", { error })}
        </p>
      )}
      {swarms === null && !error && <p className="py-8 text-center text-xs text-ac-muted">{t("swarm.page.loading")}</p>}
      {swarms?.length === 0 && !lacking && <p className="py-8 text-center text-xs text-ac-muted">{t("swarm.page.empty")}</p>}
      {waiting.length > 0 && (
        <section aria-label={t("swarm.page.needsYou")} className="mb-3 rounded-[10px] border border-ac-line bg-ac-panel px-4 py-3">
          <Label aside={String(waiting.length)}>{t("swarm.page.needsYou")}</Label>
          <ul className="space-y-1">
            {waiting.map(({ swarm, m }) => (
              <li key={`${swarm.id}:${m.n}`} data-member-state={m.state} className="flex items-center gap-3 text-xs">
                <SessionStateIcon state={liveDot(m.state)} />
                <span className="w-[160px] shrink-0 truncate text-ac-text">
                  {TOOL_NAME[m.tool]} · {m.model || t("swarm.page.default")}
                </span>
                <span className="min-w-0 flex-1 truncate text-ac-muted">
                  {(tasks[swarm.id] ?? swarm.prompt)?.split("\n")[0] ?? swarm.folder}
                  {" · "}
                  {m.why}
                </span>
                {m.key && exists(m.key) && (
                  <Button variant="ghost" size="sm" title={t("swarm.page.openTip")} onClick={() => open(m.key!)}>
                    {t("swarm.page.open")} <ExternalLink />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-col gap-3">
        {swarms?.map((s) => (
          <SwarmCard key={s.id} s={s} live={status[s.id]} task={tasks[s.id] ?? s.prompt ?? null} nowMs={nowMs} open={open} exists={exists} onCompare={onCompare} onRemove={onRemove} />
        ))}
      </div>
    </PageBody>
  );
}

function SwarmCard({ s, live, task, nowMs, open, exists, onCompare, onRemove }: { s: SwarmJson; live?: SwarmStatusJson; task: string | null; nowMs: number; open: (key: string) => void; exists: (key: string) => boolean; onCompare: SwarmsPageProps["onCompare"]; onRemove: (id: string) => void }) {
  const [mode, setMode] = useState<SwarmMode>("council");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const started = s.members.filter((m) => m.state === "started").length;
  const at = Date.parse(s.createdAt);
  const compare = () => {
    setBusy(true);
    void onCompare(s.id, mode, note).then(
      () => (setBusy(false), setNote("")),
      () => setBusy(false),
    );
  };
  return (
    <section data-swarm={s.id} aria-label={task?.split("\n")[0] ?? s.folder} className="rounded-[10px] border border-ac-line bg-ac-panel">
      <header className="flex items-start gap-3 border-b border-ac-line px-4 py-3">
        <Network aria-hidden className="mt-0.5 size-4 shrink-0 text-ac-brand-text" />
        <div className="min-w-0 flex-1">
          {task ? <p className="line-clamp-2 whitespace-pre-wrap text-[13px] text-ac-text">{task}</p> : null}
          <p className="mt-1 truncate text-[11px] text-ac-muted">
            <span className="font-ac-mono">{s.folder}</span>
            {" · "}
            {tp("swarm.page.members", s.members.length)}
            {s.worktree ? ` · ${t("swarm.page.worktrees")}` : ""}
            {Number.isFinite(at) ? ` · ${ago(at, nowMs)}` : ""}
          </p>
        </div>
        <IconButton label={t("swarm.page.removeTip")} onClick={() => onRemove(s.id)}>
          <Trash2 />
        </IconButton>
      </header>
      <ul className="divide-y divide-ac-line">
        {s.members.map((m, i) => {
          const can = m.state === "started" && !!m.key && exists(m.key);
          const now = live?.members.find((x) => x.n === i + 1);
          return (
            <li key={i} {...(now ? { "data-member-state": now.state } : {})} className="flex items-center gap-3 px-4 py-2 text-xs">
              {now ? <SessionStateIcon state={liveDot(now.state)} /> : <span className={cn("inline-block size-1.5 shrink-0 rounded-full", m.state === "started" ? "bg-ac-brand" : m.state === "failed" ? "bg-ac-alert-text" : "bg-ac-muted")} aria-hidden />}
              <span className="w-[180px] shrink-0 truncate text-ac-text">
                {TOOL_NAME[m.tool]} · {m.model || t("swarm.page.default")}
                {m.effort ? <span className="text-ac-muted"> · {m.effort}</span> : null}
              </span>
              <span className="w-[120px] shrink-0 truncate text-ac-soft">{m.account ?? t("swarm.page.noAccount")}</span>
              <span className={cn("min-w-0 flex-1 truncate", m.state === "failed" || now?.state === "turn-failed" ? "text-ac-alert-text" : now?.state === "needs-you" ? "text-ac-warn-text" : "text-ac-muted")} title={now?.why ?? m.error ?? m.cwd}>
                {now && m.state !== "failed" ? LIVE_LABEL[now.state]() : stateLabel(m.state)}
                {m.state === "failed" && m.error ? ` · ${m.error}` : m.cwd && s.worktree ? ` · ${m.cwd}` : ""}
              </span>
              {can && (
                <Button variant="ghost" size="sm" title={t("swarm.page.openTip")} onClick={() => open(m.key!)}>
                  {t("swarm.page.open")} <ExternalLink />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="border-t border-ac-line bg-ac-rail px-4 py-3">
        <Label>{t("swarm.page.compare")}</Label>
        {started === 0 ? (
          <p className="text-[11.5px] text-ac-muted">{t("swarm.page.noneStarted")}</p>
        ) : (
          <>
            <Segmented label={t("swarm.page.mode")} size="sm" value={mode} onChange={setMode} options={MODES.map((m) => ({ value: m, label: modeLabel(m) }))} />
            <p className="mt-1.5 text-[11px] text-ac-muted">{modeDetail(mode)}</p>
            <textarea
              aria-label={t("swarm.page.note")}
              placeholder={t("swarm.page.notePlaceholder")}
              value={note}
              rows={2}
              onChange={(e) => setNote(e.target.value)}
              className="mt-2 w-full resize-y rounded-md border border-ac-line2 bg-ac-bg px-2.5 py-2 text-[12.5px] text-ac-text outline-none placeholder:text-ac-faint focus:border-ac-brand-line"
            />
            <div className="mt-2 flex justify-end">
              <Button variant="primary" size="sm" disabled={busy} onClick={compare}>
                {busy ? t("swarm.page.running") : t("swarm.page.run", { mode: modeLabel(mode) })}
              </Button>
            </div>
          </>
        )}
        {s.evaluations.length > 0 && (
          <div className="mt-3">
            <Label>{t("swarm.page.evaluations")}</Label>
            <ul className="space-y-1">
              {s.evaluations.map((e, i) => {
                const Icon = MODE_ICON[e.mode];
                const when = Date.parse(e.at);
                return (
                  <li key={i} className="flex items-center gap-2 text-xs">
                    <Icon aria-hidden className="size-3.5 shrink-0 text-ac-muted" />
                    <span className="shrink-0 text-ac-text">{modeLabel(e.mode)}</span>
                    <span className="min-w-0 flex-1 truncate text-ac-muted">
                      {e.error ? t("swarm.page.evalFailed", { error: e.error }) : (e.note ?? "")}
                      {Number.isFinite(when) ? ` · ${ago(when, nowMs)}` : ""}
                    </span>
                    {e.key && exists(e.key) && (
                      <Button variant="ghost" size="sm" title={t("swarm.page.evalOpenTip")} onClick={() => open(e.key!)}>
                        {t("swarm.page.evalOpen")} <ExternalLink />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
