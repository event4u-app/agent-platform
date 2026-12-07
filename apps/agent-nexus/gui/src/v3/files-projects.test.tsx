/**
 * The tree on stored projects (road-to-projects-that-know-their-repositories J1, J2, J4, J14; sibling
 * road-to-a-project-tree-that-keeps-its-references R1, R2, R14): a stored project's members are the roots, main
 * first, a missing member shown and never listed; a folder in no project keeps the derived roots; New session here
 * goes through `project resolve`, and a refusal starts nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { setLangForTests } from "../i18n/index.js";
import { ProjectCliError, type FileEntry, type FilesListJson, type ProjectJson, type WorktreesJson } from "../ipc.js";
import type { FilesApi } from "./files-tree.js";
import { FilesSlot, storedRoots } from "./adapter/files.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const API = "/code/api";
const WEB = "/code/web";
const GONE = "/code/gone";
const ent = (path: string): FileEntry => ({ name: path.split("/").pop()!, path, kind: "file", size: 1, mtimeMs: 0, hidden: false });
const listing = (root: string, entries: FileEntry[]): FilesListJson => ({ schema: 1, root, path: "", entries, total: entries.length, truncated: 0, git: true });

function fakeApi(): FilesApi & { list: ReturnType<typeof vi.fn> } {
  const tree: Record<string, FileEntry[]> = { [API]: [ent("api.ts")], [WEB]: [ent("web.ts")] };
  const list = vi.fn(async (root: string) => listing(root, tree[root] ?? []));
  const nope = vi.fn(async () => {
    throw new Error("not in this test");
  });
  return { list, search: nope, create: nope, duplicate: nope, rename: nope, move: nope, remove: nope, undo: nope, open: nope } as never;
}

const SHOP: ProjectJson = {
  id: "p-1a2b3c4d",
  name: "Shop",
  revision: 3,
  pinned: false,
  archived: false,
  order: 0,
  members: [
    { kind: "repo", path: WEB, remote: null, main: false, present: true },
    { kind: "repo", path: GONE, remote: "github.com/org/gone", main: false, present: false },
    { kind: "repo", path: API, remote: null, main: true, present: true },
  ],
};

const roots = () => [...document.querySelectorAll("[data-root]")].map((e) => e.getAttribute("data-root"));
const rootRow = (root: string) => document.querySelector<HTMLElement>(`[data-root="${root}"]`)!;

function slot(over: Partial<Parameters<typeof FilesSlot>[0]> = {}) {
  const api = fakeApi();
  const repositories = vi.fn(async (): Promise<WorktreesJson> => [{ repository: "/code/derived", verdicts: "unknown", worktrees: [] }]);
  const props = { scope: { kind: "project" as const }, folders: [], targets: [], openFile: vi.fn(), newSessionHere: vi.fn(), toast: vi.fn(), confirm: vi.fn(async () => true), api, repositories, ...over };
  render(<FilesSlot {...props} />);
  return { ...props, api, repositories };
}

describe("files tree on stored projects", () => {
  it("storedRoots: main first, then the project's order; a member whose folder is gone is named missing", () => {
    expect(storedRoots(SHOP)).toEqual({ roots: [API, WEB, GONE], missing: [GONE] });
  });

  it("a stored project: its members are the roots, main first; the missing one shows and is never listed; worktrees --json is not read", async () => {
    const s = slot({ project: SHOP });
    await screen.findByText("api.ts");
    await screen.findByText("web.ts");
    expect(roots()).toEqual([API, WEB, GONE]);
    expect(rootRow(GONE).hasAttribute("data-missing")).toBe(true);
    expect(screen.getByText(/this member's folder is gone/)).toBeTruthy();
    expect(s.api.list.mock.calls.map((c) => c[0])).not.toContain(GONE);
    expect(s.repositories).not.toHaveBeenCalled();
    expect(document.querySelector("[data-scope-chip]")!.textContent).toBe("Project · Shop");
  });

  it("J2: a folder in no project keeps today's derived single root", async () => {
    const s = slot({ project: null, folders: [] });
    await waitFor(() => expect(roots()).toEqual(["/code/derived"]));
    expect(s.repositories).toHaveBeenCalled();
    expect(document.querySelector("[data-scope-chip]")!.textContent).toBe("Project · main checkouts");
  });

  it("a session scope shows its checkout only, also inside a stored project", async () => {
    slot({ project: SHOP, scope: { kind: "session", key: "k", title: "Event store", cwd: WEB } });
    await screen.findByText("web.ts");
    expect(roots()).toEqual([WEB]);
  });

  it("New session here resolves in the project (J14) and starts in the member it lands in", async () => {
    const resolve = vi.fn(async () => ({ cwd: WEB, project: { id: SHOP.id, name: "Shop", revision: 3 } }));
    const s = slot({ project: SHOP, resolve });
    await screen.findByText("web.ts");
    fireEvent.contextMenu(rootRow(WEB), { clientX: 5, clientY: 5 });
    fireEvent.click(within(screen.getByRole("menu", { name: "File actions" })).getByRole("menuitem", { name: "New session here" }));
    await waitFor(() => expect(s.newSessionHere).toHaveBeenCalledWith(WEB, { id: SHOP.id, name: "Shop", repo: WEB }));
    expect(resolve).toHaveBeenCalledWith(SHOP.id, WEB);
  });

  it("a refusal (missing-main) starts nothing and says why in the window's language", async () => {
    setLangForTests("de");
    const resolve = vi.fn(async () => {
      throw new ProjectCliError("missing-main", "the main repository of \"Shop\" is not there");
    });
    const s = slot({ project: SHOP, resolve });
    await screen.findByText("api.ts");
    fireEvent.contextMenu(rootRow(API), { clientX: 5, clientY: 5 });
    fireEvent.click(within(screen.getByRole("menu", { name: "Dateiaktionen" })).getByRole("menuitem", { name: "Neue Sitzung hier" }));
    await waitFor(() => expect(s.toast).toHaveBeenCalled());
    expect(s.newSessionHere).not.toHaveBeenCalled();
    const text = ((s.toast as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { text: string }).text;
    expect(text).toMatch(/^Hier startet keine Sitzung: /);
    expect(text).toContain("Haupt-Repository");
  });
});
