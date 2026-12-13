/**
 * The Worktrees page wired to the CLI: `worktrees --json` read when shown;
 * a removal asks first, runs `worktrees remove <path> --yes --json` for that
 * one tree and says what came of it — git's or agent-config's refusal as it is.
 * A removed tree's merged Agent Nexus branch is then offered as a second,
 * separate question when the setting is on (branch-offer.ts).
 */

import { useCallback, useEffect, useState } from "react";

import * as ipc from "../../ipc.js";
import { t, tp } from "../../i18n/index.js";
import { WorktreesPage, isRunningEnv } from "../worktrees.js";
import { offerBranchDelete } from "./branch-offer.js";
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
  /** Stops an environment (`environment stop <id> --json`). */
  stop?: typeof ipc.environmentStop;
  /** Puts text on the clipboard. */
  copy?: (text: string) => Promise<void>;
  /** The repositories of the project in the header's scope (projects J13); absent: every one. */
  only?: string[];
  /** The stored projects the trees are listed under (4.5); absent: read from the CLI. */
  readProjects?: typeof ipc.listProjects;
  /** Whether to offer a removed tree's merged branch (`worktree-branch-offer`). */
  readOffer?: typeof ipc.getBranchOffer;
  deleteBranch?: typeof ipc.deleteMergedBranch;
}

const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

export function WorktreesSlot({ open, openUrl, toast, confirm, read = ipc.listWorktrees, remove = ipc.removeWorktree, openIn = ipc.openSessionIn, stop = ipc.environmentStop, copy = (x) => navigator.clipboard.writeText(x), only, readProjects, readOffer = ipc.getBranchOffer, deleteBranch = ipc.deleteMergedBranch }: WorktreesSlotProps) {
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
  type Env = { id: string; state: string };
  /** A tree an environment uses stays: offer to stop what runs, then to copy the removal command (a person's act in a terminal). */
  const environmentFlow = async (path: string, envs: Env[]) => {
    if (envs.length === 0) {
      toast({ tone: "alert", text: t("worktrees.env.noAnswer.toast") });
      return void (await load());
    }
    const ids = envs.map((e) => e.id).join(", ");
    const running = envs.filter((e) => isRunningEnv(e.state));
    if (running.length) {
      const names = running.map((e) => e.id).join(", ");
      if (await confirm({ title: tp("worktrees.env.stop.title", running.length), body: t("worktrees.env.stop.body", { path, ids: names }), ok: tp("worktrees.env.stop.ok", running.length) })) {
        for (const e of running) {
          try {
            const a = await stop(e.id);
            toast(a.ok ? { tone: "info", text: t("worktrees.env.stopped", { id: e.id }) } : { tone: "alert", text: t("worktrees.env.stopFailed", { id: e.id, message: a.message }) });
          } catch (err) {
            toast({ tone: "alert", text: t("worktrees.env.stopFailed", { id: e.id, message: message(err) }) });
          }
        }
      }
    }
    const commands = envs.map((e) => `agent-environment remove ${e.id} --data`).join("\n");
    if (await confirm({ title: t("worktrees.env.remove.title"), body: t("worktrees.env.remove.body", { path, ids, commands }), ok: t("worktrees.env.remove.ok") })) {
      try {
        await copy(commands);
        toast({ tone: "info", text: t("worktrees.env.copied") });
      } catch (err) {
        toast({ tone: "alert", text: t("worktrees.env.copyFailed", { message: message(err) }) });
      }
    }
    await load();
  };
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
          let row = repos?.flatMap((r) => r.worktrees).find((w) => w.path === path);
          // What the page showed may be stale (an environment removed or started since): read the trees again before acting.
          if (row?.environment) {
            const fresh = await read().catch(() => null);
            if (fresh) {
              setRepos(fresh);
              row = fresh.flatMap((r) => r.worktrees).find((w) => w.path === path);
            }
            if (row?.environment) return environmentFlow(path, row.environment.environments);
          }
          const branch = row?.branch ?? t("worktrees.detached");
          if (!(await confirm({ title: t("worktrees.confirm.title"), body: t("worktrees.confirm.body", { path, branch }), ok: t("worktrees.confirm.ok") }))) return;
          let left: { main: string; branch: string; head: string } | null = null;
          try {
            const r = await remove(path);
            if (!r.removed && r.environments) return await environmentFlow(path, r.environments);
            toast(r.removed && r.registrationLeft ? { tone: "alert", text: t("worktrees.toast.registrationLeft", { path: r.path, reason: r.registrationLeft }) } : r.removed ? { tone: "info", text: t("worktrees.toast.removed", { path: r.path }) } : { tone: "alert", text: t("worktrees.toast.kept", { path: r.path, reason: r.refused ?? "" }) });
            if (r.removed && r.nexusBranch && r.main && r.branch && r.head) left = { main: r.main, branch: r.branch, head: r.head };
          } catch (e) {
            toast({ tone: "alert", text: `${t("worktrees.toast.failed")}: ${message(e)}` });
          }
          await load();
          if (left) await offerBranchDelete({ readOffer, confirm, deleteBranch, toast }, [left]);
        },
      }}
    />
  );
}
