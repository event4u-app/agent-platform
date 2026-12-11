/**
 * The project tree and the viewer wired to the CLI's file service (road-to-a-project-tree-that-keeps-its-references
 * 1.2–1.5, 2.2, 2.3). The roots (R1, R2): from a session, the checkout it works in; in a stored project
 * (road-to-projects-that-know-their-repositories J1), its members — main first, then the project's order, a member
 * whose folder is gone shown as missing; in none (J2), as before: the main checkouts of the repositories the sessions
 * work in (`worktrees --json`, which also knows sessions that are not running) and the sessions' plain folders.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";

import * as ipc from "../../ipc.js";
import { t } from "../../i18n/index.js";
import { FilesWindow, refusalText, type FilesApi, type FilesNav } from "../files-tree.js";
import { projectErrorText } from "../project-errors.js";
import { FileView } from "../file-view.js";
import type { OpenTarget } from "../settings.js";

export type { FilesNav };

type Toast = (x: { tone: "alert" | "info"; text: string; action?: { label: string; run: () => void } }) => void;

export const FILES_API: FilesApi = {
  list: (root, path) => ipc.filesList(root, path),
  search: ipc.filesSearch,
  create: ipc.filesNew,
  duplicate: ipc.filesDuplicate,
  rename: ipc.filesRename,
  move: ipc.filesMove,
  remove: ipc.filesDelete,
  undo: ipc.filesUndo,
  open: ipc.filesOpen,
  usages: ipc.filesUsages,
  movePlan: ipc.filesMovePlan,
  moveApply: ipc.filesMoveApply,
  checks: ipc.filesChecks,
};

const name = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1).toLowerCase();
const collator = typeof Intl !== "undefined" ? new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }) : null;

/** The project's roots: each main checkout and plain folder once, in natural order of their names. Pure. */
export function projectRoots(repositories: readonly string[], folders: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const p of [...repositories, ...folders]) {
    const k = p.replace(/[\\/]+$/, "");
    if (k && !seen.has(k)) seen.set(k, k);
  }
  return [...seen.values()].sort((a, b) => (collator ? collator.compare(name(a), name(b)) : name(a).localeCompare(name(b))) || a.localeCompare(b));
}

/** A stored project's roots (R1): the main member first, then the rest in the project's order. Pure. */
export function storedRoots(p: Pick<ipc.ProjectJson, "members">): { roots: string[]; missing: string[] } {
  const main = p.members.filter((m) => m.main).slice(0, 1);
  const ordered = [...main, ...p.members.filter((m) => !main.includes(m))];
  return { roots: ordered.map((m) => m.path), missing: ordered.filter((m) => !m.present).map((m) => m.path) };
}

export async function copyText(text: string, toast: Toast): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast({ tone: "info", text: t("files.toast.copied") });
  } catch {
    toast({ tone: "alert", text: t("files.toast.copyFailed") });
  }
}

export function FilesSlot({
  scope,
  onScope,
  folders,
  project = null,
  targets,
  openFile,
  newSessionHere,
  toast,
  confirm,
  api = FILES_API,
  repositories = ipc.listWorktrees,
  resolve = ipc.resolveProjectStart,
}: FilesNav & {
  toast: Toast;
  confirm: (req: { title: string; body: ReactNode; ok: string; danger?: boolean }) => Promise<boolean>;
  api?: FilesApi;
  repositories?: () => Promise<ipc.WorktreesJson>;
  /** `project resolve --project <id> [<dir>] --json` (J4, J14): a start in a stored project goes through it. */
  resolve?: typeof ipc.resolveProjectStart;
}) {
  const [repos, setRepos] = useState<string[] | null>(null);
  const stored = project && scope.kind === "project" ? storedRoots(project) : null;
  useEffect(() => {
    // A stored project names its roots itself: the derived ones are not read.
    if (stored) return;
    let live = true;
    repositories().then(
      (r) => live && setRepos(r.map((x) => x.repository)),
      // A failed read: the sessions' folders still give roots.
      () => live && setRepos([]),
    );
    return () => void (live = false);
  }, [repositories, !!stored]); // eslint-disable-line react-hooks/exhaustive-deps
  const folderKey = folders.join("\n");
  const storedKey = stored ? `${stored.roots.join("\n")}\u0000${stored.missing.join("\n")}` : null;
  const roots = useMemo(() => (scope.kind === "session" ? [scope.cwd] : stored ? stored.roots : repos === null ? null : projectRoots(repos, folders)), [scope.kind === "session" ? scope.cwd : null, repos, folderKey, storedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // In a stored project a start goes through its resolution; a refusal (a member gone, not a member) says why and starts nothing.
  const startHere = (folder: string) => {
    if (!project) return newSessionHere(folder);
    resolve(project.id, folder).then(
      (r) => newSessionHere(folder, { id: project.id, name: project.name, repo: r.cwd }),
      (e: unknown) => toast({ tone: "alert", text: t("files.start.blocked", { reason: projectErrorText(e) }) }),
    );
  };
  return (
    <FilesWindow
      roots={roots}
      missing={stored?.missing ?? []}
      scope={scope.kind === "session" ? { kind: "session", title: scope.title } : project ? { kind: "project", name: project.name } : { kind: "project" }}
      onScope={onScope}
      api={api}
      targets={targets}
      on={{ openFile, newSessionHere: startHere, copy: (text) => void copyText(text, toast), confirm, toast }}
    />
  );
}

export function FileViewSlot({ root, path, line, seq, targets, defaultTarget, toast, read = ipc.filesRead, open = ipc.filesOpen }: { root: string; path: string; line?: number; seq?: number; targets: OpenTarget[]; defaultTarget: string | null; toast: Toast; read?: typeof ipc.filesRead; open?: typeof ipc.filesOpen }) {
  return (
    <FileView
      root={root}
      path={path}
      line={line}
      seq={seq}
      read={read}
      targets={targets}
      defaultTarget={defaultTarget}
      on={{
        copy: (text) => void copyText(text, toast),
        open: (target) =>
          void open(root, path, target).then(
            (r) => ipc.isFileRefusal(r) && toast({ tone: "alert", text: refusalText(r) }),
            (e: unknown) => toast({ tone: "alert", text: t("files.toast.failed", { message: e instanceof Error ? e.message.split("\n")[0]! : String(e) }) }),
          ),
      }}
    />
  );
}
