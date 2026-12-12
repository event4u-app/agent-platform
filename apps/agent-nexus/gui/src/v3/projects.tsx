/**
 * The Projects page (road-to-projects-that-know-their-repositories 3.1, 3.3, 3.4): the stored projects from the left
 * stripe — members (main first), the sessions working there, open PRs where the sessions know them, last activity —
 * with New session, Files and Git, and the tabs Sessions · Repositories · Git · Settings. Data and actions come in as
 * props; the adapter (adapter/projects.tsx) reads and writes.
 */

import { useState } from "react";
import { FolderGit2, FolderTree, GitBranch, Pin, Play, RefreshCw } from "lucide-react";

import { cn } from "../lib/utils.js";
import { Button } from "../ui/Button.js";
import { Segmented } from "../ui/Segmented.js";
import { Select } from "../ui/Select.js";
import { ago } from "../ui/format.js";
import { t, tp, type TKey } from "../i18n/index.js";
import type { MappingRow, ProjectGitJson, ProjectGitMemberJson, ProjectJson, ProjectMemberJson, TreeDefaultJson } from "../ipc.js";
import { envsInFolders } from "../environment-bridge.js";
import { useEnvironments } from "./adapter/environments.js";
import { EnvironmentCards } from "./environment-cards.js";
import { StartEnvironmentDialog } from "./adapter/environment-start.js";
import { CheckBox } from "./kit.js";
import { PageBody, type TableSession } from "./pages.js";

export type ProjectView = "sessions" | "repositories" | "git" | "environment" | "settings";
type Tool = MappingRow["provider"];

const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/** The members main first, then the stored order. Pure. */
export function mainFirst<M extends Pick<ProjectMemberJson, "main">>(members: readonly M[]): M[] {
  const main = members.find((m) => m.main);
  return main ? [main, ...members.filter((m) => m !== main)] : [...members];
}

/** What the page says about one project from the sessions the window lists. Pure. */
export function projectFacts(id: string, sessions: readonly TableSession[], waiting: ReadonlySet<string>) {
  const mine = sessions.filter((s) => s.projectId === id);
  const prs = new Set(mine.filter((s) => s.pr && !/^(MERGED|CLOSED)$/i.test(s.pr.lifecycle ?? "")).map((s) => `${s.projectRoot ?? ""}#${s.pr!.number}`));
  return {
    sessions: mine,
    live: mine.filter((s) => s.live && !s.ended).length,
    waiting: mine.filter((s) => waiting.has(s.key)).length,
    prs: prs.size,
    lastMs: mine.length ? Math.max(...mine.map((s) => s.lastActiveMs)) : null,
  };
}

export interface RepoSettings {
  rules: MappingRow[] | null;
  rulesFailed?: boolean;
  /** `worktree-default status` per member path; null: not read yet; "failed": could not be read. */
  tree: Record<string, TreeDefaultJson | "failed" | null>;
}

export type GitState = { state: "loading" } | { state: "lacks" } | { state: "failed"; message: string } | { state: "ok"; git: ProjectGitJson };

/** What the window hands the Projects page (V3Slots.projects). */
export interface ProjectsPageNav {
  sessions: readonly TableSession[];
  waiting: ReadonlySet<string>;
  nowMs: number;
  /** Accounts per tool, for an account rule. */
  accounts: Record<Tool, string[]>;
  open: (key: string) => void;
  /** One click: a start in the project's main repository, or in `repo` (J4, 2.5). */
  start: (p: ProjectJson, repo?: string) => void;
  /** The Files tool window on this project. */
  files: (p: ProjectJson) => void;
  /** The project to show first (the header's pick); null: the first. */
  selected: string | null;
}

export interface ProjectsActions {
  select: (id: string) => void;
  view: (v: ProjectView) => void;
  /** One click: a start in the project's main repository, or in `repo` (J4, 2.5). */
  start: (p: ProjectJson, repo?: string) => void;
  files: (p: ProjectJson) => void;
  openSession: (key: string) => void;
  fetch: (p: ProjectJson, members: string[]) => void;
  reloadGit: (p: ProjectJson) => void;
  setRule: (path: string, tool: Tool, account: string) => void;
  removeRule: (path: string, tool: Tool) => void;
}

export function ProjectsPage({
  projects,
  error,
  selected,
  view,
  sessions,
  waiting,
  nowMs,
  git,
  fetching,
  settings,
  accounts,
  on,
}: {
  projects: ProjectJson[] | null;
  error: string | null;
  selected: string | null;
  view: ProjectView;
  sessions: readonly TableSession[];
  waiting: ReadonlySet<string>;
  nowMs: number;
  git: GitState | null;
  fetching: boolean;
  settings: RepoSettings;
  accounts: Record<Tool, string[]>;
  on: ProjectsActions;
}) {
  const current = projects?.find((p) => p.id === selected) ?? projects?.[0] ?? null;
  return (
    <PageBody title={t("projects.page.title")} sub={t("projects.page.sub")}>
      {error && <p className="mb-3 rounded-md border border-ac-line bg-ac-panel px-3 py-2 text-xs text-ac-alert-text">{t("projects.page.failed", { message: error })}</p>}
      {projects === null && !error && <p className="py-8 text-center text-xs text-ac-muted">{t("projects.page.loading")}</p>}
      {projects?.length === 0 && <p className="py-8 text-center text-xs text-ac-muted">{t("projects.page.empty")}</p>}
      {projects && projects.length > 0 && current && (
        <div className="flex gap-4">
          <nav aria-label={t("projects.page.list")} className="flex w-[220px] shrink-0 flex-col gap-1">
            {projects.map((p) => {
              const f = projectFacts(p.id, sessions, waiting);
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-current={p.id === current.id ? "true" : undefined}
                  onClick={() => on.select(p.id)}
                  className={cn("flex flex-col items-start rounded-md px-2.5 py-2 text-left", p.id === current.id ? "bg-ac-raise" : "hover:bg-ac-raise")}
                >
                  <span className="flex w-full items-center gap-1.5 text-[13px] font-medium text-ac-text">
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    {p.pinned && <Pin aria-label={t("projects.page.pinned")} className="size-3 shrink-0 text-ac-muted" />}
                  </span>
                  <span className="text-[11px] text-ac-muted">
                    {tp("projects.page.members", p.members.length)}
                    {f.waiting > 0 ? ` · ${tp("projects.page.waiting", f.waiting)}` : ""}
                  </span>
                </button>
              );
            })}
          </nav>
          <ProjectDetail key={current.id} p={current} view={view} sessions={sessions} waiting={waiting} nowMs={nowMs} git={git} fetching={fetching} settings={settings} accounts={accounts} on={on} />
        </div>
      )}
    </PageBody>
  );
}

function ProjectDetail({ p, view, sessions, waiting, nowMs, git, fetching, settings, accounts, on }: { p: ProjectJson; view: ProjectView; sessions: readonly TableSession[]; waiting: ReadonlySet<string>; nowMs: number; git: GitState | null; fetching: boolean; settings: RepoSettings; accounts: Record<Tool, string[]>; on: ProjectsActions }) {
  const f = projectFacts(p.id, sessions, waiting);
  const members = mainFirst(p.members);
  const main = members[0] ?? null;
  const mainGone = !main || !main.present;
  return (
    <section aria-label={p.name} data-project={p.id} className="min-w-0 flex-1">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ac-text">{p.name}</h2>
        <Button variant="primary" size="sm" title={mainGone ? t("projects.error.missing-main") : t("projects.action.newSessionWhy")} disabled={mainGone} onClick={() => on.start(p)}>
          <Play /> {t("projects.action.newSession")}
        </Button>
        <Button size="sm" onClick={() => on.files(p)}>
          <FolderTree /> {t("projects.action.files")}
        </Button>
        <Button size="sm" aria-pressed={view === "git"} onClick={() => on.view("git")}>
          <GitBranch /> {t("projects.action.git")}
        </Button>
      </header>
      <p className="mt-1 text-[11.5px] text-ac-muted">
        {[tp("projects.page.members", p.members.length), tp("projects.page.live", f.live), tp("projects.page.waiting", f.waiting), tp("projects.page.prs", f.prs), f.lastMs !== null ? t("projects.page.lastActivity", { ago: ago(f.lastMs, nowMs) }) : t("projects.page.noActivity")].join(" · ")}
      </p>
      {f.prs > 0 && <p className="text-[11px] text-ac-faint">{t("projects.page.prsFrom")}</p>}
      {mainGone && (
        <p role="alert" className="mt-2 rounded-md border border-ac-line bg-ac-panel px-3 py-2 text-xs text-ac-alert-text">
          {t("projects.error.missing-main")}
        </p>
      )}
      <div className="mt-3">
        <Segmented
          label={t("projects.tab.label")}
          size="sm"
          value={view}
          onChange={on.view}
          options={[
            { value: "sessions", label: t("projects.tab.sessions") },
            { value: "repositories", label: t("projects.tab.repositories") },
            { value: "git", label: t("projects.tab.git") },
            { value: "environment", label: t("envcard.project.tab") },
            { value: "settings", label: t("projects.tab.settings") },
          ]}
        />
      </div>
      <div className="mt-3">
        {view === "sessions" && <SessionsTab rows={f.sessions} waiting={waiting} nowMs={nowMs} onOpen={on.openSession} />}
        {view === "repositories" && <ReposTab members={members} onStart={(repo) => on.start(p, repo)} />}
        {view === "git" && <GitTab p={p} git={git} fetching={fetching} nowMs={nowMs} on={on} />}
        {view === "environment" && <EnvironmentTab project={p} folders={members.map((m) => m.path)} />}
        {view === "settings" && <SettingsTab p={p} members={members} settings={settings} accounts={accounts} on={on} />}
      </div>
    </section>
  );
}

function EnvironmentTab({ project, folders }: { project: ProjectJson; folders: readonly string[] }) {
  const { view, startIo, refresh } = useEnvironments();
  const [starting, setStarting] = useState(false);
  const line = (key: TKey, command?: string) => (
    <p className="py-6 text-center text-xs text-ac-muted">
      {t(key)}
      {command && (
        <>
          {" "}
          <code className="font-ac-mono text-ac-soft">{command}</code>
        </>
      )}
    </p>
  );
  if (view.kind === "loading") return line("envcard.project.loading");
  if (view.kind === "absent") return line("envcard.project.absent", "npm install -g @event4u/agent-environment");
  if (view.kind === "lacking") return line("envcard.project.lacking");
  if (view.kind === "unavailable") return <p className="py-6 text-center text-xs text-ac-muted">{t("envcard.project.unavailable", { message: view.message })}</p>;
  const envs = envsInFolders(view.environments, folders);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end">
        <Button size="sm" aria-pressed={starting} onClick={() => setStarting((o) => !o)}>
          <Play /> {t("environments.start.button")}
        </Button>
      </div>
      {starting && <StartEnvironmentDialog place={{ project: project.id }} target={project.name} io={startIo} refresh={refresh} onClose={() => setStarting(false)} />}
      {envs.length ? <EnvironmentCards envs={envs} /> : line("envcard.project.empty", "agent-environment up")}
    </div>
  );
}

function SessionsTab({ rows, waiting, nowMs, onOpen }: { rows: readonly TableSession[]; waiting: ReadonlySet<string>; nowMs: number; onOpen: (key: string) => void }) {
  if (!rows.length) return <p className="py-6 text-center text-xs text-ac-muted">{t("projects.sessions.empty")}</p>;
  const groups: [TKey, TableSession[]][] = [
    ["projects.sessions.waiting", rows.filter((r) => waiting.has(r.key))],
    ["projects.sessions.live", rows.filter((r) => !waiting.has(r.key) && r.live && !r.ended)],
    ["projects.sessions.recent", rows.filter((r) => !waiting.has(r.key) && !(r.live && !r.ended))],
  ];
  return (
    <div className="flex flex-col gap-3">
      {groups
        .filter(([, l]) => l.length)
        .map(([label, l]) => (
          <section key={label} aria-label={t(label)}>
            <h3 className="ac-caps mb-1">{t(label)}</h3>
            <ul className="divide-y divide-ac-line rounded-[10px] border border-ac-line bg-ac-panel">
              {[...l]
                .sort((a, b) => b.lastActiveMs - a.lastActiveMs)
                .map((r) => (
                  <li key={r.key}>
                    <button type="button" onClick={() => onOpen(r.key)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-ac-raise">
                      <span className="min-w-0 flex-1 truncate text-ac-text">{r.title}</span>
                      {r.branch && <span className="max-w-[180px] truncate font-ac-mono text-[11px] text-ac-muted">{r.branch}</span>}
                      <span className="shrink-0 text-[11px] text-ac-muted">{ago(r.lastActiveMs, nowMs)}</span>
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        ))}
    </div>
  );
}

function ReposTab({ members, onStart }: { members: ProjectMemberJson[]; onStart: (repo: string) => void }) {
  return (
    <ul className="divide-y divide-ac-line rounded-[10px] border border-ac-line bg-ac-panel">
      {members.map((m) => (
        <li key={m.path} data-member={m.path} className="flex items-center gap-2 px-3 py-2 text-xs">
          <FolderGit2 aria-hidden className="size-4 shrink-0 text-ac-muted" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className={cn("truncate font-medium", m.present ? "text-ac-text" : "text-ac-muted line-through")}>{baseName(m.path)}</span>
              {m.main && <span className="rounded-full bg-ac-brand-tint px-1.5 text-[11px] text-ac-brand-text">{t("projects.repos.main")}</span>}
              {m.kind === "folder" && <span className="text-[11px] text-ac-muted">{t("projects.repos.folder")}</span>}
              {!m.present && <span className="text-[11px] text-ac-alert-text">{t("projects.repos.missing")}</span>}
            </div>
            <div className="truncate font-ac-mono text-[11px] text-ac-muted" title={m.path}>
              {m.path}
              {m.main && m.startFolder ? ` · ${t("projects.repos.startsIn", { folder: m.startFolder })}` : ""}
            </div>
          </div>
          <Button size="sm" variant="ghost" disabled={!m.present} onClick={() => onStart(m.path)}>
            <Play /> {t("projects.repos.startHere")}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** One member's Git in words: unknown stays unknown, never clean (J10). Pure. */
export function gitSummary(m: ProjectGitMemberJson): { state: string; tone: "alert" | "muted" | "ok" | "info" } {
  if (m.state === "no-git") return { state: t("projects.git.noGit"), tone: "muted" };
  if (m.state !== "ok" || m.dirty === null) return { state: `${t("projects.git.unknown")}${m.reason ? ` · ${t(`projects.git.reason.${m.reason}` as TKey)}` : ""}`, tone: "alert" };
  return m.dirty ? { state: tp("projects.git.changed", m.changed ?? 0), tone: "info" } : { state: t("projects.git.clean"), tone: "ok" };
}

function GitTab({ p, git, fetching, nowMs, on }: { p: ProjectJson; git: GitState | null; fetching: boolean; nowMs: number; on: ProjectsActions }) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  if (!git || git.state === "loading") return <p className="py-6 text-center text-xs text-ac-muted">{t("projects.git.loading")}</p>;
  if (git.state === "lacks") return <p className="py-6 text-center text-xs text-ac-muted">{t("projects.git.lacks")}</p>;
  if (git.state === "failed") return <p className="rounded-md border border-ac-line bg-ac-panel px-3 py-2 text-xs text-ac-alert-text">{t("projects.git.failed", { message: git.message })}</p>;
  const rows = mainFirst(git.git.members);
  const readMs = git.git.readAt ? Date.parse(git.git.readAt) : NaN;
  const toggle = (path: string) => setPicked((s) => {
    const n = new Set(s);
    n.has(path) ? n.delete(path) : n.add(path);
    return n;
  });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[11px] text-ac-muted">{Number.isFinite(readMs) ? t("projects.git.readAt", { ago: ago(readMs, nowMs) }) : ""}</span>
        <Button size="sm" variant="ghost" onClick={() => on.reloadGit(p)}>
          <RefreshCw /> {t("projects.git.reload")}
        </Button>
        <Button size="sm" disabled={!picked.size || fetching} onClick={() => on.fetch(p, [...picked])}>
          {fetching ? t("projects.git.fetching") : t("projects.git.fetch")}
        </Button>
      </div>
      <ul className="divide-y divide-ac-line rounded-[10px] border border-ac-line bg-ac-panel">
        {rows.map((m) => {
          const s = gitSummary(m);
          const fetchable = m.state === "ok";
          return (
            <li key={m.path} data-git-member={m.path} className="flex items-center gap-2 px-3 py-2 text-xs">
              {fetchable ? <CheckBox checked={picked.has(m.path)} label={t("projects.git.select", { name: m.name })} onChange={() => toggle(m.path)} /> : <span aria-hidden className="inline-block size-4 shrink-0" />}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium text-ac-text">{m.name}</span>
                  {m.main && <span className="rounded-full bg-ac-brand-tint px-1.5 text-[11px] text-ac-brand-text">{t("projects.repos.main")}</span>}
                  {m.state === "ok" && <span className="truncate font-ac-mono text-[11px] text-ac-muted">{m.branch ?? `${t("projects.git.detached")} ${m.headSha?.slice(0, 7) ?? ""}`}</span>}
                </div>
                {m.state === "ok" && (
                  <div className="truncate text-[11px] text-ac-muted">
                    {m.upstream ? `${m.upstream} · ${t("projects.git.aheadBehind", { ahead: m.ahead ?? 0, behind: m.behind ?? 0 })}` : t("projects.git.noUpstream")}
                    {" · "}
                    {m.lastCommit ? m.lastCommit.subject : t("projects.git.noCommit")}
                  </div>
                )}
              </div>
              <span data-git-state="" className={cn("shrink-0 text-[11.5px]", s.tone === "alert" ? "text-ac-alert-text" : s.tone === "ok" ? "text-ac-ok-text" : s.tone === "info" ? "text-ac-info-text" : "text-ac-muted")}>
                {s.state}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const TOOLS: Tool[] = ["claude", "codex", "antigravity"];
const TOOL_NAME: Record<Tool, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

function SettingsTab({ p, members, settings, accounts, on }: { p: ProjectJson; members: ProjectMemberJson[]; settings: RepoSettings; accounts: Record<Tool, string[]>; on: ProjectsActions }) {
  const main = members[0];
  const start = main ? (main.startFolder ? `${main.path.replace(/[\\/]+$/, "")}/${main.startFolder}` : main.path) : "";
  return (
    <div className="flex flex-col gap-4 text-xs">
      <section aria-label={t("projects.settings.start")}>
        <h3 className="ac-caps mb-1">{t("projects.settings.start")}</h3>
        <p className="font-ac-mono text-[11.5px] text-ac-text">{t("projects.settings.startIn", { path: start })}</p>
        <h3 className="ac-caps mb-1 mt-3">{t("projects.settings.startDefaults")}</h3>
        <p className="text-ac-muted">{t("projects.settings.noDefaults")}</p>
      </section>
      <section aria-label={t("projects.settings.perRepo")}>
        <h3 className="ac-caps mb-1">{t("projects.settings.perRepo")}</h3>
        <p className="mb-2 text-[11px] text-ac-muted">{t("projects.settings.perRepoSub")}</p>
        <ul className="divide-y divide-ac-line rounded-[10px] border border-ac-line bg-ac-panel">
          {members
            .filter((m) => m.kind === "repo")
            .map((m) => (
              <RepoSettingsRow key={`${p.id}:${m.path}`} m={m} settings={settings} accounts={accounts} on={on} />
            ))}
        </ul>
      </section>
    </div>
  );
}

function RepoSettingsRow({ m, settings, accounts, on }: { m: ProjectMemberJson; settings: RepoSettings; accounts: Record<Tool, string[]>; on: ProjectsActions }) {
  const [edit, setEdit] = useState<{ tool: Tool; account: string } | null>(null);
  const rules = settings.rules?.filter((r) => r.path === m.path) ?? [];
  const tree = settings.tree[m.path];
  const treeText =
    tree === undefined || tree === null
      ? t("projects.settings.notRead")
      : tree === "failed"
        ? t("projects.settings.readFailed")
        : t(tree.source === "repo" ? "projects.settings.treeRepo" : "projects.settings.treeAll", { state: t(tree.on ? "projects.settings.treeOn" : "projects.settings.treeOff") });
  const name = baseName(m.path);
  return (
    <li data-settings-member={m.path} className="px-3 py-2.5">
      <div className="font-medium text-ac-text">{name}</div>
      <div className="mt-1.5 grid grid-cols-[140px_1fr] gap-x-3 gap-y-1">
        <span className="text-ac-muted">
          {t("projects.settings.account")} <span className="font-ac-mono text-[11px] text-ac-faint">{t("projects.settings.accountFile")}</span>
        </span>
        <div className="flex flex-col gap-1">
          {settings.rules === null ? (
            <span className="text-ac-muted">{settings.rulesFailed ? t("projects.settings.readFailed") : t("projects.settings.notRead")}</span>
          ) : rules.length === 0 ? (
            <span className="text-ac-soft">{t("projects.settings.noRule")}</span>
          ) : (
            rules.map((r) => (
              <span key={r.provider} className="flex items-center gap-2 text-ac-soft">
                {t(r.paused ? "projects.settings.rulePaused" : "projects.settings.ruleLine", { tool: TOOL_NAME[r.provider], target: r.target })}
                <button type="button" className="text-ac-info-text hover:underline" onClick={() => on.removeRule(m.path, r.provider)}>
                  {t("projects.settings.remove")}
                </button>
              </span>
            ))
          )}
          {settings.rules !== null &&
            (edit ? (
              <div className="flex flex-wrap items-end gap-2">
                <Segmented label={t("projects.settings.tool")} size="xs" value={edit.tool} onChange={(tool) => setEdit({ tool, account: accounts[tool][0] ?? "" })} options={TOOLS.map((x) => ({ value: x, label: TOOL_NAME[x] }))} />
                <div className="w-[160px]">
                  <Select ariaLabel={t("projects.settings.target")} value={edit.account} onChange={(account) => setEdit({ ...edit, account })} options={accounts[edit.tool].map((a) => ({ value: a, label: a }))} />
                </div>
                <Button size="sm" variant="primary" disabled={!edit.account} onClick={() => (on.setRule(m.path, edit.tool, edit.account), setEdit(null))}>
                  {t("projects.settings.save")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
                  {t("projects.settings.cancel")}
                </Button>
              </div>
            ) : (
              <button type="button" className="self-start text-ac-info-text hover:underline" onClick={() => setEdit({ tool: "claude", account: accounts.claude[0] ?? "" })}>
                {t("projects.settings.edit")}
              </button>
            ))}
        </div>
        <span className="text-ac-muted">
          {t("projects.settings.tree")} <span className="font-ac-mono text-[11px] text-ac-faint">{t("projects.settings.treeFile")}</span>
        </span>
        <span className="text-ac-soft">{treeText}</span>
      </div>
    </li>
  );
}
