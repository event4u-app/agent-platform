/**
 * The project tree's tool window (road-to-a-project-tree-that-keeps-its-references 1.2, 1.4, 1.5, 2.2, 2.3).
 * It sits in the left slot exactly like the Sessions window (R15): fixed width, no resize, no docking.
 *
 * Every file fact comes from the file service through `api` (`files list|read|search|…`, the CLI's
 * --json contract, docs/contracts/files.md); the tree holds layout state only: which folders are open,
 * what is selected, an inline name field, the find form, and the last journal entry for Undo.
 * Paths stay `root` plus a relative path; an absolute path is only composed for New session here.
 */

import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, ClipboardCopy, Copy, ExternalLink, File, FilePlus, Folder, FolderGit2, FolderInput, FolderOpen, FolderPlus, Link2, MessageSquarePlus, Pencil, RefreshCw, Search, Telescope, SquareTerminal, Trash2, Undo2, X } from "lucide-react";

import { cn } from "../lib/utils.js";
import { IconButton, Button } from "../ui/Button.js";
import { TextInput } from "../ui/TextInput.js";
import { Segmented } from "../ui/Segmented.js";
import { t, tp, type TKey } from "../i18n/index.js";
import type * as ipc from "../ipc.js";
import { isFileRefusal } from "../ipc.js";
import { Anchored, Menu, type MenuItem } from "./menus.js";
import { CheckBox } from "./kit.js";
import { UsagesConfirmBody, UsagesView, hasUsages } from "./files-usages.js";
import { MovePreviewView, type ApprovedChecks, type MoveApply, type MoveCheck } from "./files-move-preview.js";
import type { OpenTarget } from "./settings.js";

type Result<T> = Promise<T | ipc.FileRefusal>;

/** The file service as the tree uses it; the adapter passes the ipc calls, tests pass fakes. */
export interface FilesApi {
  list: (root: string, path?: string) => Result<ipc.FilesListJson>;
  search: (root: string, query: string, mode: ipc.FileSearchMode, o?: { path?: string; includeIgnored?: boolean; caseSensitive?: boolean; limit?: number }) => Result<ipc.FileSearchJson>;
  create: (kind: "new-file" | "new-folder", root: string, path: string, anyway?: boolean) => Result<ipc.FileWriteJson>;
  duplicate: (root: string, path: string, anyway?: boolean) => Result<ipc.FileWriteJson>;
  rename: (root: string, path: string, name: string, anyway?: boolean) => Result<ipc.FileWriteJson>;
  move: (root: string, path: string, to: string, toRoot?: string, anyway?: boolean) => Result<ipc.FileWriteJson>;
  remove: (root: string, path: string, anyway?: boolean) => Result<ipc.FileWriteJson>;
  undo: (entry?: string, anyway?: boolean) => Result<ipc.FileUndoJson>;
  open: (root: string, path: string, target: ipc.FileOpenTarget) => Result<{ ok: true; target: string; path: string }>;
  usages: (root: string, path: string, o?: { members?: boolean }) => Result<ipc.UsagesResult>;
  /** What moving `from` to `to` would change (4.1, preview only: nothing is written); `binding` re-runs the plan against its token. */
  movePlan: (root: string, from: string, to: string, o?: { toRoot?: string; binding?: string }) => Result<ipc.MovePlan>;
  /** `files move-apply` (4.2): the plan bound by its token; the window calls it only when the plan's gate is open. */
  moveApply?: (root: string, from: string, to: string, o: { toRoot?: string; binding: string; select?: number[]; unselect?: number[]; anyway?: boolean }) => Result<ipc.MoveApplyJson>;
  /** `files checks --root R --json` (R10): the commands approved for one root, shown before Apply; read-only. */
  checks?: (root: string) => Result<ipc.FileChecksJson>;
}

/** Which checkouts the tree shows (R2): a session's reached checkouts, or the main checkouts. */
export type TreeScope = { kind: "session"; title: string } | { kind: "project"; /** A stored project's name; absent: the derived main checkouts (J2). */ name?: string };

/** What the window hands the tree (V3Slots.files). */
export interface FilesNav {
  /** The scope the window is in: a session's checkout (with the folder it works in), or the project. */
  scope: { kind: "session"; key: string; title: string; cwd: string } | { kind: "project" };
  /** Switch from the chip; absent: there is no session to show. */
  onScope?: (kind: TreeScope["kind"]) => void;
  /** Folders the listed sessions work in (their main checkout, else their folder). */
  folders: string[];
  /** The stored project in scope (the header's pick, else the session's own, `sessions --json` `project.id`); null: none, so the
   *  roots are derived as before (road-to-projects-that-know-their-repositories J2). */
  project?: ipc.ProjectJson | null;
  targets: OpenTarget[];
  openFile: (root: string, path: string, line?: number) => void;
  /** `project`: the start resolved in that stored project (J4, J14); `repo` is the member it lands in. */
  newSessionHere: (folder: string, project?: { id: string; name: string; repo: string }) => void;
}

export interface FilesWindowProps {
  /** Absolute roots, in the order shown (R1). Empty: nothing known yet. Null: still being read. */
  roots: string[] | null;
  /** Roots of a stored project whose folder is not there now: shown as missing, never listed or dropped. */
  missing?: readonly string[];
  scope: TreeScope;
  /** Switch the scope from the chip; absent: there is only one (no session to show). */
  onScope?: (kind: TreeScope["kind"]) => void;
  api: FilesApi;
  /** Settings › Open in's targets: the editors offered under Open in…. */
  targets: OpenTarget[];
  on: {
    openFile: (root: string, path: string, line?: number) => void;
    newSessionHere: (folder: string) => void;
    copy: (text: string) => void;
    confirm: (req: { title: string; body: ReactNode; ok: string; danger?: boolean }) => Promise<boolean>;
    toast: (x: { tone: "alert" | "info"; text: string; action?: { label: string; run: () => void } }) => void;
  };
  /** How often the open folders are read again while the window is visible; 0: only on focus and after an action. */
  pollMs?: number;
}

const SEP = "\u0000";
const keyOf = (root: string, path: string) => `${root}${SEP}${path}`;
const split = (key: string): [string, string] => {
  const i = key.indexOf(SEP);
  return [key.slice(0, i), key.slice(i + 1)];
};
const baseName = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1) || p;
const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const join = (a: string, b: string) => (a ? `${a}/${b}` : b);
/** An absolute folder below `root` for a start (New session here). Pure. */
export function absolute(root: string, rel: string): string {
  if (!rel) return root;
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${sep}${rel.split("/").join(sep)}`;
}

/** The colour of a name from its git mark. Pure. */
export function gitTone(e: Pick<ipc.FileEntry, "git" | "changes" | "ignored">): string {
  if (e.git === "conflict" || e.git === "deleted") return "text-ac-alert-text";
  if (e.git === "added" || e.git === "untracked") return "text-ac-ok-text";
  if (e.git === "modified" || e.git === "renamed" || e.changes) return "text-ac-info-text";
  if (e.ignored) return "text-ac-faint";
  return "text-ac-soft";
}

type Listing = ipc.FilesListJson | ipc.FileRefusal | "loading";
type Edit = { mode: "new-file" | "new-folder"; root: string; parent: string } | { mode: "rename" | "move" | "plan"; root: string; path: string; kind: ipc.FileEntry["kind"] };
type Find = { query: string; mode: ipc.FileSearchMode; caseSensitive: boolean; includeIgnored: boolean; where: "folder" | "repository" | "project" };
type Found = { hits: ipc.FileSearchJson["hits"]; truncated: number; complete: boolean; timedOut: boolean; secret: number; failed: string[] };
type Target = { root: string; path: string; kind: ipc.FileEntry["kind"] | "root"; entry?: ipc.FileEntry };

const GIT_WORD: Record<ipc.FileGit, TKey> = { modified: "files.git.modified", added: "files.git.added", deleted: "files.git.deleted", renamed: "files.git.renamed", untracked: "files.git.untracked", conflict: "files.git.conflict" };
const placeholderKey = (m: ipc.FileSearchMode): TKey => (m === "name" ? "files.find.placeholder.name" : m === "regex" ? "files.find.placeholder.regex" : "files.find.placeholder.text");

const REFUSED: Record<string, TKey> = {
  "bad-root": "files.refused.bad-root",
  "bad-path": "files.refused.bad-path",
  "bad-name": "files.refused.bad-name",
  outside: "files.refused.outside",
  "git-dir": "files.refused.git-dir",
  "other-checkout": "files.refused.other-checkout",
  root: "files.refused.root",
  exists: "files.refused.exists",
  missing: "files.refused.missing",
  "not-dir": "files.refused.not-dir",
  busy: "files.refused.busy",
  locked: "files.refused.locked",
  "trash-unavailable": "files.refused.trash-unavailable",
  "too-large": "files.refused.too-large",
  "no-entry": "files.refused.no-entry",
  "bad-regex": "files.refused.bad-regex",
  "bad-binding": "files.refused.bad-binding",
  gate: "files.refused.gate",
  "stale-plan": "files.refused.stale-plan",
  "bad-select": "files.refused.bad-select",
  stale: "files.refused.stale",
  conflict: "files.refused.conflict",
  "not-installed": "files.refused.not-installed",
  secret: "files.refused.secret",
  failed: "files.refused.failed",
};

/** A refusal in the window's language, from its code (the CLI's own message stays English and is not shown). Pure. */
export function refusalText(r: Pick<ipc.FileRefusal, "error" | "path">): string {
  const k = REFUSED[r.error];
  const text = k ? t(k) : t("files.refused.other", { code: r.error });
  return r.path ? t("files.refused.atPath", { path: r.path, text }) : text;
}

/** What a move or duplicate did beyond its name (contract § Changed since first draft): links that now point elsewhere, hard links made separate. Pure. */
export function writeNotes(r: ipc.FileWriteJson): string[] {
  const relinked = r.items.flatMap((i) => i.relinked ?? []);
  const hard = r.items.reduce((n, i) => n + (i.hardLinks ?? 0), 0);
  return [...(relinked.length ? [tp("files.note.relinked", relinked.length, { links: relinked.join(", ") })] : []), ...(hard ? [tp("files.note.hardLinks", hard)] : [])];
}

const isDir = (e: Pick<ipc.FileEntry, "kind" | "link">) => e.kind === "dir" || (e.kind === "link" && !!e.link?.inside && e.link.to === "dir");

/** The tree, its find form and its actions. */
export function FilesWindow({ roots, missing = [], scope, onScope, api, targets, on, pollMs = 30_000 }: FilesWindowProps) {
  const [listing, setListing] = useState<ReadonlyMap<string, Listing>>(new Map());
  // Roots start open; a folder opens when clicked and its entries are read then.
  const [closedRoots, setClosedRoots] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ target: Target; x: number; y: number; sub?: boolean } | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [last, setLast] = useState<{ entry: string; label: string } | null>(null);
  const [conflict, setConflict] = useState<ipc.FileUndoJson | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [find, setFind] = useState<Find>({ query: "", mode: "name", caseSensitive: false, includeIgnored: false, where: "project" });
  const [found, setFound] = useState<Found | null>(null);
  const [searching, setSearching] = useState(false);
  const [usage, setUsage] = useState<{ target: Target; state: ipc.UsagesResult | { failed: string } | "loading" } | null>(null);
  const usageRun = useRef(0);
  const [plan, setPlan] = useState<{ target: Target; to: string; state: ipc.MovePlan | { failed: string } | "loading"; check: MoveCheck; apply?: MoveApply } | null>(null);
  const planRun = useRef(0);
  // The approved checks of the shown plan (R10), keyed by the plan's hash so a late answer never lands on another plan.
  const [approved, setApproved] = useState<{ hash: string; state: ApprovedChecks } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const shown = roots ?? [];
  const rootList = shown.filter((r) => !missing.includes(r));

  const load = useCallback(
    async (root: string, path: string) => {
      const k = keyOf(root, path);
      setListing((m) => (m.has(k) ? m : new Map(m).set(k, "loading")));
      let r: Listing;
      try {
        r = await api.list(root, path);
      } catch (e) {
        r = { ok: false, error: "failed", message: e instanceof Error ? e.message.split("\n")[0]! : String(e) };
      }
      setListing((m) => new Map(m).set(k, r));
      return r;
    },
    [api],
  );

  // Every root listed once it is known; a root that left the list keeps nothing behind.
  useEffect(() => {
    for (const r of rootList) if (!listing.has(keyOf(r, ""))) void load(r, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roots]);

  const openRef = useRef(open);
  openRef.current = open;
  const rootsRef = useRef(rootList);
  rootsRef.current = rootList;
  /** Read every open folder again; a folder that is gone closes (what a watcher missed is reconciled here). */
  const refresh = useCallback(async () => {
    const keys = [...rootsRef.current.map((r) => keyOf(r, "")), ...[...openRef.current].filter((k) => rootsRef.current.includes(split(k)[0]))];
    const gone: string[] = [];
    await Promise.all(
      keys.map(async (k) => {
        const [root, path] = split(k);
        const r = await load(root, path);
        if (path && isFileRefusal(r) && (r.error === "missing" || r.error === "not-dir")) gone.push(k);
      }),
    );
    if (gone.length) {
      setOpen((o) => new Set([...o].filter((k) => !gone.some((g) => k === g || k.startsWith(`${g}/`)))));
      setListing((m) => new Map([...m].filter(([k]) => !gone.some((g) => k === g || k.startsWith(`${g}/`)))));
    }
  }, [load]);

  // Open folders only (no watcher over a whole repository): on focus, and on a slow beat while visible.
  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    const id = pollMs > 0 ? setInterval(() => document.visibilityState === "visible" && void refresh(), pollMs) : null;
    return () => {
      window.removeEventListener("focus", onFocus);
      if (id) clearInterval(id);
    };
  }, [refresh, pollMs]);

  const toggleFolder = (root: string, path: string) => {
    if (!path) return setClosedRoots((s) => (s.has(root) ? new Set([...s].filter((x) => x !== root)) : new Set([...s, root])));
    const k = keyOf(root, path);
    if (open.has(k)) return setOpen(new Set([...open].filter((x) => x !== k)));
    setOpen(new Set([...open, k]));
    void load(root, path);
  };

  /** A write: refused while a session works there (R5) unless the person says go ahead; then Undo is offered. */
  const write = async (label: string, call: (anyway: boolean) => Result<ipc.FileWriteJson>, reload: [string, string][]) => {
    let r: ipc.FileWriteJson | ipc.FileRefusal;
    try {
      r = await call(false);
      if (isFileRefusal(r) && r.error === "busy" && r.sessions?.length) {
        const go = await on.confirm({ title: t("files.busy.title"), body: <BusyBody sessions={r.sessions} />, ok: t("files.busy.anyway") });
        if (!go) return;
        r = await call(true);
      }
    } catch (e) {
      return on.toast({ tone: "alert", text: t("files.toast.failed", { message: e instanceof Error ? e.message.split("\n")[0]! : String(e) }) });
    }
    if (isFileRefusal(r)) return on.toast({ tone: "alert", text: refusalText(r) });
    const entry = r.entry;
    setLast({ entry, label });
    on.toast({ tone: "info", text: [label, ...writeNotes(r)].join(" "), action: { label: t("files.undo"), run: () => void undo(entry) } });
    await Promise.all(reload.map(([root, path]) => load(root, path)));
  };

  /** Undo an entry; true when everything is back (a conflict opens the conflict view and is false). */
  const undo = async (entry: string, again = false): Promise<boolean> => {
    let r: ipc.FileUndoJson | ipc.FileRefusal;
    try {
      r = await api.undo(entry);
      if (isFileRefusal(r) && r.error === "busy" && r.sessions?.length) {
        const go = await on.confirm({ title: t("files.busy.title"), body: <BusyBody sessions={r.sessions} />, ok: t("files.busy.anyway") });
        if (!go) return false;
        r = await api.undo(entry, true);
      }
    } catch (e) {
      on.toast({ tone: "alert", text: t("files.toast.failed", { message: e instanceof Error ? e.message.split("\n")[0]! : String(e) }) });
      return false;
    }
    if (isFileRefusal(r)) {
      on.toast({ tone: "alert", text: refusalText(r) });
      return false;
    }
    const undone = r.state !== "conflict";
    if (!undone) setConflict(r as ipc.FileUndoJson);
    else {
      setConflict(null);
      setLast((l) => (l?.entry === entry ? null : l));
      on.toast({ tone: "info", text: again ? t("files.undo.doneAgain") : t("files.undo.done") });
    }
    await refresh();
    return undone;
  };

  const startEdit = (e: Edit) => {
    setMenu(null);
    if (e.mode === "new-file" || e.mode === "new-folder") {
      if (e.parent) {
        setOpen((o) => new Set([...o, keyOf(e.root, e.parent)]));
        void load(e.root, e.parent);
      } else setClosedRoots((s) => new Set([...s].filter((x) => x !== e.root)));
    }
    setEdit(e);
  };

  const submitEdit = (value: string) => {
    const e = edit;
    setEdit(null);
    if (!e || !value.trim()) return;
    if ("parent" in e) {
      const path = join(e.parent, value.trim());
      const { mode, root, parent } = e;
      return void write(t(mode === "new-file" ? "files.toast.newFile" : "files.toast.newFolder", { name: value.trim() }), (anyway) => api.create(mode, root, path, anyway), [[root, parent]]);
    }
    const { root, path } = e;
    if (e.mode === "rename") return void write(t("files.toast.renamed", { from: baseName(path), to: value }), (anyway) => api.rename(root, path, value, anyway), [[root, parentOf(path)]]);
    const to = value.trim().replace(/^\/+|\/+$/g, "");
    if (e.mode === "plan") return void previewMove({ root, path, kind: e.kind }, to);
    return void write(t("files.toast.moved", { name: baseName(path), to: to || baseName(root) }), (anyway) => api.move(root, path, to, undefined, anyway), [[root, parentOf(path)], [root, to]]);
  };

  const moveInto = async (from: Target, root: string, folder: string) => {
    if (from.kind === "root" || (from.root === root && (parentOf(from.path) === folder || folder === from.path || folder.startsWith(`${from.path}/`)))) return;
    const where = folder ? baseName(folder) : baseName(root);
    if (!(await on.confirm({ title: t("files.move.confirmTitle"), body: t("files.move.confirmBody", { name: baseName(from.path), to: where }), ok: t("files.move.ok") }))) return;
    await write(t("files.toast.moved", { name: baseName(from.path), to: where }), (anyway) => api.move(from.root, from.path, folder, root, anyway), [[from.root, parentOf(from.path)], [root, folder]]);
  };

  const failText = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

  /** What refers to the target, as the CLI answers it: members of the project included, read-only. */
  const lookup = async (x: Target): Promise<ipc.UsagesResult | { failed: string }> => {
    try {
      const r = await api.usages(x.root, x.path, { members: true });
      return isFileRefusal(r) ? { failed: refusalText(r) } : r;
    } catch (e) {
      return { failed: failText(e) };
    }
  };

  /** The move preview (4.1): the plan as the CLI answers it, members of the project included; it writes nothing. */
  const planCall = async (x: Target, to: string, binding?: string): Promise<ipc.MovePlan | ipc.FileRefusal | { failed: string }> => {
    try {
      return await api.movePlan(x.root, x.path, to, binding ? { binding } : {});
    } catch (e) {
      return { failed: t("files.movePlan.unavailable") };
    }
  };

  const previewMove = async (x: Target, to: string) => {
    const run = ++planRun.current;
    setPlan({ target: x, to, state: "loading", check: null });
    const r = await planCall(x, to);
    if (run !== planRun.current) return;
    setPlan({ target: x, to, state: "failed" in r ? r : isFileRefusal(r) ? { failed: t("files.movePlan.failed", { message: refusalText(r) }) } : r, check: null });
  };

  /** Check again: the same plan re-run with its binding token; a stale-plan refusal names what changed (R12). */
  const checkPlan = async () => {
    const cur = plan;
    if (!cur || typeof cur.state !== "object" || !("schema" in cur.state)) return;
    const run = ++planRun.current;
    // A check clears an earlier apply refusal; a finished apply's result (with its Undo) stays.
    const apply = cur.apply && typeof cur.apply === "object" && "done" in cur.apply ? cur.apply : null;
    setPlan({ ...cur, check: "checking", apply });
    const r = await planCall(cur.target, cur.to, cur.state.binding.token);
    if (run !== planRun.current) return;
    const check: MoveCheck = "failed" in r ? r : isFileRefusal(r) ? (r.error === "stale-plan" ? { stale: r.changed ?? [] } : { failed: refusalText(r) }) : "current";
    setPlan({ ...cur, check, apply });
  };

  /**
   * Apply the plan (4.2): bound by its token, the ticks sent as the difference from its own selection. Refused while a
   * session works there unless the person says go ahead (R5); stale names what changed (R12); done shows the result
   * with Undo, the same undo as every other write.
   */
  const applyPlan = async (ticks: { select: number[]; unselect: number[] }) => {
    const cur = plan;
    const moveApply = api.moveApply;
    if (!cur || !moveApply || typeof cur.state !== "object" || !("schema" in cur.state)) return;
    const p = cur.state;
    const run = ++planRun.current;
    setPlan({ ...cur, check: null, apply: "applying" });
    const call = (anyway: boolean) => moveApply(cur.target.root, cur.target.path, cur.to, { ...(p.to.root !== cur.target.root ? { toRoot: p.to.root } : {}), binding: p.binding.token, ...ticks, ...(anyway ? { anyway } : {}) });
    let r: ipc.MoveApplyJson | ipc.FileRefusal;
    try {
      r = await call(false);
      if (isFileRefusal(r) && r.error === "busy" && r.sessions?.length) {
        const go = await on.confirm({ title: t("files.busy.title"), body: <BusyBody sessions={r.sessions} />, ok: t("files.busy.anyway") });
        if (run !== planRun.current) return;
        if (!go) return setPlan({ ...cur, check: null, apply: null });
        r = await call(true);
      }
    } catch {
      if (run === planRun.current) setPlan({ ...cur, check: null, apply: { failed: t("files.movePlan.applyUnavailable") } });
      return;
    }
    // Closed (or replaced) while it ran: a refusal changed nothing and needs no panel; a success is still kept below.
    const shown = run === planRun.current;
    if (isFileRefusal(r)) {
      if (!shown) return;
      const apply: MoveApply = r.error === "stale-plan" ? { stale: r.changed ?? [] } : { failed: t("files.movePlan.applyFailed", { message: refusalText(r) }) };
      return setPlan({ ...cur, check: null, apply });
    }
    const done = r;
    const label = t("files.toast.moved", { name: baseName(cur.target.path), to: cur.to });
    setLast({ entry: done.entry, label });
    if (shown) setPlan({ ...cur, check: null, apply: { done } });
    // No panel to show it: the same toast with Undo as every other write.
    else on.toast({ tone: "info", text: `${label} ${tp("files.movePlan.result.applied", done.applied?.length ?? 0)}.`, action: { label: t("files.undo"), run: () => void undo(done.entry) } });
    await refresh();
  };

  // Before Apply (R10): read the approved checks of every root the plan can touch, so the preview shows them word for word.
  const planNow = plan && typeof plan.state === "object" && "schema" in plan.state ? plan.state : null;
  const checksFor = planNow?.gate.apply && api.moveApply ? planNow.binding.hash : null;
  useEffect(() => {
    if (!planNow || !checksFor) return;
    const hash = checksFor;
    const roots = [...new Set([planNow.from.root, planNow.to.root, ...planNow.groups.flatMap((g) => [g.root, ...g.edits.map((e) => e.root)])])];
    const read = api.checks;
    let live = true;
    setApproved({ hash, state: "loading" });
    void (async (): Promise<ApprovedChecks> => {
      if (!read) return "failed";
      try {
        return await Promise.all(
          roots.map(async (root) => {
            const r = await read(root);
            if (!r || isFileRefusal(r) || !Array.isArray(r.approved)) throw new Error("unreadable");
            return { root, commands: r.approved.map((c) => c.command).filter((c): c is string => typeof c === "string") };
          }),
        );
      } catch {
        return "failed";
      }
    })().then((state) => live && setApproved((a) => (a?.hash === hash ? { hash, state } : a)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checksFor]);

  const undoApply = async (entry: string) => {
    if (!(await undo(entry))) return;
    setPlan((c) => (c?.apply && typeof c.apply === "object" && "done" in c.apply && c.apply.done.entry === entry ? { ...c, apply: { ...c.apply, undone: true } } : c));
  };

  const findUsages = async (x: Target) => {
    const run = ++usageRun.current;
    setUsage({ target: x, state: "loading" });
    const state = await lookup(x);
    if (run === usageRun.current) setUsage({ target: x, state });
  };

  /** Safe delete (3.2): the confirmation shows what still refers to the target; the person can still go ahead. */
  const remove = async (x: Target) => {
    const found = await lookup(x);
    const name = baseName(x.path);
    const plain = t(isDir(x.entry ?? { kind: "file" }) ? "files.delete.bodyFolder" : "files.delete.bodyFile", { name });
    const warned = "failed" in found ? false : hasUsages(found);
    const body: ReactNode = "failed" in found ? (
      <div className="space-y-2 text-[12.5px]" data-delete-usages-failed="">
        <p className="text-ac-warn-text">{t("files.delete.checkFailed", { message: found.failed })}</p>
        <p>{plain}</p>
      </div>
    ) : warned ? (
      <UsagesConfirmBody name={name} u={found} />
    ) : (
      plain
    );
    const ok = await on.confirm({ title: t("files.delete.title"), body, ok: t(warned ? "files.delete.okAnyway" : "files.delete.ok"), danger: true });
    if (!ok) return;
    await write(t("files.toast.deleted", { name }), (anyway) => api.remove(x.root, x.path, anyway), [[x.root, parentOf(x.path)]]);
  };

  const openWith = async (x: Target, target: ipc.FileOpenTarget) => {
    setMenu(null);
    try {
      const r = await api.open(x.root, x.path, target);
      if (isFileRefusal(r)) on.toast({ tone: "alert", text: refusalText(r) });
    } catch (e) {
      on.toast({ tone: "alert", text: t("files.toast.failed", { message: e instanceof Error ? e.message.split("\n")[0]! : String(e) }) });
    }
  };

  const runFind = async () => {
    const q = find.query.trim();
    if (!q) return;
    const sel = selected ? split(selected) : null;
    const selEntry = sel ? entryAt(sel[0], sel[1]) : null;
    const selFolder = sel ? (selEntry && isDir(selEntry) ? sel[1] : parentOf(sel[1])) : "";
    const where: [string, string | undefined][] = find.where === "project" ? rootList.map((r) => [r, undefined]) : find.where === "repository" ? [[sel?.[0] ?? rootList[0]!, undefined]] : [[sel?.[0] ?? rootList[0]!, selFolder || undefined]];
    setSearching(true);
    const out: Found = { hits: [], truncated: 0, complete: true, timedOut: false, secret: 0, failed: [] };
    await Promise.all(
      where.map(async ([root, path]) => {
        try {
          const r = await api.search(root, q, find.mode, { path, includeIgnored: find.includeIgnored, caseSensitive: find.caseSensitive });
          if (isFileRefusal(r)) return void out.failed.push(refusalText(r));
          out.hits.push(...r.hits);
          out.truncated += r.truncated;
          out.complete &&= r.complete;
          out.timedOut ||= r.timedOut;
          out.secret += r.skipped.secret;
        } catch (e) {
          out.failed.push(e instanceof Error ? e.message.split("\n")[0]! : String(e));
        }
      }),
    );
    setSearching(false);
    setFound(out);
  };

  const entryAt = (root: string, path: string): ipc.FileEntry | null => {
    const l = listing.get(keyOf(root, parentOf(path)));
    return l && l !== "loading" && !isFileRefusal(l) ? (l.entries.find((e) => e.path === path) ?? null) : null;
  };

  const menuItems = (x: Target): MenuItem[] => {
    const folder = x.kind === "root" || (x.entry ? isDir(x.entry) : false);
    const editors = targets.filter((g) => g.installed && g.kind === "editor");
    const finder = targets.find((g) => g.target === "finder");
    const items: MenuItem[] = [];
    if (!folder) items.push({ id: "open", label: t("files.menu.open"), icon: <File />, onClick: () => (setMenu(null), on.openFile(x.root, x.path)) });
    if (folder) {
      items.push({ id: "session", label: t("files.menu.newSession"), icon: <MessageSquarePlus />, onClick: () => (setMenu(null), on.newSessionHere(absolute(x.root, x.path))) });
      items.push({ id: "terminal", label: t("files.menu.terminal"), icon: <SquareTerminal />, onClick: () => void openWith(x, "terminal") });
    }
    items.push({ id: "open-in", label: t("files.menu.openIn"), icon: <ExternalLink />, sub: true, active: !!menu?.sub, disabled: !editors.length, why: editors.length ? undefined : t("files.menu.noEditor"), onClick: () => setMenu((m) => m && { ...m, sub: !m.sub }), onHover: () => setMenu((m) => m && { ...m, sub: true }), onKeyOpen: () => setMenu((m) => m && { ...m, sub: true }) });
    items.push({ id: "reveal", label: t("files.menu.reveal", { app: finder?.label ?? t("files.menu.fileManager") }), icon: <FolderOpen />, onClick: () => void openWith(x, "finder") });
    items.push({ id: "copy", label: t("files.menu.copyPath"), icon: <ClipboardCopy />, onClick: () => (setMenu(null), on.copy(absolute(x.root, x.path))) });
    if (folder) {
      items.push({ divider: true, label: "" });
      items.push({ id: "new-file", label: t("files.menu.newFile"), icon: <FilePlus />, onClick: () => startEdit({ mode: "new-file", root: x.root, parent: x.path }) });
      items.push({ id: "new-folder", label: t("files.menu.newFolder"), icon: <FolderPlus />, onClick: () => startEdit({ mode: "new-folder", root: x.root, parent: x.path }) });
      items.push({ id: "find", label: t(x.kind === "root" ? "files.menu.findRepository" : "files.menu.findFolder"), icon: <Search />, onClick: () => (setMenu(null), setSelected(keyOf(x.root, x.path)), setFind((f) => ({ ...f, where: x.kind === "root" ? "repository" : "folder" })), setFindOpen(true)) });
    }
    if (x.kind !== "root") {
      items.push({ divider: true, label: "" });
      items.push({ id: "usages", label: t("files.menu.usages"), icon: <Telescope />, onClick: () => (setMenu(null), void findUsages(x)) });
      items.push({ id: "duplicate", label: t("files.menu.duplicate"), icon: <Copy />, onClick: () => (setMenu(null), void write(t("files.toast.duplicated", { name: baseName(x.path) }), (anyway) => api.duplicate(x.root, x.path, anyway), [[x.root, parentOf(x.path)]])) });
      items.push({ id: "rename", label: t("files.menu.rename"), icon: <Pencil />, onClick: () => startEdit({ mode: "rename", root: x.root, path: x.path, kind: x.entry?.kind ?? "file" }) });
      items.push({ id: "move", label: t("files.menu.move"), icon: <FolderInput />, onClick: () => startEdit({ mode: "move", root: x.root, path: x.path, kind: x.entry?.kind ?? "file" }) });
      items.push({ id: "move-plan", label: t("files.menu.movePlan"), icon: <FolderInput />, onClick: () => startEdit({ mode: "plan", root: x.root, path: x.path, kind: x.entry?.kind ?? "file" }) });
      items.push({ id: "delete", label: t("files.menu.delete"), icon: <Trash2 />, danger: true, onClick: () => (setMenu(null), void remove(x)) });
    }
    return items;
  };

  const openMenu = (target: Target, x: number, y: number) => {
    const r = host.current?.getBoundingClientRect();
    setMenu({ target, x: x - (r?.left ?? 0), y: y - (r?.top ?? 0) });
  };

  const dragged = useRef<Target | null>(null);
  const dropProps = (root: string, folder: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!dragged.current) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const from = dragged.current;
      dragged.current = null;
      if (from) void moveInto(from, root, folder);
    },
  });

  const rows: ReactNode[] = [];
  const nameField = (key: string, depth: number, initial: string, label: string) => <NameField key={key} depth={depth} initial={initial} label={label} onDone={submitEdit} onCancel={() => setEdit(null)} />;
  const walk = (root: string, path: string, depth: number) => {
    const l = listing.get(keyOf(root, path));
    if (edit && (edit.mode === "new-file" || edit.mode === "new-folder") && edit.root === root && edit.parent === path) rows.push(nameField(`new:${root}:${path}`, depth, "", t(edit.mode === "new-file" ? "files.field.newFile" : "files.field.newFolder")));
    if (!l || l === "loading") return void rows.push(<Note key={`l:${root}:${path}`} depth={depth} text={t("files.loading")} />);
    if (isFileRefusal(l)) return void rows.push(<Note key={`e:${root}:${path}`} depth={depth} text={refusalText(l)} tone="alert" />);
    for (const e of l.entries) {
      const k = keyOf(root, e.path);
      const dir = isDir(e) && !e.checkout;
      const target: Target = { root, path: e.path, kind: e.kind, entry: e };
      if (edit?.mode === "rename" && edit.root === root && edit.path === e.path) {
        rows.push(nameField(`rename:${k}`, depth, e.name, t("files.field.rename")));
        continue;
      }
      rows.push(
        <Row
          key={k}
          depth={depth}
          entry={e}
          open={open.has(k)}
          selected={selected === k}
          onClick={() => (setSelected(k), dir ? toggleFolder(root, e.path) : e.kind === "file" || (e.kind === "link" && e.link?.inside && e.link.to === "file") ? on.openFile(root, e.path) : undefined)}
          onMenu={(x, y) => (setSelected(k), openMenu(target, x, y))}
          drag={{ draggable: true, onDragStart: (ev: DragEvent) => ((dragged.current = target), ev.dataTransfer?.setData("text/plain", e.path)), onDragEnd: () => (dragged.current = null), ...(dir ? dropProps(root, e.path) : {}) }}
        />,
      );
      if (edit?.mode === "move" && edit.root === root && edit.path === e.path) rows.push(nameField(`move:${k}`, depth + 1, parentOf(e.path), t("files.field.move", { root: baseName(root) })));
      if (edit?.mode === "plan" && edit.root === root && edit.path === e.path) rows.push(nameField(`plan:${k}`, depth + 1, e.path, t("files.field.movePlan", { root: baseName(root) })));
      if (dir && open.has(k)) walk(root, e.path, depth + 1);
    }
    if (l.truncated) rows.push(<Note key={`t:${root}:${path}`} depth={depth} text={tp("files.truncated", l.truncated)} />);
  };
  for (const root of shown) {
    if (missing.includes(root)) {
      rows.push(<RootRow key={`root:${root}`} root={root} open={false} missing selected={false} onClick={() => {}} onMenu={() => {}} drop={{}} />);
      rows.push(<Note key={`m:${root}`} depth={0} text={t("files.roots.missing")} tone="alert" />);
      continue;
    }
    const target: Target = { root, path: "", kind: "root" };
    const k = keyOf(root, "");
    rows.push(<RootRow key={`root:${root}`} root={root} open={!closedRoots.has(root)} selected={selected === k} onClick={() => (setSelected(k), toggleFolder(root, ""))} onMenu={(x, y) => (setSelected(k), openMenu(target, x, y))} drop={dropProps(root, "")} />);
    if (!closedRoots.has(root)) walk(root, "", 1);
  }

  return (
    <aside aria-label={t("files.window")} data-files-window="" className="relative flex w-[300px] shrink-0 flex-col overflow-hidden bg-ac-panel" ref={host}>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-ac-line px-3">
        <span className="text-[12px] font-semibold text-ac-text">{t("files.window")}</span>
        <span className="ml-auto flex items-center">
          <IconButton label={last ? t("files.undoWhat", { what: last.label }) : t("files.undo")} className="size-7 disabled:opacity-70" disabled={!last} onClick={() => last && void undo(last.entry)}>
            <Undo2 />
          </IconButton>
          <IconButton label={t("files.find.toggle")} aria-pressed={findOpen} active={findOpen} className="size-7" onClick={() => setFindOpen((v) => !v)}>
            <Search />
          </IconButton>
          <IconButton label={t("files.refresh")} className="size-7" onClick={() => void refresh()}>
            <RefreshCw />
          </IconButton>
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 px-3 pt-2">
        <ScopeChip scope={scope} onScope={onScope} />
      </div>
      {findOpen && <FindForm find={find} setFind={setFind} onRun={() => void runFind()} searching={searching} />}
      {findOpen && found && <FindResults found={found} roots={rootList} onOpen={on.openFile} onClear={() => setFound(null)} />}
      {plan ? (
        <MovePreviewView name={baseName(plan.target.path)} to={plan.to} state={plan.state} check={plan.check} apply={plan.apply ?? null} approved={planNow && approved?.hash === planNow.binding.hash ? approved.state : null} onApply={api.moveApply ? (ticks) => void applyPlan(ticks) : undefined} onUndo={(entry) => void undoApply(entry)} onCheck={() => void checkPlan()} onRenew={() => void previewMove(plan.target, plan.to)} onOpen={on.openFile} onClose={() => (planRun.current++, setPlan(null))} />
      ) : usage ? (
        <UsagesView name={baseName(usage.target.path)} state={usage.state} onOpen={on.openFile} onClose={() => (usageRun.current++, setUsage(null))} />
      ) : (
        <div role="tree" aria-label={t("files.tree")} className="min-h-0 flex-1 overflow-y-auto py-1">
          {roots === null ? <Note depth={0} text={t("files.roots.loading")} /> : shown.length === 0 ? <p className="px-3 py-4 text-[12px] leading-snug text-ac-muted">{t("files.roots.none")}</p> : rows}
        </div>
      )}
      {conflict && <ConflictView r={conflict} onRetry={() => void undo(conflict.entry, true)} onClose={() => setConflict(null)} />}
      {menu && (
        <Anchored className="absolute z-50 flex items-start gap-1" style={{ left: Math.max(4, Math.min(menu.x, 300 - 236)), top: menu.y }} onClose={() => setMenu(null)}>
          <Menu label={t("files.menu.label")} width={232} autoFocus items={menuItems(menu.target)} />
          {menu.sub && (
            <Menu
              label={t("files.menu.openIn")}
              width={200}
              onBack={() => setMenu((m) => m && { ...m, sub: false })}
              items={targets.filter((g) => g.installed && g.kind === "editor").map((g) => ({ id: g.target, label: g.label, onClick: () => void openWith(menu.target, g.target as ipc.FileOpenTarget) }))}
            />
          )}
        </Anchored>
      )}
    </aside>
  );
}

function BusyBody({ sessions }: { sessions: string[] }) {
  return (
    <div className="space-y-2 text-[12.5px]">
      <p>{tp("files.busy.body", sessions.length)}</p>
      <ul className="list-disc pl-5 font-ac-mono text-[12px]">
        {sessions.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      <p className="text-ac-muted">{t("files.busy.wait")}</p>
    </div>
  );
}

function ScopeChip({ scope, onScope }: { scope: TreeScope; onScope?: (k: TreeScope["kind"]) => void }) {
  const text = scope.kind === "session" ? t("files.scope.session", { title: scope.title }) : scope.name ? t("files.scope.stored", { name: scope.name }) : t("files.scope.project");
  const why = scope.kind === "session" ? t("files.scope.sessionWhy") : scope.name ? t("files.scope.storedWhy") : t("files.scope.projectWhy");
  return (
    <button
      type="button"
      data-scope-chip={scope.kind}
      title={onScope ? `${why} · ${t("files.scope.switch")}` : why}
      disabled={!onScope}
      onClick={onScope && (() => onScope(scope.kind === "session" ? "project" : "session"))}
      className={cn("inline-flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-ac-line2 px-2 text-[11.5px] text-ac-soft", onScope ? "hover:bg-ac-raise" : "cursor-default")}
    >
      <FolderGit2 className="size-3 shrink-0 text-ac-muted" aria-hidden />
      <span className="truncate">{text}</span>
    </button>
  );
}

function Indent({ depth }: { depth: number }) {
  return <span aria-hidden className="shrink-0" style={{ width: depth * 12 }} />;
}

function Note({ depth, text, tone }: { depth: number; text: string; tone?: "alert" }) {
  return (
    <div className={cn("flex h-6 items-center px-2 text-[11.5px]", tone ? "text-ac-alert-text" : "text-ac-muted")}>
      <Indent depth={depth + 1} />
      <span className="truncate" title={text}>
        {text}
      </span>
    </div>
  );
}

function RootRow({ root, open, missing, selected, onClick, onMenu, drop }: { root: string; open: boolean; missing?: boolean; selected: boolean; onClick: () => void; onMenu: (x: number, y: number) => void; drop: object }) {
  return (
    <div
      role="treeitem"
      aria-level={1}
      aria-expanded={missing ? undefined : open}
      aria-selected={selected}
      aria-disabled={missing || undefined}
      tabIndex={0}
      data-root={root}
      data-missing={missing ? "" : undefined}
      title={root}
      onClick={onClick}
      onKeyDown={rowKeys(onClick, onMenu)}
      onContextMenu={(e) => (e.preventDefault(), onMenu(e.clientX, e.clientY))}
      {...drop}
      className={cn("mx-1 flex h-7 cursor-default items-center gap-1 rounded-md px-1.5 text-[12.5px] font-medium text-ac-text outline-none focus-visible:ring-1 focus-visible:ring-ac-brand-line", selected ? "bg-ac-raise" : "hover:bg-ac-raise")}
    >
      {open ? <ChevronDown className="size-3.5 shrink-0 text-ac-muted" /> : <ChevronRight className="size-3.5 shrink-0 text-ac-muted" />}
      <FolderGit2 className="size-3.5 shrink-0 text-ac-muted" aria-hidden />
      <span className={cn("truncate", missing && "text-ac-muted line-through")}>{baseName(root)}</span>
    </div>
  );
}

/** Enter opens, the menu key or Shift+F10 opens the menu at the row. */
function rowKeys(onClick: () => void, onMenu: (x: number, y: number) => void) {
  return (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") return void (e.preventDefault(), onClick());
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      onMenu(r.left + 24, r.bottom);
    }
  };
}

function Row({ depth, entry: e, open, selected, onClick, onMenu, drag }: { depth: number; entry: ipc.FileEntry; open: boolean; selected: boolean; onClick: () => void; onMenu: (x: number, y: number) => void; drag: object }) {
  const dir = isDir(e) && !e.checkout;
  const outside = e.kind === "link" && e.link && !e.link.inside;
  const why = e.checkout ? t("files.row.checkout") : outside ? t("files.row.linkOut") : e.secret ? t("files.row.secret") : e.ignored ? t("files.row.ignored") : e.git ? t(GIT_WORD[e.git]) : e.changes ? t("files.git.changesBelow") : undefined;
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={dir ? open : undefined}
      aria-selected={selected}
      tabIndex={0}
      data-path={e.path}
      data-git={e.git ?? (e.changes ? "changes" : e.ignored ? "ignored" : undefined)}
      title={why ? `${e.path} · ${why}` : e.path}
      onClick={onClick}
      onKeyDown={rowKeys(onClick, onMenu)}
      onContextMenu={(ev) => (ev.preventDefault(), onMenu(ev.clientX, ev.clientY))}
      {...drag}
      className={cn("mx-1 flex h-6 cursor-default items-center gap-1 rounded-md px-1.5 text-[12.5px] outline-none focus-visible:ring-1 focus-visible:ring-ac-brand-line", selected ? "bg-ac-raise" : "hover:bg-ac-raise", outside && "opacity-70")}
    >
      <Indent depth={depth - 1} />
      {dir ? open ? <ChevronDown className="size-3.5 shrink-0 text-ac-muted" /> : <ChevronRight className="size-3.5 shrink-0 text-ac-muted" /> : <span aria-hidden className="w-3.5 shrink-0" />}
      {e.checkout ? <FolderGit2 className="size-3.5 shrink-0 text-ac-muted" aria-hidden /> : e.kind === "link" ? <Link2 className="size-3.5 shrink-0 text-ac-muted" aria-hidden /> : dir ? open ? <FolderOpen className="size-3.5 shrink-0 text-ac-muted" aria-hidden /> : <Folder className="size-3.5 shrink-0 text-ac-muted" aria-hidden /> : <File className="size-3.5 shrink-0 text-ac-muted" aria-hidden />}
      <span className={cn("truncate", gitTone(e), e.hidden && !e.git && "opacity-70")}>{e.name}</span>
    </div>
  );
}

function NameField({ depth, initial, label, onDone, onCancel }: { depth: number; initial: string; label: string; onDone: (v: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  const done = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    // A rename selects the name without its extension, as a file manager does.
    const dot = initial.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  const finish = (ok: boolean) => {
    if (done.current) return;
    done.current = true;
    if (ok && v !== initial) onDone(v);
    else onCancel();
  };
  return (
    <div className="mx-1 flex h-7 items-center gap-1 px-1.5">
      <Indent depth={depth} />
      <TextInput ref={ref} aria-label={label} placeholder={label} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => (e.key === "Enter" ? (e.preventDefault(), finish(true)) : e.key === "Escape" ? (e.preventDefault(), e.stopPropagation(), finish(false)) : undefined)} onBlur={() => finish(true)} className="h-6 flex-1 text-[12px]" />
    </div>
  );
}

function FindForm({ find, setFind, onRun, searching }: { find: Find; setFind: (f: (x: Find) => Find) => void; onRun: () => void; searching: boolean }) {
  return (
    <form
      role="search"
      aria-label={t("files.find.label")}
      className="flex shrink-0 flex-col gap-1.5 border-b border-ac-line px-3 pb-2 pt-2"
      onSubmit={(e) => (e.preventDefault(), onRun())}
    >
      <div className="flex items-center gap-1">
        <TextInput aria-label={t("files.find.query")} placeholder={t(placeholderKey(find.mode))} value={find.query} onChange={(e) => setFind((f) => ({ ...f, query: e.target.value }))} className="flex-1" mono={find.mode === "regex"} autoFocus />
        <Button type="submit" size="sm" variant="ghost" disabled={searching || !find.query.trim()}>
          {searching ? t("files.find.running") : t("files.find.run")}
        </Button>
      </div>
      <Segmented label={t("files.find.mode")} size="xs" fill value={find.mode} onChange={(mode) => setFind((f) => ({ ...f, mode }))} options={[{ value: "name", label: t("files.find.name") }, { value: "text", label: t("files.find.text") }, { value: "regex", label: t("files.find.regex") }]} />
      <Segmented label={t("files.find.where")} size="xs" fill value={find.where} onChange={(where) => setFind((f) => ({ ...f, where }))} options={[{ value: "folder", label: t("files.find.folder") }, { value: "repository", label: t("files.find.repository") }, { value: "project", label: t("files.find.project") }]} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ac-soft">
        <CheckBox size={14} checked={find.caseSensitive} onChange={() => setFind((f) => ({ ...f, caseSensitive: !f.caseSensitive }))}>
          {t("files.find.case")}
        </CheckBox>
        <CheckBox size={14} checked={find.includeIgnored} onChange={() => setFind((f) => ({ ...f, includeIgnored: !f.includeIgnored }))}>
          {t("files.find.ignored")}
        </CheckBox>
      </div>
    </form>
  );
}

function FindResults({ found, roots, onOpen, onClear }: { found: Found; roots: string[]; onOpen: (root: string, path: string) => void; onClear: () => void }) {
  const many = roots.length > 1;
  return (
    <section aria-label={t("files.find.results")} className="flex max-h-[45%] shrink-0 flex-col border-b border-ac-line">
      <div className="flex items-center gap-1 px-3 pt-1.5 text-[11.5px] text-ac-muted">
        <span role="status" className="min-w-0 flex-1">
          {tp("files.find.hits", found.hits.length)}
          {found.truncated > 0 && ` · ${found.complete ? tp("files.find.more", found.truncated) : tp("files.find.moreAtLeast", found.truncated)}`}
          {found.timedOut && ` · ${t("files.find.timedOut")}`}
          {found.secret > 0 && ` · ${tp("files.find.secret", found.secret)}`}
        </span>
        <IconButton label={t("files.find.clear")} className="size-6" onClick={onClear}>
          <X />
        </IconButton>
      </div>
      {found.failed.map((m, i) => (
        <p key={i} className="px-3 text-[11.5px] text-ac-alert-text">
          {m}
        </p>
      ))}
      <ul className="min-h-0 overflow-y-auto px-1 pb-1">
        {found.hits.map((h, i) => (
          <li key={`${h.root}:${h.path}:${h.line ?? 0}:${i}`}>
            <button type="button" onClick={() => onOpen(h.root, h.path)} title={absolute(h.root, h.path)} className="flex w-full min-w-0 flex-col rounded-md px-2 py-1 text-left hover:bg-ac-raise">
              <span className="truncate text-[12px] text-ac-text">
                {many && <span className="text-ac-muted">{baseName(h.root)} · </span>}
                {h.path}
                {h.line ? <span className="text-ac-muted">:{h.line}</span> : null}
              </span>
              {h.preview && <span className="truncate font-ac-mono text-[11px] text-ac-muted">{h.preview}</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Undo left something as it was (AC3): what came back, what changed since and stays, and a second try. */
function ConflictView({ r, onRetry, onClose }: { r: ipc.FileUndoJson; onRetry: () => void; onClose: () => void }) {
  return (
    <section role="alertdialog" aria-label={t("files.conflict.title")} data-conflict-view="" className="shrink-0 border-t border-ac-line bg-ac-warn-tint px-3 py-2 text-[12px] text-ac-text">
      <div className="flex items-center gap-1">
        <span className="flex-1 font-semibold">{t("files.conflict.title")}</span>
        <IconButton label={t("files.conflict.close")} className="size-6" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      <p className="mt-0.5 text-ac-soft">{t("files.conflict.body")}</p>
      {r.restored.length > 0 && (
        <>
          <p className="mt-1.5 text-[11.5px] font-medium text-ac-muted">{tp("files.conflict.restored", r.restored.length)}</p>
          <ul className="font-ac-mono text-[11.5px]">
            {r.restored.map((x) => (
              <li key={`${x.root}:${x.path}`} className="truncate" title={x.path}>
                {x.path}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="mt-1.5 text-[11.5px] font-medium text-ac-muted">{tp("files.conflict.kept", r.conflicts.length)}</p>
      <ul className="space-y-0.5">
        {r.conflicts.map((c) => (
          <li key={`${c.root}:${c.path}:${c.item}`} data-conflict={c.path}>
            <span className="font-ac-mono text-[11.5px]">{c.path}</span> <span className="text-ac-soft">— {c.reason}</span>
            {c.changed?.length ? <div className="truncate pl-3 font-ac-mono text-[11px] text-ac-muted">{c.changed.join(", ")}</div> : null}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex gap-1.5">
        <Button size="sm" variant="ghost" onClick={onRetry}>
          {t("files.conflict.retry")}
        </Button>
      </div>
    </section>
  );
}
