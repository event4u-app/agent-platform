/**
 * The v3 dialogs (spec §8): New session, the near-limit decision sheet, and
 * End session. Every dialog: kicker, title, optional subline, a rail footer with
 * Cancel and ONE primary; Esc closes. Adapted from the reference boards; data
 * and actions come in as props, nothing here starts or moves anything itself.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Play, X } from "lucide-react";
import { cn } from "../lib/utils.js";
import { Button, IconButton } from "../ui/Button.js";
import { Segmented } from "../ui/Segmented.js";
import { Select } from "../ui/Select.js";
import { TextInput } from "../ui/TextInput.js";
import { expandHome, typedFolder } from "../lib/paths.js";
import type { IdentityColor, SessionState } from "../vm/types.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import { Kbd } from "../ui/Typography.js";
import { AccountMark, CheckBox, Chip, Disclosure, Label } from "./kit.js";
import { LimitBar, type LimitAccount } from "./limits.js";
import { Anchored } from "./menus.js";
import { useModalFocus } from "./focus.js";
import { t, tp } from "../i18n/index.js";
import type { CrowdAsk, CrowdRampAsk, ProjectStartDefaults } from "../ipc.js";
import { SwarmFields, swarmMembers, swarmOptions, swarmReady, usePlacement, type PlaceSwarm, type SwarmDraft, type SwarmLineups, type SwarmStart } from "./swarm.js";

export function Modal({ title, kicker, badge, sub, width = 600, children, footer, onClose }: { title: string; kicker?: string; badge?: ReactNode; sub?: ReactNode; width?: number; children: ReactNode; footer: ReactNode; onClose: () => void }) {
  const scrim = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(scrim, box, onClose);
  return (
    <div ref={scrim} className="absolute inset-0 z-10 flex items-center justify-center p-6" style={{ background: "var(--ac-scrim)" }}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className="flex max-h-full flex-col overflow-hidden rounded-xl border border-ac-line2 bg-ac-panel outline-none" style={{ width, boxShadow: "var(--ac-shadow)" }}>
        <div className="flex items-start justify-between gap-3 border-b border-ac-line px-5 pb-3 pt-4">
          <div>
            {(kicker || badge) && (
              <div className="mb-1 flex items-center gap-2 text-xs text-ac-muted">
                {kicker}
                {badge}
              </div>
            )}
            <h2 className="text-[16px] font-semibold text-ac-text">{title}</h2>
            {sub && <p className="mt-1 text-xs text-ac-muted">{sub}</p>}
          </div>
          <IconButton label={t("dialogs.close")} className="-mr-2" onClick={onClose}>
            <X />
          </IconButton>
        </div>
        <div data-dialog-body="" className="min-h-0 relative overflow-y-auto px-5 py-4">
          {children}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-ac-line bg-ac-rail px-5 py-3">{footer}</div>
      </div>
    </div>
  );
}

/** Radio card: accent outline and tint, filled radio dot (spec §3.2). */
export function Choice({ on, title, detail, onPick, disabled }: { on?: boolean; title: ReactNode; detail?: ReactNode; onPick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={!!on}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onPick}
      className={cn("flex flex-1 items-start gap-2.5 rounded-[10px] border px-3 py-2 text-left", on ? "border-ac-brand-line bg-ac-brand-tint" : "border-ac-line", disabled ? "cursor-default opacity-70" : !on && "hover:border-ac-line2")}
    >
      <span className={cn("mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border", on ? "border-ac-brand bg-ac-brand" : "border-ac-line2")}>{on && <span className="size-1.5 rounded-full bg-ac-on-color" />}</span>
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-ac-text">{title}</span>
        {detail && <span className="mt-0.5 block text-[11.5px] leading-snug text-ac-muted">{detail}</span>}
      </span>
    </button>
  );
}

// ---------- New session (spec §8.1) ----------

/** "A, B and C" in the person's language. Pure. */
function namesList(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${t("dialogs.new.and")} ${names[names.length - 1]}`;
}

/** Said at the start (G7): the live sessions already working in this checkout, a tree offered, and a hosted one to join. Never a refusal. */
function SharedCheckout({ shared, inTree, onTree, onJoin }: { shared: NonNullable<NewSessionFacts["shared"]>; inTree: boolean; onTree: () => void; onJoin?: (key: string) => void }) {
  const title = (s: (typeof shared)[number]) => s.title ?? s.key.split("/").pop() ?? s.key;
  return (
    <div role="note" className="mt-2 rounded-md bg-ac-warn-tint px-2.5 py-2 text-[11.5px] text-ac-soft">
      <p>{tp("dialogs.new.shared", shared.length, { names: namesList(shared.map(title)) })}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        {inTree ? (
          <span className="text-ac-muted">{t("dialogs.new.sharedInTree")}</span>
        ) : (
          <Button variant="ghost" size="sm" onClick={onTree}>
            {t("dialogs.new.sharedTree")}
          </Button>
        )}
        {onJoin &&
          shared
            .filter((s) => s.hosted)
            .map((s) => (
              <Button key={s.key} variant="ghost" size="sm" onClick={() => onJoin(s.key)}>
                {t("dialogs.new.sharedJoin", { title: title(s) })}
              </Button>
            ))}
      </div>
    </div>
  );
}

export interface NewSessionPlan {
  folder: string;
  gitState: string | null;
  worktree: boolean;
  tool: "claude" | "codex" | "antigravity";
  model: string;
  thinking: string;
  where: "terminal" | "hosted";
  /** A second model that advises the main one (4.3); only for a tool whose capability says `advisor`. Absent: none. */
  advisor?: string;
  /** An account the person chose here; absent, the start routes as usual. */
  account?: string;
  /** The prefill is this project's last start, not a first-start default. */
  remembered?: boolean;
  /** The repository default the dialog showed when it started (`worktree-default`); `worktree` differs from it for this start only. */
  treeDefault?: boolean;
  /** A start in a stored project (road-to-projects-that-know-their-repositories J4): where it lands is resolved at the
   *  start (`project resolve`), never guessed here; `folder` shows the member it is on. */
  project?: { id: string; name: string };
  /** The member picked instead of the main one; absent: the main repository (or its start folder). */
  repo?: string;
  /** Further members of the project this start reaches, by path (`--reach`, J6; a path, because two members may share a folder name); ticked per start, never remembered. Only for a tool whose capability says `addDir`. Absent: the start checkout only. */
  reach?: string[];
  /** Prefilled from the project's start defaults (`startDefaults`), not from a last pick. */
  fromDefault?: true;
  /** The worktree box was set by a choice (a stored default), not by the repository default. */
  treeChosen?: true;
}

/** A stored project as the New-session dialog offers it: its members, main first. */
export interface ProjectChoice {
  id: string;
  name: string;
  /** The revision "Set as default" writes against (a changed project refuses: stale-revision). */
  revision: number;
  members: { path: string; name: string; main: boolean; present: boolean }[];
  /** What the dialog preselects (`project set-default`); absent: nothing stored. */
  defaults?: ProjectStartDefaults;
}

export interface NewSessionFacts {
  /** The folder's git state for the plan as it is now ("main · clean"); null: none known. Absent: the plan's own. */
  gitState?: string | null;
  /** "Terminal.app" — where "Your terminal" opens. */
  terminalApp: string;
  /** From `host list --json`: persistent with tmux, ephemeral without. */
  hosting: "persistent" | "ephemeral";
  thinkingLevels: Record<NewSessionPlan["tool"], string[]>;
  /** Which tools take an advisor model (the `advisor` capability); absent: none does, and the choice is not shown. */
  advisorTools?: Record<NewSessionPlan["tool"], boolean>;
  /** Which tools take added folders (the `addDir` capability); absent: none does. */
  addDirTools?: Record<NewSessionPlan["tool"], boolean>;
  /** The models each tool offers here; empty: the tool's own default only. */
  models: Record<NewSessionPlan["tool"], { id: string; label: string }[]>;
  /** Folders sessions ran in, newest first. */
  folders: string[];
  /** The user's home folder, for a typed `~/…`; null until read. */
  home: string | null;
  /** The accounts of each tool, for "Choose another…". */
  accounts: Record<NewSessionPlan["tool"], { name: string; color: IdentityColor }[]>;
  /** The account the start runs on, for the plan as it is now. `chosen`: picked here. */
  account: { name: string; color: IdentityColor; chosen?: true; reason: string; limits: LimitAccount; why: string[]; paceText: string | null };
  /** Strategy `ask`: the accounts to choose from; Start waits for a choice. */
  ask?: { name: string; color: IdentityColor }[];
  /** No account of the tool can start (none, or all disabled): the box says so and Start is off. */
  noAccount?: true;
  /** The exact command the start runs, for the preview. */
  command: string;
  /** Whether a new session in the folder gets a tree of its own (`worktree-default status`); absent until read. */
  tree?: { on: boolean; source: "repo" | "install"; git: boolean } | null;
  /** Live sessions already working in the folder's checkout (2.4): named, and a tree offered; the start is never refused. */
  shared?: { key: string; title: string | null; hosted: boolean }[];
  /** The stored projects (`project list --json`); absent or empty: the dialog offers folders only, as before (J2). */
  projects?: ProjectChoice[];
  nowMs: number;
}

const TOOL_NAME: Record<NewSessionPlan["tool"], string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
const TYPED = "\u0000typed";
const NO_PROJECT = "\u0000none";
const NO_ADVISOR = "\u0000no-advisor";

/** The plan without an advisor the tool does not take (the capability facts say which do). Pure. */
function withoutAdvisor(p: NewSessionPlan, tools: NewSessionFacts["advisorTools"]): NewSessionPlan {
  if (p.advisor === undefined || tools?.[p.tool]) return p;
  const { advisor: _a, ...rest } = p;
  return rest;
}

/** The most members one start reaches beyond its own: the number of `--reach` the CLI allowlist accepts on a start. */
export const REACH_MAX = 8;

/** The member a plan in the project lands in: the picked one, else the main one; a picked one that left: none. Pure. */
function landingMember(p: NewSessionPlan, project: ProjectChoice): ProjectChoice["members"][number] | null {
  return (p.repo ? project.members.find((m) => m.path === p.repo) : mainMember(project)) ?? null;
}

/** The members a start could reach beyond its own (J6): there, and not the one it lands in. The dialog shows these and the start sends only these. Pure. */
function reachableMembers(p: NewSessionPlan, project: ProjectChoice): ProjectChoice["members"] {
  const landing = landingMember(p, project);
  return project.members.filter((m) => m.present && m.path !== landing?.path);
}

/** The plan's reach kept to reachable members, each once, at most REACH_MAX; none → absent. Pure. */
function keptReach(p: NewSessionPlan, project: ProjectChoice): NewSessionPlan {
  const { reach, ...rest } = p;
  if (!reach?.length) return p;
  const open = new Set(reachableMembers(p, project).map((m) => m.path));
  const kept = [...new Set(reach)].filter((r) => open.has(r)).slice(0, REACH_MAX);
  return kept.length ? { ...rest, reach: kept } : rest;
}

/** The plan's reach as it can start: only for a tool that takes added folders and a start in a project. Pure. */
function withReach(p: NewSessionPlan, project: ProjectChoice | null, tools: NewSessionFacts["addDirTools"]): NewSessionPlan {
  if (!p.reach?.length) return p;
  if (project && tools?.[p.tool]) return keptReach(p, project);
  const { reach: _r, ...rest } = p;
  return rest;
}

/** A project's main member (the first marked, else the first). Pure. */
export function mainMember(p: Pick<ProjectChoice, "members">): ProjectChoice["members"][number] | null {
  return p.members.find((m) => m.main) ?? p.members[0] ?? null;
}

/** The plan on a stored project: its main repository, or the member `repo`. With `defaults`, the project's start
 *  defaults preselect the repository (when none is named), tool, place and that tool's choices (2.1). Pure. */
export function planInProject(plan: NewSessionPlan, p: ProjectChoice, repo?: string, defaults = true): NewSessionPlan {
  const main = mainMember(p);
  const d = defaults ? p.defaults : undefined;
  const wanted = repo ?? (d?.repo && p.members.some((m) => m.path === d.repo) ? d.repo : undefined);
  const at = wanted && wanted !== main?.path ? p.members.find((m) => m.path === wanted) : undefined;
  const { repo: _r, fromDefault: _f, treeChosen: _c, reach, ...rest } = plan;
  // Ticks belong to the project they were ticked in; in the same project a member that became the landing one is no longer one to reach.
  const placed: NewSessionPlan = keptReach({ ...rest, ...(reach && plan.project?.id === p.id ? { reach } : {}), project: { id: p.id, name: p.name }, ...(at ? { repo: at.path } : {}), folder: at?.path ?? main?.path ?? plan.folder, gitState: null }, p);
  if (!d || (!d.tool && !d.where && !d.repo && !Object.keys(d.tools).length)) return placed;
  const tool = d.tool ?? placed.tool;
  const c = d.tools[tool] ?? {};
  const out: NewSessionPlan = { ...placed, tool, model: c.model ?? (tool === placed.tool ? placed.model : ""), thinking: c.effort ?? placed.thinking, where: d.where ?? placed.where, fromDefault: true };
  if (c.advisor) out.advisor = c.advisor;
  else delete out.advisor;
  if (c.account) out.account = c.account;
  else if (tool !== placed.tool) delete out.account;
  // A stored tree choice is a choice: it is sent even where the repository default says the same (startChoice).
  if (c.tree !== undefined) Object.assign(out, { worktree: c.tree, treeDefault: !c.tree, treeChosen: true });
  return out;
}

/** The thinking level a plan keeps when its tool changes: the same level when the
 *  new tool has it, else high, else the tool's highest. Pure. */
export function thinkingFor(levels: string[], current: string): string {
  return levels.includes(current) ? current : levels.includes("high") ? "high" : (levels[levels.length - 1] ?? "");
}

/** The swarm view's opening choices: the plan's tool and model as one agent, its thinking for each tool. Pure. */
export function initialSwarmDraft(initial: NewSessionPlan, levels: NewSessionFacts["thinkingLevels"]): SwarmDraft {
  const tool = initial.tool === "codex" ? "codex" : "claude";
  return { picks: { [`${tool}:${initial.tool === tool ? initial.model : ""}`]: 1 }, thinking: { claude: thinkingFor(levels.claude, initial.thinking), codex: thinkingFor(levels.codex, initial.thinking) }, prompt: "" };
}

export function NewSessionDialog({
  initial,
  facts,
  onChange,
  onStart,
  onClose,
  swarm,
  crowd,
  initialMode = "session",
  onJoin,
  onSetDefault,
}: {
  initial: NewSessionPlan;
  facts: NewSessionFacts;
  onChange?: (p: NewSessionPlan) => void;
  onStart: (p: NewSessionPlan) => void;
  onClose: () => void;
  /** Present: the dialog offers New swarm beside New session. */
  swarm?: { onStart: (s: SwarmStart) => void; /** `swarm start --dry-run` (1.8): where each agent would start, shown before the start. */ place?: PlaceSwarm; /** Saved line-ups (6.3); absent, or the CLI has none: no section. */ lineups?: SwarmLineups };
  /** Present (the window has the Crowd runs page): the dialog offers New crowd run, which asks and starts nothing (crowd 2.4). */
  crowd?: CrowdEntry;
  initialMode?: "session" | "swarm";
  /** Opens a session Agent Nexus hosts — joining it instead of starting a second writer in its checkout. */
  onJoin?: (key: string) => void;
  /** "Set as default": the plan as shown becomes the project's start default (`project set-default`); never on its own. */
  onSetDefault?: (p: NewSessionPlan) => void;
}) {
  const [mode, setMode] = useState<"session" | "swarm" | "crowd">(swarm ? initialMode : "session");
  const [draft, setDraft] = useState<SwarmDraft>(() => initialSwarmDraft(initial, facts.thinkingLevels));
  const swarmOpts = swarmOptions({ claude: facts.models.claude, codex: facts.models.codex });
  // Without tmux nothing here keeps a hosted session running, so it is not offered.
  const hostable = facts.hosting === "persistent";
  // Read on every render, not once: hosting may be learned after the dialog opened.
  const [plan, setP] = useState<NewSessionPlan>(initial);
  const p: NewSessionPlan = hostable || plan.where !== "hosted" ? plan : { ...plan, where: "terminal" };
  const [why, setWhy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [picking, setPicking] = useState(false);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState<string | null>(null);
  // The repository default decides the box until the person touches it; a new folder reads its own again.
  const [treeTouched, setTreeTouched] = useState(initial.treeChosen === true);
  const set = (patch: Partial<NewSessionPlan>) => {
    if (patch.folder !== undefined && patch.folder !== plan.folder) setTreeTouched(false);
    // From the plan as kept, so a hosted choice survives while hosting is not known yet.
    const next = { ...plan, ...patch };
    if (patch.tool && patch.tool !== p.tool) {
      // A chosen account and a model belong to the tool they were chosen for:
      // another tool starts on its routed account and its own default model.
      delete next.account;
      next.model = patch.tool === initial.tool ? initial.model : "";
      next.thinking = thinkingFor(facts.thinkingLevels[patch.tool], p.thinking);
    }
    // An advisor belongs to a tool that has one: another tool starts without it.
    if (patch.tool && !facts.advisorTools?.[patch.tool]) delete next.advisor;
    // Reach belongs to a tool that takes added folders.
    if (patch.tool && !facts.addDirTools?.[patch.tool]) delete next.reach;
    if (patch.account === undefined && "account" in patch) delete next.account;
    setP(next);
    onChange?.(hostable || next.where !== "hosted" ? next : { ...next, where: "terminal" });
  };
  /** A whole plan (a project or repository picked): the folder changes with it, so the tree default is read again. */
  const setPlan = (next: NewSessionPlan) => {
    if (next.folder !== plan.folder || next.treeChosen !== plan.treeChosen) setTreeTouched(next.treeChosen === true);
    setP(next);
    onChange?.(hostable || next.where !== "hosted" ? next : { ...next, where: "terminal" });
  };
  const treeRead = facts.tree?.git ? facts.tree : null;
  const swarmingNow = mode === "swarm" && !!swarm;
  // A swarm runs its agents side by side, so in a git folder the box starts ticked whatever the repository default for single sessions says.
  const worktree = treeTouched || !treeRead ? p.worktree : swarmingNow ? true : treeRead.on;
  const setWorktree = (on: boolean) => (setTreeTouched(true), set({ worktree: on, ...(treeRead ? { treeDefault: treeRead.on } : {}) }));
  const toolName = TOOL_NAME[p.tool];
  const asks = !!facts.ask;
  // No shell sits between the GUI and the CLI: the `~` stand-in for no folder yet goes out as the home folder.
  const folder = p.folder === "~" ? expandHome(p.folder, facts.home) : p.folder;
  const swarming = mode === "swarm" && !!swarm;
  const placement = usePlacement(swarming ? swarm!.place : undefined, folder, swarmMembers(draft, swarmOpts));
  // A start in a stored project (J4): the member it lands in must be there — a main repository that is gone blocks, never falls through.
  const project = !swarming && p.project ? (facts.projects ?? []).find((x) => x.id === p.project!.id) ?? null : null;
  const landing = project ? landingMember(p, project) : null;
  const blocked = project ? (!landing ? t("projects.error.no-member") : landing.present ? null : landing.main ? t("projects.error.missing-main") : t("projects.dialog.memberMissing")) : null;
  // The members a start could reach beyond its own (J6); a member that is gone cannot be reached.
  const otherMembers = project ? reachableMembers(p, project) : [];
  // What the boxes show ticked is what the start sends.
  const ticked = project ? (keptReach(p, project).reach ?? []) : [];
  // Two members may share a folder name: then each box is named by its path.
  const shared = new Set(otherMembers.map((m) => m.name).filter((n, i, all) => all.indexOf(n) !== i));
  const ready = swarming ? swarmReady(draft, hostable, folder) : (!asks || !!p.account) && !facts.noAccount && folder !== "~" && !blocked;
  // ⌘↵ starts right away (the subtitle promises it).
  const start = useRef(() => onStart(p));
  start.current = () => {
    if (!ready || mode === "crowd") return;
    const placed = { worktree, ...(treeRead ? { treeDefault: treeRead.on } : {}) };
    if (swarming) return swarm!.onStart({ folder, worktree, ...(treeRead ? { treeDefault: treeRead.on } : {}), prompt: draft.prompt.trim(), members: swarmMembers(draft, swarmOpts), ...(draft.compare ? { compare: draft.compare } : {}) });
    onStart({ ...withReach(withoutAdvisor(p, facts.advisorTools), project, facts.addDirTools), ...placed, folder });
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), start.current());
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const folders = Array.from(new Set([p.folder, ...facts.folders]));
  const models = facts.models[p.tool];
  const modelOptions = [{ value: "", label: t("dialogs.new.toolDefault", { tool: toolName }) }, ...models.map((m) => ({ value: m.id, label: m.label })), ...(p.model && !models.some((m) => m.id === p.model) ? [{ value: p.model, label: p.model }] : [])].map((o) => ({
    ...o,
    hint: initial.remembered && o.value && o.value === initial.model && p.tool === initial.tool ? t("dialogs.new.lastUsed") : undefined,
  }));
  const advisorOptions = [{ value: NO_ADVISOR, label: t("dialogs.new.advisorNone") }, ...models.map((m) => ({ value: m.id, label: m.label })), ...(p.advisor && !models.some((m) => m.id === p.advisor) ? [{ value: p.advisor, label: p.advisor }] : [])];
  const typeFolder = () => {
    const tf = typedFolder(typed, facts.home);
    if (!tf.ok) return setTypedError(tf.reason);
    setTyping(false);
    setTyped("");
    set({ folder: tf.path });
  };
  const modeSwitch = (swarm || crowd) && (
    <div className="mb-4">
      <Segmented
        label={t("swarm.switch.label")}
        size="sm"
        fill
        value={mode}
        onChange={setMode}
        options={[
          { value: "session" as const, label: t("swarm.switch.session") },
          ...(swarm ? [{ value: "swarm" as const, label: t("swarm.switch.swarm") }] : []),
          ...(crowd ? [{ value: "crowd" as const, label: t("crowd.ask.switch") }] : []),
        ]}
      />
    </div>
  );
  if (mode === "crowd" && crowd) return <CrowdAskDialog modeSwitch={modeSwitch} folders={folders} folder={p.folder} home={facts.home} crowd={crowd} onClose={onClose} />;
  return (
    <Modal
      title={swarming ? t("swarm.dialog.title", { folder: p.folder }) : t("dialogs.new.title", { tool: toolName, folder: p.folder })}
      kicker={swarming ? t("swarm.dialog.kicker") : t("dialogs.new.kicker")}
      sub={swarming ? t("swarm.dialog.sub") : initial.fromDefault && initial.project ? t("projects.dialog.subDefault") : initial.remembered ? t("dialogs.new.subRemembered") : t("dialogs.new.subFresh")}
      width={620}
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-[11px] text-ac-muted">
            {project && onSetDefault ? (
              <Button variant="ghost" size="sm" title={t("projects.dialog.setDefaultWhy", { name: project.name })} onClick={() => onSetDefault({ ...p, worktree, ...(treeRead ? { treeDefault: treeRead.on } : {}) })}>
                {t("projects.dialog.setDefault")}
              </Button>
            ) : initial.remembered && !swarming ? (
              t("dialogs.new.remembered")
            ) : (
              ""
            )}
          </span>
          <Button variant="ghost" onClick={onClose}>
            {t("dialogs.cancel")}
          </Button>
          <Button variant="primary" disabled={!ready} onClick={() => start.current()}>
            <Play /> {swarming ? tp("swarm.dialog.start", swarmMembers(draft, swarmOpts).length) : p.where === "terminal" ? t("dialogs.new.startIn", { app: facts.terminalApp }) : t("dialogs.new.startHere")} <Kbd>⌘↵</Kbd>
          </Button>
        </>
      }
    >
      {modeSwitch}
      <div className={swarming ? "" : "grid grid-cols-2 gap-x-3 gap-y-4"}>
        <div>
          {!swarming && facts.projects && facts.projects.length > 0 && (
            <div className="mb-3">
              <Label>{t("projects.dialog.project")}</Label>
              <Select
                ariaLabel={t("projects.dialog.project")}
                value={p.project?.id ?? NO_PROJECT}
                onChange={(v) => {
                  const x = facts.projects!.find((y) => y.id === v);
                  if (x) return setPlan(planInProject(p, x));
                  const { project: _p, repo: _r, reach: _x, ...rest } = p;
                  setPlan(rest);
                }}
                options={[...facts.projects.map((x) => ({ value: x.id, label: x.name })), { value: NO_PROJECT, label: t("projects.dialog.noProject") }]}
              />
            </div>
          )}
          {project ? (
            <>
              <Label aside={(facts.gitState !== undefined ? facts.gitState : p.gitState) ?? undefined}>{t("projects.dialog.repository")}</Label>
              <Select
                ariaLabel={t("projects.dialog.repository")}
                mono
                value={landing?.path ?? ""}
                onChange={(v) => setPlan(planInProject(p, project, v, false))}
                options={[...project.members.filter((m) => m.main), ...project.members.filter((m) => !m.main)].map((m) => ({
                  value: m.path,
                  label: m.name,
                  hint: !m.present ? t("projects.dialog.notThere") : m.main ? t("projects.dialog.main") : undefined,
                }))}
              />
              {blocked ? (
                <p role="alert" className="mt-1 text-[11px] text-ac-alert-text">
                  {blocked}
                </p>
              ) : (
                <p className="mt-1 text-[11px] text-ac-muted">{t("projects.dialog.reach", { name: landing?.name ?? "" })}</p>
              )}
              {!blocked && otherMembers.length > 0 && (facts.addDirTools?.[p.tool] ? (
                <fieldset className="mt-2">
                  <legend className="text-[11px] text-ac-muted">{t("projects.dialog.reachMore")}</legend>
                  {otherMembers.map((m) => (
                    <label key={m.path} className="mt-1 flex items-center gap-2 text-[12px] text-ac-text">
                      <input
                        type="checkbox"
                        aria-label={shared.has(m.name) ? m.path : m.name}
                        title={m.path}
                        checked={ticked.includes(m.path)}
                        disabled={!ticked.includes(m.path) && ticked.length >= REACH_MAX}
                        onChange={(e) => {
                          const on = new Set(ticked);
                          if (e.target.checked) on.add(m.path);
                          else on.delete(m.path);
                          const reach = otherMembers.map((o) => o.path).filter((n) => on.has(n)).slice(0, REACH_MAX);
                          set({ reach: reach.length ? reach : undefined });
                        }}
                      />
                      <span>{m.name}</span>
                    </label>
                  ))}
                  {otherMembers.length > REACH_MAX && <p className="mt-1 text-[11px] text-ac-muted">{tp("projects.dialog.reachMax", REACH_MAX)}</p>}
                </fieldset>
              ) : (
                <p className="mt-1 text-[11px] text-ac-muted">{t("projects.dialog.reachOwnSession")}</p>
              ))}
            </>
          ) : (
            <>
          <Label aside={(facts.gitState !== undefined ? facts.gitState : p.gitState) ?? undefined}>{t("dialogs.new.folder")}</Label>
          <Select
            ariaLabel={t("dialogs.new.folder")}
            mono
            value={typing ? TYPED : p.folder}
            onChange={(v) => {
              if (v === TYPED) return setTyping(true);
              setTyping(false);
              set({ folder: v });
            }}
            options={[...folders.map((f) => ({ value: f, label: f })), { value: TYPED, label: t("dialogs.new.anotherFolder") }]}
          />
          {typing && (
            <>
              <TextInput
                mono
                autoFocus
                aria-label={t("dialogs.new.folderPath")}
                placeholder={t("dialogs.new.folderPlaceholder")}
                className="mt-2 w-full"
                value={typed}
                aria-invalid={typedError ? true : undefined}
                onChange={(e) => (setTyped(e.target.value), setTypedError(null))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") typeFolder();
                  // Esc leaves the field, not the dialog.
                  if (e.key === "Escape") (e.stopPropagation(), setTyping(false), setTyped(""), setTypedError(null));
                }}
              />
              {typedError && (
                <p role="alert" className="mt-1 text-[11px] text-ac-alert-text">
                  {typedError}
                </p>
              )}
            </>
          )}
            </>
          )}
          <div className="mt-2">
            <CheckBox checked={worktree} onChange={() => setWorktree(!worktree)}>
              {swarming ? t("swarm.dialog.worktree") : t("dialogs.new.worktree")}
            </CheckBox>
            {treeRead && (
              <p className="mt-1 text-[11px] text-ac-muted">
                {t(treeRead.source === "repo" ? "dialogs.new.treeDefaultRepo" : "dialogs.new.treeDefaultAll", { state: t(treeRead.on ? "dialogs.new.treeOn" : "dialogs.new.treeOff") })}
              </p>
            )}
          </div>
          {swarming && swarmMembers(draft, swarmOpts).length > 1 && (facts.tree?.git === false || (facts.tree?.git === true && !worktree) || (!facts.tree && !worktree)) && (
            <p role="note" className="mt-1 text-[11px] text-ac-alert-text">
              {t("swarm.dialog.sameFolder")}
              {facts.tree?.git === false ? ` ${t("swarm.dialog.needsGit")}` : ""}
            </p>
          )}
          {facts.shared && facts.shared.length > 0 && <SharedCheckout shared={facts.shared} inTree={worktree} onTree={() => setWorktree(true)} onJoin={onJoin} />}
        </div>
        {!swarming && (
          <>
        <div>
          <Label>{t("dialogs.new.tool")}</Label>
          <Segmented label={t("dialogs.new.tool")} size="sm" fill value={p.tool} onChange={(tool) => set({ tool })} options={[{ value: "claude", label: "Claude" }, { value: "codex", label: "Codex" }, { value: "antigravity", label: "Antigravity" }]} />
        </div>
        <div>
          <Label>{t("dialogs.new.model")}</Label>
          <Select ariaLabel={t("dialogs.new.model")} value={p.model} disabled={p.tool === "antigravity"} onChange={(model) => set({ model })} options={p.tool === "antigravity" ? [{ value: "", label: t("dialogs.new.antigravityModel") }] : modelOptions} />
        </div>
        <div>
          {facts.thinkingLevels[p.tool].length > 0 ? (
            <>
              <Label aside={t("dialogs.new.thinkingAside")}>{t("dialogs.new.thinking")}</Label>
              <Segmented label={t("dialogs.new.thinking")} size="sm" fill value={p.thinking} onChange={(thinking) => set({ thinking })} options={facts.thinkingLevels[p.tool].map((l) => ({ value: l, label: l[0].toUpperCase() + l.slice(1) }))} />
            </>
          ) : (
            <>
              <Label>{t("dialogs.new.thinking")}</Label>
              <Select ariaLabel={t("dialogs.new.thinking")} value="own" disabled onChange={() => {}} options={[{ value: "own", label: t("dialogs.new.ownThinking", { tool: toolName }) }]} />
            </>
          )}
        </div>
        {facts.advisorTools?.[p.tool] && (
          <div>
            <Label aside={t("dialogs.new.advisorAside")}>{t("dialogs.new.advisor")}</Label>
            <Select ariaLabel={t("dialogs.new.advisor")} value={p.advisor ?? NO_ADVISOR} onChange={(advisor) => set({ advisor: advisor === NO_ADVISOR ? undefined : advisor })} options={advisorOptions} />
          </div>
        )}
          </>
        )}
      </div>
      {swarming ? (
        <SwarmFields draft={draft} set={setDraft} options={swarmOpts} thinkingLevels={{ claude: facts.thinkingLevels.claude, codex: facts.thinkingLevels.codex }} hostable={hostable} placement={placement} {...(swarm?.lineups ? { lineups: swarm.lineups } : {})} />
      ) : (
        <>
      <div className="mt-4">
        <Label
          aside={
            <button type="button" aria-expanded={picking} onClick={() => setPicking((v) => !v)} className="text-ac-info-text hover:underline">
              {t("dialogs.new.chooseAnother")}
            </button>
          }
        >
          {t("dialogs.new.account")}
        </Label>
        {picking && (
          <div role="radiogroup" aria-label={t("dialogs.new.accountToStart")} className="mb-2 flex flex-wrap gap-2">
            {!asks && (
              <AccountPick on={!p.account} onPick={() => set({ account: undefined })}>
                {t("dialogs.new.automatic")}
              </AccountPick>
            )}
            {facts.accounts[p.tool].map((a) => (
              <AccountPick key={a.name} on={p.account === a.name} onPick={() => set({ account: a.name })}>
                <AccountMark color={a.color} /> {a.name}
              </AccountPick>
            ))}
            {facts.accounts[p.tool].length === 0 && <span className="text-[11.5px] text-ac-muted">{t("dialogs.new.noAccount", { tool: toolName })}</span>}
          </div>
        )}
        {asks && !p.account ? (
          <div className="rounded-[10px] border border-ac-line bg-ac-bg px-3 py-2.5">
            <div className="text-[13px] text-ac-muted">{t("dialogs.new.askChoose")}</div>
            <div role="radiogroup" aria-label={t("dialogs.new.account")} className="mt-2 flex flex-wrap gap-2">
              {facts.ask!.map((a) => (
                <AccountPick key={a.name} on={false} onPick={() => set({ account: a.name })}>
                  <AccountMark color={a.color} /> {a.name}
                </AccountPick>
              ))}
            </div>
            <div className="mt-2 text-[11px] text-ac-muted">{t("dialogs.new.askFirst", { tool: toolName })}</div>
          </div>
        ) : (
          <div className="rounded-[10px] border border-ac-line bg-ac-bg px-3 py-2.5">
            <div className="flex items-center gap-2 text-[13px] text-ac-text">
              <span className="text-ac-muted">{facts.account.chosen ? t("dialogs.new.chosenArrow") : t("dialogs.new.automaticArrow")}</span>
              <AccountMark color={facts.account.color} /> {facts.account.name}
              <span className="ml-auto text-[11px] text-ac-muted">{facts.account.reason}</span>
            </div>
            <div className="mt-2 space-y-1 rounded-md px-2 py-1.5">
              {facts.account.limits.windows.map((w) => (
                <LimitBar key={w.label} w={w} protect={facts.account.limits.protect} nowMs={facts.nowMs} />
              ))}
            </div>
            <div className="mt-2 flex items-center justify-between gap-3 text-[11px] text-ac-muted">
              <span>{facts.account.paceText ?? ""}</span>
              {facts.account.why.length > 0 && (
                <button type="button" aria-expanded={why} onClick={() => setWhy((v) => !v)} className="inline-flex shrink-0 items-center gap-1 hover:text-ac-text">
                  <ChevronRight className={cn("size-3 transition-transform", why && "rotate-90")} /> {t("dialogs.new.why")}
                </button>
              )}
            </div>
            {why && (
              <ul className="mt-1.5 space-y-0.5 text-[11.5px] text-ac-muted">
                {facts.account.why.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      <div className="mt-4">
        <Label>{t("dialogs.new.whereRuns")}</Label>
        <div role="radiogroup" aria-label={t("dialogs.new.whereRuns")} className="flex gap-2">
          <Choice on={p.where === "terminal"} onPick={() => set({ where: "terminal" })} title={t("dialogs.new.yourTerminal")} detail={t("dialogs.new.yourTerminalDetail", { app: facts.terminalApp })} />
          <Choice
            on={p.where === "hosted"}
            disabled={!hostable}
            onPick={() => set({ where: "hosted" })}
            title={t("dialogs.new.host")}
            detail={hostable ? t("dialogs.new.hostDetail") : t("dialogs.new.hostNeedsTmux")}
          />
        </div>
      </div>
      <button type="button" aria-expanded={preview} onClick={() => setPreview((v) => !v)} className="mt-3 inline-flex items-center gap-1 text-[11.5px] text-ac-muted hover:text-ac-text">
        <ChevronRight className={cn("size-3 transition-transform", preview && "rotate-90")} /> {t("dialogs.new.commandPreview")}
      </button>
      {preview && <pre className="mt-1.5 whitespace-pre-wrap rounded-md bg-ac-bg px-2.5 py-2 font-ac-mono text-[11px] text-ac-soft">{facts.command}</pre>}
        </>
      )}
    </Modal>
  );
}

/** What New crowd run needs from the window: the ask (`crowd ask --json`) and what follows it (the Crowd runs page). */
export interface CrowdEntry {
  ask: (a: CrowdAsk) => Promise<void>;
  /** Present: the dialog offers to ask the run as a ramp (`crowd ramp ask --json`), steps instead of visitors. */
  askRamp?: (a: CrowdRampAsk) => Promise<void>;
  onAsked: () => void;
}

/** At most this many extra hosts: the allowlist row takes as many `--allow-host` pairs. */
export const CROWD_EXTRA_HOSTS_MAX = 8;
/** The CLI's ceilings (`CROWD_CEILING` in src/crowd-target.ts, which no flag raises) and the highest port; a test keeps them equal. */
export const CROWD_LIMITS = Object.freeze({ maxVisitors: 20, maxSeconds: 300, maxPort: 65535 });
const WHOLE = /^[1-9][0-9]{0,5}$/;
const EXTRA_HOST = /^(?:\[::1\]|[A-Za-z0-9][A-Za-z0-9._-]*):([1-9][0-9]{0,4})$/;
const extraHostOk = (h: string) => {
  const m = EXTRA_HOST.exec(h);
  return !!m && Number(m[1]) <= CROWD_LIMITS.maxPort;
};
/** A whole number from 1 to `max`, or why not. Pure. */
const sizeProblem = (raw: string, max: number): string | undefined =>
  !WHOLE.test(raw) ? t("crowd.ask.bad.number") : Number(raw) > max ? t("crowd.ask.bad.most", { max }) : undefined;

/** The ramp's steps as sent: spaces around commas removed. Pure. */
export const crowdSteps = (raw: string): string => raw.replace(/\s*,\s*/g, ",").trim();
/** The ramp's steps as typed: empty (the CLI uses the person's setting) or up to 10 whole numbers, each 1 to the visitor ceiling, strictly rising. Pure. */
const stepsProblem = (raw: string): string | undefined => {
  const steps = crowdSteps(raw);
  if (!steps) return undefined;
  const parts = steps.split(",");
  const ok = parts.length <= 10 && parts.every((x) => /^[1-9][0-9]{0,1}$/.test(x) && Number(x) <= CROWD_LIMITS.maxVisitors) && parts.every((x, i) => i === 0 || Number(x) > Number(parts[i - 1]));
  return ok ? undefined : t("crowd.ask.bad.steps", { max: CROWD_LIMITS.maxVisitors });
};

/** The extra hosts as typed: split on commas and spaces, empty pieces dropped. Pure. */
export const crowdHosts = (raw: string): string[] => raw.split(/[\s,]+/).filter(Boolean);

/** Why each New crowd run field cannot be asked with yet, by field; an empty one is missing, not wrong. Pure. */
export function crowdAskProblems(f: { url: string; visitors: string; seconds: string; visit: string; hosts: string; steps?: string; ramp?: boolean }): { url?: string; visitors?: string; steps?: string; seconds?: string; hosts?: string; missing: boolean } {
  const out: ReturnType<typeof crowdAskProblems> = { missing: !f.url.trim() || (!f.ramp && !f.visitors.trim()) || !f.seconds.trim() || !f.visit.trim() };
  const url = f.url.trim();
  if (url) {
    let ok = false;
    try {
      const u = new URL(url);
      ok = (u.protocol === "http:" || u.protocol === "https:") && /^https?:\/\/[^\s]+$/.test(url);
    } catch {
      ok = false;
    }
    if (!ok) out.url = t("crowd.ask.bad.url");
  }
  const visitors = !f.ramp && f.visitors.trim() && sizeProblem(f.visitors.trim(), CROWD_LIMITS.maxVisitors);
  if (visitors) out.visitors = visitors;
  const steps = f.ramp && stepsProblem(f.steps ?? "");
  if (steps) out.steps = steps;
  const seconds = f.seconds.trim() && sizeProblem(f.seconds.trim(), CROWD_LIMITS.maxSeconds);
  if (seconds) out.seconds = seconds;
  const hosts = crowdHosts(f.hosts);
  if (hosts.length > CROWD_EXTRA_HOSTS_MAX || hosts.some((h) => !extraHostOk(h))) out.hosts = t("crowd.ask.bad.hosts", { max: CROWD_EXTRA_HOSTS_MAX });
  return out;
}

/** New crowd run: the form `crowd ask` needs. Asking records the run and its card; the person starts it on Crowd runs, never here. */
function CrowdAskDialog({ modeSwitch, folders, folder: initialFolder, home, crowd, onClose }: { modeSwitch: ReactNode; folders: string[]; folder: string; home: string | null; crowd: CrowdEntry; onClose: () => void }) {
  const [folder, setFolder] = useState(initialFolder);
  const [f, setF] = useState({ url: "", visitors: "", steps: "", seconds: "", visit: "", hosts: "" });
  const [ramp, setRamp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An ask still out when this dialog closes (Cancel, another mode) acts on nothing when it settles.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  const set = (patch: Partial<typeof f>) => (setF((x) => ({ ...x, ...patch })), setError(null));
  const asRamp = ramp && !!crowd.askRamp;
  const problems = crowdAskProblems({ ...f, ramp: asRamp });
  const root = expandHome(folder, home);
  const ready = !busy && !problems.missing && !problems.url && !problems.visitors && !problems.steps && !problems.seconds && !problems.hosts && root !== "~";
  const ask = () => {
    if (!ready) return;
    setBusy(true);
    (asRamp
      ? crowd.askRamp!({ folder: root, url: f.url.trim(), steps: crowdSteps(f.steps), seconds: Number(f.seconds.trim()), visit: f.visit.trim(), allowHosts: crowdHosts(f.hosts) })
      : crowd.ask({ folder: root, url: f.url.trim(), visitors: Number(f.visitors.trim()), seconds: Number(f.seconds.trim()), visit: f.visit.trim(), allowHosts: crowdHosts(f.hosts) })
    ).then(
        () => open.current && crowd.onAsked(),
        (e: unknown) => open.current && (setBusy(false), setError((e instanceof Error ? e.message : String(e)).split("\n")[0]!)),
      );
  };
  const field = (key: "url" | "visitors" | "steps" | "seconds" | "visit" | "hosts", label: string, extra: { placeholder?: string; numeric?: boolean; mono?: boolean } = {}) => (
    <div>
      <Label>{label}</Label>
      <TextInput
        aria-label={label}
        className="w-full"
        mono={extra.mono}
        inputMode={extra.numeric ? "numeric" : undefined}
        placeholder={extra.placeholder}
        value={f[key]}
        aria-invalid={key !== "visit" && problems[key] ? true : undefined}
        onChange={(e) => set({ [key]: e.target.value })}
      />
      {key !== "visit" && problems[key] && (
        <p role="alert" className="mt-1 text-[11px] text-ac-alert-text">
          {problems[key]}
        </p>
      )}
    </div>
  );
  return (
    <Modal
      title={t("crowd.ask.title")}
      kicker={t("crowd.ask.kicker")}
      sub={t(asRamp ? "crowd.ask.rampSub" : "crowd.ask.sub")}
      width={620}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" className="ml-auto" onClick={onClose}>
            {t("dialogs.cancel")}
          </Button>
          <Button variant="primary" disabled={!ready} onClick={ask}>
            {busy ? t("crowd.ask.asking") : t("crowd.ask.submit")}
          </Button>
        </>
      }
    >
      {modeSwitch}
      <div className="grid grid-cols-2 gap-x-3 gap-y-4">
        <div className="col-span-2">
          <Label>{t("crowd.ask.folder")}</Label>
          <Select ariaLabel={t("crowd.ask.folder")} mono value={folder} onChange={setFolder} options={Array.from(new Set([initialFolder, ...folders])).map((x) => ({ value: x, label: x }))} />
        </div>
        <div className="col-span-2">{field("url", t("crowd.ask.url"), { placeholder: t("crowd.ask.urlPlaceholder"), mono: true })}</div>
        {crowd.askRamp && (
          <div className="col-span-2">
            <CheckBox checked={ramp} onChange={() => (setRamp((x) => !x), setError(null))} label={t("crowd.ask.ramp")} size={14}>
              {t("crowd.ask.ramp")}
            </CheckBox>
            {asRamp && <p className="mt-1 text-[11px] text-ac-muted">{t("crowd.ask.stepsHint")}</p>}
          </div>
        )}
        {asRamp ? field("steps", t("crowd.ask.steps"), { placeholder: "1,5,10,15,20", mono: true }) : field("visitors", t("crowd.ask.visitors"), { numeric: true })}
        {field("seconds", t("crowd.ask.seconds"), { numeric: true })}
        <div className="col-span-2">
          {field("visit", t("crowd.ask.visit"), { mono: true })}
          <p className="mt-1 text-[11px] text-ac-muted">{t("crowd.ask.visitHint")}</p>
        </div>
        <div className="col-span-2">
          {field("hosts", t("crowd.ask.hosts"), { mono: true })}
          <p className="mt-1 text-[11px] text-ac-muted">{t("crowd.ask.hostsHint")}</p>
        </div>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-[12px] text-ac-alert-text">
          {t("crowd.refused", { reason: error })}
        </p>
      )}
    </Modal>
  );
}

function AccountPick({ on, onPick, children }: { on: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onPick}
      className={cn("inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12.5px] text-ac-text", on ? "border-ac-info-text bg-ac-panel" : "border-ac-line hover:bg-ac-panel")}
    >
      {children}
    </button>
  );
}

/** A new chat under strategy ask: the chat view has no New session plan, so
 *  this asks only for the account. */
export function ChatAccountDialog({ folder, ask, onStart, onClose }: { folder: string; ask: { name: string; color: IdentityColor }[]; onStart: (account: string) => void; onClose: () => void }) {
  const [pick, setPick] = useState<string | null>(null);
  return (
    <Modal
      title={t("dialogs.chat.title", { folder })}
      kicker={t("dialogs.chat.kicker")}
      width={460}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("dialogs.cancel")}
          </Button>
          <Button variant="primary" disabled={!pick} onClick={() => pick && onStart(pick)}>
            <Play /> {t("dialogs.new.startHere")}
          </Button>
        </>
      }
    >
      <Label>{t("dialogs.new.account")}</Label>
      <div className="text-[13px] text-ac-muted">{t("dialogs.new.askChoose")}</div>
      <div role="radiogroup" aria-label={t("dialogs.new.account")} className="mt-2 flex flex-wrap gap-2">
        {ask.map((a) => (
          <Choice
            key={a.name}
            on={pick === a.name}
            onPick={() => setPick(a.name)}
            title={
              <>
                <AccountMark color={a.color} /> {a.name}
              </>
            }
          />
        ))}
      </div>
    </Modal>
  );
}

// ---------- near-limit decision sheet (spec §8.2) ----------

export type MoveHow = "after-turn" | "now" | "brief";

/** One session to move. `via: "takeover"` when the target runs a session of its
 *  own: borrowing its login would sign that session out, so the conversation
 *  moves to the target and resumes there instead. */
export interface SheetMove {
  key: string;
  target: string;
  via?: "takeover";
}

export interface SheetSession {
  key: string;
  title: string;
  model: string | null;
  target: string;
  state?: SessionState;
}

export function DecisionSheet({
  account,
  pctUsed,
  nearLimit,
  window,
  resetsIn,
  sessions,
  room,
  suggestion,
  suggestionWhy,
  targets = [],
  tool = "claude",
  askedByAgentConfig = false,
  pace,
  alsoOn = [],
  afterTurnWhy = null,
  onDecide,
  onKeep,
  onClose,
}: {
  account: string;
  pctUsed: number;
  /** The account is near or at its limit; false when the sheet was opened to move sessions earlier. Absent: near. */
  nearLimit?: boolean;
  window: string;
  resetsIn: string;
  sessions: SheetSession[];
  room: ReactNode;
  suggestion: string;
  /** Why that account is suggested, in words ("most room left"). */
  suggestionWhy?: string;
  /** The accounts a session can move to (same tool), for the per-session picker. */
  targets?: { name: string; color: IdentityColor; busy?: boolean }[];
  /** Codex has no live login switch: both switch modes move the session and resume it. */
  tool?: string;
  /** agent-config asked this in the session; one answer counts for both. */
  askedByAgentConfig?: boolean;
  /** A pace suggestion, not a limit: its own header words. */
  pace?: { title: string; sub: string };
  /** Every live session on the account. A live switch changes the account's
   *  login, so each one that is not itself moving switches along. */
  alsoOn?: { key: string; title: string }[];
  /** Why "After this turn" cannot be chosen now: the background service that carries it out is stopped. */
  afterTurnWhy?: string | null;
  onDecide: (how: MoveHow, moves: SheetMove[]) => void;
  onKeep: () => void;
  onClose: () => void;
}) {
  const [how, setHow] = useState<MoveHow>(afterTurnWhy && tool !== "codex" ? "now" : "after-turn");
  const [checked, setChecked] = useState<Set<string>>(new Set(sessions.map((s) => s.key)));
  const [chosen, setChosen] = useState<Record<string, string>>(() => Object.fromEntries(sessions.map((s) => [s.key, s.target])));
  const [picking, setPicking] = useState<string | null>(null);
  // Where the checked sessions go: one account the labels can name, or several.
  const dests = [...new Set(sessions.filter((s) => checked.has(s.key)).map((s) => chosen[s.key] ?? s.target))];
  const target = dests.length === 1 ? dests[0] : dests.length === 0 ? (chosen[sessions[0]?.key ?? ""] ?? suggestion) : "";
  const spread = dests.length > 1;
  const where = spread ? t("dialogs.sheet.theAccountsAbove") : target;
  const [showFollowers, setShowFollowers] = useState(false);
  // A brief starts one new session; it does not fan out.
  const briefBlocked = how === "brief" && checked.size > 1;
  const ready = checked.size > 0 && dests.every(Boolean) && !briefBlocked;
  const colorOf = (name: string) => targets.find((t) => t.name === name)?.color ?? "blue";
  const isBusy = (name: string) => targets.find((t) => t.name === name)?.busy === true;
  // Claude's live switch moves the target's login into the session, which would
  // sign out a session running on the target — so those sessions move instead.
  const moving = tool !== "codex" && how !== "brief" ? [...new Set(sessions.filter((s) => checked.has(s.key) && isBusy(chosen[s.key] ?? s.target)).map((s) => chosen[s.key] ?? s.target))] : [];
  const moves = (): SheetMove[] =>
    sessions
      .filter((s) => checked.has(s.key))
      .map((s) => {
        const to = chosen[s.key] ?? s.target;
        return moving.includes(to) ? { key: s.key, target: to, via: "takeover" as const } : { key: s.key, target: to };
      });
  const switching = tool !== "codex" && how !== "brief" ? moves().filter((m) => !m.via) : [];
  const followers = switching.length ? alsoOn.filter((x) => !switching.some((m) => m.key === x.key)) : [];
  return (
    <Modal
      kicker={pace ? t("dialogs.sheet.kickerPace") : nearLimit === false ? t("dialogs.sheet.kickerMove") : t("dialogs.sheet.kickerNear")}
      badge={
        askedByAgentConfig ? (
          <Chip kind="status" tone="info" title={t("dialogs.sheet.askedTip")}>
            {t("dialogs.sheet.asked")}
          </Chip>
        ) : undefined
      }
      title={pace ? pace.title : t("dialogs.sheet.title", { account, pct: pctUsed, window })}
      sub={pace ? pace.sub : tp("dialogs.sheet.sub", sessions.length, { resetsIn })}
      width={580}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onKeep}>
            {t("dialogs.sheet.keep", { account })}
          </Button>
          <Button variant="primary" disabled={!ready} onClick={() => onDecide(how, moves())}>
            {spread ? tp(tool === "codex" ? "dialogs.sheet.moveN" : "dialogs.sheet.switchN", checked.size) : t("dialogs.sheet.continueOn", { account: target })}
          </Button>
        </>
      }
    >
      <Label>{t("dialogs.sheet.sessionsOn", { account })}</Label>
      <div className="mb-4 rounded-[10px] border border-ac-line bg-ac-bg">
        {sessions.map((s) => {
          const to = chosen[s.key] ?? s.target;
          return (
            <div key={s.key} className="relative flex items-center gap-2.5 px-3 py-2 text-xs">
              <CheckBox size={14} label={t("dialogs.sheet.moveOne", { title: s.title })} checked={checked.has(s.key)} onChange={() => setChecked((c) => (c.has(s.key) ? new Set([...c].filter((k) => k !== s.key)) : new Set([...c, s.key])))} />
              {s.state && <SessionStateIcon state={s.state} />}
              <span className="min-w-0 flex-1 truncate text-ac-text">{s.title}</span>
              <span className="shrink-0 text-ac-muted">{s.model ? `${s.model} · →` : "→"}</span>
              <button
                type="button"
                aria-label={t("dialogs.sheet.targetFor", { title: s.title })}
                aria-haspopup="listbox"
                aria-expanded={picking === s.key}
                data-popover-trigger=""
                disabled={targets.length < 2}
                onClick={() => setPicking((p) => (p === s.key ? null : s.key))}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-ac-line2 px-2 py-0.5 text-ac-text disabled:cursor-default"
              >
                <AccountMark color={colorOf(to)} /> {to || t("dialogs.sheet.noOther")} {targets.length > 1 && <ChevronDown className="size-3 text-ac-muted" />}
              </button>
              {picking === s.key && (
                <Anchored onClose={() => setPicking(null)} className="absolute right-3 top-9 z-10">
                <div role="listbox" aria-label={t("dialogs.sheet.target")} className="w-[180px] rounded-xl border border-ac-line2 bg-ac-panel p-1" style={{ boxShadow: "var(--ac-shadow)" }}>
                  {targets.map((x) => (
                    <button key={x.name} type="button" role="option" aria-selected={x.name === to} onClick={() => (setChosen((c) => ({ ...c, [s.key]: x.name })), setPicking(null))} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-ac-soft hover:bg-ac-raise">
                      <AccountMark color={x.color} /> {x.name}
                      {x.busy && <span className="ml-auto text-[11px] text-ac-muted">{t("dialogs.sheet.inUse")}</span>}
                    </button>
                  ))}
                </div>
                </Anchored>
              )}
            </div>
          );
        })}
      </div>
      <Label>{t("dialogs.sheet.how")}</Label>
      <div role="radiogroup" aria-label={t("dialogs.sheet.how")} className="flex flex-col gap-2">
        {tool === "codex" ? (
          <Choice on={how !== "brief"} onPick={() => setHow("now")} title={t("dialogs.sheet.codexTitle", { where })} detail={spread ? t("dialogs.sheet.codexDetailSpread") : t("dialogs.sheet.codexDetail", { target })} />
        ) : (
          <>
            <Choice on={how === "after-turn"} disabled={!!afterTurnWhy} onPick={() => setHow("after-turn")} title={t("dialogs.sheet.afterTurnTitle", { where })} detail={afterTurnWhy ?? t("dialogs.sheet.afterTurnDetail")} />
            <Choice on={how === "now"} onPick={() => setHow("now")} title={t("dialogs.sheet.nowTitle")} detail={spread ? t("dialogs.sheet.nowDetailSpread", { account }) : t("dialogs.sheet.nowDetail", { target, account })} />
          </>
        )}
        <Choice on={how === "brief"} onPick={() => setHow("brief")} title={t("dialogs.sheet.briefTitle")} detail={checked.size > 1 ? t("dialogs.sheet.briefMany") : t("dialogs.sheet.briefOne", { target })} />
      </div>
      {moving.length > 0 && (
        <p role="status" className="mt-2 text-xs text-ac-muted">
          {tp("dialogs.sheet.takeover", moving.length, { accounts: moving.join(", ") })}
        </p>
      )}
      {followers.length > 0 && (
        <div role="status" className="mt-2 text-xs text-ac-warn">
          <p>{tp("dialogs.sheet.followers", followers.length, { account })}</p>
          <Disclosure open={showFollowers} label={t("dialogs.sheet.followersShow")} onToggle={() => setShowFollowers((v) => !v)}>
            <ul className="space-y-0.5 text-ac-muted">
              {followers.map((f) => (
                <li key={f.key} className="truncate">
                  {f.title}
                </li>
              ))}
            </ul>
          </Disclosure>
        </div>
      )}
      <Label className="mt-4" aside={suggestion ? (suggestionWhy ? t("dialogs.sheet.suggestedWhy", { name: suggestion, why: suggestionWhy }) : t("dialogs.sheet.suggested", { name: suggestion })) : undefined}>
        {t("dialogs.sheet.roomLeft")}
      </Label>
      {room}
    </Modal>
  );
}

// ---------- End session (spec §8.3, D-vault) ----------

/** What the take-over dialog says about the session. `running` null: cannot be told (Codex). */
export interface TakeoverFacts {
  title: string;
  tool: "claude" | "codex";
  account: string;
  /** The terminal it runs in ("iTerm2"), or "your terminal". */
  where: string;
  running: boolean | null;
}

/**
 * "Take over here": the session in the user's own terminal continues as a
 * hosted session on the same account. The source program has to end first,
 * so the dialog says how: Claude can be ended between turns by Agent Nexus or
 * by the user; Codex names no program per session, so only the user can.
 */
export function TakeoverDialog({ facts, busy, error, onTakeOver, onClose }: { facts: TakeoverFacts; busy: boolean; error: { text: string; forceable: boolean } | null; onTakeOver: (o: { stopSource: boolean; force: boolean }) => void; onClose: () => void }) {
  const [stopSource, setStopSource] = useState(true);
  const choose = facts.tool === "claude" && facts.running === true;
  const stop = choose && stopSource;
  return (
    <Modal
      title={t("dialogs.takeover.title", { title: facts.title })}
      kicker={t("dialogs.takeover.kicker")}
      sub={t("dialogs.takeover.sub", { account: facts.account })}
      width={520}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("dialogs.cancel")}
          </Button>
          {error?.forceable && (
            <Button variant="secondary" disabled={busy} onClick={() => onTakeOver({ stopSource: stop, force: true })}>
              {t("dialogs.takeover.anyway")}
            </Button>
          )}
          <Button variant="primary" disabled={busy} onClick={() => onTakeOver({ stopSource: stop, force: false })}>
            {busy ? t("dialogs.takeover.busy") : t("dialogs.takeover.go")}
          </Button>
        </>
      }
    >
      {choose ? (
        <>
          <Label>{t("dialogs.takeover.stillRuns", { where: facts.where })}</Label>
          <div role="radiogroup" aria-label={t("dialogs.takeover.howEnds")} className="flex flex-col gap-2">
            <Choice on={stopSource} onPick={() => setStopSource(true)} title={t("dialogs.takeover.endForMe", { where: facts.where })} detail={t("dialogs.takeover.endForMeDetail")} />
            <Choice on={!stopSource} onPick={() => setStopSource(false)} title={t("dialogs.takeover.endMyself")} detail={t("dialogs.takeover.endMyselfDetail", { where: facts.where })} />
          </div>
        </>
      ) : facts.tool === "codex" ? (
        <p className="text-[12.5px] text-ac-soft">{t("dialogs.takeover.codex", { where: facts.where })}</p>
      ) : (
        <p className="text-[12.5px] text-ac-soft">{t("dialogs.takeover.notRunning", { where: facts.where })}</p>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-[10px] border border-ac-alert bg-ac-alert-tint px-3 py-2 text-[12px] text-ac-alert-text">
          {error.text}
          {error.forceable && <span className="mt-1 block text-ac-muted">{t("dialogs.takeover.anywayNote")}</span>}
        </p>
      )}
    </Modal>
  );
}

export function EndDialog({ title, stops, kept, onEnd, onCloseTab, onClose }: { title: string; stops: string[]; kept: boolean; onEnd: () => void; /** Absent: the session is in the main tab, which does not close. */ onCloseTab?: () => void; onClose: () => void }) {
  return (
    <Modal
      title={t("dialogs.end.title", { title })}
      width={500}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("dialogs.cancel")}
          </Button>
          {onCloseTab && (
            <Button variant="secondary" onClick={onCloseTab}>
              {t("dialogs.end.closeTab")}
            </Button>
          )}
          <Button variant="danger" onClick={onEnd}>
            {t("dialogs.end.go")}
          </Button>
        </>
      }
    >
      {stops.length > 0 && (
        <>
          <Label>{t("dialogs.end.stops")}</Label>
          <ul className="mb-3 space-y-0.5 text-[12.5px] text-ac-soft">
            {stops.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
      {/* D-vault (owner, 2026-11-02): say whether THIS session is kept, rather than "kept either way". */}
      <p className="text-[12.5px] text-ac-muted">{kept ? t("dialogs.end.kept") : t("dialogs.end.notKept")}</p>
    </Modal>
  );
}
