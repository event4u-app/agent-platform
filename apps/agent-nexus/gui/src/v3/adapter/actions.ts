/** `V3Action` → the CLI call or 2.11 flow that does what its label says. The
 *  switch is exhaustive: a new action variant does not compile until it is
 *  mapped here. Controls with nothing behind them are hidden by the adapter
 *  (`menuFor`, `commitAvailable`), so they never reach this function. */
import type { SessionRow } from "../../transforms.js";
import { accountId, accountIdFromMember, sessionFromRow } from "../../vm/build.js";
import { splitAccountId, type Actions } from "../../vm/actions.js";
import { createElement } from "react";
import { t, tp } from "../../i18n/index.js";
import { CliLacksCommand, ProjectCliError, type HostInterruptJson, type ProjectDefaultChoice, type ProposalReceipt, type SwarmJson } from "../../ipc.js";
import type { SwarmStart } from "../swarm.js";
import { compactArgs, sessionArgs, ShipRefusedError, type BranchDeletion, type ChangesOpArgs, type CleanupJson, type PrConfirmJson, type PrPlanJson, type ShipConfirmJson, type ShipNext, type ShipPlanJson, type ShipSetAnswerJson, type ShipSetPlanJson, type StartChoice, type SwitchRequestRow } from "../../ipc.js";
import { offerBranchDelete } from "./branch-offer.js";
import { requestKind, requestsForMoves } from "../../vm/switch-requests.js";
import type { Overlay, TerminalRun, Toast } from "../../vm/store.js";
import type { ProviderId } from "../../transforms.js";
import { answeredThere, PROJECT_DRIFT, PROJECT_ENVIRONMENT, PROJECT_RELINK, type NeedItem } from "../needs.js";
import { holdUpdates, isUpdateItem } from "../update-later.js";
import type { Appearance } from "../themes/resolve.js";
import type { SessionMenuItem, V3Action } from "../window.js";
import type { MoveHow, NewSessionPlan, SheetMove } from "../dialogs.js";
import { canFocus, ciPrompt, ciSession, codexRespawnWhy, conflictPrompt, menuFor, NEW_CHAT, nextStep, sessionKey, startChoice, waitsInTerminal } from "./data.js";
import { parsePr } from "./feeds.js";
import { onWindows } from "../platform.js";
import { PrConfirm, type PrConfirmState } from "./PrConfirm.js";
import { firstLine, ShipSheet, shipTodo, type ShipSheetState, type ShipSuggest } from "./ShipSheet.js";
import { askSuggestion } from "./ship-suggest.js";
import type { AsEvent } from "../timeline.js";
import type { TKey } from "../../i18n/index.js";
import { signInQueue } from "../../sign-in-queue.js";
import { projectErrorText } from "../project-errors.js";
import { checkoutKey, checkoutsOf } from "../checkouts.js";
import { shipSetSession } from "./ShipSetSheet.js";
/** The CLI calls the dispatcher makes (a subset of `ipc.ts`, injectable for tests). */
export interface DispatchIpc {
  focusSessionTerminal(key: string): Promise<void>;
  /** Joins a hosted session from a new window of the user's terminal app. */
  hostAttachInTerminal(key: string): Promise<void>;
  needsLater(id: string): Promise<void>;
  needsSeen(): Promise<void>;
  /** `worktree-default on|off --all`: the one-time tree offer's answer. */
  setTreeDefaultAll?(on: boolean): Promise<void>;
  /** `project relink <id> --auto --expect V` (projects 1.4); absent: the offer is not answered here. */
  relinkProject?(id: string, version: string): Promise<void>;
  /** `project import-ide <id> --expect V` (projects 1.5); absent: the offer is not answered here. */
  importProjectIde?(id: string, version: string): Promise<void>;
  /** `project import-environment --project <id> --expect V` (environment-repository 4.1); absent: the offer is not answered here. */
  importProjectEnvironment?(id: string, version: string): Promise<void>;
  /** `project set-default <id> --revision N …` (projects 2.1): the dialog's "Set as default"; absent: not offered to act. */
  setProjectDefault?(id: string, revision: number, c: ProjectDefaultChoice): Promise<unknown>;
  /** `project resolve [<dir>] --project <id>` (projects J4, J14): where a start in a stored project lands; absent: such a start does not run. */
  resolveProjectStart?(id: string, dir?: string): Promise<{ cwd: string }>;
  /** Allow once or deny an approval through the inbox of the chat that holds it. */
  needsAnswer(key: string, approvalId: string, decision: "allow" | "deny"): Promise<void>;
  /** `needs accept|decline <proposal> --json`: an MCP proposal decided (7.5); absent: proposals are not answered here. */
  needsDecide?(id: string, decision: "accept" | "decline"): Promise<ProposalReceipt>;
  /** `needs shot <id> answered|dismiss --json`: a screenshot request closed (road-to-one-bar 9.2); absent: not closed here. */
  needsShot?(id: string, op: "answered" | "dismiss"): Promise<void>;
  /** `needs question-open --tree T --id OQ-N --json`: an owner question opened in the editor (3.4). Only a path and an id. */
  openOwnerQuestion?(tree: string, id: string, nth?: number): Promise<void>;
  /** Resolves to the new session's key when the CLI names it. */
  hostStart(provider: ProviderId, cwd: string, profile?: string, choice?: StartChoice): Promise<string | null | void>;
  /** Starts a session in a new window of the user's terminal (`run … --new-window`). */
  startInTerminal(provider: ProviderId, cwd: string, profile?: string, choice?: StartChoice): Promise<void>;
  /** `swarm start …`: every member hosted with the message; absent: New swarm does nothing. */
  startSwarm?(o: SwarmStart): Promise<SwarmJson>;
  hostEnd(key: string): Promise<void>;
  /** `host interrupt <session> --json`: stops a hosted session's running turn; absent: Stop turn is not offered. */
  hostInterrupt?(key: string): Promise<HostInterruptJson>;
  hostRespawn(key: string, change: { model?: string; effort?: string }): Promise<void>;
  setLibraryFlag(key: string, flag: "pin" | "archive", on: boolean): Promise<void>;
  /** Hides a paused session the app started (`launches dismiss`); absent: the Paused rows have no Dismiss. */
  dismissLaunch?(id: string): Promise<void>;
  /** Copies a Library entry's transcript back from the vault (`sessions vault <key> restore`). */
  vaultRestore?(key: string): Promise<void>;
  setAutoKeep(on: boolean): Promise<void>;
  setOpenDefault(target: string, repo?: string): Promise<void>;
  setOpenTerminal(id: string): Promise<void>;
  setAgentEnabled(id: string, on: boolean): Promise<void>;
  setRemoteControl(account: string, on: boolean): Promise<void>;
  setRemoteSsh(on: boolean): Promise<void>;
  removeRemoteDoor(name: string): Promise<void>;
  setRemoteDoorTitles(name: string, on: boolean): Promise<void>;
  setRemoteStartProject(id: string, on: boolean): Promise<void>;
  setRemoteStartSwitch(which: "production" | "unknown" | "elevated", on: boolean): Promise<void>;
  clearRemoteNotes(): Promise<void>;
  setTerminalSync(on: boolean): Promise<void>;
  /** Removes merged worktrees: only those of `keys` when given; says what it removed and skipped. */
  cleanupMerged(keys?: string[]): Promise<CleanupJson>;
  /** Whether Clean up offers the removed trees' merged branches (`worktree-branch-offer`); absent: never. */
  getBranchOffer?(): Promise<boolean>;
  /** Deletes one merged branch Agent Nexus made (`worktrees delete-branch … --yes`, git branch -d). */
  deleteMergedBranch?(main: string, branch: string, tip: string): Promise<BranchDeletion>;
  /** What Create PR would do (commit, destination ref, base, title), or why it cannot; for `base` when given. */
  prCreatePlan(key: string, base?: string): Promise<PrPlanJson>;
  /** Pushes what was confirmed and creates the PR (refused when it changed since); the PR's URL. */
  prCreate(key: string, confirmed: PrConfirmJson): Promise<string>;
  /** What Ship would commit, push and open, and where each stage stands; absent: there is no Ship. */
  shipPlan?(key: string, repo?: string): Promise<ShipPlanJson>;
  /** Ships what was confirmed (refused when it changed since): the stages it ran and the PR's URL. */
  ship?(key: string, confirmed: ShipConfirmJson, repo?: string): Promise<{ ran: string[]; url: string | null }>;
  /** One bound plan per checkout, in the order given (projects 4.3); absent: a several-checkout session ships one checkout at a time. */
  shipSetPlan?(key: string, toplevels: string[], opts?: { message?: string }): Promise<ShipSetPlanJson>;
  /** Ships the set bound to `expectSet`, one repository after another; per repository what happened. */
  shipSet?(key: string, toplevels: string[], expectSet: string, opts?: { message?: string }): Promise<ShipSetAnswerJson>;
  /** A session's latest events: Ship's Suggest reads the agent's answer here. */
  sessionTimeline?(key: string, at?: { limit?: number }): Promise<{ events: AsEvent[] }>;
  /** The Changes window's Rollback, Shelve, Stash, Snapshot and their undo. */
  changesOp(key: string, op: ChangesOpArgs, repo?: string): Promise<void>;
  engineRestart(): Promise<void>;
  renameSession(key: string, name: string): Promise<void>;
  openSessionIn(key: string, target?: string): Promise<void>;
  openApp(appId: string, name: string): Promise<void>;
  /** Types the continuation, or `text`, into a session Agent Nexus hosts. */
  continueSession(key: string, text?: string): Promise<void>;
  takeoverHosted(key: string, target: string): Promise<void>;
  /** Ends a rebind lease: the borrowing profile goes back to its own account (`rebind --restore`). */
  endLease(borrower: string): Promise<void>;
  /** Opens `url` (or the web home) as the account, in its own browser seat (`browser open`). */
  browserOpen(provider: ProviderId, name: string, opts?: { url?: string; usage?: boolean; newWindow?: boolean }): Promise<void>;
  /** Records the answer to a switch request: carried out by the app (`executed`),
   *  or left to the background service (no `executed`). */
  decideSwitchRequest?(id: string, verdict: "approve" | "snooze", opts?: { to: string; how: "after-turn" | "now"; executed?: string }): Promise<boolean | void>;
}
export interface DispatchDeps {
  ipc: DispatchIpc;
  act: Actions;
  open: (o: Overlay) => void;
  toast: (t: Omit<Toast, "id">) => void;
  openUrl: (url: string) => void;
  /** Re-read the v3 feeds and the view model after a change. */
  refresh: () => void;
  /** Bring the window forward (a limit opened its decision sheet). */
  reveal?: () => void;
  rows: () => ReadonlyMap<string, SessionRow>;
  /** Re-read a session's changes, Shelf and stashes now. */
  refreshChanges?: (key: string) => void;
  needs: () => readonly NeedItem[];
  /** The switch requests shared with agent-config; a move answers them. */
  requests?: () => readonly SwitchRequestRow[];
  /** Who carries out a move answered here (`agent-nexus link executor`); read
   *  when the user answers. Absent or unreadable → the app. */
  executor?: () => Promise<"app" | "service">;
  /** The background service (the engine) is stopped: nothing is handed to it. */
  serviceDown?: () => boolean;
  hosted: (key: string) => boolean;
  setAppearance: (a: Appearance) => void;
  setFocusTerminal: (on: boolean) => void;
  /** The Open in › Focus terminal switch: off, nothing brings a terminal to the front. Absent: on. */
  focusTerminal?: () => boolean;
  /** One line of text (rename). */
  prompt: (req: { title: string; initial: string; onSubmit: (v: string) => void }) => void;
  /** The New-session dialog's plan as it is now (null: the dialog closed), so its facts follow it. */
  draftStart?: (plan: NewSessionPlan | null) => void;
  /** Start a new session in the chat view and open its tab. */
  newChat?: () => void;
  /** Open a session's tab (its chat, where an approval waits). */
  openTab?: (key: string) => void;
  /** The session runs in this window's chat: model changes go through its bridge. */
  chatOf?: (key: string) => { setModel: (m: string) => void; send?: (text: string) => void; approve?: (id: string, always: boolean) => void; deny?: (id: string) => void } | null;
  /** The session bar's [Terminal | Chat] switch. */
  switchView?: (key: string, to: "terminal" | "chat") => void;
  /** Puts a prompt on the clipboard, for a session the app cannot type into. */
  copyText?: (text: string) => Promise<void>;
  /** Keep a New session choice as its folder's prefill. */
  rememberStart?: (plan: NewSessionPlan) => void;
  /** Read the stored projects again (after a write, or a refusal that says they changed). */
  reloadProjects?: () => void;
  /** Open the take-over dialog for a session in the user's own terminal. */
  takeOver?: (key: string) => void;
  /** The session's title as the window shows it: Ship prefills its commit message from it. */
  titleOf?: (key: string) => string | null;
  /** A hosted session was restarted on this model or thinking: show it until its next turn reports it. */
  nextTurn?: (key: string, change: { model?: string; effort?: string }) => void;
  /** Settings › Open in: a session's links open in its account's browser (default off). */
  linksAsAccount?: () => boolean;
  setLinksAsAccount?: (on: boolean) => void;
}
/** Sign in (again) through the window's queue: one sign-in window per provider at a
 *  time (road-to-a-profile-that-stays-its-own-account 5.3); a second one waits and says so. */
export function openSignIn(accountId: string, deps: Pick<DispatchDeps, "open" | "toast">): void {
  const [tool, name] = splitAccountId(accountId);
  const ahead = signInQueue.request(tool, accountId, () => deps.open({ kind: "reauth", accountId }));
  if (ahead) deps.toast({ tone: "info", text: t("actions.signIn.waits", { name, ahead: splitAccountId(ahead)[1], tool: tool === "codex" ? "Codex" : "Claude" }) });
}
/** A session's link (its PR, its checks): in the session account's browser when
 *  Settings › Open in says so (road-to-a-browser-that-opens-as-the-account 5.1); else as always. */
function openSessionLink(key: string, url: string, deps: DispatchDeps): Promise<void> | void {
  // `browser open` is refused on Windows: a preference stored earlier is ignored there, links open as always.
  if (onWindows() || !deps.linksAsAccount?.()) return deps.openUrl(url);
  const [provider, account] = key.split("/");
  if (!account) return deps.openUrl(url);
  // A CLI without `browser` (older-cli.ts) cannot open it as the account: the link opens as always.
  const opened = deps.ipc.browserOpen(provider as ProviderId, account, { url }).catch((e: unknown) => (e instanceof CliLacksCommand ? deps.openUrl(url) : Promise.reject(e)));
  return run(deps, t("actions.what.browser"), opened);
}
/** Claude's `--model` aliases. */
const vmSessionId = (key: string) => {
  const [provider, , id] = key.split("/");
  return `${provider}:${id}`;
};
/** The 2.11 session sheet for a session. Its list holds Claude sessions only,
 *  so the row comes along and a Codex session opens too. */
function sessionSheet(key: string, deps: DispatchDeps, how?: "handoff"): Overlay {
  const row = deps.rows().get(key);
  return { kind: "session", id: vmSessionId(key), ...(row ? { session: sessionFromRow(row, Date.now()) } : {}), ...(how ? { how } : {}) };
}
function prUrl(row: SessionRow | undefined): string | null {
  const pr = row ? (row.prs ?? []).map(parsePr).find((p) => p !== null) : null;
  return pr?.url || null;
}
/** The CLI's English reason a worktree was kept, said in the chosen language; one it does not know stays as given. Pure. */
export function keptReason(reason: string): string {
  if (reason === "it has changes") return t("actions.cleanup.why.changes");
  const live = /^a live session works in it \((.*)\)$/s.exec(reason);
  if (live) return t("actions.cleanup.why.live", { sessions: live[1] });
  const git = /^git kept it: (.*)$/s.exec(reason);
  if (git) return t("actions.cleanup.why.git", { reason: git[1] });
  return reason;
}
/** Clean up's answer in one toast: how many went, and each one kept with its reason. Pure. */
export function cleanupToast(r: CleanupJson): { tone: "ok" | "info"; text: string } {
  const n = r.removed.length;
  const removed = n ? tp("actions.cleanup.removed", n) : t(r.skipped.length ? "actions.cleanup.removedNone" : "actions.cleanup.nothing");
  const skipped = r.skipped.map((s) => t("actions.cleanup.skipped", { path: s.path, reason: keptReason(s.reason) }));
  return { tone: r.skipped.length || !n ? "info" : "ok", text: [removed, ...skipped].join(" ") };
}
/** Runs Clean up and says what it did. */
const cleanUp = (deps: DispatchDeps, keys?: string[]) =>
  run(
    deps,
    t("actions.what.cleanUp"),
    deps.ipc.cleanupMerged(keys).then((r) => {
      deps.toast(cleanupToast(r));
      const { getBranchOffer, deleteMergedBranch } = deps.ipc;
      if (!getBranchOffer || !deleteMergedBranch || !r.branches?.length) return;
      // Its own question, after the toast; a cancelled dialog leaves the branches as they are.
      void offerBranchDelete(
        {
          readOffer: () => getBranchOffer.call(deps.ipc),
          confirm: (q) => new Promise<boolean>((done) => deps.open({ kind: "confirm", title: q.title, body: q.body, confirm: q.ok, danger: true, onConfirm: () => done(true) })),
          deleteBranch: (main, branch, tip) => deleteMergedBranch.call(deps.ipc, main, branch, tip),
          toast: deps.toast,
        },
        r.branches,
      );
    }),
  );

/** `dir` is `root` or below it: a start the person aimed below a member (a folder in the tree) stays there. Pure. */
export function within(dir: string, root: string): boolean {
  const r = root.replace(/[\\/]+$/, "");
  return dir === r || dir.startsWith(`${r}/`) || dir.startsWith(`${r}\\`);
}

/** "Set as default" (2.1): the plan as the dialog shows it becomes the project's start default; a project changed
 *  since it was read refuses, is read again, and the person is told. */
async function setDefault(plan: NewSessionPlan, revision: number, deps: DispatchDeps): Promise<void> {
  const set = deps.ipc.setProjectDefault;
  if (!plan.project || !set) return;
  const choice = startChoice(plan);
  const c: ProjectDefaultChoice = {
    repo: plan.repo ?? plan.folder,
    tool: plan.tool,
    ...(choice.model ? { model: choice.model } : {}),
    ...(choice.effort ? { effort: choice.effort } : {}),
    ...(choice.advisor ? { advisor: choice.advisor } : {}),
    ...(plan.account ? { account: plan.account } : {}),
    tree: plan.worktree,
    where: plan.where,
  };
  const name = plan.project.name;
  try {
    await set(plan.project.id, revision, c);
    deps.toast({ tone: "info", text: t("projects.default.saved", { name }) });
  } catch (e) {
    if (e instanceof ProjectCliError && e.code === "stale-revision") deps.toast({ tone: "alert", text: t("projects.default.stale", { name }) });
    else deps.toast({ tone: "alert", text: t("projects.default.failed", { reason: projectErrorText(e) }) });
  }
  deps.reloadProjects?.();
}

async function startInProject(plan: NewSessionPlan, id: string, deps: DispatchDeps): Promise<void> {
  const resolve = deps.ipc.resolveProjectStart;
  if (!resolve) return deps.toast({ tone: "alert", text: t("projects.start.failed", { reason: t("projects.error.other", { code: "resolve" }) }) });
  let p: NewSessionPlan;
  try {
    const r = await resolve(id, plan.repo);
    p = { ...plan, folder: within(plan.folder, r.cwd) ? plan.folder : r.cwd };
  } catch (e) {
    return deps.toast({ tone: "alert", text: t("projects.start.failed", { reason: projectErrorText(e) }) });
  }
  return startPlan(p, deps);
}

function startPlan(p: NewSessionPlan, deps: DispatchDeps): Promise<void> {
  const choice = startChoice(p);
  const chosen = Object.keys(choice).length > 0;
  // The command the dialog previewed: hosted here, or a new window of the user's terminal.
  const go = p.where === "hosted" ? deps.ipc.hostStart : deps.ipc.startInTerminal;
  const started: Promise<string | null | void> = chosen ? go(p.tool, p.folder, p.account, choice) : p.account ? go(p.tool, p.folder, p.account) : go(p.tool, p.folder);
  // Remembered for the next start only once this one went through. A hosted session opens in the
  // main tab right away: it has no transcript before its first prompt, so it would sit unseen in Other.
  return run(
    deps,
    t("actions.what.start"),
    started.then((key) => {
      deps.rememberStart?.(p);
      if (p.where === "hosted" && typeof key === "string") deps.openTab?.(key);
    }),
  );
}

async function run(deps: DispatchDeps, what: string, p: Promise<unknown>): Promise<void> {
  try {
    await p;
    deps.refresh();
  } catch (e) {
    deps.toast({ tone: "alert", text: t("actions.failed", { what, reason: e instanceof Error ? e.message : String(e) }) });
  }
}
const cap = (w: string) => w[0].toUpperCase() + w.slice(1);
/** Restart a hosted Claude session on another model or thinking. The transcript reports it only after
 *  the next turn, so the change is shown at once and confirmed; a refused one changes nothing shown. */
async function respawnFor(deps: DispatchDeps, key: string, what: string, change: { model?: string; effort?: string }, done: string): Promise<void> {
  try {
    await deps.ipc.hostRespawn(key, change);
  } catch (e) {
    deps.toast({ tone: "alert", text: t("actions.failed", { what, reason: e instanceof Error ? e.message : String(e) }) });
    return;
  }
  deps.nextTurn?.(key, change);
  deps.toast({ tone: "info", text: done });
  deps.refresh();
}
/** Types `text` into the session where the app can: its chat in this window, or
 *  the window it hosts. False where it cannot, so the caller says where to go. */
function sendPrompt(key: string, text: string, deps: DispatchDeps): Promise<void> | false {
  const chat = deps.chatOf?.(key);
  if (chat?.send) return Promise.resolve(chat.send(text));
  if (deps.hosted(key)) return run(deps, t("actions.what.send"), deps.ipc.continueSession(key, text));
  return false;
}
async function copyPrompt(text: string, deps: DispatchDeps): Promise<void> {
  const copy = deps.copyText ?? ((t: string) => navigator.clipboard.writeText(t));
  try {
    await copy(text);
    deps.toast({ tone: "info", text: t("actions.promptCopied") });
  } catch (e) {
    deps.toast({ tone: "alert", text: t("actions.copyFailed", { reason: e instanceof Error ? e.message : String(e) }) });
  }
}
function blocker(key: string, deps: DispatchDeps): Promise<void> | void {
  const row = deps.rows().get(key);
  if (!row) return;
  // The same rule as the window's next step (data.ts): focus only a terminal that can be focused.
  const waits = deps.needs().some((x) => x.subject === key && waitsInTerminal(x)) && canFocus(row, deps.hosted(key) || !!deps.chatOf?.(key), deps.focusTerminal?.() ?? true);
  const n = nextStep(row, waits);
  if (!n) return;
  if (n.prompt) return sendPrompt(key, n.prompt, deps) || copyPrompt(n.prompt, deps);
  if (n.does === "focus") return run(deps, t("actions.what.focus"), deps.ipc.focusSessionTerminal(key));
  const url = prUrl(row);
  if (url) return openSessionLink(key, n.does === "open-checks" ? `${url}/checks` : url, deps);
}
/** Asks with the commit, where it goes, a base to pick and the title; then pushes and creates
 *  exactly the plan last shown, which the CLI re-checks before it pushes. */
async function createPr(key: string, deps: DispatchDeps): Promise<void> {
  let plan: PrPlanJson;
  try {
    plan = await deps.ipc.prCreatePlan(key);
  } catch (e) {
    return deps.toast({ tone: "alert", text: t("actions.pr.failed", { reason: e instanceof Error ? e.message : String(e) }) });
  }
  if (plan.existing) {
    void openSessionLink(key, plan.existing.url, deps);
    return deps.toast({ tone: "info", text: t("actions.pr.existing", { number: plan.existing.number, branch: plan.ref?.replace(/^refs\/heads\//, "") ?? plan.branch ?? "" }) });
  }
  if (plan.problem) return deps.toast({ tone: "alert", text: t("actions.pr.problem", { message: plan.problem.message, fix: plan.problem.fix }) });
  const shown: PrConfirmState = { plan, title: plan.title };
  deps.open({
    kind: "confirm",
    title: t("actions.pr.title"),
    body: createElement(PrConfirm, { initial: plan, state: shown, replan: (base: string) => deps.ipc.prCreatePlan(key, base) }),
    confirm: t("actions.pr.confirm"),
    onConfirm: () => {
      const p = shown.plan;
      if (p.problem) return deps.toast({ tone: "alert", text: t("actions.pr.problem", { message: p.problem.message, fix: p.problem.fix }) });
      const confirmed: PrConfirmJson = { branch: p.branch!, head: p.head!, remote: p.remote, ref: p.ref!, pushUrl: p.pushUrl!, repo: p.repo!, base: p.base!, title: shown.title.trim() || p.title };
      void run(
        deps,
        t("actions.what.createPr"),
        deps.ipc.prCreate(key, confirmed).then((url) => {
          deps.toast({ tone: "ok", text: t("actions.pr.created", { url }) });
          if (/^https:\/\//.test(url)) void openSessionLink(key, url, deps);
        }),
      );
    },
  });
}
const SHIP_DO: Record<Exclude<ShipNext, "view" | "nothing">, TKey> = {
  "commit-push-pr": "ship.do.commit-push-pr",
  "commit-push": "ship.do.commit-push",
  "push-pr": "ship.do.push-pr",
  push: "ship.do.push",
  pr: "ship.do.pr",
};
/** Suggest's one turn goes where the app already types: the session's chat here, or the window it hosts. */
function shipSuggest(key: string, deps: DispatchDeps): ShipSuggest {
  const chat = deps.chatOf?.(key);
  const read = deps.ipc.sessionTimeline;
  if (!read || !(chat?.send || deps.hosted(key))) return null;
  const send = (text: string) => (chat?.send ? chat.send(text) : deps.ipc.continueSession(key, text));
  return { account: key.split("/")[1] ?? key, run: () => askSuggestion({ send, read: async () => (await read(key, { limit: 60 })).events }) };
}
/** One sheet with the plan and one confirmation (ADR-012 decision 7); the button says what it does as git
 *  stands. An open PR opens. A refusal that brings a new plan (a commit hook changed files) shows it again. */
async function shipSession(key: string, deps: DispatchDeps, again?: { plan: ShipPlanJson; message: string }, repo?: string): Promise<void> {
  const { shipPlan, ship } = deps.ipc;
  // A session reaching several checkouts, or a folder holding repositories, ships them as one set (projects 4.3, J11);
  // one checkout's Review (`repo`) ships that checkout alone.
  const checkouts = again || repo ? null : checkoutsOf(deps.rows().get(key) ?? {});
  if (checkouts && (checkouts.length >= 2 || !checkouts.some((c) => c.start)) && deps.ipc.shipSetPlan && deps.ipc.shipSet)
    return shipSetSession(key, checkouts, deps, (url) => void openSessionLink(key, url, deps));
  if (!shipPlan || !ship) return;
  let plan = again?.plan;
  if (!plan) {
    try {
      plan = repo ? await shipPlan(key, repo) : await shipPlan(key);
    } catch (e) {
      // A CLI without `ship` (older-cli.ts): say so; no sheet opens.
      if (e instanceof CliLacksCommand) return deps.toast({ tone: "info", text: t("ship.lacking") });
      return deps.toast({ tone: "alert", text: t("ship.failed", { reason: e instanceof Error ? e.message : String(e) }) });
    }
  }
  if (plan.next === "view" && plan.existing) return void openSessionLink(key, plan.existing.url, deps);
  if (plan.next === "view" || plan.next === "nothing") return deps.toast({ tone: "info", text: t("ship.nothing") });
  if (plan.problem) return deps.toast({ tone: "alert", text: t("ship.failed", { reason: `${plan.problem.message} — ${plan.problem.fix}` }) });
  const message = again?.message ?? deps.titleOf?.(key) ?? deps.rows().get(key)?.summary ?? "";
  const state: ShipSheetState = { plan, message, title: plan.title || firstLine(message), body: "", acknowledged: false };
  deps.open({
    kind: "confirm",
    title: t("ship.title"),
    body: createElement(ShipSheet, { initial: plan, state, suggest: shipSuggest(key, deps) }),
    confirm: t(SHIP_DO[plan.next]),
    onConfirm: () => {
      const p = state.plan;
      if (shipTodo(p.stages.commit) && !state.message.trim()) return deps.toast({ tone: "alert", text: t("ship.messageNeeded") });
      // What changes later in production goes out only once the owner ticked it; the CLI binds the exact set.
      if (p.effects && !state.acknowledged) return deps.toast({ tone: "alert", text: t("ship.later.ackNeeded") });
      // The base and the stages the sheet showed are bound too: a PR that closed or a moved base refuses.
      const stages = (["commit", "push", "pr"] as const).filter((s) => shipTodo(p.stages[s])).join(",");
      const confirmed: ShipConfirmJson = { branch: p.branch!, head: p.head!, remote: p.remote, ref: p.ref!, pushUrl: p.pushUrl!, repo: p.repo!, content: p.content, base: p.base!, stages, message: state.message, title: state.title.trim() || p.title, body: state.body, effects: p.effects };
      void (repo ? ship(key, confirmed, repo) : ship(key, confirmed)).then(
        (r) => {
          deps.toast({ tone: "ok", text: r.ran.length ? t("ship.done", { what: r.url ?? r.ran.join(", ") }) : t("ship.doneNothing") });
          if (r.url && /^https:\/\//.test(r.url)) void openSessionLink(key, r.url, deps);
          deps.refresh();
        },
        (e: unknown) => {
          deps.refresh();
          if (e instanceof ShipRefusedError && e.plan) {
            deps.toast({ tone: "info", text: t("ship.again") });
            return void shipSession(key, deps, { plan: e.plan, message: state.message }, repo);
          }
          deps.toast({ tone: "alert", text: t("ship.failed", { reason: e instanceof Error ? e.message : String(e) }) });
        },
      );
    },
  });
}
/** The message a switched session is sent so it carries on. */
const CONTINUE = "Continue where you left off.";
/**
 * One confirmed move. Claude keeps its conversation through `rebind` and is
 * then told to continue where Agent Nexus can type (a hosted window, a chat);
 * "after this turn" arms the switch and the service continues it. Codex has no
 * live login switch: the session moves (`takeover`) and resumes on the target
 * with the continuation — in its window when hosted, else in the app's terminal
 * (which refuses while codex still runs in the user's own terminal). A Claude
 * session bound for an account that runs a session of its own moves the same
 * way: `rebind` would take that account's login away and sign it out.
 */
/** Moves one session. A takeover from the user's own terminal needs a terminal
 *  of its own: it comes back as a run, so the caller opens them all together. */
async function moveOne(key: string, target: string, how: MoveHow, deps: DispatchDeps, via?: "takeover"): Promise<TerminalRun | void> {
  const [provider, account] = key.split("/");
  if (how === "brief") return void deps.open(sessionSheet(key, deps));
  // A hosted Claude session switched now moves in its window and writes no
  // store (src/link/execute.ts `planMove`, DP2); after the turn stays the arm.
  if (provider === "codex" || via === "takeover" || (how === "now" && deps.hosted(key))) {
    if (deps.hosted(key)) return deps.ipc.takeoverHosted(key, target);
    const id = key.split("/")[2];
    // Claude: the session may still run in the user's own terminal; end it there
    // between turns so it can move (the CLI refuses mid-turn).
    const stop = provider === "claude" ? ["--stop-source"] : [];
    // `--from` names the session's own account, as the service's executor does: the move takes exactly that copy.
    return { title: t("actions.continueOn", { target }), args: ["takeover", id, "--to", target, "--provider", provider, "--from", account, ...stop, "--prompt", CONTINUE] };
  }
  const to = accountId(provider, target);
  if (how === "after-turn") return deps.act.armRebind?.(vmSessionId(key), to);
  await deps.act.rebind?.(vmSessionId(key), to);
  const chat = deps.chatOf?.(key);
  if (chat?.send) return chat.send(CONTINUE);
  if (deps.hosted(key)) return deps.ipc.continueSession(key);
  deps.toast({ tone: "info", text: t("actions.nowOn", { target }) });
}
/** The app carried the moves out itself (D2 for hosted sessions): it records
 *  each answer so agent-config stops asking. A brief moves nothing yet. A lost
 *  record only means agent-config may ask once more; the move stands. */
function recordMoves(how: MoveHow, moves: readonly { key: string; target: string }[], deps: DispatchDeps): void {
  if (how === "brief" || !deps.ipc.decideSwitchRequest || !deps.requests) return;
  const executed = how === "after-turn" ? "armed in the app; moves after this turn" : "moved in the app";
  for (const r of requestsForMoves(deps.requests(), moves, Date.now())) {
    void deps.ipc.decideSwitchRequest(r.id, "approve", { to: r.to, how, executed }).catch(() => {});
  }
}
/**
 * With the background service as executor, the app records the answer without
 * carrying it out, and the service moves the session. Only a move whose own
 * session request offers that target and mode is handed over: a request for a
 * whole account stays with the app, which moves and continues each of its
 * sessions. Every other move — and one whose answer the store did not apply
 * (answered elsewhere first, expired) — the app makes itself, as before, so no
 * answer is left undone. Returns the moves left to the app.
 */
async function handOver(how: "after-turn" | "now", moves: readonly SheetMove[], deps: DispatchDeps): Promise<SheetMove[]> {
  // A stopped service would leave the answer undone: the app moves the sessions itself.
  if (!deps.executor || !deps.ipc.decideSwitchRequest || !deps.requests || deps.serviceDown?.()) return [...moves];
  const executor = await deps.executor().catch(() => "app" as const);
  if (executor !== "service") return [...moves];
  const rows = deps.requests();
  const handed = new Set<string>();
  for (const r of requestsForMoves(rows, moves, Date.now())) {
    const row = rows.find((x) => x.id === r.id);
    if (!row || row.session !== r.key) continue;
    // Codex has no live switch: "after this turn" moves the session, which is the service's `now`.
    const mode = r.key.startsWith("codex/") ? "now" : how;
    if (!row.candidates.some((c) => c.target === r.to && c.how.includes(mode))) continue;
    const applied = await deps.ipc.decideSwitchRequest(r.id, "approve", { to: r.to, how: mode }).catch(() => false);
    if (applied === true) handed.add(r.key);
  }
  if (handed.size) deps.toast({ tone: "info", text: tp("actions.serviceMoves", handed.size) });
  return moves.filter((m) => !handed.has(m.key));
}

/** "owner/repo" of a GitHub PR page, lower-cased; null for any other URL. Pure. */
function prRepo(url: string): string | null {
  const m = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+\/?$/i.exec(url);
  return m ? m[1].toLowerCase() : null;
}

function onNeed(n: NeedItem, deps: DispatchDeps): Promise<void> | void {
  // A chat's approval or question is answered in the chat (spec §13.5: one decision).
  if (n.verb === "Open chat" && deps.openTab) return deps.openTab(n.subject);
  if (n.kind === "approval" || n.kind === "question") {
    // Open in › Focus terminal off: nothing brings a terminal forward; the session's tab opens instead.
    if (n.verb === "Open session" || !(deps.focusTerminal?.() ?? true)) return deps.openTab?.(n.subject);
    return run(deps, t("actions.what.focus"), deps.ipc.focusSessionTerminal(n.subject));
  }
  if (n.kind === "ci") {
    // Only the session the item names (several can share a PR); without it, the PR's page opens.
    const row = ciSession(n, deps.rows());
    // Only the PR the item names, by repository and number: a session's other PR never gets its fix.
    const m = /^([^#\s]+\/[^#\s]+)#(\d+)$/.exec(n.subject);
    const pr = m ? ((row?.prs ?? []).map(parsePr).find((p) => p !== null && p.number === Number(m[2]) && prRepo(p.url) === m[1].toLowerCase()) ?? null) : null;
    const conflict = n.ci ? n.ci.state === "conflict" : !!pr && pr.ci !== "FAILURE" && pr.mergeable === "CONFLICTING";
    if (row && pr) {
      const sent = sendPrompt(sessionKey(row), conflict ? conflictPrompt(pr) : ciPrompt(pr), deps);
      if (sent) return sent;
    }
    const typeable = !!row && (!!deps.chatOf?.(sessionKey(row))?.send || deps.hosted(sessionKey(row)));
    if (!m || (typeable && !pr)) {
      deps.toast({ tone: "alert", text: t("actions.needMismatch") });
      return;
    }
    const url = pr?.url || `https://github.com/${m[1]}/pull/${m[2]}`;
    const link = conflict ? url : `${url}/checks`;
    return row ? openSessionLink(sessionKey(row), link, deps) : deps.openUrl(link);
  }
  // A stored project's offers (projects 1.4, 1.5): acted on only at the version shown; a changed set refuses.
  if (n.kind === "update" && n.subject.startsWith(PROJECT_RELINK) && deps.ipc.relinkProject) {
    const id = n.subject.slice(PROJECT_RELINK.length);
    return run(deps, t("actions.what.relink"), deps.ipc.relinkProject(id, n.version).then(() => (deps.toast({ tone: "ok", text: t("needs.project.relinked", { project: n.who }) }), deps.refresh())));
  }
  if (n.kind === "update" && n.subject.startsWith(PROJECT_DRIFT) && deps.ipc.importProjectIde) {
    const id = n.subject.slice(PROJECT_DRIFT.length);
    return run(deps, t("actions.what.import"), deps.ipc.importProjectIde(id, n.version).then(() => (deps.toast({ tone: "ok", text: t("needs.project.imported", { project: n.who }) }), deps.refresh())));
  }
  if (n.kind === "update" && n.subject.startsWith(PROJECT_ENVIRONMENT) && deps.ipc.importProjectEnvironment) {
    const id = n.subject.slice(PROJECT_ENVIRONMENT.length);
    return run(
      deps,
      t("actions.what.import"),
      deps.ipc.importProjectEnvironment(id, n.version).then(
        () => (deps.toast({ tone: "ok", text: t("needs.project.environmentImported", { project: n.who }) }), deps.refresh()),
        (e: unknown) => {
          // Not the folder Agent Environment pinned (5.5a): said as such, with the person's way back; nothing changed.
          if (e instanceof ProjectCliError && e.code === "environment-pin-mismatch") return void deps.toast({ tone: "alert", text: t("needs.project.environmentPinMismatch", { project: n.who }) });
          throw e;
        },
      ),
    );
  }
  if (n.kind === "update" && n.subject === "worktree-default" && deps.ipc.setTreeDefaultAll) {
    // The one-time offer (ADR-012 3 as amended): Turn on is the default for every repository; it is not offered again.
    return run(deps, t("actions.what.turnOn"), deps.ipc.setTreeDefaultAll(true).then(() => (deps.toast({ tone: "ok", text: t("worktrees.default.on") }), deps.refresh())));
  }
  if (n.kind === "signin") {
    // A lent login (4.3): the one action that fixes it ends the lease; the borrower is in the item's version.
    if (n.ending === "lent") {
      const borrower = n.version.startsWith("lent:") ? n.version.slice(5) : "";
      if (borrower) return run(deps, t("actions.what.endLease"), deps.ipc.endLease(borrower).then(() => deps.toast({ tone: "ok", text: t("actions.leaseLent", { who: n.who, borrower }) })));
    }
    const id = accountIdFromMember(n.subject);
    if (id) openSignIn(id, deps);
  }
}
/** An approval answered from the Needs-you queue, by the approval id the item carries. */
function onAnswer(n: NeedItem, decision: "allow" | "always" | "deny", deps: DispatchDeps): Promise<void> | void {
  // AS answers only approvals of chats; a terminal it does not host is answered there.
  if (n.kind !== "approval" || answeredThere(n) || !n.version) return;
  // An "always" whose reach cannot be read is never sent, wherever it would be answered (3.2).
  if (decision === "always" && !n.card?.reach) return;
  const chat = deps.chatOf?.(n.subject);
  if (chat?.approve && chat.deny) return decision === "deny" ? chat.deny(n.version) : chat.approve(n.version, decision === "always");
  // From outside the chat only allow-once and deny exist: "always" widens a rule and stays in the chat.
  if (decision === "always") return;
  return run(deps, t(decision === "deny" ? "actions.what.deny" : "actions.what.allow"), deps.ipc.needsAnswer(n.subject, n.version, decision));
}
/** What a proposal's answer did, in one toast: accepted with its outcome, declined, expired, or already decided. Pure. */
export function proposalToast(decision: "accept" | "decline", r: ProposalReceipt, kind: "start" | "message"): Omit<Toast, "id"> {
  if (r.state === "expired") return { tone: "info", text: t("needs.proposal.done.expired") };
  if (decision === "decline" && r.state === "accepted") return { tone: "info", text: t("needs.proposal.done.alreadyAccepted") };
  if (decision === "accept" && r.state === "declined") return { tone: "info", text: t("needs.proposal.done.alreadyDeclined") };
  if (r.state === "declined") return { tone: "info", text: t("needs.proposal.done.declined") };
  if (r.state !== "accepted" || !r.outcome) return { tone: "alert", text: t("needs.proposal.done.error", { reason: r.state }) };
  if (!r.outcome.ok) return { tone: "alert", text: t("needs.proposal.done.failed", { reason: r.outcome.detail }) };
  if (kind === "message") return { tone: "ok", text: t("needs.proposal.done.sent") };
  return { tone: "ok", text: r.outcome.session ? t("needs.proposal.done.started", { session: r.outcome.session }) : t("needs.proposal.done.startedBare") };
}
/** An MCP proposal accepted or declined from Needs you, by its proposal id; the queue is read again either way. */
async function onDecide(n: NeedItem, decision: "accept" | "decline", deps: DispatchDeps): Promise<void> {
  if (n.kind !== "proposal" || !n.proposal || !deps.ipc.needsDecide) return;
  try {
    deps.toast(proposalToast(decision, await deps.ipc.needsDecide(n.proposal.id, decision), n.proposal.kind));
  } catch (e) {
    deps.toast({ tone: "alert", text: t("needs.proposal.done.error", { reason: e instanceof Error ? e.message : String(e) }) });
  }
  deps.refresh();
}
/** A screenshot request closed by its id: dismissed by the person, or answered by the send from its composer. */
async function onShot(id: string, op: "answered" | "dismiss", deps: DispatchDeps): Promise<void> {
  if (!deps.ipc.needsShot) return;
  try {
    await deps.ipc.needsShot(id, op);
  } catch (e) {
    deps.toast({ tone: "alert", text: t("needs.shot.error", { reason: e instanceof Error ? e.message : String(e) }) });
  }
  deps.refresh();
}
/** An owner question opened in the editor: the CLI re-reads the file and finds the entry; a refusal says why. */
async function onOwnerQuestion(tree: string, id: string, nth: number | undefined, deps: DispatchDeps): Promise<void> {
  if (!deps.ipc.openOwnerQuestion) return;
  try {
    await (nth === undefined ? deps.ipc.openOwnerQuestion(tree, id) : deps.ipc.openOwnerQuestion(tree, id, nth));
  } catch (e) {
    deps.toast({ tone: "alert", text: t("ownerQuestions.openError", { reason: ownerQuestionReason(e instanceof Error ? e.message : String(e)) }) });
  }
}
/** The CLI's refusal code as a sentence in the person's language; a code this app does not know reads generically. */
function ownerQuestionReason(code: string): string {
  switch (code) {
    case "bad-args": return t("ownerQuestions.reason.badArgs");
    case "unknown-tree": return t("ownerQuestions.reason.unknownTree");
    case "gone": return t("ownerQuestions.reason.gone");
    case "not-installed": return t("ownerQuestions.reason.notInstalled");
    case "launch-failed": return t("ownerQuestions.reason.launchFailed");
    default: return t("ownerQuestions.reason.other");
  }
}
function sessionMenu(key: string, item: SessionMenuItem, deps: DispatchDeps): Promise<void> | void {
  const row = deps.rows().get(key);
  switch (item) {
    case "Rename…":
      return deps.prompt({ title: t("actions.rename.title"), initial: row?.library?.name ?? row?.summary ?? "", onSubmit: (v) => void run(deps, t("actions.what.rename"), deps.ipc.renameSession(key, v)) });
    case "Pin":
      return run(deps, t("actions.what.pin"), deps.ipc.setLibraryFlag(key, "pin", true));
    case "Take over here…":
      return deps.takeOver?.(key);
    case "Move to another account…":
      // The window opens the v3 decision sheet for it (every entry point, as the account chip does).
      return;
    case "Hand off…":
      return deps.open(sessionSheet(key, deps, "handoff"));
    case "Stop turn":
      return stopTurn(key, deps);
    case "Compact":
      return deps.open({ kind: "terminal", run: { args: compactArgs(key), title: t("clearctx.compact") } });
    case "Detach":
      return;
    case "End…":
      // The window opens the End dialog (what stops with it, whether it is kept); its answer comes back as `end`.
      return;
  }
}
/** Stop turn: Esc in the hosted window, and what came of it. A refusal names the CLI's own reason. */
async function stopTurn(key: string, deps: DispatchDeps): Promise<void> {
  if (!deps.ipc.hostInterrupt) return;
  try {
    const r = await deps.ipc.hostInterrupt(key);
    if (r.status === "interrupted") deps.toast({ tone: "info", text: t("actions.stopTurn.done") });
    else if (r.status === "pressed") deps.toast({ tone: "info", text: t("actions.stopTurn.pressed") });
    else deps.toast({ tone: "alert", text: t("actions.stopTurn.refused", { reason: r.reason }) });
    deps.refresh();
  } catch (e) {
    deps.toast({ tone: "alert", text: t("actions.failed", { what: t("actions.what.stopTurn"), reason: e instanceof Error ? e.message : String(e) }) });
  }
}
export function dispatchV3(a: V3Action, deps: DispatchDeps): Promise<void> | void {
  switch (a.type) {
    case "need":
      return onNeed(a.item, deps);
    case "reveal":
      return deps.reveal?.();
    case "need-more":
      return deps.refresh();
    // The summary stays on every read until it is clicked here: a poll is not a look.
    case "away":
      return run(deps, t("actions.what.away"), deps.ipc.needsSeen());
    case "need-later":
      // A tool update is the app's own item: the CLI does not know it, so it is held here until the next version.
      if (isUpdateItem(a.id)) return void (a.version && holdUpdates([{ id: a.id, version: a.version }]), deps.refresh());
      return run(deps, t("actions.what.later"), deps.ipc.needsLater(a.id));
    case "need-answer":
      return onAnswer(a.item, a.decision, deps);
    case "need-decide":
      return onDecide(a.item, a.decision, deps);
    case "need-shot":
      return onShot(a.id, a.op, deps);
    case "owner-question-open":
      return onOwnerQuestion(a.tree, a.id, a.nth, deps);
    case "needs-later-all":
      holdUpdates(a.updates ?? []);
      return run(deps, t("actions.what.later"), Promise.all(deps.needs().filter((n) => !isUpdateItem(n.id)).map((n) => deps.ipc.needsLater(n.id))));
    case "start": {
      deps.draftStart?.(null);
      // A start in a stored project lands where its resolution says (J4, J14): the main member, its start folder,
      // or the member picked; a refusal (a main member gone) starts nothing anywhere else.
      if (a.plan.project) return startInProject(a.plan, a.plan.project.id, deps);
      return startPlan(a.plan, deps);
    }
    case "project-default":
      return setDefault(a.plan, a.revision, deps);
    case "start-draft":
      return deps.draftStart?.(a.plan);
    case "swarm-start": {
      const startSwarm = deps.ipc.startSwarm;
      if (!startSwarm) return;
      // A member the CLI could not start is recorded on the swarm; the toast names how many and the first reason.
      return run(
        deps,
        t("swarm.toast.start"),
        startSwarm(a.swarm).then((s) => {
          const failed = s.members.filter((m) => m.state === "failed");
          if (failed.length) deps.toast({ tone: "alert", text: tp("swarm.toast.partial", failed.length, { error: failed[0]!.error ?? "" }) });
        }),
      );
    }
    case "move": {
      const how = a.how;
      const left = how === "brief" ? Promise.resolve([...a.moves]) : handOver(how, a.moves, deps);
      return run(
        deps,
        t("actions.what.move"),
        left.then((mine) =>
          Promise.all(mine.map(({ key, target, via }) => moveOne(key, target, how, deps, via))).then((runs) => {
            // The app has one overlay slot: every takeover rides in one terminal sheet.
            const [first, ...more] = runs.filter((r): r is TerminalRun => !!r);
            if (first) deps.open(more.length ? { kind: "terminal", run: first, more } : { kind: "terminal", run: first });
            recordMoves(how, mine, deps);
          }),
        ),
      );
    }
    case "keep-account": {
      // An account is its tool and name: another tool's account of the same name keeps its items.
      const same = (subject: string) => subject.split("/")[1] === a.account && (!a.tool || subject.split("/")[0] === a.tool);
      const limits = deps.needs().filter((n) => (n.kind === "limit" || n.kind === "pace") && same(n.subject));
      // A pace suggestion put off is answered too, so agent-config stops asking and it is not raised again before its reset.
      const paced = (deps.requests?.() ?? []).filter((r) => requestKind(r) === "pace" && r.state === "open" && same(r.account) && Date.parse(r.expiresAt) > Date.now());
      for (const r of paced) void deps.ipc.decideSwitchRequest?.(r.id, "snooze")?.catch(() => {});
      return run(deps, t("actions.what.keep"), Promise.all(limits.map((n) => deps.ipc.needsLater(n.id))));
    }
    case "session-menu":
      return sessionMenu(a.key, a.item, deps);
    // A hosted terminal session's Compact, or Clear context once its dialog confirmed it (`compact <key> --clear --confirmed`).
    case "context":
      return deps.open({ kind: "terminal", run: { args: compactArgs(a.key, { clear: a.kind === "clear" }), title: t(a.kind === "clear" ? "clearctx.clear" : "clearctx.compact") } });
    case "end":
      return run(deps, t("actions.what.end"), deps.ipc.hostEnd(a.key));
    case "batch": {
      if (a.op === "onPin") return run(deps, t("actions.what.pin"), Promise.all(a.keys.map((k) => deps.ipc.setLibraryFlag(k, "pin", true))));
      if (a.op === "onArchive") return run(deps, t("actions.what.archive"), Promise.all(a.keys.map((k) => deps.ipc.setLibraryFlag(k, "archive", true))));
      if (a.op === "onClean") {
        if (!a.keys.length) return;
        const n = a.keys.length;
        const keys = [...a.keys];
        return deps.open({ kind: "confirm", title: tp("actions.cleanSelected.title", n), body: t("actions.cleanSelected.body"), confirm: t("actions.cleanUp.confirm"), onConfirm: () => void cleanUp(deps, keys) });
      }
      if (a.op === "onEnd") {
        const keys = a.keys.filter(deps.hosted);
        if (!keys.length) return deps.toast({ tone: "info", text: t("actions.onlyHosted") });
        return deps.open({ kind: "confirm", title: tp("actions.end.title", keys.length), body: t("actions.end.body"), confirm: t("actions.end.confirm"), danger: true, onConfirm: () => void run(deps, t("actions.what.end"), Promise.all(keys.map((k) => deps.ipc.hostEnd(k)))) });
      }
      return;
    }
    case "clean-up":
      return deps.open({ kind: "confirm", title: t("actions.cleanAll.title"), body: t("actions.cleanAll.body"), confirm: t("actions.cleanUp.confirm"), onConfirm: () => void cleanUp(deps) });
    case "view":
      return deps.switchView?.(a.key, a.view);
    case "open-in": {
      const p = a.pick;
      if (p.kind === "pr") return openSessionLink(a.key, p.url, deps);
      if (p.kind === "focus") return run(deps, t("actions.what.focus"), deps.ipc.focusSessionTerminal(a.key));
      if (p.kind === "attach") return run(deps, t("actions.what.attach"), deps.ipc.hostAttachInTerminal(a.key));
      // The app opens on the session's own account; it never resumes the conversation (spike S9).
      if (p.kind === "app") return run(deps, t("actions.what.open"), deps.ipc.openApp(p.app, a.key.split("/")[1] ?? ""));
      if (p.kind === "target") return run(deps, t("actions.what.open"), deps.ipc.openSessionIn(a.key, p.target));
      return run(deps, t("actions.what.open"), deps.ipc.openSessionIn(a.key));
    }
    case "set-model": {
      const chat = deps.chatOf?.(a.key);
      if (chat) return chat.setModel(a.model);
      if (!deps.hosted(a.key)) return;
      if (!a.key.startsWith("claude/")) return deps.toast({ tone: "info", text: codexRespawnWhy() });
      return respawnFor(deps, a.key, t("actions.what.modelChange"), { model: a.model }, t("actions.respawn.model", { model: cap(a.model) }));
    }
    case "set-thinking": {
      if (deps.chatOf?.(a.key)) return deps.toast({ tone: "info", text: t("actions.thinkingAtStart") });
      if (!deps.hosted(a.key)) return;
      // `host respawn` restarts Claude only; it refuses anything else.
      if (!a.key.startsWith("claude/")) return deps.toast({ tone: "info", text: codexRespawnWhy() });
      return respawnFor(deps, a.key, t("actions.what.thinkingChange"), { effort: a.level }, t("actions.respawn.thinking", { level: cap(a.level) }));
    }
    case "blocker":
      return blocker(a.key, deps);
    case "create-pr":
      // `pr create` cannot name a checkout; one checkout's Create PR goes through that checkout's Ship (push and PR).
      return a.repo ? shipSession(a.key, deps, undefined, a.repo) : createPr(a.key, deps);
    case "ship":
      return shipSession(a.key, deps, undefined, a.repo);
    case "open-pr": {
      const url = prUrl(deps.rows().get(a.key));
      return url ? openSessionLink(a.key, url, deps) : undefined;
    }
    case "changes": {
      // `repo`: one checkout's section of a session that reaches several (4.2); its list is the one read again.
      const { type: _t, key, repo, ...op } = a;
      const listKey = repo ? checkoutKey(key, repo) : key;
      if (op.op === "refresh") return deps.refreshChanges?.(listKey);
      const label = t({ rollback: "actions.what.rollback", shelve: "actions.what.shelve", stash: "actions.what.stash", snapshot: "actions.what.snapshot", "stash-apply": "actions.what.stashApply", "stash-pop": "actions.what.stashPop", "stash-drop": "actions.what.stashDrop", unshelve: "actions.what.unshelve", "shelf-drop": "actions.what.shelfDrop" }[op.op] as TKey);
      return run(deps, label, (repo ? deps.ipc.changesOp(key, op, repo) : deps.ipc.changesOp(key, op)).finally(() => deps.refreshChanges?.(listKey)));
    }
    case "review":
    case "commit":
      // Hidden or disabled in the window until v3.1 (no review or commit flow yet).
      return;
    case "account":
      if (a.op === "add") return deps.open({ kind: "add-account" });
      if (a.op === "refresh") return run(deps, t("actions.what.refresh"), deps.act.refreshUsage?.() ?? Promise.resolve());
      if (!a.key) return;
      if (a.op === "sign-in") return openSignIn(a.key, deps);
      if (a.op === "terminal") {
        const [tool, name] = splitAccountId(a.key);
        return deps.open({ kind: "terminal", run: { args: sessionArgs(tool, name), title: name } });
      }
      return deps.open({ kind: "account", id: a.key });
    case "end-lease":
      return run(deps, t("actions.what.endLease"), deps.ipc.endLease(a.borrower).then(() => deps.toast({ tone: "ok", text: t("actions.leaseEnded", { borrower: a.borrower }) })));
    case "links-as-account-setting":
      return deps.setLinksAsAccount?.(a.value);
    case "library":
      if (a.op === "auto-keep") return run(deps, t("actions.what.autoKeep"), deps.ipc.setAutoKeep(a.value));
      if (a.op === "resume") {
        // The dialog reads the preflight, which needs the transcript: a vault-only entry is restored from the vault first.
        const key = a.key;
        const show = () => deps.open({ kind: "resume", key });
        if (!a.fromVault) return show();
        return deps.ipc.vaultRestore
          ? deps.ipc.vaultRestore(key).then(show, (e) => deps.toast({ tone: "alert", text: t("resume.restoreFailed", { reason: e instanceof Error ? e.message : String(e) }) }))
          : show();
      }
      return run(deps, t(a.op === "pin" ? "actions.what.pin" : "actions.what.archive"), deps.ipc.setLibraryFlag(a.key, a.op, a.value));
    case "launch":
      return deps.ipc.dismissLaunch ? run(deps, t("actions.what.dismiss"), deps.ipc.dismissLaunch(a.id)) : undefined;
    case "palette":
      if (a.entry.id === NEW_CHAT) return deps.newChat?.();
      return;
    case "appearance":
      return deps.setAppearance(a.value);
    case "open-default":
      return run(deps, t("actions.what.defaultEditor"), deps.ipc.setOpenDefault(a.target, a.repo));
    case "open-terminal":
      return run(deps, t("actions.what.terminal"), deps.ipc.setOpenTerminal(a.id));
    case "focus-terminal-setting":
      return deps.setFocusTerminal(a.value);
    case "agent-enabled":
      return run(deps, t(a.value ? "actions.what.agentOn" : "actions.what.agentOff"), deps.ipc.setAgentEnabled(a.id, a.value));
    case "remote-rc":
      return run(deps, t("actions.what.remoteControl"), deps.ipc.setRemoteControl(a.account, a.value));
    case "remote-ssh":
      return run(deps, t("actions.what.remoteSsh"), deps.ipc.setRemoteSsh(a.value));
    case "remote-door-rm":
      return run(deps, t("actions.what.remoteDoor"), deps.ipc.removeRemoteDoor(a.name));
    case "remote-door-titles":
      return run(deps, t("actions.what.remoteDoor"), deps.ipc.setRemoteDoorTitles(a.name, a.value));
    case "remote-start-project":
      return run(deps, t("actions.what.remoteStart"), deps.ipc.setRemoteStartProject(a.id, a.value));
    case "remote-start-switch":
      return run(deps, t("actions.what.remoteStart"), deps.ipc.setRemoteStartSwitch(a.which, a.value));
    case "remote-notes-clear":
      return run(deps, t("actions.what.remoteNotes"), deps.ipc.clearRemoteNotes());
    case "terminal-sync":
      return run(deps, t(a.value ? "actions.what.terminalSyncOn" : "actions.what.terminalSyncOff"), deps.ipc.setTerminalSync(a.value));
    case "agent-install":
      return deps.open({ kind: "terminal", run: { args: ["agents", "install", a.id], title: t("actions.install", { id: a.id }) } });
    case "restart-engine":
      return run(deps, t("actions.what.engineRestart"), deps.ipc.engineRestart());
    default: {
      const never: never = a;
      return never;
    }
  }
}
export { menuFor, sessionKey };
