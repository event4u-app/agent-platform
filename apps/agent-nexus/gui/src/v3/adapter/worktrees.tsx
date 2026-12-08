/**
 * The Worktrees page wired to the CLI: `worktrees --json` read when shown;
 * a removal asks first, runs `worktrees remove <path> --yes --json` for that
 * one tree and says what came of it — git's or agent-config's refusal as it is.
 */

import { useCallback, useEffect, useState } from "react";

import * as ipc from "../../ipc.js";
import { t } from "../../i18n/index.js";
import { WorktreesPage } from "../worktrees.js";
import { useStoredProjects } from "./projects.js";

export interface WorktreesSlotProps {
  open: (key: string) => void;
  openUrl: (url: string) => void;
  toast: (t: { tone: "alert" | "info"; text: string }) => void;
  /** Asks the person; true when they confirmed. */
  confirm: (req: { title: string; body: string; ok: string }) => Promise<boolean>;
  read?: typeof ipc.listWorktrees;
  remove?: typeof ipc.removeWorktree;
  openIn?: typeof ipc.openSessionIn;
  /** The repositories of the project in the header's scope (projects J13); absent: every one. */
  only?: string[];
  /** The stored projects the trees are listed under (4.5); absent: read from the CLI. */
  readProjects?: typeof ipc.listProjects;
}

const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

export function WorktreesSlot({ open, openUrl, toast, confirm, read = ipc.listWorktrees, remove = ipc.removeWorktree, openIn = ipc.openSessionIn, only, readProjects }: WorktreesSlotProps) {
  const { projects } = useStoredProjects(readProjects);
  const [repos, setRepos] = useState<ipc.WorktreesJson | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      read().then(
        (r) => (setRepos(r), setError(null)),
        (e: unknown) => setError(message(e)),
      ),
    [read],
  );
  useEffect(() => void load(), [load]);
  const opened = (p: Promise<void>) => void p.catch((e: unknown) => toast({ tone: "alert", text: `${t("worktrees.toast.open")}: ${message(e)}` }));
  return (
    <WorktreesPage
      repos={repos && only ? repos.filter((r) => only.includes(r.repository)) : repos}
      error={error}
      projects={projects}
      on={{
        openSession: open,
        openEditor: (key) => opened(openIn(key)),
        openTerminal: (key) => opened(openIn(key, "terminal")),
        openPr: openUrl,
        remove: async (path) => {
          const branch = repos?.flatMap((r) => r.worktrees).find((w) => w.path === path)?.branch ?? t("worktrees.detached");
          if (!(await confirm({ title: t("worktrees.confirm.title"), body: t("worktrees.confirm.body", { path, branch }), ok: t("worktrees.confirm.ok") }))) return;
          try {
            const r = await remove(path);
            toast(r.removed ? { tone: "info", text: t("worktrees.toast.removed", { path: r.path }) } : { tone: "alert", text: t("worktrees.toast.kept", { path: r.path, reason: r.refused ?? "" }) });
          } catch (e) {
            toast({ tone: "alert", text: `${t("worktrees.toast.failed")}: ${message(e)}` });
          }
          await load();
        },
      }}
    />
  );
}
