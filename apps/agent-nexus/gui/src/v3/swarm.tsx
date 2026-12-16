/**
 * Swarms (owner, 2026-12-02): one message handed to several agents at once,
 * each its own hosted session (optionally in its own worktree), on accounts the
 * CLI spreads by remaining limit and model cost. The New-session dialog has a
 * New swarm view (`SwarmFields`); the Swarms page lists the recent swarms and
 * runs a council, an arena or a panel over a swarm's results. Data and actions
 * come in as props; nothing here starts anything itself.
 */

import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, Gavel, Minus, Network, Plus, Swords, Trash2, Users, X } from "lucide-react";

import { cn } from "../lib/utils.js";
import { Button, IconButton } from "../ui/Button.js";
import { Segmented } from "../ui/Segmented.js";
import { ago, duration } from "../ui/format.js";
import { t, tp } from "../i18n/index.js";
import type { SwarmEndSteps, SwarmJson, SwarmLineupJson, SwarmLiveState, SwarmMode, SwarmModeMissing, SwarmModeStates, SwarmPlacementJson, SwarmStatusJson } from "../ipc.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import type { SessionState } from "../vm/types.js";
import { CheckBox, Label } from "./kit.js";
import { PageBody } from "./pages.js";
import { waitReasonText } from "./capacity.js";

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
  /** The repository default the dialog showed. The start sends `--worktree` or `--no-worktree` either way (swarm review 2). */
  treeDefault?: boolean;
  prompt: string;
  members: SwarmMemberPlan[];
  /** The comparison mode a line-up (or the line-up section's choice) set; the swarm's card opens on it. Absent: none was picked. */
  compare?: SwarmMode;
}

/** The swarm view's own choices; the folder and the worktree box are the dialog's. */
export interface SwarmDraft {
  /** `tool:model` ("" model: the tool's default) → how many agents run it. */
  picks: Record<string, number>;
  thinking: Record<SwarmTool, string>;
  prompt: string;
  /** The comparison mode picked in the line-up section (a line-up's, or chosen there). Absent: none. */
  compare?: SwarmMode;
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
export function SwarmFields({ draft, set, options, thinkingLevels, hostable, placement, lineups }: { draft: SwarmDraft; set: (d: SwarmDraft) => void; options: readonly SwarmOption[]; thinkingLevels: Record<SwarmTool, string[]>; hostable: boolean; placement?: PlacementView | null; lineups?: SwarmLineups }) {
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
      {lineups && <LineupSection lineups={lineups} draft={draft} set={set} options={options} thinkingLevels={thinkingLevels} />}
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

// ---------- saved line-ups (road-to-a-swarm-judged-by-its-work 6.3) ----------

/** What the New swarm view needs to keep line-ups: the CLI's three commands, passed in. */
export interface SwarmLineups {
  read: () => Promise<SwarmLineupJson[]>;
  save: (o: { name: string; members: SwarmMemberPlan[]; mode: SwarmMode }) => Promise<void>;
  remove: (name: string) => Promise<void>;
}

/** A line-up member whose model the dialog's model list no longer has. An empty model (the tool's own default) is never gone. Pure. */
export function lineupMemberGone(m: { tool: SwarmTool; model: string }, options: readonly SwarmOption[]): boolean {
  return m.model !== "" && !options.some((o) => o.tool === m.tool && o.model === m.model);
}

/**
 * The draft a line-up makes: its agents that still exist, its comparison mode, the thinking it saved for
 * each tool the dialog offers that level for, and the models left out as gone. Thinking is one level per
 * tool here, so a tool whose agents saved different levels is named in `flattened` with the level they all
 * get now and the ones saved — said on screen, never silent (swarm review 8). Pure.
 */
export function applyLineup(l: SwarmLineupJson, draft: SwarmDraft, options: readonly SwarmOption[], thinkingLevels: Record<SwarmTool, string[]>): { draft: SwarmDraft; gone: string[]; flattened: { tool: SwarmTool; effort: string; saved: string[] }[]; unoffered: { tool: SwarmTool; effort: string; saved: string }[] } {
  const picks: Record<string, number> = {};
  const thinking = { ...draft.thinking };
  const gone: string[] = [];
  const seen = new Set<SwarmTool>();
  const saved = new Map<SwarmTool, string[]>();
  const unoffered: { tool: SwarmTool; effort: string; saved: string }[] = [];
  for (const m of l.members) {
    if (lineupMemberGone(m, options)) {
      if (!gone.includes(m.model)) gone.push(m.model);
      continue;
    }
    const key = `${m.tool}:${m.model}`;
    picks[key] = (picks[key] ?? 0) + 1;
    const levels = saved.get(m.tool) ?? [];
    if (!levels.includes(m.effort)) saved.set(m.tool, [...levels, m.effort]);
    if (!seen.has(m.tool)) {
      seen.add(m.tool);
      // An empty level is the tool's own default; a level the dialog does not offer keeps the current one, said on screen (review 2.4).
      if (!m.effort || thinkingLevels[m.tool].includes(m.effort)) thinking[m.tool] = m.effort;
      else unoffered.push({ tool: m.tool, effort: thinking[m.tool] ?? "", saved: m.effort });
    }
  }
  const flattened = [...saved].filter(([, levels]) => levels.length > 1).map(([tool, levels]) => ({ tool, effort: thinking[tool] ?? "", saved: levels }));
  return { draft: { ...draft, picks, thinking, compare: l.mode }, gone, flattened, unoffered };
}

/** A thinking level as the dialog shows it; the tool's default where none was saved. */
const levelLabel = (tool: SwarmTool, l: string) => (l ? l[0]!.toUpperCase() + l.slice(1) : t("swarm.dialog.default", { tool: TOOL_NAME[tool] }));

const lineupMemberName = (m: { tool: SwarmTool; model: string }) => (m.model ? `${TOOL_NAME[m.tool]} · ${m.model}` : t("swarm.dialog.default", { tool: TOOL_NAME[m.tool] }));

/** Saved line-ups: pick one, save the current agents under a name, remove one. Shown only when the CLI has them. */
function LineupSection({ lineups, draft, set, options, thinkingLevels }: { lineups: SwarmLineups; draft: SwarmDraft; set: (d: SwarmDraft) => void; options: readonly SwarmOption[]; thinkingLevels: Record<SwarmTool, string[]> }) {
  const [list, setList] = useState<SwarmLineupJson[] | null>(null);
  // The comparison mode is the draft's, so the start carries it (swarm review 6).
  const mode: SwarmMode = draft.compare ?? "council";
  const setMode = (m: SwarmMode) => set({ ...draft, compare: m });
  const [name, setName] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => lineups.read().then(setList, () => setList(null));
  // A CLI without line-ups, or a read that failed says nothing here: either way the section is simply not there.
  useEffect(() => {
    let live = true;
    lineups.read().then(
      (l) => live && setList(l),
      () => live && setList(null),
    );
    return () => void (live = false);
  }, [lineups]);
  if (list === null) return null;
  const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));
  const members = swarmMembers(draft, options);
  const trimmed = name.trim();
  const flagLike = trimmed.startsWith("-");
  const use = (l: SwarmLineupJson) => {
    const r = applyLineup(l, draft, options, thinkingLevels);
    set(r.draft);
    const notes = [
      ...(r.gone.length > 0 ? [t("swarm.lineup.skipped", { models: r.gone.join(", ") })] : []),
      ...r.unoffered.map((u) => t("swarm.lineup.notOffered", { tool: TOOL_NAME[u.tool], saved: levelLabel(u.tool, u.saved), effort: levelLabel(u.tool, u.effort) })),
      ...r.flattened.map((f) => t("swarm.lineup.flattened", { tool: TOOL_NAME[f.tool], effort: levelLabel(f.tool, f.effort), saved: f.saved.map((x) => levelLabel(f.tool, x)).join(", ") })),
    ];
    setNote(notes.length > 0 ? notes.join(" ") : null);
  };
  const save = () => {
    setBusy(true);
    setError(null);
    void lineups.save({ name: trimmed, members, mode }).then(
      () => (setName(""), reload()),
      (e: unknown) => setError(t("swarm.lineup.saveFailed", { error: message(e) })),
    ).finally(() => setBusy(false));
  };
  const remove = (n: string) => {
    setRemoving(null);
    setError(null);
    void lineups.remove(n).then(reload, (e: unknown) => setError(t("swarm.lineup.removeFailed", { error: message(e) })));
  };
  return (
    <div className="mt-4" data-lineups>
      <Label aside={t("swarm.lineup.aside")}>{t("swarm.lineup.title")}</Label>
      {list.length === 0 ? (
        <p className="text-[11.5px] text-ac-muted">{t("swarm.lineup.none")}</p>
      ) : (
        <ul className="space-y-1">
          {list.map((l) => (
            <li key={l.name} className="flex items-center gap-2 rounded-md border border-ac-line px-2 py-1.5 text-[12px]">
              <Button variant="ghost" size="sm" aria-label={t("swarm.lineup.use", { name: l.name })} onClick={() => use(l)}>
                {l.name}
              </Button>
              <span className="min-w-0 flex-1 truncate text-ac-muted">
                {l.members.map((m, i) => {
                  const gone = lineupMemberGone(m, options);
                  return (
                    <span key={i} {...(gone ? { "data-gone": "true" } : {})} className={cn(gone && "text-ac-alert-text")}>
                      {i > 0 ? ", " : ""}
                      {gone ? t("swarm.lineup.goneModel", { model: m.model, tool: TOOL_NAME[m.tool] }) : lineupMemberName(m)}
                    </span>
                  );
                })}
                {" · "}
                {modeLabel(l.mode)}
              </span>
              {removing === l.name ? (
                <span className="inline-flex shrink-0 items-center gap-1">
                  <Button variant="danger" size="sm" onClick={() => remove(l.name)}>
                    {t("swarm.lineup.removeConfirm")}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setRemoving(null)}>
                    {t("swarm.lineup.keep")}
                  </Button>
                </span>
              ) : (
                <IconButton label={t("swarm.lineup.remove", { name: l.name })} className="size-6 [&_svg]:size-3" onClick={() => setRemoving(l.name)}>
                  <X />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {note && (
        <p role="status" className="mt-1.5 text-[11.5px] text-ac-warn-text">
          {note}
        </p>
      )}
      <div className="mt-2">
        <Segmented label={t("swarm.lineup.mode")} size="sm" value={mode} onChange={setMode} options={MODES.map((m) => ({ value: m, label: modeLabel(m) }))} />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <input
          aria-label={t("swarm.lineup.name")}
          placeholder={t("swarm.lineup.namePlaceholder")}
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value.replace(/[\r\n]+/g, " "))}
          className="h-8 min-w-0 flex-1 rounded-md border border-ac-line2 bg-ac-bg px-2.5 text-[12.5px] text-ac-text outline-none placeholder:text-ac-faint focus:border-ac-brand-line"
        />
        <Button variant="secondary" size="sm" disabled={busy || trimmed === "" || flagLike || members.length === 0} onClick={save}>
          {t("swarm.lineup.save")}
        </Button>
      </div>
      {flagLike && <p className="mt-1 text-[11px] text-ac-muted">{t("swarm.lineup.nameFlag")}</p>}
      {error && (
        <p role="alert" className="mt-1.5 text-[11.5px] text-ac-alert-text">
          {error}
        </p>
      )}
    </div>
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
const MODE_STATE: Record<"enforced" | "advisory" | "unavailable", () => string> = {
  enforced: () => t("swarm.mode.state.enforced"),
  advisory: () => t("swarm.mode.state.advisory"),
  unavailable: () => t("swarm.mode.state.unavailable"),
};
const LIVE_LABEL: Record<SwarmLiveState, () => string> = {
  working: () => t("swarm.live.working"),
  "needs-you": () => t("swarm.live.needsYou"),
  done: () => t("swarm.live.done"),
  "turn-failed": () => t("swarm.live.turnFailed"),
  gone: () => t("swarm.live.gone"),
  waiting: () => t("swarm.live.waiting"),
};

/** A member's live state as the session list draws its session: a finished or failed turn in a live window is idle, a member with no window is done. Pure. */
export function liveDot(s: SwarmLiveState): SessionState {
  return s === "working" ? "working" : s === "needs-you" ? "needs-you" : s === "gone" ? "done" : "idle";
}

type LiveMember = SwarmStatusJson["members"][number];

/** A held member's line: Waiting, why, and for how long (the time is left out when the CLI gave no `waitingSince`). Pure. */
function waitLine(m: { waitReason?: string | undefined; waitingSince?: string | undefined }, nowMs: number): string {
  const reason = waitReasonText(m.waitReason);
  const since = m.waitingSince ? Date.parse(m.waitingSince) : NaN;
  return Number.isFinite(since) ? t("capacity.wait.line", { reason, time: duration(since, nowMs) }) : t("capacity.wait.lineNoTime", { reason });
}

/** The members of every read swarm that wait for the owner, with their swarm. Pure. */
export function waitingMembers(swarms: readonly SwarmJson[], status: Readonly<Record<string, SwarmStatusJson>>): { swarm: SwarmJson; m: LiveMember }[] {
  return swarms.flatMap((s) => (status[s.id]?.members ?? []).filter((m) => m.state === "needs-you").map((m) => ({ swarm: s, m })));
}

const stateLabel = (s: "planned" | "started" | "failed" | "waiting") => (s === "started" ? t("swarm.page.state.started") : s === "failed" ? t("swarm.page.state.failed") : s === "waiting" ? t("swarm.live.waiting") : t("swarm.page.state.planned"));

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
  /** How each comparison mode stands for the profile that would run it (`swarm list`), and why one is not offered (4.1). Absent: all offered. A swarm's own status read wins. */
  modes?: SwarmModeStates;
  modeReasons?: Partial<Record<SwarmMode, string>>;
  /** The same reasons as data (review 9), worded here; absent (older-cli.ts): `modeReasons` is shown as it is. */
  modeMissing?: Partial<Record<SwarmMode, SwarmModeMissing>>;
  /** Take this one (4.7): records member `n` (1-based) and gives what ending the others would do. Absent: no button. */
  onTake?: (id: string, n: number) => Promise<SwarmPlanView & { taken?: { member: number; at: string } }>;
  /** What ending the others, keeping member `n` (the one shown as taken), would do, read now. */
  onOthersPlan?: (id: string, n: number) => Promise<SwarmPlanView>;
  /** Ends every member but member `n`, the one shown as taken (`swarm end --keep N --yes`); the CLI refuses when another was taken since. */
  onEndOthers?: (id: string, n: number) => Promise<void>;
  /** "Start anyway" on a member the machine holds (`swarm start-member`; 1-based): lifts the hold for that member only. Absent: no button. */
  onStartAnyway?: (id: string, n: number) => Promise<void>;
}

/** What ending the others would do: the CLI's lines, and the same as data when the CLI gives it (review 9). */
export interface SwarmPlanView {
  lines: string[];
  steps?: SwarmEndSteps;
}

/** A plan's items in the person's language; the CLI's own lines where it gave no data. Keys and paths are shown as they are. */
function planItems(p: SwarmPlanView): string[] {
  if (!p.steps) return p.lines;
  return [...p.steps.end.map((key) => t("swarm.take.planEnd", { key })), ...p.steps.remove.map((path) => t("swarm.take.planRemove", { path })), ...(p.steps.bundle ? [t("swarm.take.planBundle", { path: p.steps.bundle })] : [])];
}

/** Why a mode is unavailable, worded from the data; the CLI's English where there is none (older-cli.ts). */
function missingText(m: SwarmModeMissing | undefined, reason: string | null): string | null {
  if (!m) return reason;
  const tool = TOOL_NAME[m.tool];
  if (m.code === "no-account") return t("swarm.mode.missing.noAccount", { tool });
  return m.code === "not-findable" ? t("swarm.mode.missing.notFindable", { tool, account: m.account, file: m.file }) : t("swarm.mode.missing.missingFile", { tool, account: m.account, file: m.file });
}

export function SwarmsPage({ swarms, error, lacking = false, nowMs, open, exists = () => true, onNew, onCompare, onRemove, status = {}, tasks = {}, modes, modeReasons, modeMissing, onTake, onOthersPlan, onEndOthers, onStartAnyway }: SwarmsPageProps) {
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
          <SwarmCard key={s.id} s={s} live={status[s.id]} task={tasks[s.id] ?? s.prompt ?? null} nowMs={nowMs} open={open} exists={exists} onCompare={onCompare} onRemove={onRemove} modes={modes} modeReasons={modeReasons} modeMissing={modeMissing} onTake={onTake} onOthersPlan={onOthersPlan} onEndOthers={onEndOthers} onStartAnyway={onStartAnyway} />
        ))}
      </div>
    </PageBody>
  );
}

function SwarmCard({ s, live, task, nowMs, open, exists, onCompare, onRemove, modes, modeReasons, modeMissing, onTake, onOthersPlan, onEndOthers, onStartAnyway }: { s: SwarmJson; live?: SwarmStatusJson; task: string | null; nowMs: number; open: (key: string) => void; exists: (key: string) => boolean; onCompare: SwarmsPageProps["onCompare"]; onRemove: (id: string) => void; modes?: SwarmModeStates | undefined; modeReasons?: Partial<Record<SwarmMode, string>> | undefined; modeMissing?: SwarmsPageProps["modeMissing"]; onTake?: SwarmsPageProps["onTake"]; onOthersPlan?: SwarmsPageProps["onOthersPlan"]; onEndOthers?: SwarmsPageProps["onEndOthers"]; onStartAnyway?: SwarmsPageProps["onStartAnyway"] }) {
  // A mode is offered only where its command is: this swarm's own read first, then the list's; neither: offered.
  const stateOf = (m: SwarmMode) => live?.modes?.[m] ?? modes?.[m] ?? "advisory";
  // The status read and the list each come with their own data and English; the status read wins, as for the state.
  const reasonOf = (m: SwarmMode) => (live?.modes ? missingText(live.modeMissing?.[m], live.modeReasons?.[m] ?? null) : null) ?? missingText(modeMissing?.[m], modeReasons?.[m] ?? null);
  const [starting, setStarting] = useState<number | null>(null);
  const startAnyway = (n: number) => {
    setStarting(n);
    void onStartAnyway!(s.id, n).then(
      () => setStarting(null),
      () => setStarting(null),
    );
  };
  const [picked, setMode] = useState<SwarmMode | null>(null);
  // The card opens on the mode the swarm was started with (a line-up's) while it is offered, else the first offered one.
  const startedWith = s.compare && stateOf(s.compare) !== "unavailable" ? s.compare : undefined;
  const mode: SwarmMode = picked ?? startedWith ?? MODES.find((m) => stateOf(m) !== "unavailable") ?? "council";
  const modeOff = stateOf(mode) === "unavailable";
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // Take this one (4.7): the stored mark outlives the swarm; a take made here shows at once, before the next read.
  const [takenHere, setTakenHere] = useState<{ member: number; at: string } | null>(null);
  // The preview carries the member it was read for; confirming sends exactly that one (review 2.2).
  const [rest, setRest] = useState<(SwarmPlanView & { n: number }) | null>(null);
  const [ending, setEnding] = useState(false);
  // Only the newest preview request may show; an answer to an older one is dropped.
  const asked = useRef(0);
  // The stored mark wins over a take made here once it is as new or newer: a take from the CLI shows (review 2.3).
  const polled = live?.taken !== undefined ? live.taken : (s.taken ?? null);
  const taken = (takenHere && !(polled && polled.at >= takenHere.at) ? takenHere.member : polled?.member) ?? null;
  const canTake = !!onTake && !s.endedAt && live?.taken !== undefined;
  const take = (n: number) => {
    const ask = ++asked.current;
    void onTake!(s.id, n).then(
      ({ taken: t0, ...plan }) => {
        if (ask !== asked.current) return;
        setTakenHere({ member: n, at: t0?.at ?? new Date().toISOString() });
        setRest({ ...plan, n });
      },
      () => {},
    );
  };
  // Both name the member this card shows as taken, so a take made elsewhere since is refused, not ended (review 1).
  const askEnd = () => {
    if (taken === null || !onOthersPlan) return;
    const ask = ++asked.current;
    const n = taken;
    void onOthersPlan(s.id, n).then((plan) => ask === asked.current && setRest({ ...plan, n }), () => {});
  };
  const notNow = () => (asked.current++, setRest(null));
  const endOthers = () => {
    if (!rest) return;
    setEnding(true);
    void onEndOthers!(s.id, rest.n).then(
      () => (setEnding(false), setRest(null)),
      () => setEnding(false),
    );
  };
  const started = s.members.filter((m) => m.state === "started").length;
  const at = Date.parse(s.createdAt);
  const compare = () => {
    if (modeOff) return;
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
      {s.target ? (
        <p data-swarm-target={s.target.class} className="border-b border-ac-line px-4 py-2 text-[11px] text-ac-soft">
          {t("swarm.target.line", { target: s.target.origin + s.target.path })}
          {" · "}
          <span className={s.target.class === "production" || s.target.class === "unknown" ? "text-ac-warn-text" : undefined}>{t(`swarm.target.class.${s.target.class}`)}</span>
          {s.target.confirmed ? ` · ${t("swarm.target.confirmed")}` : ""}
        </p>
      ) : null}
      <ul className="divide-y divide-ac-line">
        {s.members.map((m, i) => {
          const can = m.state === "started" && !!m.key && exists(m.key);
          const now = live?.members.find((x) => x.n === i + 1);
          // Held by the machine: the live read says so, else the stored record (a status read that failed still shows it).
          const held = now ? (now.state === "waiting" ? now : null) : m.state === "waiting" ? m : null;
          const shown = now?.state ?? (m.state === "waiting" ? "waiting" : null);
          return (
            <li key={i} {...(shown ? { "data-member-state": shown } : {})} className="flex items-center gap-3 px-4 py-2 text-xs">
              {now ? <SessionStateIcon state={liveDot(now.state)} /> : <span className={cn("inline-block size-1.5 shrink-0 rounded-full", m.state === "started" ? "bg-ac-brand" : m.state === "failed" ? "bg-ac-alert-text" : "bg-ac-muted")} aria-hidden />}
              <span className="w-[180px] shrink-0 truncate text-ac-text">
                {TOOL_NAME[m.tool]} · {m.model || t("swarm.page.default")}
                {m.effort ? <span className="text-ac-muted"> · {m.effort}</span> : null}
              </span>
              {m.role ? (
                <span data-member-role="true" className="max-w-[160px] shrink-0 truncate text-[11px] text-ac-soft" title={t("swarm.target.role", { role: m.role })}>
                  {m.role}
                </span>
              ) : null}
              <span className="w-[120px] shrink-0 truncate text-ac-soft">{m.account ?? t("swarm.page.noAccount")}</span>
              <span className={cn("min-w-0 flex-1 truncate", m.state === "failed" || now?.state === "turn-failed" ? "text-ac-alert-text" : now?.state === "needs-you" || held ? "text-ac-warn-text" : "text-ac-muted")} title={now?.binding === "guessed" ? `${now.why}. ${t("swarm.page.guessed")}` : (now?.why ?? m.error ?? m.cwd)}>
                {held && m.state !== "failed" ? waitLine(held, nowMs) : now && m.state !== "failed" ? LIVE_LABEL[now.state]() : stateLabel(m.state)}
                {m.state === "failed" && m.error ? ` · ${m.error}` : m.cwd && s.worktree ? ` · ${m.cwd}` : ""}
              </span>
              {taken === i + 1 && (
                <span data-taken="true" className="inline-flex shrink-0 items-center gap-1 rounded-md border border-ac-brand-line bg-ac-brand-tint px-1.5 py-0.5 text-[11px] text-ac-brand-text">
                  <Check aria-hidden className="size-3" /> {t("swarm.take.taken")}
                </span>
              )}
              {held && m.state !== "failed" && onStartAnyway && (
                <Button variant="ghost" size="sm" disabled={starting === i + 1} title={t("capacity.wait.startAnywayTip")} onClick={() => startAnyway(i + 1)}>
                  {t("capacity.wait.startAnyway")}
                </Button>
              )}
              {canTake && m.state === "started" && taken !== i + 1 && (
                <Button variant="ghost" size="sm" title={t("swarm.take.tip")} onClick={() => take(i + 1)}>
                  {t("swarm.take.button")}
                </Button>
              )}
              {can && (
                <Button variant="ghost" size="sm" title={t("swarm.page.openTip")} onClick={() => open(m.key!)}>
                  {t("swarm.page.open")} <ExternalLink />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {taken !== null && !s.endedAt && !!onEndOthers && (
        <div className="border-t border-ac-line px-4 py-2.5 text-xs">
          {rest === null ? (
            <Button variant="secondary" size="sm" onClick={askEnd}>
              {t("swarm.take.endOthers")}
            </Button>
          ) : (
            <div role="group" aria-label={t("swarm.take.confirmTitle")}>
              <p className="text-ac-text">{t("swarm.take.confirmTitle")}</p>
              {planItems(rest).length === 0 ? (
                <p className="mt-1 text-ac-muted">{t("swarm.take.nothing")}</p>
              ) : (
                <ul className="mt-1 space-y-0.5 font-ac-mono text-[11px] text-ac-muted">
                  {planItems(rest).map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              )}
              <div className="mt-2 flex gap-2">
                <Button variant="danger" size="sm" disabled={ending} onClick={endOthers}>
                  {t("swarm.take.endOthers")}
                </Button>
                <Button variant="ghost" size="sm" disabled={ending} onClick={notNow}>
                  {t("swarm.take.notNow")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      <div className="border-t border-ac-line bg-ac-rail px-4 py-3">
        <Label>{t("swarm.page.compare")}</Label>
        {started === 0 ? (
          <p className="text-[11.5px] text-ac-muted">{t("swarm.page.noneStarted")}</p>
        ) : (
          <>
            <Segmented label={t("swarm.page.mode")} size="sm" value={mode} onChange={setMode} options={MODES.map((m) => ({ value: m, label: modeLabel(m), ...(stateOf(m) === "unavailable" ? { disabled: true, why: reasonOf(m) ?? t("swarm.mode.state.unavailable") } : {}) }))} />
            <p className="mt-1.5 text-[11px] text-ac-muted">{modeDetail(mode)}</p>
            <ul aria-label={t("swarm.mode.list")} className="mt-1.5 space-y-0.5 text-[11px]">
              {MODES.map((m) => (
                <li key={m} data-mode={m} data-mode-state={stateOf(m)} className="flex items-baseline gap-1.5">
                  <span className="text-ac-soft">{modeLabel(m)}</span>
                  <span className={stateOf(m) === "unavailable" ? "text-ac-alert-text" : "text-ac-muted"}>{MODE_STATE[stateOf(m)]()}</span>
                  {stateOf(m) === "unavailable" && reasonOf(m) && <span className="min-w-0 flex-1 text-ac-muted">{reasonOf(m)}</span>}
                </li>
              ))}
            </ul>
            <textarea
              aria-label={t("swarm.page.note")}
              placeholder={t("swarm.page.notePlaceholder")}
              value={note}
              rows={2}
              onChange={(e) => setNote(e.target.value)}
              className="mt-2 w-full resize-y rounded-md border border-ac-line2 bg-ac-bg px-2.5 py-2 text-[12.5px] text-ac-text outline-none placeholder:text-ac-faint focus:border-ac-brand-line"
            />
            <div className="mt-2 flex justify-end">
              <Button variant="primary" size="sm" disabled={busy || modeOff} onClick={compare}>
                {busy ? t("swarm.page.running") : t("swarm.page.run", { mode: modeLabel(mode) })}
              </Button>
            </div>
          </>
        )}
        {s.evaluations.length > 0 && (
          <div className="mt-3">
            <Label>{t("swarm.page.evaluations")}</Label>
            {/* 4.5: the newest comparison's judge ran on a tool a member also ran on. */}
            {s.evaluations[0]?.judgeFamily === "competed" && (
              <p data-judge-family="competed" className="mb-1 text-[11px] text-ac-muted">
                {s.everyFamilyCompeted ? t("swarm.page.everyFamilyCompeted") : t("swarm.page.judgeCompeted")}
              </p>
            )}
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
