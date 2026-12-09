/**
 * Move preview in the Files window (road-to-a-project-tree-that-keeps-its-references 4.1, preview half).
 * The file service is a fake that answers in the shape of `files move-plan --json`; nothing here runs the CLI.
 * Apply is closed: there is no apply button and no write.
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { setLangForTests } from "../i18n/index.js";
import type { FileEntry, FileRefusal, FilesListJson, MoveEdit, MovePlan, UsageRef } from "../ipc.js";
import { FilesWindow, type FilesApi } from "./files-tree.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const ROOT = "/code/app";
const LIB = "/code/lib";
const ent = (path: string, kind: FileEntry["kind"] = "file"): FileEntry => ({ name: path.split("/").pop()!, path, kind, size: 1, mtimeMs: 0, hidden: false });
const edit = (over: Partial<MoveEdit>): MoveEdit => ({ class: "exact", kind: "php-use", root: ROOT, path: "src/c.php", line: 3, column: 5, before: "App\\Models\\Post", after: "App\\Entities\\Post", selected: true, locked: false, preview: "use App\\Models\\Post;", ...over });
const planJson = (over: Partial<MovePlan> = {}): MovePlan => {
  const groups = over.groups ?? [{ root: ROOT, head: "abc1234", edits: [] }];
  const all = groups.flatMap((g) => g.edits);
  const unresolved = over.unresolved ?? [];
  const n = (c: string) => all.filter((e) => e.class === c).length;
  return {
    schema: 1,
    from: { root: ROOT, path: "a.txt", kind: "file" },
    to: { root: ROOT, path: "b.txt" },
    fqcns: [],
    groups,
    unresolved,
    counts: { exact: n("exact"), loose: n("loose"), persisted: n("persisted"), unresolved: unresolved.length },
    truncated: 0,
    complete: true,
    timedOut: false,
    binding: { hash: "h".repeat(64), token: `${"h".repeat(64)}.aaaaaa`, files: [], heads: [] },
    gate: { apply: false, reason: "R9's gate table does not exist yet" },
    ...over,
  };
};
const unres = (over: Partial<UsageRef>): UsageRef => ({ class: "unresolved", kind: "php-use", root: ROOT, path: "src/d.php", line: 9, preview: "use X;", needsEdit: false, reason: "ENGLISH CLI REASON", ...over });

function setup(movePlan: FilesApi["movePlan"]) {
  const api: FilesApi = {
    list: vi.fn(async (root: string, path = "") => ({ schema: 1, root, path, entries: root === ROOT && !path ? [ent("a.txt"), ent("src", "dir")] : [], total: 2, truncated: 0, git: true }) satisfies FilesListJson),
    search: vi.fn(),
    create: vi.fn(),
    duplicate: vi.fn(),
    rename: vi.fn(),
    move: vi.fn(),
    remove: vi.fn(),
    undo: vi.fn(),
    open: vi.fn(),
    usages: vi.fn(),
    movePlan,
  } as unknown as FilesApi;
  const on = { openFile: vi.fn(), newSessionHere: vi.fn(), copy: vi.fn(), confirm: vi.fn(async (_r: { title: string; body: ReactNode; ok: string; danger?: boolean }) => true), toast: vi.fn() };
  render(<FilesWindow roots={[ROOT, LIB]} scope={{ kind: "project" }} api={api} targets={[]} on={on} pollMs={0} />);
  return { api, on };
}

const row = (path: string) => document.querySelector<HTMLElement>(`[data-path="${path}"]`)!;
const ITEM = "Preview move with references…";
/** Menu item, then the new path in the inline field, then Enter. */
const preview = async (path: string, to: string, item = ITEM, menu = "File actions", field = "New path in app (the move is only previewed)") => {
  await screen.findByText(path.split("/").pop()!);
  fireEvent.contextMenu(row(path), { clientX: 1, clientY: 1 });
  fireEvent.click(within(screen.getByRole("menu", { name: menu })).getByRole("menuitem", { name: item }));
  const input = await screen.findByRole("textbox", { name: field });
  fireEvent.change(input, { target: { value: to } });
  fireEvent.keyDown(input, { key: "Enter" });
};
const view = () => screen.findByRole("region", { name: "Move preview" });

describe("4.1 move preview", () => {
  it("is offered on files and folders, not on the repository root", async () => {
    setup(vi.fn(async () => planJson()));
    await screen.findByText("a.txt");
    fireEvent.contextMenu(document.querySelector(`[data-root="${ROOT}"]`)!, { clientX: 1, clientY: 1 });
    expect(within(screen.getByRole("menu", { name: "File actions" })).queryByRole("menuitem", { name: ITEM })).toBeNull();
    cleanup();
    setup(vi.fn(async () => planJson()));
    await screen.findByText("src");
    fireEvent.contextMenu(row("src"), { clientX: 1, clientY: 1 });
    expect(within(screen.getByRole("menu", { name: "File actions" })).getByRole("menuitem", { name: ITEM })).toBeTruthy();
  });

  it("asks for the new path, then calls the plan for that item (members) and nothing is written", async () => {
    const { api } = setup(vi.fn(async () => planJson()));
    await preview("a.txt", "lib/b.txt");
    await view();
    expect(api.movePlan).toHaveBeenCalledWith(ROOT, "a.txt", "lib/b.txt", {});
    expect(api.move).not.toHaveBeenCalled();
    expect(api.rename).not.toHaveBeenCalled();
  });

  it("groups by repository with HEAD (or not a git folder); exact ticked, loose unticked, persisted locked", async () => {
    const plan = planJson({
      groups: [
        { root: ROOT, head: "abc1234", edits: [edit({}), edit({ class: "loose", kind: "path-string", path: "README.md", line: 1, before: "a.txt", after: "b.txt", selected: false, preview: "see a.txt" }), edit({ class: "persisted", kind: "php-morph-map", path: "config/morph.php", line: 7, before: "App\\Models\\Post", after: null, selected: false, locked: true, preview: "'post' => Post::class" })] },
        { root: LIB, head: null, edits: [edit({ root: LIB, path: "x.php", line: 2 })] },
      ],
    });
    setup(vi.fn(async () => plan));
    await preview("a.txt", "b.txt");
    await view();
    const groups = [...document.querySelectorAll("[data-move-root]")];
    expect(groups.map((g) => g.getAttribute("data-move-root"))).toEqual([ROOT, LIB]);
    expect(groups[0]!.textContent).toContain("app");
    expect(groups[0]!.textContent).toContain("abc1234");
    expect(groups[1]!.textContent).toContain("not a git folder");
    const box = (where: string) => within(document.querySelector<HTMLElement>(`[data-move-edit="${where}"]`)!).getByRole("checkbox") as HTMLInputElement;
    expect(box("src/c.php:3").checked).toBe(true);
    expect(box("src/c.php:3").disabled).toBe(false);
    expect(box("README.md:1").checked).toBe(false);
    expect(box("README.md:1").disabled).toBe(false);
    expect(box("config/morph.php:7").checked).toBe(false);
    expect(box("config/morph.php:7").disabled).toBe(true);
    expect(document.querySelector<HTMLElement>('[data-move-edit="config/morph.php:7"]')!.textContent).toContain("stored in data");
    // ticking only changes the view
    fireEvent.click(box("README.md:1"));
    expect(box("README.md:1").checked).toBe(true);
    fireEvent.click(box("src/c.php:3"));
    expect(box("src/c.php:3").checked).toBe(false);
    fireEvent.click(box("config/morph.php:7"));
    expect(box("config/morph.php:7").checked).toBe(false);
  });

  it("shows before and after, an insert as a added line, and a nothing-to-edit after in words", async () => {
    const plan = planJson({
      groups: [{ root: ROOT, head: "abc1234", edits: [
        edit({ before: "App\\Models\\Post", after: "App\\Entities\\Post" }),
        edit({ path: "src/ins.php", line: 4, before: "", after: "use App\\Entities\\Post;", insert: true, kind: "php-same-namespace" }),
        edit({ class: "loose", kind: "ts-barrel", path: "src/index.ts", line: 1, before: "export * from './a'", after: null, selected: false }),
      ] }],
    });
    setup(vi.fn(async () => plan));
    await preview("a.txt", "b.txt");
    await view();
    const one = document.querySelector<HTMLElement>('[data-move-edit="src/c.php:3"]')!;
    expect(within(one).getByText("App\\Models\\Post")).toBeTruthy();
    expect(within(one).getByText("App\\Entities\\Post")).toBeTruthy();
    const ins = document.querySelector<HTMLElement>('[data-move-edit="src/ins.php:4"]')!;
    expect(ins.textContent).toContain("adds a line");
    expect(within(ins).getByText("use App\\Entities\\Post;")).toBeTruthy();
    const barrel = document.querySelector<HTMLElement>('[data-move-edit="src/index.ts:1"]')!;
    expect(barrel.textContent).toContain("stays as it is");
    expect(barrel.textContent).toContain("export * from './a'");
  });

  it("lists unresolved spots apart, from their kind, never the CLI's English reason", async () => {
    setup(vi.fn(async () => planJson({ unresolved: [unres({}), unres({ kind: "php-dynamic-class", path: "src/e.php", line: 2 })] })));
    await preview("a.txt", "b.txt");
    await view();
    const un = document.querySelector<HTMLElement>("[data-move-unresolved]")!;
    expect(un.textContent).toContain("2 spots the preview could not work out");
    expect(un.textContent).toContain("src/d.php:9");
    expect(un.textContent).toContain("The class name is built at run time");
    expect(document.querySelector("[data-move-preview]")!.textContent).not.toContain("ENGLISH CLI REASON");
  });

  it("always says how complete it is: incomplete, timed out, cut", async () => {
    setup(vi.fn(async () => planJson({ complete: false, timedOut: true, truncated: 4 })));
    await preview("a.txt", "b.txt");
    await view();
    const note = document.querySelector<HTMLElement>("[data-move-completeness]")!;
    expect(note.textContent).toContain("time limit");
    expect(note.textContent).toContain("4 more not shown");
    expect(document.querySelector("[data-move-preview]")!.textContent).not.toMatch(/all usages found/i);
  });

  it("a complete plan still does not claim every usage was found", async () => {
    setup(vi.fn(async () => planJson()));
    await preview("a.txt", "b.txt");
    await view();
    const note = document.querySelector<HTMLElement>("[data-move-completeness]")!;
    expect(note.textContent).toContain("can still miss");
  });

  it("has no apply button; the gate note says why and points at plain Move to…", async () => {
    setup(vi.fn(async () => planJson()));
    await preview("a.txt", "b.txt");
    const v = await view();
    expect(within(v).queryByRole("button", { name: /apply|anwenden|move now/i })).toBeNull();
    const gate = v.querySelector<HTMLElement>("[data-move-gate]")!;
    expect(gate.textContent).toContain("not available yet");
    expect(gate.textContent).toContain("not yet measured on real history");
    expect(gate.textContent).toContain("Move to…");
    expect(gate.textContent).not.toContain("R9's gate table");
  });

  it("Check again binds the plan; an unchanged plan says it is still current", async () => {
    const plan = planJson();
    const movePlan = vi.fn(async () => plan);
    const { api } = setup(movePlan);
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(within(v).getByRole("button", { name: "Check again" }));
    await within(v).findByText(/still current/);
    expect(api.movePlan).toHaveBeenLastCalledWith(ROOT, "a.txt", "b.txt", { binding: plan.binding.token });
  });

  it("Check again on a stale plan names the changed file and the HEAD, and offers a new preview", async () => {
    const plan = planJson();
    const fresh = planJson({ groups: [{ root: ROOT, head: "def5678", edits: [edit({})] }] });
    const movePlan = vi
      .fn()
      .mockResolvedValueOnce(plan)
      .mockResolvedValueOnce({ ok: false, error: "stale-plan", message: "the plan changed", changed: [{ root: ROOT, path: "src/c.php", what: "content" }, { root: LIB, path: "", what: "head" }] } satisfies FileRefusal)
      .mockResolvedValueOnce(fresh);
    const { api } = setup(movePlan);
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(within(v).getByRole("button", { name: "Check again" }));
    const stale = await within(v).findByRole("alert");
    expect(stale.textContent).toContain("out of date");
    expect(stale.textContent).toContain("src/c.php");
    expect(stale.textContent).toContain("lib");
    expect(stale.textContent).not.toContain("the plan changed");
    fireEvent.click(within(v).getByRole("button", { name: "Make a new preview" }));
    await waitFor(() => expect(document.querySelector('[data-move-edit="src/c.php:3"]')).toBeTruthy());
    expect(api.movePlan).toHaveBeenLastCalledWith(ROOT, "a.txt", "b.txt", {});
    expect(document.querySelector("[data-move-preview]")!.textContent).toContain("def5678");
  });

  it("a refusal is said from its code, in the view", async () => {
    setup(vi.fn(async () => ({ ok: false, error: "exists", message: "ENGLISH" }) satisfies FileRefusal));
    await preview("a.txt", "b.txt");
    const v = await view();
    expect((await within(v).findByRole("alert")).textContent).toContain("already");
    expect(v.textContent).not.toContain("ENGLISH");
  });

  it("a call that dies before any answer (an older CLI) is said in words, never as the raw exception text", async () => {
    setup(vi.fn(async () => { throw new Error("agent-nexus files move-plan failed: unknown command RAWENGLISH"); }));
    await preview("a.txt", "b.txt");
    const v = await view();
    const alert = (await within(v).findByRole("alert")).textContent!;
    expect(alert).toContain("could not be made");
    expect(alert).toContain("older");
    expect(v.textContent).not.toContain("RAWENGLISH");
  });

  it("the same in German, also when Check again dies", async () => {
    setLangForTests("de");
    const movePlan = vi.fn().mockResolvedValueOnce(planJson()).mockRejectedValueOnce(new Error("spawn failed RAWENGLISH"));
    setup(movePlan);
    await preview("a.txt", "b.txt", "Verschiebung mit Verweisen ansehen…", "Dateiaktionen", "Neuer Pfad in app (die Verschiebung wird nur angezeigt)");
    const v = await screen.findByRole("region", { name: "Vorschau der Verschiebung" });
    fireEvent.click(await within(v).findByRole("button", { name: "Erneut prüfen" }));
    const alert = (await within(v).findByRole("alert")).textContent!;
    expect(alert).toContain("nicht erstellt");
    expect(alert).toContain("älter");
    expect(v.textContent).not.toContain("RAWENGLISH");
  });

  it("a malformed binding (bad-binding) is said in words, en and de", async () => {
    const refusal = { ok: false, error: "bad-binding", message: "ENGLISH" } satisfies FileRefusal;
    setup(vi.fn().mockResolvedValueOnce(planJson()).mockResolvedValueOnce(refusal));
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(await within(v).findByRole("button", { name: "Check again" }));
    const alert = (await within(v).findByRole("alert")).textContent!;
    expect(alert).toContain("check code");
    expect(alert).not.toContain("ENGLISH");
    expect(alert).not.toContain("bad-binding");
    cleanup();
    setLangForTests("de");
    setup(vi.fn().mockResolvedValueOnce(planJson()).mockResolvedValueOnce(refusal));
    await preview("a.txt", "b.txt", "Verschiebung mit Verweisen ansehen…", "Dateiaktionen", "Neuer Pfad in app (die Verschiebung wird nur angezeigt)");
    const dv = await screen.findByRole("region", { name: "Vorschau der Verschiebung" });
    fireEvent.click(await within(dv).findByRole("button", { name: "Erneut prüfen" }));
    expect((await within(dv).findByRole("alert")).textContent).toContain("Prüfcode");
  });

  it("a click on an edit opens the file at the line; the close button returns to the tree", async () => {
    const plan = planJson({ groups: [{ root: ROOT, head: "abc1234", edits: [edit({ root: LIB, path: "x.php", line: 2 })] }] });
    const { on } = setup(vi.fn(async () => plan));
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(await within(v).findByTitle("x.php"));
    expect(on.openFile).toHaveBeenCalledWith(LIB, "x.php", 2);
    fireEvent.click(within(v).getByRole("button", { name: "Close the move preview" }));
    expect(screen.queryByRole("region", { name: "Move preview" })).toBeNull();
    expect(screen.getByRole("tree")).toBeTruthy();
  });

  it("is in German too, with no English CLI text", async () => {
    setLangForTests("de");
    const plan = planJson({
      groups: [{ root: ROOT, head: null, edits: [edit({ class: "persisted", kind: "php-morph-map", after: null, selected: false, locked: true }), edit({ path: "src/ins.php", line: 4, before: "", after: "use X;", insert: true })] }],
      unresolved: [unres({ reason: "ENGLISH CLI REASON" })],
      complete: false,
    });
    setup(vi.fn(async () => plan));
    await preview("a.txt", "b.txt", "Verschiebung mit Verweisen ansehen…", "Dateiaktionen", "Neuer Pfad in app (die Verschiebung wird nur angezeigt)");
    const v = await screen.findByRole("region", { name: "Vorschau der Verschiebung" });
    const text = v.textContent!;
    expect(text).not.toContain("ENGLISH CLI REASON");
    expect(text).toContain("kein Git-Ordner");
    expect(text).toContain("nicht verfügbar");
    expect(text).toContain("fügt eine Zeile hinzu");
    expect(within(v).getByRole("button", { name: "Erneut prüfen" })).toBeTruthy();
  });
});
