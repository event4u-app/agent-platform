/**
 * Move preview in the Files window (road-to-a-project-tree-that-keeps-its-references 4.1, preview half).
 * The file service is a fake that answers in the shape of `files move-plan --json`; nothing here runs the CLI.
 * Apply (4.2, 4.4): shown only when the plan's gate is open; the CLI's English gate reason is never shown.
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { setLangForTests } from "../i18n/index.js";
import type { FileEntry, FileRefusal, FilesListJson, MoveApplyJson, MoveEdit, MovePlan, UsageRef } from "../ipc.js";
import { FilesWindow, type FilesApi } from "./files-tree.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const ROOT = "/code/app";
const LIB = "/code/lib";
const ent = (path: string, kind: FileEntry["kind"] = "file"): FileEntry => ({ name: path.split("/").pop()!, path, kind, size: 1, mtimeMs: 0, hidden: false });
const edit = (over: Partial<MoveEdit>): MoveEdit => ({ id: 0, class: "exact", kind: "php-use", root: ROOT, path: "src/c.php", line: 3, column: 5, before: "App\\Models\\Post", after: "App\\Entities\\Post", selected: true, locked: false, preview: "use App\\Models\\Post;", ...over });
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
    gate: { apply: false, reason: "ENGLISH GATE REASON", languages: ["text"], table: {} },
    ...over,
  };
};
const unres = (over: Partial<UsageRef>): UsageRef => ({ class: "unresolved", kind: "php-use", root: ROOT, path: "src/d.php", line: 9, preview: "use X;", needsEdit: false, reason: "ENGLISH CLI REASON", ...over });

function setup(movePlan: FilesApi["movePlan"], extra: Partial<FilesApi> = {}) {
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
    moveApply: vi.fn(),
    ...extra,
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

  it("gate closed: no apply button; the note says why in words, names the languages and points at plain Move to…", async () => {
    setup(vi.fn(async () => planJson()));
    await preview("a.txt", "b.txt");
    const v = await view();
    expect(within(v).queryByRole("button", { name: /apply|anwenden|move now/i })).toBeNull();
    const gate = v.querySelector<HTMLElement>("[data-move-gate]")!;
    expect(gate.textContent).toContain("not available");
    expect(gate.textContent).toContain("plain text");
    expect(gate.textContent).toContain("Move to…");
    expect(gate.textContent).not.toContain("ENGLISH GATE REASON");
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

describe("4.2 / 4.4 apply in the move preview", () => {
  const TS = { from: { root: ROOT, path: "src/a.ts", kind: "file" as const }, to: { root: ROOT, path: "lib/a.ts" } };
  const tsEdits = () => [
    edit({ id: 0, kind: "ts-import", path: "src/b.ts", line: 1, before: "./a", after: "../lib/a" }),
    edit({ id: 1, kind: "ts-import", path: "src/c.ts", line: 2, before: "./a", after: "../lib/a" }),
    edit({ id: 2, class: "loose", kind: "path-string", path: "README.md", line: 4, before: "src/a.ts", after: "lib/a.ts", selected: false }),
    edit({ id: 3, class: "persisted", kind: "php-morph-map", path: "config/m.php", line: 7, before: "x", after: null, selected: false, locked: true }),
    edit({ id: 4, class: "loose", kind: "ts-barrel", path: "src/index.ts", line: 1, before: "export * from './a'", after: null, selected: false }),
  ];
  const openPlan = (over: Partial<MovePlan> = {}) => planJson({ ...TS, groups: [{ root: ROOT, head: "abc1234", edits: tsEdits() }], gate: { apply: true, reason: "ENGLISH OPEN", languages: ["typescript"], table: {} }, ...over });
  const done = (over: Partial<MoveApplyJson> = {}): MoveApplyJson => ({ ok: true, entry: "e-42", moved: { root: ROOT, path: "src/a.ts", to: "lib/a.ts" }, applied: [0, 1], notApplied: [], unresolved: [], builtinCheck: { ok: true, failures: [] }, ...over });
  const box = (where: string) => within(document.querySelector<HTMLElement>(`[data-move-edit="${where}"]`)!).getByRole("checkbox") as HTMLInputElement;
  const found = (v: HTMLElement, sel: string) =>
    waitFor(() => {
      const el = v.querySelector<HTMLElement>(sel);
      if (!el) throw new Error(`no ${sel}`);
      return el;
    });
  const applyBtn = (v: HTMLElement) => within(v).getByRole("button", { name: "Apply move" });

  it("gate closed for a TypeScript move that is switched off: says so in words with the command, no Apply", async () => {
    setup(vi.fn(async () => openPlan({ gate: { apply: false, reason: "ENGLISH OFF", languages: ["typescript"], table: {} } })));
    await preview("a.txt", "b.txt");
    const v = await view();
    expect(within(v).queryByRole("button", { name: "Apply move" })).toBeNull();
    const gate = v.querySelector<HTMLElement>("[data-move-gate]")!;
    expect(gate.textContent).toContain("TypeScript");
    expect(gate.textContent).toContain("is off");
    expect(gate.textContent).toContain("files settings set apply-typescript on");
    expect(gate.textContent).not.toContain("ENGLISH OFF");
  });

  it("gate closed for a folder, an incomplete plan and PHP: each its own sentence", async () => {
    setup(vi.fn(async () => openPlan({ from: { root: ROOT, path: "src", kind: "dir" }, gate: { apply: false, reason: "X", languages: ["typescript"], table: {} } })));
    await preview("a.txt", "b.txt");
    expect((await view()).querySelector("[data-move-gate]")!.textContent).toContain("one file at a time");
    cleanup();
    setup(vi.fn(async () => openPlan({ complete: false, gate: { apply: false, reason: "X", languages: ["typescript"], table: {} } })));
    await preview("a.txt", "b.txt");
    expect((await view()).querySelector("[data-move-gate]")!.textContent).toContain("incomplete");
    cleanup();
    setup(vi.fn(async () => openPlan({ gate: { apply: false, reason: "X", languages: ["typescript", "php"], table: {} } })));
    await preview("a.txt", "b.txt");
    const g = (await view()).querySelector("[data-move-gate]")!.textContent!;
    expect(g).toContain("PHP");
    expect(g).toContain("TypeScript, PHP");
  });

  it("gate open: exact ticked, loose unticked, persisted and an edit with no new text not tickable; Apply sends exactly the token and the tick diff", async () => {
    const plan = openPlan();
    const moveApply = vi.fn(async () => done());
    const { api } = setup(vi.fn(async () => plan), { moveApply });
    await preview("a.txt", "b.txt");
    const v = await view();
    expect(box("src/b.ts:1").checked).toBe(true);
    expect(box("README.md:4").checked).toBe(false);
    expect(box("README.md:4").disabled).toBe(false);
    expect(box("config/m.php:7").disabled).toBe(true);
    expect(box("src/index.ts:1").disabled).toBe(true);
    expect(v.querySelector("[data-move-gate]")).toBeNull();
    fireEvent.click(box("README.md:4"));
    fireEvent.click(box("src/c.ts:2"));
    fireEvent.click(applyBtn(v));
    await waitFor(() => expect(moveApply).toHaveBeenCalledTimes(1));
    expect(moveApply).toHaveBeenCalledWith(ROOT, "a.txt", "b.txt", { binding: plan.binding.token, select: [2], unselect: [1] });
    expect(api.move).not.toHaveBeenCalled();
  });

  it("an unchanged selection sends no select and no unselect", async () => {
    const moveApply = vi.fn(async () => done());
    setup(vi.fn(async () => openPlan()), { moveApply });
    await preview("a.txt", "b.txt");
    fireEvent.click(applyBtn(await view()));
    await waitFor(() => expect(moveApply).toHaveBeenCalled());
    expect(moveApply).toHaveBeenCalledWith(ROOT, "a.txt", "b.txt", { binding: openPlan().binding.token, select: [], unselect: [] });
  });

  it("stale-plan: says the plan is out of date, names what changed and offers Check again; nothing is shown as moved", async () => {
    const moveApply = vi.fn(async () => ({ ok: false, error: "stale-plan", message: "ENGLISH", changed: [{ root: ROOT, path: "src/b.ts", what: "content" }] }) satisfies FileRefusal);
    setup(vi.fn(async () => openPlan()), { moveApply });
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(applyBtn(v));
    const alert = await within(v).findByRole("alert");
    expect(alert.textContent).toContain("out of date");
    expect(alert.textContent).toContain("src/b.ts");
    expect(v.textContent).not.toContain("ENGLISH");
    expect(within(v).getByRole("button", { name: "Check again" })).toBeTruthy();
    expect(v.querySelector("[data-move-result]")).toBeNull();
  });

  it("busy: names the sessions; Go ahead anyway sends the same call with --anyway", async () => {
    const moveApply = vi.fn().mockResolvedValueOnce({ ok: false, error: "busy", message: "x", sessions: ["claude/work/s-1"] } satisfies FileRefusal).mockResolvedValueOnce(done());
    const { on } = setup(vi.fn(async () => openPlan()), { moveApply });
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(applyBtn(v));
    await waitFor(() => expect(moveApply).toHaveBeenCalledTimes(2));
    expect(on.confirm).toHaveBeenCalledWith(expect.objectContaining({ ok: "Go ahead anyway" }));
    expect(moveApply.mock.calls[1]![3]).toMatchObject({ anyway: true });
    await within(v).findByText(/2 edits applied/);
  });

  it("a gate refusal is said from its code", async () => {
    setup(vi.fn(async () => openPlan()), { moveApply: vi.fn(async () => ({ ok: false, error: "gate", message: "ENGLISH" }) satisfies FileRefusal) });
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(applyBtn(v));
    const alert = await within(v).findByRole("alert");
    expect(alert.textContent).toContain("not open");
    expect(v.textContent).not.toContain("ENGLISH");
  });

  it("success: what moved, edits applied, not applied and why, unresolved, the built-in check's failures; Undo undoes the entry", async () => {
    const undo = vi.fn(async () => ({ ok: true, entry: "e-42", op: "move" as const, state: "undone" as const, restored: [], conflicts: [] }));
    const moveApply = vi.fn(async () =>
      done({
        notApplied: [{ id: 2, root: LIB, path: "x.ts", reason: "attach to edit" }],
        unresolved: [unres({}), unres({ path: "q.ts" })],
        builtinCheck: { ok: false, failures: [{ root: ROOT, path: "src/c.ts", specifier: "../lib/a", reason: "ENGLISH CHECK" }] },
      }),
    );
    setup(vi.fn(async () => openPlan()), { moveApply, undo });
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(applyBtn(v));
    const res = await found(v, "[data-move-result]");
    const text = res.textContent!;
    expect(text).toContain("a.ts");
    expect(text).toContain("lib/a.ts");
    expect(text).toContain("2 edits applied");
    expect(text).toContain("x.ts");
    expect(text).toContain("attach");
    expect(text).toContain("2 spots");
    expect(text).toContain("src/c.ts");
    expect(text).toContain("../lib/a");
    expect(text).not.toContain("ENGLISH CHECK");
    expect(within(v).queryByRole("button", { name: "Apply move" })).toBeNull();
    fireEvent.click(within(res).getByRole("button", { name: "Undo the move" }));
    await waitFor(() => expect(undo).toHaveBeenCalledWith("e-42"));
  });

  it("approved checks are listed beside Undo, each with its outcome; broke is emphasised", async () => {
    const moveApply = vi.fn(async () => done({ checks: [{ root: ROOT, command: "npm run typecheck", outcome: "broke" }, { root: ROOT, command: "npm test", outcome: "ok" }, { root: ROOT, command: "npm run lint", outcome: "still-failing" }] }));
    setup(vi.fn(async () => openPlan()), { moveApply });
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(applyBtn(v));
    const checks = await found(v, "[data-move-checks]");
    const broke = checks.querySelector<HTMLElement>('[data-check-outcome="broke"]')!;
    expect(broke.textContent).toContain("npm run typecheck");
    expect(broke.textContent).toContain("broke after the move");
    expect(broke.className).toContain("font-semibold");
    expect(checks.querySelector('[data-check-outcome="ok"]')!.textContent).toContain("npm test");
    expect(checks.querySelector('[data-check-outcome="still-failing"]')!.textContent).toContain("failed before");
    // beside the Undo button: the same footer row
    expect(checks.parentElement!.querySelector("button[aria-label], button")!.textContent).toContain("Undo");
  });

  it("checks that could not finish after an applied move are said beside Undo, never the CLI's English", async () => {
    const moveApply = vi.fn(async () => done({ checksError: "files-checks.json is not readable JSON" }));
    setup(vi.fn(async () => openPlan()), { moveApply });
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(applyBtn(v));
    const err = await found(v, "[data-move-checks-error]");
    expect(err.textContent).toContain("The move is applied, but the checks could not finish");
    expect(err.textContent).not.toContain("not readable JSON");
    expect(err.parentElement!.querySelector("button")!.textContent).toContain("Undo");
  });

  it("R10 before Apply: the approved checks that run before and after are shown word for word, per root", async () => {
    const plan = openPlan({ groups: [{ root: ROOT, head: "abc1234", edits: tsEdits() }, { root: LIB, head: null, edits: [edit({ id: 5, root: LIB, kind: "ts-import", path: "x.ts", line: 3, before: "../app/src/a", after: "../app/lib/a" })] }] });
    const checks = vi.fn(async (root: string) => ({ schema: 1 as const, approved: root === ROOT ? [{ root, command: "npm run typecheck -- --pretty false", approvedAt: "x" }, { root, command: "npm test", approvedAt: "x" }] : [{ root, command: "make  check", approvedAt: "x" }] }));
    const moveApply = vi.fn(async () => done());
    setup(vi.fn(async () => plan), { moveApply, checks });
    await preview("a.txt", "b.txt");
    const v = await view();
    const list = await found(v, "[data-move-checks-before]");
    await waitFor(() => expect(list.querySelectorAll("code").length).toBe(3));
    expect(list.textContent).toContain("These approved checks run before and after the move:");
    expect([...list.querySelectorAll("code")].map((c) => c.textContent)).toEqual(["npm run typecheck -- --pretty false", "npm test", "make  check"]);
    expect(list.querySelector(`[data-check-root="${LIB}"]`)!.textContent).toContain("make  check");
    expect(checks.mock.calls.map((c) => c[0]).sort()).toEqual([ROOT, LIB]);
    // A root whose edits are all unticked runs no check of its own.
    fireEvent.click(box("x.ts:3"));
    await waitFor(() => expect(list.querySelector(`[data-check-root="${LIB}"]`)).toBeNull());
    expect(list.querySelectorAll("code").length).toBe(2);
    fireEvent.click(applyBtn(v));
    await waitFor(() => expect(moveApply).toHaveBeenCalledTimes(1));
  });

  it("R10 before Apply: none approved says none run", async () => {
    setup(vi.fn(async () => openPlan()), { checks: vi.fn(async (root: string) => ({ schema: 1 as const, approved: [] as { root: string; command: string; approvedAt: string }[] })), moveApply: vi.fn(async () => done()) });
    await preview("a.txt", "b.txt");
    const list = await found(await view(), "[data-move-checks-before]");
    await waitFor(() => expect(list.textContent).toContain("No approved checks run before or after the move."));
    expect(list.querySelector("code")).toBeNull();
  });

  it("R10 before Apply: an unreadable list is said, and Apply still works", async () => {
    const moveApply = vi.fn(async () => done());
    setup(vi.fn(async () => openPlan()), { checks: vi.fn(async () => ({ ok: false, error: "failed", message: "ENGLISH" }) satisfies FileRefusal), moveApply });
    await preview("a.txt", "b.txt");
    const v = await view();
    const list = await found(v, "[data-move-checks-before]");
    await waitFor(() => expect(list.textContent).toContain("could not be read"));
    expect(v.textContent).not.toContain("ENGLISH");
    fireEvent.click(applyBtn(v));
    await waitFor(() => expect(moveApply).toHaveBeenCalledTimes(1));
    cleanup();
    setup(vi.fn(async () => openPlan()), { checks: vi.fn(async () => Promise.reject(new Error("unknown command"))), moveApply });
    await preview("a.txt", "b.txt");
    await waitFor(async () => expect((await found(await view(), "[data-move-checks-before]")).textContent).toContain("could not be read"));
  });

  it("R10 before Apply: in German too", async () => {
    setLangForTests("de");
    setup(vi.fn(async () => openPlan()), { checks: vi.fn(async (root: string) => ({ schema: 1 as const, approved: [{ root, command: "npm test", approvedAt: "x" }] })), moveApply: vi.fn(async () => done()) });
    await preview("a.txt", "b.txt", "Verschiebung mit Verweisen ansehen…", "Dateiaktionen", "Neuer Pfad in app (die Verschiebung wird nur angezeigt)");
    const v = await screen.findByRole("region", { name: "Vorschau der Verschiebung" });
    const list = await found(v, "[data-move-checks-before]");
    await waitFor(() => expect(list.textContent).toContain("Diese freigegebenen Prüfungen laufen vor und nach der Verschiebung:"));
    expect(list.querySelector("code")!.textContent).toBe("npm test");
    cleanup();
    setup(vi.fn(async () => openPlan()), { checks: vi.fn(async () => ({ schema: 1 as const, approved: [] as { root: string; command: string; approvedAt: string }[] })), moveApply: vi.fn(async () => done()) });
    await preview("a.txt", "b.txt", "Verschiebung mit Verweisen ansehen…", "Dateiaktionen", "Neuer Pfad in app (die Verschiebung wird nur angezeigt)");
    const none = await found(await screen.findByRole("region", { name: "Vorschau der Verschiebung" }), "[data-move-checks-before]");
    await waitFor(() => expect(none.textContent).toContain("Keine freigegebenen Prüfungen laufen vor oder nach der Verschiebung."));
  });

  it("closing the preview while Apply runs keeps a successful move: the tree refreshes and Undo is registered", async () => {
    let finish!: (r: MoveApplyJson) => void;
    const moveApply = vi.fn(() => new Promise<MoveApplyJson>((res) => (finish = res)));
    const undo = vi.fn(async () => ({ ok: true, entry: "e-42", op: "move" as const, state: "undone" as const, restored: [], conflicts: [] }));
    const { api, on } = setup(vi.fn(async () => openPlan()), { moveApply, undo });
    await preview("a.txt", "b.txt");
    const v = await view();
    fireEvent.click(applyBtn(v));
    await waitFor(() => expect(moveApply).toHaveBeenCalledTimes(1));
    fireEvent.click(within(v).getByRole("button", { name: "Close the move preview" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Move preview" })).toBeNull());
    const lists = (api.list as ReturnType<typeof vi.fn>).mock.calls.length;
    finish(done());
    // The Undo entry is registered: the toolbar's Undo names the move, and a toast offers Undo too.
    const tb = await screen.findByRole("button", { name: /^Undo: Moved a\.txt/ });
    await waitFor(() => expect(on.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "info", action: expect.objectContaining({ label: "Undo" }) })));
    await waitFor(() => expect((api.list as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(lists));
    expect(screen.queryByRole("region", { name: "Move preview" })).toBeNull();
    fireEvent.click(tb);
    await waitFor(() => expect(undo).toHaveBeenCalledWith("e-42"));
  });

  it("in German too: the Apply button, the result and a check outcome", async () => {
    setLangForTests("de");
    const moveApply = vi.fn(async () => done({ checks: [{ root: ROOT, command: "npm test", outcome: "broke" }] }));
    setup(vi.fn(async () => openPlan()), { moveApply });
    await preview("a.txt", "b.txt", "Verschiebung mit Verweisen ansehen…", "Dateiaktionen", "Neuer Pfad in app (die Verschiebung wird nur angezeigt)");
    const v = await screen.findByRole("region", { name: "Vorschau der Verschiebung" });
    fireEvent.click(within(v).getByRole("button", { name: "Verschiebung anwenden" }));
    const res = await found(v, "[data-move-result]");
    expect(res.textContent).toContain("2 Änderungen angewendet");
    expect(res.textContent).toContain("nach der Verschiebung kaputt");
    expect(within(res).getByRole("button", { name: "Verschiebung rückgängig machen" })).toBeTruthy();
  });
});
