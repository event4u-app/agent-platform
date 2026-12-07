/**
 * Stored projects wired to the CLI (road-to-projects-that-know-their-repositories 3.1, 3.3, 3.4): the list
 * (`project list --json`), read when the window opens and again when the Projects page opens — never on a timer, so an
 * idle window asks nothing more —, the page's reads (`project git`, `mappings --json`, `worktree-default status`) when
 * it shows them, and its one write here: an account rule through `map` / `unmap` (mappings.json, nothing else).
 */

import { useCallback, useEffect, useRef, useState } from "react";

import * as ipc from "../../ipc.js";
import { t } from "../../i18n/index.js";
import { ProjectsPage, type GitState, type ProjectsPageNav, type ProjectView, type RepoSettings } from "../projects.js";

type Toast = (x: { tone: "alert" | "info"; text: string }) => void;
const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

/** The stored projects: null until read; without the command (older-cli.ts) none (J2: nothing changes). */
export function useStoredProjects(read: () => Promise<ipc.ProjectJson[]> = ipc.listProjects): { projects: ipc.ProjectJson[] | null; error: string | null; reload: () => void } {
  const [projects, setProjects] = useState<ipc.ProjectJson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    read().then(
      (p) => (setProjects(p), setError(null)),
      (e: unknown) => {
        if (e instanceof ipc.CliLacksCommand) return setProjects([]);
        setError(message(e));
        setProjects((cur) => cur ?? []);
      },
    );
  }, [read]);
  useEffect(() => reload(), [reload]);
  return { projects, error, reload };
}

export interface ProjectsNav extends ProjectsPageNav {
  projects: ipc.ProjectJson[] | null;
  error: string | null;
  /** Read the list again (the page opening). */
  reload: () => void;
}

export interface ProjectsIo {
  git: typeof ipc.projectGit;
  mappings: typeof ipc.listMappings;
  map: typeof ipc.mapFolder;
  unmap: typeof ipc.unmapFolder;
  tree: typeof ipc.treeDefault;
}

const IO: ProjectsIo = { git: ipc.projectGit, mappings: ipc.listMappings, map: ipc.mapFolder, unmap: ipc.unmapFolder, tree: ipc.treeDefault };

export function ProjectsSlot({ nav, toast, io = IO }: { nav: ProjectsNav; toast: Toast; io?: ProjectsIo }) {
  // The page opening reads the list again: a project added in a terminal shows without a restart.
  const reloadRef = useRef(nav.reload);
  reloadRef.current = nav.reload;
  useEffect(() => reloadRef.current(), []);
  const [selected, setSelected] = useState<string | null>(nav.selected);
  useEffect(() => setSelected(nav.selected), [nav.selected]);
  const [view, setView] = useState<ProjectView>("sessions");
  const current = nav.projects?.find((p) => p.id === selected) ?? nav.projects?.[0] ?? null;

  // J10: the project's Git is read when its view opens, and again on request; nothing polls it.
  const [git, setGit] = useState<GitState | null>(null);
  const [fetching, setFetching] = useState(false);
  const readGit = useCallback(
    (id: string, fetch?: string) =>
      io.git(id, fetch).then(
        (g) => (setGit({ state: "ok", git: g }), g),
        (e: unknown) => (setGit(e instanceof ipc.CliLacksCommand ? { state: "lacks" } : { state: "failed", message: message(e) }), null),
      ),
    [io],
  );
  const gitFor = current && view === "git" ? current.id : null;
  useEffect(() => {
    if (!gitFor) return;
    setGit({ state: "loading" });
    void readGit(gitFor);
  }, [gitFor, readGit]);

  // 3.3: each per-repository setting from its own file, read when Settings opens.
  const [settings, setSettings] = useState<RepoSettings>({ rules: null, tree: {} });
  const readRules = useCallback(
    () =>
      io.mappings().then(
        (rules) => setSettings((s) => ({ ...s, rules, rulesFailed: false })),
        () => setSettings((s) => ({ ...s, rules: null, rulesFailed: true })),
      ),
    [io],
  );
  const settingsFor = current && view === "settings" ? current : null;
  useEffect(() => {
    if (!settingsFor) return;
    void readRules();
    for (const m of settingsFor.members.filter((x) => x.kind === "repo" && x.present))
      io.tree(m.path).then(
        (tr) => setSettings((s) => ({ ...s, tree: { ...s.tree, [m.path]: tr } })),
        () => setSettings((s) => ({ ...s, tree: { ...s.tree, [m.path]: "failed" } })),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsFor?.id, settingsFor?.revision, readRules, io]);

  const nameOf = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
  return (
    <ProjectsPage
      projects={nav.projects}
      error={nav.error}
      selected={current?.id ?? null}
      view={view}
      sessions={nav.sessions}
      waiting={nav.waiting}
      nowMs={nav.nowMs}
      git={git}
      fetching={fetching}
      settings={settings}
      accounts={nav.accounts}
      on={{
        select: (id) => (setSelected(id), setGit(null)),
        view: setView,
        start: nav.start,
        files: nav.files,
        openSession: nav.open,
        reloadGit: (p) => (setGit({ state: "loading" }), void readGit(p.id)),
        // "Fetch" on the selected rows, one member after another (the CLI fetches one per call); the last read stands.
        fetch: async (p, members) => {
          setFetching(true);
          try {
            for (const m of members) {
              const g = await readGit(p.id, m);
              const f = g?.fetched;
              if (f && !f.ok) toast({ tone: "alert", text: t("projects.git.fetchFailed", { name: nameOf(m), error: f.error ?? "" }) });
              else if (f) toast({ tone: "info", text: t("projects.git.fetched", { name: nameOf(m) }) });
            }
          } finally {
            setFetching(false);
          }
        },
        setRule: (path, tool, account) =>
          void io
            .map(tool, { profile: account }, path)
            .then(
              () => toast({ tone: "info", text: t("projects.settings.saved", { name: nameOf(path) }) }),
              (e: unknown) => toast({ tone: "alert", text: t("projects.settings.failed", { message: message(e) }) }),
            )
            .then(readRules),
        removeRule: (path, tool) =>
          void io
            .unmap(path, tool)
            .then(
              () => toast({ tone: "info", text: t("projects.settings.removed", { name: nameOf(path) }) }),
              (e: unknown) => toast({ tone: "alert", text: t("projects.settings.failed", { message: message(e) }) }),
            )
            .then(readRules),
      }}
    />
  );
}
