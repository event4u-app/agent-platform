/**
 * The project tree (road-to-a-project-tree-that-keeps-its-references 1.2, 1.4, 1.5, 2.2, 2.3): roots,
 * lazy folders, git colours, the scope chip, refresh that reconciles, the find form with its truncation
 * count, root and folder actions, file actions with their confirmations, R5's busy refusal, undo and the
 * conflict view. The file service is a fake that answers in the CLI's JSON shapes (docs/contracts/files.md).
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { setLangForTests } from "../i18n/index.js";
import type { FileEntry, FileRefusal, FilesListJson, FileSearchJson, FileUndoJson, FileWriteJson, UsagesResult, WorktreesJson } from "../ipc.js";
import { FilesWindow, absolute, gitTone, refusalText, writeNotes, type FilesApi, type FilesWindowProps } from "./files-tree.js";
import { FilesSlot, projectRoots } from "./adapter/files.js";
import type { OpenTarget } from "./settings.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const ROOT = "/code/app";
const LIB = "/code/lib";
const ent = (path: string, kind: FileEntry["kind"] = "file", over: Partial<FileEntry> = {}): FileEntry => ({ name: path.split("/").pop()!, path, kind, size: 1, mtimeMs: 0, hidden: false, ...over });
const listing = (root: string, path: string, entries: FileEntry[], truncated = 0): FilesListJson => ({ schema: 1, root, path, entries, total: entries.length + truncated, truncated, git: true });
const wrote = (op: FileWriteJson["op"], path: string): FileWriteJson => ({ ok: true, op, entry: `e-${op}`, items: [{ root: ROOT, path }] });
const searchJson = (over: Partial<FileSearchJson> = {}): FileSearchJson => ({ schema: 1, mode: "text", query: "q", hits: [], truncated: 0, complete: true, timedOut: false, scannedFiles: 10, skipped: { secret: 0, binary: 0, large: 0, dirs: 0 }, ...over });

/** A tree on disk as listings by folder; `api` answers from it and records every call. */
function fakeApi(tree: Record<string, FileEntry[]>, over: Partial<FilesApi> = {}) {
  const api: FilesApi = {
    list: vi.fn(async (root: string, path = "") => {
      const k = `${root}:${path}`;
      return tree[k] ? listing(root, path, tree[k]) : ({ ok: false, error: "missing", message: `nothing at ${path}` } satisfies FileRefusal);
    }),
    search: vi.fn(async () => searchJson()),
    create: vi.fn(async (kind: "new-file" | "new-folder", _root: string, path: string) => wrote(kind, path)),
    duplicate: vi.fn(async (_r: string, path: string) => wrote("duplicate", path)),
    rename: vi.fn(async (_r: string, path: string) => wrote("rename", path)),
    move: vi.fn(async (_r: string, path: string) => wrote("move", path)),
    remove: vi.fn(async (_r: string, path: string) => wrote("delete", path)),
    undo: vi.fn(async (): Promise<FileUndoJson> => ({ ok: true, entry: "e", op: "delete", state: "undone", restored: [{ root: ROOT, path: "a.txt" }], conflicts: [] })),
    open: vi.fn(async (_r: string, path: string, target: string) => ({ ok: true as const, target, path })),
    usages: vi.fn(async (root: string, path: string): Promise<UsagesResult> => ({ schema: 1, target: { root, path, kind: "file", files: 1, fqcns: [] }, roots: [{ root, state: "searched" }], refs: [], unresolved: [], counts: { exact: 0, loose: 0, persisted: 0, unresolved: 0 }, truncated: 0, complete: true, timedOut: false, scannedFiles: 3 })),
    movePlan: vi.fn(async () => ({ ok: false, error: "failed", message: "not used here" }) satisfies FileRefusal),
    ...over,
  };
  return api;
}

const TREE: Record<string, FileEntry[]> = {
  [`${ROOT}:`]: [ent("src", "dir", { changes: true }), ent("vendor", "dir", { ignored: true }), ent("other", "dir", { checkout: true }), ent("a.txt", "file", { git: "modified" }), ent("new.ts", "file", { git: "untracked" })],
  [`${ROOT}:src`]: [ent("src/b.ts")],
  [`${LIB}:`]: [ent("lib.ts")],
};
const TARGETS: OpenTarget[] = [
  { target: "vscode", label: "VS Code", kind: "editor", installed: true },
  { target: "phpstorm", label: "PhpStorm", kind: "editor", installed: false },
  { target: "finder", label: "Finder", kind: "files", installed: true },
];

function setup(over: Partial<FilesWindowProps> = {}, api = fakeApi(TREE)) {
  const on = {
    openFile: vi.fn(),
    newSessionHere: vi.fn(),
    copy: vi.fn(),
    confirm: vi.fn(async (_req: { title: string; body: ReactNode; ok: string; danger?: boolean }) => true),
    toast: vi.fn(),
  };
  const props: FilesWindowProps = { roots: [ROOT], scope: { kind: "project" }, api, targets: TARGETS, on, pollMs: 0, ...over };
  const view = render(<FilesWindow {...props} />);
  return { api, on, view, rerender: (p: Partial<FilesWindowProps>) => view.rerender(<FilesWindow {...props} {...p} />) };
}

const row = (path: string) => document.querySelector<HTMLElement>(`[data-path="${path}"]`);
const rootRow = (root: string) => document.querySelector<HTMLElement>(`[data-root="${root}"]`)!;
const menuItem = (name: RegExp | string) => within(screen.getByRole("menu", { name: "File actions" })).getByRole("menuitem", { name });

describe("1.2 the tree", () => {
  it("shows each root with its entries; a folder's entries are read only when it opens", async () => {
    const { api } = setup({ roots: [ROOT, LIB] });
    await screen.findByText("a.txt");
    expect(rootRow(ROOT).textContent).toBe("app");
    expect(rootRow(ROOT).title).toBe(ROOT);
    expect(await screen.findByText("lib.ts")).toBeTruthy();
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(row("src/b.ts")).toBeNull();
    fireEvent.click(row("src")!);
    await screen.findByText("b.ts");
    expect(api.list).toHaveBeenLastCalledWith(ROOT, "src");
    expect(row("src")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps the service's order and colours names by their git mark", async () => {
    setup();
    await screen.findByText("a.txt");
    expect([...document.querySelectorAll("[data-path]")].map((e) => e.getAttribute("data-path"))).toEqual(["src", "vendor", "other", "a.txt", "new.ts"]);
    expect(row("a.txt")!.getAttribute("data-git")).toBe("modified");
    expect(row("a.txt")!.querySelector("span.truncate")!.className).toContain("text-ac-info-text");
    expect(row("new.ts")!.querySelector("span.truncate")!.className).toContain("text-ac-ok-text");
    expect(row("vendor")!.getAttribute("data-git")).toBe("ignored");
    expect(row("src")!.title).toContain("changes inside");
    // Another checkout is listed but not opened from here.
    expect(row("other")!.getAttribute("aria-expanded")).toBeNull();
    expect(gitTone({ git: "conflict" })).toBe("text-ac-alert-text");
  });

  it("the scope chip names the scope and switches it", async () => {
    const onScope = vi.fn();
    const { rerender } = setup({ scope: { kind: "session", title: "Event store" }, onScope });
    const chip = screen.getByRole("button", { name: /Session · Event store/ });
    fireEvent.click(chip);
    expect(onScope).toHaveBeenCalledWith("project");
    rerender({ scope: { kind: "project" }, onScope: undefined });
    expect((screen.getByRole("button", { name: /Project · main checkouts/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("no root known: says how one arrives; roots still being read: says so", () => {
    const { rerender } = setup({ roots: [] });
    expect(screen.getByText(/No repository or folder is known yet/)).toBeTruthy();
    rerender({ roots: null });
    expect(screen.getByText("Reading the repositories…")).toBeTruthy();
  });

  it("refresh reads every open folder again and closes one that is gone (a missed watch is reconciled)", async () => {
    const tree = { ...TREE };
    const api = fakeApi(tree);
    setup({}, api);
    await screen.findByText("a.txt");
    fireEvent.click(row("src")!);
    await screen.findByText("b.ts");
    delete tree[`${ROOT}:src`];
    tree[`${ROOT}:`] = TREE[`${ROOT}:`].filter((e) => e.path !== "src").concat(ent("added-later.md"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText("added-later.md");
    await waitFor(() => expect(row("src/b.ts")).toBeNull());
    expect(row("src")).toBeNull();
  });

  it("reads open folders again when the window gets focus", async () => {
    const { api } = setup();
    await screen.findByText("a.txt");
    const n = (api.list as ReturnType<typeof vi.fn>).mock.calls.length;
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect((api.list as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(n);
  });

  it("a folder whose listing is capped says how many it left out", async () => {
    const api = fakeApi({}, { list: vi.fn(async (root: string, path = "") => listing(root, path, [ent("one.txt")], 1999)) });
    setup({}, api);
    expect(await screen.findByText("1,999 more entries not listed")).toBeTruthy();
  });

  it("projectRoots: each main checkout and plain folder once, in natural order", () => {
    expect(projectRoots(["/c/app10", "/c/app2"], ["/c/app2/", "/c/Zeta", "/c/alpha"])).toEqual(["/c/alpha", "/c/app2", "/c/app10", "/c/Zeta"]);
    expect(absolute("/code/app", "src/x")).toBe("/code/app/src/x");
    expect(absolute("C:\\code\\app", "src/x")).toBe("C:\\code\\app\\src\\x");
  });
});

describe("1.2 verify: no running session still shows the roots", () => {
  it("project scope with no session: the repositories `worktrees --json` knows are the roots", async () => {
    const repos: WorktreesJson = [{ repository: LIB, verdicts: "unknown", worktrees: [] }, { repository: ROOT, verdicts: "unknown", worktrees: [] }];
    render(<FilesSlot scope={{ kind: "project" }} folders={[]} targets={TARGETS} openFile={vi.fn()} newSessionHere={vi.fn()} toast={vi.fn()} confirm={vi.fn(async () => true)} api={fakeApi(TREE)} repositories={async () => repos} />);
    await screen.findByText("a.txt");
    expect([...document.querySelectorAll("[data-root]")].map((e) => e.getAttribute("data-root"))).toEqual([ROOT, LIB]);
  });

  it("an older CLI without `worktrees`: the sessions' folders are still roots; a session scope shows its checkout only", async () => {
    const { rerender } = render(<FilesSlot scope={{ kind: "project" }} folders={[LIB]} targets={TARGETS} openFile={vi.fn()} newSessionHere={vi.fn()} toast={vi.fn()} confirm={vi.fn(async () => true)} api={fakeApi(TREE)} repositories={async () => Promise.reject(new Error("unknown command"))} />);
    await screen.findByText("lib.ts");
    rerender(<FilesSlot scope={{ kind: "session", key: "k", title: "Event store", cwd: ROOT }} folders={[LIB]} targets={TARGETS} openFile={vi.fn()} newSessionHere={vi.fn()} toast={vi.fn()} confirm={vi.fn(async () => true)} api={fakeApi(TREE)} repositories={async () => []} />);
    await screen.findByText("a.txt");
    expect([...document.querySelectorAll("[data-root]")].map((e) => e.getAttribute("data-root"))).toEqual([ROOT]);
  });
});

describe("1.3 opening a file", () => {
  it("a click on a file opens it (in the main tab, through openFile)", async () => {
    const { on } = setup();
    fireEvent.click(await screen.findByText("a.txt"));
    expect(on.openFile).toHaveBeenCalledWith(ROOT, "a.txt");
  });
});

describe("1.5 root and folder actions", () => {
  it("a root's menu: New session here, Terminal here, Open in…, Reveal, Copy path", async () => {
    const { api, on } = setup();
    await screen.findByText("a.txt");
    fireEvent.contextMenu(rootRow(ROOT), { clientX: 10, clientY: 10 });
    expect(within(screen.getByRole("menu", { name: "File actions" })).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["New session here", "Terminal here", "Open in…", "Reveal in Finder", "Copy path", "New file", "New folder", "Find in repository"]);
    fireEvent.click(menuItem("New session here"));
    expect(on.newSessionHere).toHaveBeenCalledWith(ROOT);
    fireEvent.contextMenu(row("src")!, { clientX: 10, clientY: 10 });
    fireEvent.click(menuItem("Terminal here"));
    await waitFor(() => expect(api.open).toHaveBeenCalledWith(ROOT, "src", "terminal"));
    fireEvent.contextMenu(row("src")!, { clientX: 10, clientY: 10 });
    fireEvent.click(menuItem("Copy path"));
    expect(on.copy).toHaveBeenCalledWith(`${ROOT}/src`);
    fireEvent.contextMenu(row("src")!, { clientX: 10, clientY: 10 });
    fireEvent.click(menuItem("Reveal in Finder"));
    await waitFor(() => expect(api.open).toHaveBeenCalledWith(ROOT, "src", "finder"));
    fireEvent.contextMenu(row("a.txt")!, { clientX: 10, clientY: 10 });
    fireEvent.click(menuItem("Open in…"));
    // Only installed editors are offered.
    const sub = screen.getByRole("menu", { name: "Open in…" });
    expect(within(sub).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["VS Code"]);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "VS Code" }));
    await waitFor(() => expect(api.open).toHaveBeenCalledWith(ROOT, "a.txt", "vscode"));
  });

  it("a file has no New session here or Terminal here; the root is never renamed, moved or deleted", async () => {
    setup();
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    const names = within(screen.getByRole("menu", { name: "File actions" })).getAllByRole("menuitem").map((b) => b.textContent);
    expect(names).not.toContain("New session here");
    expect(names).toEqual(expect.arrayContaining(["Open", "Duplicate", "Rename…", "Move to…", "Move to trash"]));
    fireEvent.keyDown(screen.getByRole("menu", { name: "File actions" }), { key: "Escape" });
    fireEvent.contextMenu(rootRow(ROOT), { clientX: 1, clientY: 1 });
    expect(within(screen.getByRole("menu", { name: "File actions" })).queryByRole("menuitem", { name: "Move to trash" })).toBeNull();
  });

  it("the menu opens from the keyboard too", async () => {
    setup();
    await screen.findByText("a.txt");
    fireEvent.keyDown(row("a.txt")!, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "File actions" })).toBeTruthy();
  });
});

describe("2.2 file actions", () => {
  it("New folder: a name field under the folder, then the service, then the folder is read again", async () => {
    const { api, on } = setup();
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("src")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("New folder"));
    const field = await screen.findByRole("textbox", { name: "Name of the new folder" });
    fireEvent.change(field, { target: { value: "models" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(api.create).toHaveBeenCalledWith("new-folder", ROOT, "src/models", false));
    await waitFor(() => expect(on.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "info", text: "Made the folder models." })));
    expect((api.list as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[1] === "src").length).toBeGreaterThanOrEqual(2);
  });

  it("Rename: the field holds the name; Escape leaves it as it was", async () => {
    const { api } = setup();
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Rename…"));
    const field = screen.getByRole("textbox", { name: "New name" }) as HTMLInputElement;
    expect(field.value).toBe("a.txt");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(api.rename).not.toHaveBeenCalled();
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Rename…"));
    const again = screen.getByRole("textbox", { name: "New name" });
    fireEvent.change(again, { target: { value: "b.txt" } });
    fireEvent.keyDown(again, { key: "Enter" });
    await waitFor(() => expect(api.rename).toHaveBeenCalledWith(ROOT, "a.txt", "b.txt", false));
  });

  it("Move to…: a folder of the same root; a drop onto another root asks first and moves there", async () => {
    const { api, on } = setup({ roots: [ROOT, LIB] });
    await screen.findByText("lib.ts");
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Move to…"));
    const field = screen.getByRole("textbox", { name: /Folder in app to move it to/ });
    fireEvent.change(field, { target: { value: "src/" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(api.move).toHaveBeenCalledWith(ROOT, "a.txt", "src", undefined, false));
    fireEvent.dragStart(row("new.ts")!);
    fireEvent.dragOver(rootRow(LIB));
    fireEvent.drop(rootRow(LIB));
    await waitFor(() => expect(on.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Move it?", ok: "Move" })));
    await waitFor(() => expect(api.move).toHaveBeenCalledWith(ROOT, "new.ts", "", LIB, false));
  });

  it("Delete asks first, goes to the trash, and the toast offers Undo", async () => {
    const { api, on } = setup();
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Move to trash"));
    await waitFor(() => expect(on.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Move to the trash?", ok: "Move to trash", danger: true })));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(ROOT, "a.txt", false));
    const toast = on.toast.mock.calls.map((c) => c[0]).find((x) => x.action);
    expect(toast.text).toBe("Moved a.txt to the trash.");
    expect(toast.action.label).toBe("Undo");
    await act(async () => toast.action.run());
    expect(api.undo).toHaveBeenCalledWith("e-delete");
  });

  it("declined at the confirmation: nothing is written", async () => {
    const { api, on } = setup();
    on.confirm.mockResolvedValueOnce(false);
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Move to trash"));
    await waitFor(() => expect(on.confirm).toHaveBeenCalled());
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("R5: a busy refusal names the sessions; going ahead repeats the call with --anyway", async () => {
    const busy: FileRefusal = { ok: false, error: "busy", message: "claude/work/abc is working in this checkout", sessions: ["claude/work/abc"] };
    const api = fakeApi(TREE, { duplicate: vi.fn(async (_r: string, path: string, anyway?: boolean) => (anyway ? wrote("duplicate", path) : busy)) });
    const { on } = setup({}, api);
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Duplicate"));
    await waitFor(() => expect(on.confirm).toHaveBeenCalled());
    const req = on.confirm.mock.calls[0]![0];
    expect(req.title).toBe("A session is working here");
    expect(req.ok).toBe("Go ahead anyway");
    const { container } = render(<>{req.body}</>);
    expect(container.textContent).toContain("claude/work/abc");
    await waitFor(() => expect(api.duplicate).toHaveBeenLastCalledWith(ROOT, "a.txt", true));
  });

  it("another refusal is said in the window's language from its code; nothing else happens", async () => {
    const api = fakeApi(TREE, { rename: vi.fn(async () => ({ ok: false, error: "exists", message: "b.txt exists; nothing is overwritten" }) as FileRefusal) });
    const { on } = setup({}, api);
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Rename…"));
    const field = screen.getByRole("textbox", { name: "New name" });
    fireEvent.change(field, { target: { value: "b.txt" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(on.toast).toHaveBeenCalledWith({ tone: "alert", text: "Something with that name is already there; nothing is overwritten." }));
    expect(on.confirm).not.toHaveBeenCalled();
  });
});

describe("changed since the first draft (security review)", () => {
  it("renaming a credentials file to an ordinary name: the `secret` refusal, translated (en, de)", async () => {
    const api = fakeApi(TREE, { rename: vi.fn(async () => ({ ok: false, error: "secret", message: ".env holds credentials" }) as FileRefusal) });
    const { on } = setup({}, api);
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Rename…"));
    const field = screen.getByRole("textbox", { name: "New name" });
    fireEvent.change(field, { target: { value: "notes.txt" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(on.toast).toHaveBeenCalledWith({ tone: "alert", text: expect.stringMatching(/^A credentials file keeps a credentials name/) }));
    setLangForTests("de");
    expect(refusalText({ error: "secret" })).toMatch(/^Eine Datei mit Zugangsdaten behält/);
    expect(refusalText({ error: "other-checkout", path: "vendor/pkg" })).toBe("vendor/pkg: Das ist oder enthält einen anderen Checkout (mit eigenem .git); öffne ihn als eigene Wurzel.");
    expect(refusalText({ error: "something-new" })).toBe("Der Dateidienst hat das abgelehnt (something-new).");
  });

  it("a folder holding a nested checkout cannot be deleted: `other-checkout` names the path", async () => {
    const api = fakeApi(TREE, { remove: vi.fn(async () => ({ ok: false, error: "other-checkout", message: "src holds src/pkg/.git", path: "src" }) as FileRefusal) });
    const { on } = setup({}, api);
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("src")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Move to trash"));
    await waitFor(() => expect(on.toast).toHaveBeenCalledWith({ tone: "alert", text: "src: That is, or holds, another checkout (its own .git); open it as its own root." }));
  });

  it("after a move or duplicate the toast says which relative links now point elsewhere and which hard links were made separate", async () => {
    const api = fakeApi(TREE, {
      move: vi.fn(async () => ({ ok: true, op: "move", entry: "e-move", items: [{ root: ROOT, path: "src", toRoot: LIB, to: "src", crossVolume: true, relinked: ["src/link-a", "src/link-b"], hardLinks: 1 }] }) as FileWriteJson),
      duplicate: vi.fn(async () => ({ ok: true, op: "duplicate", entry: "e-dup", items: [{ root: ROOT, path: "a.txt", to: "a copy.txt" }] }) as FileWriteJson),
    });
    const { on } = setup({ roots: [ROOT, LIB] }, api);
    await screen.findByText("lib.ts");
    fireEvent.dragStart(row("src")!);
    fireEvent.drop(rootRow(LIB));
    await waitFor(() => expect(api.move).toHaveBeenCalled());
    await waitFor(() => expect(on.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "info", text: "Moved src to lib. 2 relative links inside now point elsewhere: src/link-a, src/link-b. 1 file had other hard links; the copy is separate from them now." })));
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Duplicate"));
    await waitFor(() => expect(on.toast).toHaveBeenCalledWith(expect.objectContaining({ text: "Duplicated a.txt." })));
    expect(writeNotes({ ok: true, op: "duplicate", entry: "x", items: [{ root: ROOT, path: "l", relinked: ["l"] }] })).toEqual(["1 relative link inside now points elsewhere: l."]);
  });
});

describe("2.3 undo and the conflict view (AC3)", () => {
  it("Undo in the header undoes the last change; a conflict shows what came back and what stays, and a second try", async () => {
    const conflict: FileUndoJson = { ok: false, entry: "e-move", op: "move", state: "conflict", restored: [{ root: ROOT, path: "a.txt" }], conflicts: [{ item: 1, root: ROOT, path: "src", reason: "it changed since", changed: ["src/b.ts"] }] };
    const undo = vi.fn<FilesApi["undo"]>().mockResolvedValueOnce(conflict).mockResolvedValueOnce({ ...conflict, ok: true, state: "undone", restored: [{ root: ROOT, path: "src" }], conflicts: [] });
    const api = fakeApi(TREE, { undo });
    const { on } = setup({}, api);
    await screen.findByText("a.txt");
    const undoButton = screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
    expect(undoButton.disabled).toBe(true);
    fireEvent.dragStart(row("a.txt")!);
    fireEvent.drop(row("src")!);
    await waitFor(() => expect(api.move).toHaveBeenCalledWith(ROOT, "a.txt", "src", ROOT, false));
    const named = await screen.findByRole("button", { name: "Undo: Moved a.txt to src." });
    fireEvent.click(named);
    const view = await screen.findByRole("alertdialog", { name: "Undo left something as it is" });
    expect(view.textContent).toContain("1 item put back");
    expect(view.textContent).toContain("a.txt");
    expect(within(view).getByText("src").closest("[data-conflict]")!.textContent).toContain("it changed since");
    expect(view.textContent).toContain("src/b.ts");
    fireEvent.click(within(view).getByRole("button", { name: "Try the undo again" }));
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
    expect(undo).toHaveBeenLastCalledWith("e-move");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(on.toast).toHaveBeenCalledWith({ tone: "info", text: "Undone; the rest is back too." });
  });

  it("undo refused while a session works there asks first, then repeats with --anyway", async () => {
    const undo = vi.fn<FilesApi["undo"]>().mockResolvedValueOnce({ ok: false, error: "busy", message: "busy", sessions: ["codex/home/x"] }).mockResolvedValueOnce({ ok: true, entry: "e-delete", op: "delete", state: "undone", restored: [], conflicts: [] });
    const api = fakeApi(TREE, { undo });
    setup({}, api);
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("a.txt")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Move to trash"));
    await waitFor(() => expect(api.remove).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: /^Undo: / }));
    await waitFor(() => expect(undo).toHaveBeenLastCalledWith("e-delete", true));
  });
});

describe("1.4 find", () => {
  it("Project searches every root (one call each) and says how many it left out", async () => {
    const search = vi.fn<FilesApi["search"]>(async (root) => searchJson({ hits: [{ root, path: root === ROOT ? "src/b.ts" : "lib.ts", line: 3, column: 1, preview: "const needle = 1" }], truncated: root === ROOT ? 9950 : 0, skipped: { secret: 1, binary: 0, large: 0, dirs: 2 } }));
    const { on } = setup({ roots: [ROOT, LIB] }, fakeApi(TREE, { search }));
    await screen.findByText("lib.ts");
    fireEvent.click(screen.getByRole("button", { name: "Find in files" }));
    const form = screen.getByRole("search", { name: "Find" });
    fireEvent.click(within(form).getByRole("radio", { name: "Text" }));
    fireEvent.change(within(form).getByRole("textbox", { name: "Find" }), { target: { value: "needle" } });
    fireEvent.submit(form);
    const results = await screen.findByRole("region", { name: "Results" });
    expect(search).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenCalledWith(ROOT, "needle", "text", { path: undefined, includeIgnored: false, caseSensitive: false });
    expect(within(results).getByRole("status").textContent).toBe("2 hits · 9,950 more not shown · 2 credentials files skipped");
    fireEvent.click(within(results).getAllByRole("button").find((b) => b.textContent?.includes("src/b.ts"))!);
    expect(on.openFile).toHaveBeenCalledWith(ROOT, "src/b.ts");
  });

  it("Find in folder searches below that folder only, with the toggles; an incomplete count says at least", async () => {
    const search = vi.fn<FilesApi["search"]>(async () => searchJson({ truncated: 5, complete: false, timedOut: true }));
    setup({}, fakeApi(TREE, { search }));
    await screen.findByText("a.txt");
    fireEvent.contextMenu(row("src")!, { clientX: 1, clientY: 1 });
    fireEvent.click(menuItem("Find in folder"));
    const form = screen.getByRole("search", { name: "Find" });
    fireEvent.click(within(form).getByRole("radio", { name: "Regex" }));
    fireEvent.click(within(form).getByLabelText("Match case", { selector: "input" }));
    fireEvent.click(within(form).getByText("Ignored, vendor and build folders too"));
    fireEvent.change(within(form).getByRole("textbox", { name: "Find" }), { target: { value: "ne+dle" } });
    fireEvent.submit(form);
    await screen.findByRole("region", { name: "Results" });
    expect(search).toHaveBeenCalledWith(ROOT, "ne+dle", "regex", { path: "src", includeIgnored: true, caseSensitive: true });
    expect(screen.getByRole("status").textContent).toContain("at least 5 more not shown · stopped at the time limit");
  });
});

describe("German", () => {
  it("the window, its menu and its chip speak German", async () => {
    setLangForTests("de");
    setup({ scope: { kind: "session", title: "Event store" } });
    await screen.findByText("a.txt");
    expect(screen.getByRole("complementary", { name: "Dateien" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Sitzung · Event store/ })).toBeTruthy();
    fireEvent.contextMenu(rootRow(ROOT), { clientX: 1, clientY: 1 });
    expect(within(screen.getByRole("menu", { name: "Dateiaktionen" })).getByRole("menuitem", { name: "Neue Sitzung hier" })).toBeTruthy();
  });
});
