/**
 * The Worktrees page (road-to-a-tree-of-its-own-and-one-step-to-ship 4.4):
 * every tree of the repositories the sessions work in, with its session,
 * branch, PR and CI when the PR cache has them, who made it and whether it can
 * go. Opening goes through the actions the app already has (a session, its
 * folder in the editor or a terminal, a PR); removal is one tree per
 * confirmation through `worktrees remove`. Data and actions come in as props.
 * A task folder's trees (environment-repository 5.3) are shown once, grouped by
 * task folder, each member removed on its own.
 */

import { useState } from "react";
import { ExternalLink, FolderGit2, FolderTree, GitPullRequest, Lock, Play, Server, SquareTerminal, Trash2, Code2 } from "lucide-react";
import { stateText } from "@event4u/environment-ui";

import { cn } from "../lib/utils.js";
import { IconButton } from "../ui/Button.js";
import { t, tp, type TKey } from "../i18n/index.js";
import type { ProjectJson, WorktreeJson, WorktreesJson } from "../ipc.js";
import { envForDir } from "../environment-bridge.js";
import { useEnvironments } from "./adapter/environments.js";
import { EnvironmentCards } from "./environment-cards.js";
import { StartEnvironmentDialog, treePlaceOf } from "./adapter/environment-start.js";
import { PageBody } from "./pages.js";

export interface WorktreesActions {
  openSession: (key: string) => void;
  openEditor: (key: string) => void;
  openTerminal: (key: string) => void;
  openPr: (url: string) => void;
  remove: (path: string) => void;
}

const makerLabel = (m: WorktreeJson["maker"]) => t(`worktrees.maker.${m}` as TKey);
const prState = (s: string) => t(`worktrees.prState.${s}` as TKey);
const ciLabel = (s: string) => t(`worktrees.ci.${s}` as TKey);

/** A running state of an environment is "running"; the others keep their word. Pure. */
export const isRunningEnv = (state: string) => state === "starting" || state === "ready" || state === "degraded";
const envStateWord = (state: string) => (isRunningEnv(state) ? t("worktrees.env.state.running") : state === "stopped" || state === "parked" || state === "failed" ? t(`worktrees.env.state.${state}` as TKey) : state);

/** What a tree's verdict says: can go, stays (with agent-config's reasons), or unknown. Pure. */
export function verdictText(w: Pick<WorktreeJson, "removable" | "reasons"> & { environment?: WorktreeJson["environment"] }): string {
  if (w.environment) {
    const list = w.environment.environments.map((e) => t("worktrees.env.item", { id: e.id, state: envStateWord(e.state) })).join(", ");
    return `${t("worktrees.env.lead")} · ${list || t("worktrees.env.noAnswer")}`;
  }
  if (w.removable === true) return t("worktrees.canGo");
  if (w.removable === false) return w.reasons.length ? `${t("worktrees.stays")} · ${w.reasons.join(", ")}` : t("worktrees.stays");
  return t("worktrees.unknown");
}

const samePath = (p: string) => {
  const n = p.replace(/\\/g, "/").replace(/\/+$/, "");
  // A drive (`C:`) or a network share (`\\server\share`) is a Windows path, compared without case.
  return /^([a-z]:|\/\/[^/])/i.test(n) ? n.toLowerCase() : n;
};

/**
 * The repositories by stored project (projects J8): a repository belongs to a
 * project when its main checkout is a member path; a repository in no project
 * stays under its own name, after the projects (J2). A repository in several
 * projects is listed under the first. Pure.
 */
export function groupByProject(repos: WorktreesJson, projects: readonly ProjectJson[] | null | undefined): { project: ProjectJson | null; repos: WorktreesJson }[] {
  const live = (projects ?? []).filter((p) => !p.archived);
  const taken = new Set<string>();
  const groups: { project: ProjectJson | null; repos: WorktreesJson }[] = [];
  for (const p of live) {
    const paths = new Set(p.members.map((m) => samePath(m.path)));
    const mine = repos.filter((r) => !taken.has(r.repository) && paths.has(samePath(r.repository)));
    mine.forEach((r) => taken.add(r.repository));
    if (mine.length) groups.push({ project: p, repos: mine });
  }
  const rest = repos.filter((r) => !taken.has(r.repository));
  if (rest.length) groups.push({ project: null, repos: rest });
  return groups;
}

/** One task folder and its member trees, each with the repository it belongs to. */
export interface TaskFolderGroup {
  task: string;
  /** `<root>/.worktrees/<task>`, in the root's own spelling. */
  folder: string;
  members: { repository: string; tree: WorktreeJson }[];
}

/**
 * The task-folder trees taken out of their repositories and grouped by task folder, members in listing order
 * (environment-repository 5.3); `inTasks`: the repositories that had one. Pure.
 */
export function groupTaskFolders(repos: WorktreesJson): { tasks: TaskFolderGroup[]; repos: WorktreesJson; inTasks: Set<string> } {
  const tasks = new Map<string, TaskFolderGroup>();
  const inTasks = new Set<string>();
  const rest = repos.map((r) => {
    const mine = r.worktrees.filter((w) => w.taskFolder && !w.main);
    if (!mine.length) return r;
    inTasks.add(r.repository);
    for (const w of mine) {
      const { root, task } = w.taskFolder!;
      const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
      const folder = `${root.replace(/[\\/]+$/, "")}${sep}.worktrees${sep}${task}`;
      const key = samePath(folder);
      const g = tasks.get(key) ?? { task, folder, members: [] };
      g.members.push({ repository: r.repository, tree: w });
      tasks.set(key, g);
    }
    return { ...r, worktrees: r.worktrees.filter((w) => !mine.includes(w)) };
  });
  return { tasks: [...tasks.values()], repos: inTasks.size ? rest : repos, inTasks };
}

export function WorktreesPage({ repos, error, on, projects }: { repos: WorktreesJson | null; error: string | null; on: WorktreesActions; projects?: readonly ProjectJson[] | null }) {
  const split = repos ? groupTaskFolders(repos) : null;
  const groups = split ? groupByProject(split.repos, projects) : [];
  return (
    <PageBody title={t("worktrees.page.title")} sub={t("worktrees.page.sub")}>
      {error && <p className="mb-3 rounded-md border border-ac-line bg-ac-panel px-3 py-2 text-xs text-ac-alert-text">{error}</p>}
      {repos === null && !error && <p className="py-8 text-center text-xs text-ac-muted">{t("worktrees.page.loading")}</p>}
      {repos?.length === 0 && <p className="py-8 text-center text-xs text-ac-muted">{t("worktrees.page.empty")}</p>}
      <div className="flex flex-col gap-4">
        {split?.tasks.map((g) => <TaskFolderSection key={g.folder} g={g} on={on} />)}
        {groups.map((g) => (
          <div key={g.project?.id ?? "none"} className="flex flex-col gap-3">
            {g.project && (
              <h2 className="text-[12px] font-medium text-ac-text">
                {g.project.name}
                <span className="ml-2 text-[11px] font-normal text-ac-muted">{tp("worktrees.page.repos", g.repos.length)}</span>
              </h2>
            )}
            {g.repos.map((r) => (
              <RepoSection key={r.repository} r={r} on={on} inTasks={split?.inTasks.has(r.repository) ?? false} />
            ))}
          </div>
        ))}
      </div>
    </PageBody>
  );
}

function TaskFolderSection({ g, on }: { g: TaskFolderGroup; on: WorktreesActions }) {
  const title = t("worktrees.task.title", { task: g.task });
  return (
    <section aria-label={title} className="rounded-[10px] border border-ac-line bg-ac-panel">
      <header className="border-b border-ac-line px-4 py-2.5">
        <div className="flex items-center gap-2">
          <FolderTree aria-hidden className="size-4 shrink-0 text-ac-brand-text" />
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ac-text">{title}</span>
        </div>
        <p className="mt-0.5 text-[11px] text-ac-muted">{t("worktrees.task.sub", { folder: g.folder })}</p>
      </header>
      <ul className="divide-y divide-ac-line">
        {g.members.map((m) => (
          <TreeRow key={m.tree.path} w={m.tree} main={m.repository} on={on} />
        ))}
      </ul>
    </section>
  );
}

function RepoSection({ r, on, inTasks = false }: { r: WorktreesJson[number]; on: WorktreesActions; inTasks?: boolean }) {
  const main = r.worktrees.find((w) => w.main);
  const trees = r.worktrees.filter((w) => !w.main);
  return (
    <section aria-label={r.repository} className="rounded-[10px] border border-ac-line bg-ac-panel">
      <header className="flex items-center gap-2 border-b border-ac-line px-4 py-2.5">
        <FolderGit2 aria-hidden className="size-4 shrink-0 text-ac-brand-text" />
        <span className="min-w-0 flex-1 truncate font-ac-mono text-[12px] text-ac-text">{r.repository}</span>
        <span className="shrink-0 text-[11px] text-ac-muted">
          {t("worktrees.page.main")}
          {main?.branch ? ` · ${main.branch}` : ""}
        </span>
      </header>
      {r.verdicts === "unknown" && trees.length > 0 && <p className="border-b border-ac-line px-4 py-1.5 text-[11px] text-ac-muted">{t("worktrees.page.verdictsUnknown")}</p>}
      {trees.length === 0 ? (
        <p className="px-4 py-3 text-[11.5px] text-ac-muted">{t(inTasks ? "worktrees.page.inTaskFolders" : "worktrees.page.noTrees")}</p>
      ) : (
        <ul className="divide-y divide-ac-line">
          {trees.map((w) => (
            <TreeRow key={w.path} w={w} main={r.repository} on={on} />
          ))}
        </ul>
      )}
    </section>
  );
}

function TreeRow({ w, main, on }: { w: WorktreeJson; main: string; on: WorktreesActions }) {
  const session = w.sessions[0];
  const off = session ? undefined : t("worktrees.action.needsSession");
  const { view, startIo, refresh } = useEnvironments();
  const [showEnv, setShowEnv] = useState(false);
  const [starting, setStarting] = useState(false);
  const env = view.kind === "ok" ? envForDir(view.environments, w.path) : null;
  return (
    <li data-tree={w.path} className="px-4 py-2 text-xs">
      <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-ac-mono text-[12px] text-ac-text" title={w.path}>
            {w.branch ?? t("worktrees.detached")}
          </span>
          <span className="shrink-0 rounded border border-ac-line px-1.5 text-[11px] text-ac-soft">{makerLabel(w.maker)}</span>
          {w.taskFolder && <span className="shrink-0 truncate font-ac-mono text-[11px] text-ac-soft">{w.taskFolder.member}</span>}
          {w.locked && (
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-ac-muted">
              <Lock aria-hidden className="size-3" />
              {t("worktrees.locked")}
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate text-[11px] text-ac-muted">
          <span className="font-ac-mono">{w.path}</span>
          {" · "}
          {w.sessions.length ? tp("worktrees.session", w.sessions.length) : t("worktrees.noSession")}
          {w.pr ? ` · ${t("worktrees.pr", { number: w.pr.number, state: prState(w.pr.lifecycle) })} · ${ciLabel(w.pr.ci)}` : ""}
          {" · "}
          <span className={cn(w.removable === true ? "text-ac-ok" : w.removable === false ? "text-ac-soft" : "text-ac-muted")}>{verdictText(w)}</span>
        </p>
      </div>
      {env && (
        <IconButton label={t("envcard.tree.button")} title={t("envcard.tree.title", { id: env.id, state: stateText(env.state) })} aria-pressed={showEnv} onClick={() => setShowEnv((o) => !o)}>
          <Server />
        </IconButton>
      )}
      {view.kind === "ok" && !env && (
        <IconButton label={t("environments.start.button")} aria-pressed={starting} onClick={() => setStarting((o) => !o)}>
          <Play />
        </IconButton>
      )}
      <IconButton label={t("worktrees.action.session")} title={off ?? t("worktrees.action.session")} disabled={!session} onClick={() => session && on.openSession(session)}>
        <ExternalLink />
      </IconButton>
      <IconButton label={t("worktrees.action.editor")} title={off ?? t("worktrees.action.editor")} disabled={!session} onClick={() => session && on.openEditor(session)}>
        <Code2 />
      </IconButton>
      <IconButton label={t("worktrees.action.terminal")} title={off ?? t("worktrees.action.terminal")} disabled={!session} onClick={() => session && on.openTerminal(session)}>
        <SquareTerminal />
      </IconButton>
      {w.pr && (
        <IconButton label={t("worktrees.action.pr", { number: w.pr.number })} onClick={() => on.openPr(w.pr!.url)}>
          <GitPullRequest />
        </IconButton>
      )}
      {/* Unknown (no agent-config): offered too — Nexus's own rule decides at removal and says why it keeps one. */}
      {/* A tree an environment keeps is listed as not removable; Remove stays, because its click offers to stop the environment. */}
      {(w.removable !== false || w.environment) && !w.locked && (
        <IconButton label={t("worktrees.action.remove")} onClick={() => on.remove(w.path)}>
          <Trash2 />
        </IconButton>
      )}
      </div>
      {env && showEnv && (
        <div className="mt-2">
          <EnvironmentCards envs={[env]} />
        </div>
      )}
      {!env && starting && view.kind === "ok" && (
        <div className="mt-2">
          <StartEnvironmentDialog place={treePlaceOf(main, w.path, w.taskFolder?.task)} treeDir={w.path} target={w.branch ?? w.path} io={startIo} refresh={refresh} onClose={() => setStarting(false)} />
        </div>
      )}
    </li>
  );
}
