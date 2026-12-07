/**
 * The project tree and the viewer wired to the CLI's file service (road-to-a-project-tree-that-keeps-its-references
 * 1.2–1.5, 2.2, 2.3). The roots (R1, R2): from a session, the checkout it works in; else the main checkouts of the
 * repositories the sessions work in (`worktrees --json`, which also knows sessions that are not running) and the
 * plain folders of the sessions the window lists. No project store exists yet; nothing here invents one.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";

import * as ipc from "../../ipc.js";
import { t } from "../../i18n/index.js";
import { FilesWindow, refusalText, type FilesApi, type FilesNav } from "../files-tree.js";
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
  targets,
  openFile,
  newSessionHere,
  toast,
  confirm,
  api = FILES_API,
  repositories = ipc.listWorktrees,
}: FilesNav & {
  toast: Toast;
  confirm: (req: { title: string; body: ReactNode; ok: string; danger?: boolean }) => Promise<boolean>;
  api?: FilesApi;
  repositories?: () => Promise<ipc.WorktreesJson>;
}) {
  const [repos, setRepos] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    repositories().then(
      (r) => live && setRepos(r.map((x) => x.repository)),
      // A failed read: the sessions' folders still give roots.
      () => live && setRepos([]),
    );
    return () => void (live = false);
  }, [repositories]);
  const folderKey = folders.join("\n");
  const roots = useMemo(() => (scope.kind === "session" ? [scope.cwd] : repos === null ? null : projectRoots(repos, folders)), [scope.kind === "session" ? scope.cwd : null, repos, folderKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FilesWindow
      roots={roots}
      scope={scope.kind === "session" ? { kind: "session", title: scope.title } : { kind: "project" }}
      onScope={onScope}
      api={api}
      targets={targets}
      on={{ openFile, newSessionHere, copy: (text) => void copyText(text, toast), confirm, toast }}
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
