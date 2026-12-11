/**
 * The merged branch a removal left behind, offered as its own second question
 * (road-to-the-workbench-second-pass 3.4): only when Settings › General's
 * "Offer to delete the branch too" is on, only for a branch Agent Nexus made,
 * and deleted only on that question's own confirm — by `worktrees
 * delete-branch … --tip <head> --yes`, which runs `git branch -d` and nothing
 * stronger, and only while the branch still points at the removed tree's head.
 */

import type { BranchDeletion } from "../../ipc.js";
import { t, tp } from "../../i18n/index.js";

export interface BranchOfferDeps {
  /** The setting; an error (no such command) counts as off. */
  readOffer: () => Promise<boolean>;
  /** Asks the person; true when they confirmed. */
  confirm: (req: { title: string; body: string; ok: string }) => Promise<boolean>;
  /** Deletes `branch` only while it still points at `tip`. */
  deleteBranch: (main: string, branch: string, tip: string) => Promise<BranchDeletion>;
  toast: (x: { tone: "info" | "alert"; text: string }) => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

/** Offers the branches (one question for all of them) and deletes each on confirm, one toast per branch. */
export async function offerBranchDelete(deps: BranchOfferDeps, branches: readonly { main: string; branch: string; head: string }[]): Promise<void> {
  if (!branches.length) return;
  const on = await deps.readOffer().catch(() => false);
  if (!on) return;
  const names = branches.map((b) => b.branch).join(", ");
  const n = branches.length;
  if (!(await deps.confirm({ title: tp("worktrees.branch.title", n, { branches: names }), body: t("worktrees.branch.body", { branches: names }), ok: tp("worktrees.branch.ok", n) }))) return;
  for (const b of branches) {
    try {
      const r = await deps.deleteBranch(b.main, b.branch, b.head);
      // git branch -d deletes the branch's reflog too: the toast keeps the tip and the way back.
      deps.toast(r.deleted ? { tone: "info", text: t("worktrees.branch.deleted", { branch: b.branch, tip: r.tip ?? b.head }) } : { tone: "alert", text: t("worktrees.branch.kept", { branch: b.branch, reason: r.refused ?? "" }) });
    } catch (e) {
      deps.toast({ tone: "alert", text: `${t("worktrees.branch.failed", { branch: b.branch })}: ${message(e)}` });
    }
  }
}
