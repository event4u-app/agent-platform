/**
 * Find usages and safe delete in the Files window (road-to-a-project-tree-that-keeps-its-references 3.1, 3.2).
 * The file service is a fake that answers in the shape of `files usages --json`; nothing here runs the CLI.
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { setLangForTests } from "../i18n/index.js";
import type { FileEntry, FileRefusal, FilesListJson, UsageRef, UsagesResult } from "../ipc.js";
import { FilesWindow, type FilesApi } from "./files-tree.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const ROOT = "/code/app";
const LIB = "/code/lib";
const ent = (path: string, kind: FileEntry["kind"] = "file"): FileEntry => ({ name: path.split("/").pop()!, path, kind, size: 1, mtimeMs: 0, hidden: false });
const ref = (over: Partial<UsageRef>): UsageRef => ({ class: "exact", kind: "php-use", root: ROOT, path: "src/c.php", line: 3, preview: "use App\\Post;", needsEdit: true, ...over });
const usagesJson = (over: Partial<UsagesResult> = {}): UsagesResult => {
  const refs = over.refs ?? [];
  const unresolved = over.unresolved ?? [];
  const n = (c: string) => [...refs, ...unresolved].filter((r) => r.class === c).length;
  return {
    schema: 1,
    target: { root: ROOT, path: "a.txt", kind: "file", files: 1, fqcns: [] },
    roots: [{ root: ROOT, state: "searched" }],
    refs: [],
    unresolved: [],
    counts: { exact: n("exact"), loose: n("loose"), persisted: n("persisted"), unresolved: n("unresolved") },
    truncated: 0,
    complete: true,
    timedOut: false,
    scannedFiles: 9,
    ...over,
  };
};

function setup(usages: FilesApi["usages"]) {
  const api: FilesApi = {
    list: vi.fn(async (root: string, path = "") => ({ schema: 1, root, path, entries: root === ROOT && !path ? [ent("a.txt"), ent("src", "dir")] : [], total: 2, truncated: 0, git: true }) satisfies FilesListJson),
    search: vi.fn(),
    create: vi.fn(),
    duplicate: vi.fn(),
    rename: vi.fn(),
    move: vi.fn(),
    remove: vi.fn(async (_r: string, path: string) => ({ ok: true as const, op: "delete" as const, entry: "e1", items: [{ root: ROOT, path }] })),
    undo: vi.fn(),
    open: vi.fn(),
    usages,
  } as unknown as FilesApi;
  const on = { openFile: vi.fn(), newSessionHere: vi.fn(), copy: vi.fn(), confirm: vi.fn(async (_r: { title: string; body: ReactNode; ok: string; danger?: boolean }) => true), toast: vi.fn() };
  render(<FilesWindow roots={[ROOT, LIB]} scope={{ kind: "project" }} api={api} targets={[]} on={on} pollMs={0} />);
  return { api, on };
}

const row = (path: string) => document.querySelector<HTMLElement>(`[data-path="${path}"]`)!;
const pick = async (path: string, item: string, menu = "File actions") => {
  await screen.findByText(path.split("/").pop()!);
  fireEvent.contextMenu(row(path), { clientX: 1, clientY: 1 });
  fireEvent.click(within(screen.getByRole("menu", { name: menu })).getByRole("menuitem", { name: item }));
};

describe("3.1 find usages", () => {
  it("asks with members, groups by repository, shows classes, counts and the no-model line", async () => {
    const result = usagesJson({
      refs: [ref({}), ref({ class: "persisted", kind: "php-morph-map", root: LIB, path: "config/morph.php", line: 7, preview: "'post' => Post::class" }), ref({ class: "loose", kind: "path-string", path: "README.md", line: 1 })],
      unresolved: [ref({ class: "unresolved", kind: "php-dynamic-class", path: "src/d.php", line: 9, reason: "class name built at run time" })],
    });
    const { api } = setup(vi.fn(async () => result));
    await pick("a.txt", "Find usages");
    await screen.findByRole("region", { name: "Usages" });
    expect(api.usages).toHaveBeenCalledWith(ROOT, "a.txt", { members: true });
    expect(screen.getByText(/plain search of the files; no AI or model/)).toBeTruthy();
    expect(document.querySelector("[data-usages-counts]")!.textContent).toBe("1 exact · 1 loose · 1 stored in data · 1 unresolved");
    const groups = [...document.querySelectorAll("[data-usage-root]")].map((g) => g.getAttribute("data-usage-root"));
    expect(groups).toEqual([ROOT, LIB]);
    expect(within(document.querySelector<HTMLElement>(`[data-usage-root="${LIB}"]`)!).getByText("config/morph.php:7")).toBeTruthy();
    expect(document.querySelector('[data-ref-class="persisted"]')!.textContent).toBe("stored in data");
    expect(screen.getByText("saved records still name it", { exact: false })).toBeTruthy();
    expect(screen.getByText("The class name is built at run time")).toBeTruthy();
    expect(screen.getAllByText("use App\\Post;").length).toBe(3);
  });

  it("says when the search did not look at everything", async () => {
    setup(vi.fn(async () => usagesJson({ complete: false, timedOut: true, truncated: 4, roots: [{ root: ROOT, state: "searched" }, { root: LIB, state: "unreadable" }] })));
    await pick("a.txt", "Find usages");
    const note = await screen.findByRole("note");
    expect(note.textContent).toContain("lib could not be read");
    expect(note.textContent).toContain("time limit");
    expect(note.textContent).toContain("4 more not shown");
    expect(screen.getByText(/Nothing refers to it that the search could find/)).toBeTruthy();
  });

  it("a click on a reference opens the file in the viewer; the close button returns to the tree", async () => {
    const { on } = setup(vi.fn(async () => usagesJson({ refs: [ref({ root: LIB, path: "src/c.php" })] })));
    await pick("src", "Find usages");
    fireEvent.click(await screen.findByTitle("src/c.php"));
    expect(on.openFile).toHaveBeenCalledWith(LIB, "src/c.php", 3);
    fireEvent.click(screen.getByRole("button", { name: "Close the usages" }));
    expect(screen.queryByRole("region", { name: "Usages" })).toBeNull();
    expect(screen.getByRole("tree")).toBeTruthy();
  });

  it("shows loading, then a failure in words", async () => {
    let fail!: (e: Error) => void;
    setup(vi.fn(() => new Promise<UsagesResult>((_r, rej) => (fail = rej))));
    await pick("a.txt", "Find usages");
    expect(await screen.findByText("Searching…")).toBeTruthy();
    fail(new Error("agent-nexus files usages failed"));
    expect((await screen.findByRole("alert")).textContent).toContain("agent-nexus files usages failed");
  });

  it("a refusal of the service is said from its code", async () => {
    setup(vi.fn(async () => ({ ok: false, error: "missing", message: "gone" }) satisfies FileRefusal));
    await pick("a.txt", "Find usages");
    expect((await screen.findByRole("alert")).textContent).toContain("It is not there any more.");
  });

  it("is offered on files and folders, not on the repository root", async () => {
    setup(vi.fn(async () => usagesJson()));
    await screen.findByText("a.txt");
    fireEvent.contextMenu(document.querySelector(`[data-root="${ROOT}"]`)!, { clientX: 1, clientY: 1 });
    expect(within(screen.getByRole("menu", { name: "File actions" })).queryByRole("menuitem", { name: "Find usages" })).toBeNull();
  });

  it("unresolved entries are said from their kind, in German too, never from the CLI's English reason", async () => {
    setLangForTests("de");
    const kinds = ["ts-unresolved-import", "php-dynamic-class", "file-skipped", "root-unreadable", "deadline", "limit", "brand-new-kind"];
    const unresolved = kinds.map((kind, i) => ref({ class: "unresolved", kind, path: kind === "deadline" ? "" : `src/u${i}.php`, line: kind === "deadline" ? undefined : i + 1, reason: "ENGLISH CLI REASON" }));
    setup(vi.fn(async () => usagesJson({ unresolved })));
    await pick("a.txt", "Verwendungen suchen", "Dateiaktionen");
    await screen.findByRole("region", { name: "Verwendungen" });
    const text = document.querySelector("[data-usages-view]")!.textContent!;
    expect(text).not.toContain("ENGLISH CLI REASON");
    for (const k of kinds) expect(text).not.toMatch(new RegExp(`(^|[^A-Za-z])${k}([^A-Za-z]|$)`));
    expect(text).toContain("src/u1.php:2");
    expect(screen.getByText("Der Klassenname entsteht erst zur Laufzeit")).toBeTruthy();
  });

  it("a stored-in-data reference does not show the CLI's English alias line", async () => {
    setLangForTests("de");
    setup(vi.fn(async () => usagesJson({ refs: [ref({ class: "persisted", kind: "php-morph-map", reason: "morph alias 'post'" })] })));
    await pick("a.txt", "Verwendungen suchen", "Dateiaktionen");
    await screen.findByRole("region", { name: "Verwendungen" });
    expect(document.querySelector("[data-usages-view]")!.textContent).not.toContain("morph alias");
    expect(screen.getByText("In Daten gespeichert: Gespeicherte Datensätze nennen es noch")).toBeTruthy();
  });

  it("the trash confirmation names unresolved spots in German from their kind", async () => {
    setLangForTests("de");
    const { on } = setup(vi.fn(async () => usagesJson({ unresolved: [ref({ class: "unresolved", kind: "deadline", path: "", line: undefined, reason: "ENGLISH CLI REASON" })] })));
    await pick("a.txt", "In den Papierkorb", "Dateiaktionen");
    await waitFor(() => expect(on.confirm).toHaveBeenCalled());
    const { container } = render(<div>{on.confirm.mock.calls[0]![0].body}</div>);
    expect(container.textContent).not.toContain("ENGLISH CLI REASON");
    expect(container.textContent).not.toContain("deadline");
    expect(container.textContent).toContain("Zeitlimit");
  });

  it("is in German too", async () => {
    setLangForTests("de");
    setup(vi.fn(async () => usagesJson({ refs: [ref({ class: "persisted" })] })));
    await pick("a.txt", "Verwendungen suchen", "Dateiaktionen");
    await screen.findByRole("region", { name: "Verwendungen" });
    expect(document.querySelector('[data-ref-class="persisted"]')!.textContent).toBe("in Daten gespeichert");
  });
});

describe("3.2 safe delete", () => {
  const confirmBody = (on: ReturnType<typeof setup>["on"]) => {
    const req = on.confirm.mock.calls[0]![0];
    const { container } = render(<div>{req.body}</div>);
    return { req, text: container.textContent ?? "", container };
  };

  it("with references the confirmation lists them, marks stored-in-data, names unresolved and says anyway", async () => {
    const result = usagesJson({
      refs: [ref({ class: "persisted", kind: "php-morph-map", path: "config/morph.php", line: 7 }), ref({})],
      unresolved: [ref({ class: "unresolved", kind: "php-dynamic-class", path: "src/d.php", line: 9, reason: "class name built at run time" })],
    });
    const { api, on } = setup(vi.fn(async () => result));
    await pick("a.txt", "Move to trash");
    await waitFor(() => expect(on.confirm).toHaveBeenCalled());
    expect(api.usages).toHaveBeenCalledWith(ROOT, "a.txt", { members: true });
    const { req, text, container } = confirmBody(on);
    expect(req.ok).toBe("Move to trash anyway");
    expect(req.danger).toBe(true);
    expect(text).toContain("2 places refer to a.txt");
    expect(text).toContain("stored in data: saved records still name it");
    expect(container.querySelector("[data-persisted-warning]")).toBeTruthy();
    expect(text).toContain("config/morph.php:7");
    expect(text).toContain("src/d.php:9");
    expect(text).toContain("The class name is built at run time");
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(ROOT, "a.txt", false));
  });

  it("a long list is cut with a count of the rest", async () => {
    const refs = Array.from({ length: 12 }, (_, i) => ref({ path: `src/f${i}.php`, line: i + 1 }));
    const { on } = setup(vi.fn(async () => usagesJson({ refs })));
    await pick("a.txt", "Move to trash");
    await waitFor(() => expect(on.confirm).toHaveBeenCalled());
    const { text } = confirmBody(on);
    expect(text).toContain("src/f0.php:1");
    expect(text).not.toContain("src/f11.php");
    expect(text).toContain("and 4 more");
  });

  it("nothing found and complete: today's plain confirmation", async () => {
    const { api, on } = setup(vi.fn(async () => usagesJson()));
    await pick("a.txt", "Move to trash");
    await waitFor(() => expect(on.confirm).toHaveBeenCalled());
    const req = on.confirm.mock.calls[0]![0];
    expect(req.ok).toBe("Move to trash");
    expect(req.body).toBe("Moves a.txt to the system trash. You can undo it.");
    await waitFor(() => expect(api.remove).toHaveBeenCalled());
  });

  it("an incomplete search with no references still warns", async () => {
    const { on } = setup(vi.fn(async () => usagesJson({ complete: false, timedOut: true })));
    await pick("a.txt", "Move to trash");
    await waitFor(() => expect(on.confirm).toHaveBeenCalled());
    const { req, text } = confirmBody(on);
    expect(req.ok).toBe("Move to trash anyway");
    expect(text).toContain("time limit");
  });

  it("when the usages call fails the confirmation says so and the delete is still possible", async () => {
    const { api, on } = setup(vi.fn(async () => Promise.reject(new Error("boom"))));
    await pick("a.txt", "Move to trash");
    await waitFor(() => expect(on.confirm).toHaveBeenCalled());
    const { req, text } = confirmBody(on);
    expect(text).toContain("Could not check what refers to it");
    expect(text).toContain("boom");
    expect(req.ok).toBe("Move to trash");
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(ROOT, "a.txt", false));
  });

  it("declined: nothing is moved", async () => {
    const { api, on } = setup(vi.fn(async () => usagesJson({ refs: [ref({})] })));
    on.confirm.mockResolvedValueOnce(false);
    await pick("a.txt", "Move to trash");
    await waitFor(() => expect(on.confirm).toHaveBeenCalled());
    expect(api.remove).not.toHaveBeenCalled();
  });
});
