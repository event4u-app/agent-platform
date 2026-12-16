/**
 * A start knows its project (road-to-projects-that-know-their-repositories 2.1, 2.5; J3, J4, J14; AC2):
 * the New-session dialog offers project, repository (main preselected) and the reach; every start in a project
 * goes through `project resolve`, so plain starts land in the main repository, another member is one pick, and a
 * missing main repository starts nothing anywhere else.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { setLangForTests, t, tp } from "../i18n/index.js";
import { choiceFlags, ProjectCliError } from "../ipc.js";
import { NewSessionDialog, REACH_MAX, planInProject, type NewSessionFacts, type NewSessionPlan, type ProjectChoice } from "./dialogs.js";
import { dispatchV3, within, type DispatchDeps } from "./adapter/actions.js";
import { projectChoice, startChoice, startCommand, startProjectFor } from "./adapter/data.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const API = "/code/api";
const WEB = "/code/web";
const SHOP: ProjectChoice = {
  id: "p-1a2b3c4d",
  name: "Shop",
  revision: 4,
  members: [
    { path: API, name: "api", main: true, present: true },
    { path: WEB, name: "web", main: false, present: true },
  ],
};
const base: NewSessionPlan = { folder: "/code/elsewhere", gitState: null, worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" };
const facts = (over: Partial<NewSessionFacts> = {}): NewSessionFacts => ({
  terminalApp: "Terminal.app",
  hosting: "persistent",
  thinkingLevels: { claude: ["low", "high"], codex: [], antigravity: [] },
  account: { name: "work", color: "teal", reason: "the only account", limits: { key: "claude/work", tool: "claude", name: "work", color: "teal", protect: 98, next: false, signIn: false, checkedMs: 0, windows: [] }, why: [], paceText: null },
  command: "agent-nexus host start",
  nowMs: 0,
  models: { claude: [], codex: [], antigravity: [] },
  folders: ["/code/elsewhere"],
  home: "/Users/me",
  accounts: { claude: [{ name: "work", color: "teal" }], codex: [], antigravity: [] },
  projects: [SHOP],
  ...over,
});
const startButton = () => screen.getByText(/Start here/).closest("button") as HTMLButtonElement;

describe("2.1 the New-session dialog on a stored project", () => {
  it("opens on the project and its main repository, says the reach, and starts with the project named (the folder is resolved at the start)", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={planInProject(base, SHOP)} facts={facts()} onStart={onStart} onClose={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("Shop");
    expect(screen.getByRole("combobox", { name: "Repository" }).textContent).toContain("api");
    expect(screen.getByText(/The session reaches api/)).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Folder" })).toBeNull();
    fireEvent.click(startButton());
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ project: { id: SHOP.id, name: "Shop" }, folder: API }));
    expect(onStart.mock.calls[0][0].repo).toBeUndefined();
  });

  it("another member is one pick", () => {
    const onStart = vi.fn();
    const onChange = vi.fn();
    render(<NewSessionDialog initial={planInProject(base, SHOP)} facts={facts()} onStart={onStart} onChange={onChange} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Repository" }));
    fireEvent.click(screen.getByRole("option", { name: /web/ }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ project: { id: SHOP.id, name: "Shop" }, repo: WEB, folder: WEB }));
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0]).toEqual(expect.objectContaining({ repo: WEB, folder: WEB }));
  });

  it("J4: a main repository that is gone blocks the start and says why; another member still starts", () => {
    const gone: ProjectChoice = { ...SHOP, members: [{ ...SHOP.members[0]!, present: false }, SHOP.members[1]!] };
    const onStart = vi.fn();
    render(<NewSessionDialog initial={planInProject(base, gone)} facts={facts({ projects: [gone] })} onStart={onStart} onClose={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toBe(t("projects.error.missing-main"));
    expect(startButton().disabled).toBe(true);
    fireEvent.click(startButton());
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("combobox", { name: "Repository" }));
    fireEvent.click(screen.getByRole("option", { name: /web/ }));
    expect(startButton().disabled).toBe(false);
  });

  it("\"No project\" goes back to the folder field; without stored projects there is no project field at all (J2)", () => {
    const onChange = vi.fn();
    render(<NewSessionDialog initial={planInProject(base, SHOP)} facts={facts()} onChange={onChange} onStart={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Project" }));
    fireEvent.click(screen.getByRole("option", { name: /No project/ }));
    expect(screen.getByRole("combobox", { name: "Folder" })).toBeTruthy();
    expect(onChange.mock.calls.at(-1)![0].project).toBeUndefined();
    cleanup();
    render(<NewSessionDialog initial={base} facts={facts({ projects: undefined })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Folder" })).toBeTruthy();
  });

  it("in German the fields and the block are German", () => {
    setLangForTests("de");
    const gone: ProjectChoice = { ...SHOP, members: [{ ...SHOP.members[0]!, present: false }, SHOP.members[1]!] };
    render(<NewSessionDialog initial={planInProject(base, gone)} facts={facts({ projects: [gone] })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: "Projekt" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Haupt-Repository");
  });
});

function deps(resolve: (id: string, dir?: string) => Promise<{ cwd: string }>) {
  const hostStart = vi.fn(async () => "claude/work/new");
  const startInTerminal = vi.fn(async () => {});
  const toast = vi.fn();
  const d = { ipc: { hostStart, startInTerminal, resolveProjectStart: vi.fn(resolve) }, toast, refresh: vi.fn(), rememberStart: vi.fn(), openTab: vi.fn(), draftStart: vi.fn() } as unknown as DispatchDeps;
  return { d, hostStart, startInTerminal, toast, resolve: d.ipc.resolveProjectStart as ReturnType<typeof vi.fn> };
}

describe("AC2 starts in a project go through the resolution (J14)", () => {
  it("ten plain starts in a two-repository project land in the main one", async () => {
    const { d, hostStart, resolve } = deps(async () => ({ cwd: API }));
    for (let i = 0; i < 10; i++) await dispatchV3({ type: "start", plan: planInProject(base, SHOP) }, d);
    expect(resolve).toHaveBeenCalledTimes(10);
    expect(resolve.mock.calls.every((c) => c[0] === SHOP.id && c[1] === undefined)).toBe(true);
    expect(hostStart.mock.calls.map((c) => (c as unknown[])[1])).toEqual(Array(10).fill(API));
  });

  it("the other member is one pick: the start resolves that member and lands there", async () => {
    const { d, hostStart, resolve } = deps(async (_id, dir) => ({ cwd: dir ?? API }));
    await dispatchV3({ type: "start", plan: planInProject(base, SHOP, WEB) }, d);
    expect(resolve).toHaveBeenCalledWith(SHOP.id, WEB);
    expect((hostStart.mock.calls[0] as unknown[])[1]).toBe(WEB);
  });

  it("the main repository's start folder: the resolution's answer wins over the folder shown", async () => {
    const { d, hostStart } = deps(async () => ({ cwd: `${API}/app` }));
    await dispatchV3({ type: "start", plan: planInProject(base, SHOP) }, d);
    expect((hostStart.mock.calls[0] as unknown[])[1]).toBe(`${API}/app`);
  });

  it("a folder picked below a member (the tree) stays the folder; the resolution only vouches for it", async () => {
    const { d, startInTerminal } = deps(async () => ({ cwd: WEB }));
    await dispatchV3({ type: "start", plan: { ...planInProject(base, SHOP, WEB), folder: `${WEB}/src`, where: "terminal" } }, d);
    expect((startInTerminal.mock.calls[0] as unknown[])[1]).toBe(`${WEB}/src`);
    expect(within(`${WEB}/src`, WEB)).toBe(true);
    expect(within("/code/website", WEB)).toBe(false);
  });

  it("with the main repository missing no start lands anywhere else, and the window says why", async () => {
    const { d, hostStart, startInTerminal, toast } = deps(async () => {
      throw new ProjectCliError("missing-main", "the main repository of \"Shop\" is not there");
    });
    await dispatchV3({ type: "start", plan: planInProject(base, SHOP) }, d);
    expect(hostStart).not.toHaveBeenCalled();
    expect(startInTerminal).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith({ tone: "alert", text: t("projects.start.failed", { reason: t("projects.error.missing-main") }) });
  });

  it("a start with no project runs as before, without a resolution", async () => {
    const { d, hostStart, resolve } = deps(async () => ({ cwd: API }));
    await dispatchV3({ type: "start", plan: base }, d);
    expect(resolve).not.toHaveBeenCalled();
    expect((hostStart.mock.calls[0] as unknown[])[1]).toBe("/code/elsewhere");
  });
});

describe("J4 the dialog's default project", () => {
  const stored: import("../ipc.js").ProjectJson = { id: SHOP.id, name: "Shop", revision: 1, pinned: false, archived: false, order: 0, members: [{ kind: "repo", path: WEB, remote: null, main: false, present: true }, { kind: "repo", path: API, remote: null, main: true, present: true }] };
  const session = (cwd: string, mtimeMs: number, project?: { id: string; name: string; member: string }) => ({ provider: "claude", profile: "work", sessionId: `s${mtimeMs}`, projectDir: "", cwd, mtimeMs, live: true, summary: null, ...(project ? { project } : {}) }) as never;

  it("the newest session's stored project, with its members main first; a folder in no project has none (J2)", () => {
    const rows = [session(WEB, 2, { id: SHOP.id, name: "Shop", member: WEB }), session("/code/other", 1)];
    expect(startProjectFor(WEB, rows, [stored])?.id).toBe(SHOP.id);
    expect(startProjectFor("/code/other", rows, [stored])).toBeNull();
    expect(startProjectFor(WEB, rows, [])).toBeNull();
    expect(projectChoice(stored).members.map((m) => [m.name, m.main])).toEqual([["api", true], ["web", false]]);
  });
});

import casesJson from "../../../tests/fixtures/projects/start-cases.json?raw";
import allowlistJson from "../../src-tauri/cli-allowlist.json?raw";

describe("2.2 shared fixture: the dialog asks the resolution what the CLI is asked", () => {
  type Case = { name: string; input: { project?: string; repo?: string; cwd?: string }; expect: { folder?: string; project?: string | null; error?: string } };
  const cases = (JSON.parse(casesJson) as { cases: Case[] }).cases;
  // The fixture's projects as the dialog offers them: Shop = api (main), web, js; Other = js (main); Gone = gone (main).
  const choice = (name: string): ProjectChoice => {
    const m = (n: string, main = false, present = true) => ({ path: n, name: n, main, present });
    return name === "Shop" ? { id: "p-00000001", name, revision: 1, members: [m("api", true), m("web"), m("js")] } : name === "Other" ? { id: "p-00000002", name, revision: 1, members: [m("js", true)] } : { id: "p-00000003", name, revision: 1, members: [m("gone", true, false)] };
  };
  // A start the dialog makes names a project; one without is a folder start and needs no resolution here.
  const projectCases = cases.filter((c) => c.input.project);

  it.each(projectCases.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    const p = choice(c.input.project!);
    const asked = c.input.repo ?? c.input.cwd;
    const member = p.members.find((m) => m.path === asked);
    if (asked && !member) {
      // The dialog offers members only: a folder outside the project cannot be picked, so it never reaches the CLI.
      expect(c.expect.error).toBe("no-member");
      expect(planInProject(base, p, asked).repo).toBeUndefined();
      return;
    }
    const { d, hostStart, toast, resolve } = deps(async (id, dir) => {
      // What the CLI answers for the same input (the fixture's expectation), keyed by what the dialog sent:
      // the main member goes as no --repo at all, as the CLI's own default.
      expect(id).toBe(p.id);
      expect(dir).toBe(member && !member.main ? member.path : undefined);
      if (c.expect.error) throw new ProjectCliError(c.expect.error, "");
      return { cwd: c.expect.folder! };
    });
    const plan = planInProject(base, p, c.input.repo ?? c.input.cwd);
    await dispatchV3({ type: "start", plan }, d);
    expect(resolve).toHaveBeenCalledTimes(1);
    if (c.expect.error) {
      expect(hostStart).not.toHaveBeenCalled();
      expect(toast.mock.calls[0]![0].text).toContain(t(`projects.error.${c.expect.error}` as never));
    } else expect((hostStart.mock.calls[0] as unknown[])[1]).toBe(c.expect.folder);
  });
});

describe("4.3 the advisor in the project's start defaults", () => {
  const withAdvisor: ProjectChoice = { ...SHOP, defaults: { tool: "claude", tools: { claude: { model: "sonnet", effort: "high", advisor: "opus" } } } };

  it("prefill takes the stored advisor, and Set as default writes it back by name", async () => {
    const plan = planInProject(base, withAdvisor);
    expect(plan.advisor).toBe("opus");
    expect(planInProject(base, SHOP).advisor).toBeUndefined();
    const set = vi.fn(async () => ({}));
    await dispatchV3({ type: "project-default", plan, revision: 4 }, { ipc: { setProjectDefault: set }, toast: vi.fn(), reloadProjects: vi.fn() } as unknown as DispatchDeps);
    expect(set).toHaveBeenCalledWith(SHOP.id, 4, expect.objectContaining({ tool: "claude", model: "sonnet", effort: "high", advisor: "opus" }));
  });

  it("a plan without an advisor writes none", async () => {
    const set = vi.fn(async () => ({}));
    await dispatchV3({ type: "project-default", plan: planInProject(base, SHOP), revision: 4 }, { ipc: { setProjectDefault: set }, toast: vi.fn(), reloadProjects: vi.fn() } as unknown as DispatchDeps);
    expect((set.mock.calls as unknown[][])[0]![2]).not.toHaveProperty("advisor");
  });
});

describe("2.1 start defaults in the project record (`project set-default`)", () => {
  const withDefaults: ProjectChoice = { ...SHOP, defaults: { repo: WEB, tool: "codex", where: "terminal", tools: { codex: { model: "gpt-5", effort: "medium", account: "cx", tree: true } } } };
  const factsD = (p: ProjectChoice = withDefaults) =>
    facts({ projects: [p], thinkingLevels: { claude: ["low", "high"], codex: ["low", "medium", "high"], antigravity: [] }, accounts: { claude: [{ name: "work", color: "teal" }], codex: [{ name: "cx", color: "green" }], antigravity: [] } });

  it("prefill: choosing the project takes its stored repository, tool, place and that tool's choices — not the last pick", () => {
    const plan = planInProject({ ...base, remembered: true, model: "sonnet" }, withDefaults);
    expect(plan).toEqual(expect.objectContaining({ repo: WEB, folder: WEB, tool: "codex", model: "gpt-5", thinking: "medium", account: "cx", where: "terminal", worktree: true, treeChosen: true, fromDefault: true }));
    render(<NewSessionDialog initial={plan} facts={factsD()} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText(t("projects.dialog.subDefault"))).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Repository" }).textContent).toContain("web");
    expect(screen.getByRole("radio", { name: "Codex" }).getAttribute("aria-checked")).toBe("true");
    // The stored tree choice holds over the repository default the dialog reads.
    cleanup();
    render(<NewSessionDialog initial={plan} facts={{ ...factsD(), tree: { on: false, source: "install", git: true } }} onStart={vi.fn()} onClose={vi.fn()} />);
    expect((screen.getByRole("checkbox", { name: /worktree/i }) as HTMLInputElement).checked).toBe(true);
  });

  it("a stored default repository is only the preselection: picking another member keeps the rest; no defaults leaves the plan as it was", () => {
    expect(planInProject(base, withDefaults, API, false)).toEqual(expect.objectContaining({ folder: API, tool: "claude" }));
    expect(planInProject(base, withDefaults, API, false).repo).toBeUndefined();
    expect(planInProject(base, SHOP).fromDefault).toBeUndefined();
    expect(planInProject(base, SHOP).tool).toBe("claude");
  });

  it("\"Set as default\" writes the plan as shown, against the project's revision", async () => {
    const onSetDefault = vi.fn();
    const onStart = vi.fn();
    render(<NewSessionDialog initial={planInProject(base, withDefaults)} facts={factsD()} onStart={onStart} onSetDefault={onSetDefault} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Set as default" }));
    expect(onSetDefault).toHaveBeenCalledWith(expect.objectContaining({ project: { id: SHOP.id, name: "Shop" }, tool: "codex", repo: WEB }));
    expect(onStart).not.toHaveBeenCalled();
    const set = vi.fn(async () => ({}));
    const toast = vi.fn();
    const reloadProjects = vi.fn();
    await dispatchV3({ type: "project-default", plan: planInProject(base, withDefaults), revision: 4 }, { ipc: { setProjectDefault: set }, toast, reloadProjects } as unknown as DispatchDeps);
    expect(set).toHaveBeenCalledWith(SHOP.id, 4, { repo: WEB, tool: "codex", model: "gpt-5", effort: "medium", account: "cx", tree: true, where: "terminal" });
    expect(toast).toHaveBeenCalledWith({ tone: "info", text: "Saved as the start default of Shop" });
    expect(reloadProjects).toHaveBeenCalled();
  });

  it("a stale revision reads the projects again and tells the person; nothing else is written", async () => {
    setLangForTests("de");
    const set = vi.fn(async () => {
      throw new ProjectCliError("stale-revision", "changed");
    });
    const toast = vi.fn();
    const reloadProjects = vi.fn();
    await dispatchV3({ type: "project-default", plan: planInProject(base, SHOP), revision: 3 }, { ipc: { setProjectDefault: set }, toast, reloadProjects } as unknown as DispatchDeps);
    expect(set).toHaveBeenCalledTimes(1);
    expect(reloadProjects).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0]![0]).toEqual({ tone: "alert", text: t("projects.default.stale", { name: "Shop" }) });
    expect(toast.mock.calls[0]![0].text).toMatch(/hat sich geändert/);
  });

  it("a plain start does not write defaults", async () => {
    const { d, hostStart } = deps(async () => ({ cwd: WEB }));
    const set = vi.fn();
    (d.ipc as unknown as { setProjectDefault: typeof set }).setProjectDefault = set;
    await dispatchV3({ type: "start", plan: planInProject(base, withDefaults) }, d);
    expect(hostStart).not.toHaveBeenCalled();
    expect((d.ipc.startInTerminal as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    expect(set).not.toHaveBeenCalled();
    // The dialog's Start is a start, never a default.
    const onSetDefault = vi.fn();
    render(<NewSessionDialog initial={planInProject(base, withDefaults)} facts={factsD()} onStart={vi.fn()} onSetDefault={onSetDefault} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText(/Start in Terminal.app/).closest("button")!);
    expect(onSetDefault).not.toHaveBeenCalled();
  });
});

describe("2.3 reach: the other members of the project, ticked per start (J6)", () => {
  const DOCS = "/code/docs";
  const TRIO: ProjectChoice = { ...SHOP, members: [...SHOP.members, { path: DOCS, name: "docs", main: false, present: true }] };
  const addDirFacts = (over: Partial<NewSessionFacts> = {}) => facts({ projects: [TRIO], addDirTools: { claude: true, codex: false, antigravity: true }, ...over });
  const open = (plan: NewSessionPlan, f = addDirFacts()) => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={plan} facts={f} onStart={onStart} onClose={vi.fn()} />);
    return onStart;
  };

  it("a tool with addDir and a project of several members: the other members are checkboxes, none ticked, the start's own member is not one", () => {
    const onStart = open(planInProject(base, TRIO));
    const boxes = screen.getAllByRole("checkbox", { name: /^(web|docs)$/ }) as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([false, false]);
    expect(screen.queryByRole("checkbox", { name: "api" })).toBeNull();
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0].reach).toBeUndefined();
  });

  it("at most REACH_MAX members can be ticked, the number the CLI allowlist accepts; the rest wait, with a hint (review 2026-12-16)", () => {
    const many: ProjectChoice = { ...SHOP, members: [...SHOP.members, ...Array.from({ length: 10 }, (_, i) => ({ path: `/code/m${i}`, name: `m${i}`, main: false, present: true }))] };
    const onStart = open(planInProject(base, many), addDirFacts({ projects: [many] }));
    const names = ["web", ...Array.from({ length: 10 }, (_, i) => `m${i}`)];
    for (const n of names.slice(0, REACH_MAX)) fireEvent.click(screen.getByRole("checkbox", { name: n }));
    const box = (n: string) => screen.getByRole("checkbox", { name: n }) as HTMLInputElement;
    expect(names.slice(0, REACH_MAX).every((n) => box(n).checked && !box(n).disabled)).toBe(true);
    expect(names.slice(REACH_MAX).every((n) => box(n).disabled)).toBe(true);
    // Unticking one frees a place again.
    fireEvent.click(box("web"));
    expect(box(names[REACH_MAX]!).disabled).toBe(false);
    fireEvent.click(box("web"));
    expect(screen.getByText(tp("projects.dialog.reachMax", REACH_MAX))).toBeTruthy();
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0].reach).toHaveLength(REACH_MAX);
    const allow = JSON.parse(allowlistJson) as { commands: { id: string; args: unknown[] }[] };
    for (const id of ["host-start", "run-new-window"]) {
      const shape = allow.commands.find((c) => c.id === id)!;
      expect(JSON.stringify(shape.args).split('"--reach"').length - 1, id).toBe(REACH_MAX);
    }
  });

  it("ticking two members puts both on the plan, by path; unticking one takes it off, unticking all leaves no reach", () => {
    const onStart = open(planInProject(base, TRIO));
    const box = (n: string) => screen.getByRole("checkbox", { name: n }) as HTMLInputElement;
    for (const n of ["docs", "web", "docs", "docs"]) fireEvent.click(box(n));
    expect(box("web").checked).toBe(true);
    expect(box("docs").checked).toBe(true);
    fireEvent.click(box("web"));
    fireEvent.click(box("web"));
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0].reach).toEqual([WEB, DOCS]);
    // One unticked: only the other goes.
    fireEvent.click(box("web"));
    fireEvent.click(startButton());
    expect(onStart.mock.calls[1][0].reach).toEqual([DOCS]);
    // All unticked: no reach at all.
    fireEvent.click(box("docs"));
    fireEvent.click(startButton());
    expect(onStart.mock.calls[2][0].reach).toBeUndefined();
  });

  it("two members with the same folder name tick apart, are told apart by their path, and go by path (review2 2)", () => {
    const twins: ProjectChoice = { ...SHOP, members: [SHOP.members[0]!, { path: "/a/web", name: "web", main: false, present: true }, { path: "/b/web", name: "web", main: false, present: true }] };
    const onStart = open(planInProject(base, twins), addDirFacts({ projects: [twins] }));
    const a = screen.getByRole("checkbox", { name: "/a/web" }) as HTMLInputElement;
    const b = screen.getByRole("checkbox", { name: "/b/web" }) as HTMLInputElement;
    // The visible label stays the name.
    expect(screen.getAllByText("web", { selector: "span" })).toHaveLength(2);
    fireEvent.click(a);
    expect([a.checked, b.checked]).toEqual([true, false]);
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0].reach).toEqual(["/a/web"]);
  });

  it("a project switch drops the ticks; a member that is not there is never sent; the plan's reach is deduplicated and capped (review2 1, 4)", () => {
    const other: ProjectChoice = { ...TRIO, id: "p-other", name: "Other" };
    expect(planInProject({ ...planInProject(base, TRIO), reach: [WEB] }, other).reach).toBeUndefined();
    expect(planInProject({ ...planInProject(base, TRIO), reach: [WEB] }, TRIO).reach).toEqual([WEB]);
    const away: ProjectChoice = { ...TRIO, members: [TRIO.members[0]!, { ...TRIO.members[1]!, present: false }, TRIO.members[2]!] };
    const onStart = open({ ...planInProject(base, away), reach: [WEB, DOCS] }, addDirFacts({ projects: [away] }));
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0].reach).toEqual([DOCS]);
    cleanup();
    const many: ProjectChoice = { ...SHOP, members: [...SHOP.members, ...Array.from({ length: 10 }, (_, i) => ({ path: `/code/m${i}`, name: `m${i}`, main: false, present: true }))] };
    const paths = many.members.slice(1).map((m) => m.path);
    const o2 = open({ ...planInProject(base, many), reach: [WEB, WEB, ...paths] }, addDirFacts({ projects: [many] }));
    fireEvent.click(startButton());
    expect(o2.mock.calls[0][0].reach).toEqual(paths.slice(0, REACH_MAX));
  });

  it("the landing repository switched to a ticked member drops it from the ticks, so it no longer counts toward the most (review2 3)", () => {
    const many: ProjectChoice = { ...SHOP, members: [...SHOP.members, ...Array.from({ length: 10 }, (_, i) => ({ path: `/code/m${i}`, name: `m${i}`, main: false, present: true }))] };
    const onStart = open(planInProject(base, many), addDirFacts({ projects: [many] }));
    const names = ["web", ...Array.from({ length: 10 }, (_, i) => `m${i}`)];
    for (const n of names.slice(0, REACH_MAX)) fireEvent.click(screen.getByRole("checkbox", { name: n }));
    expect((screen.getByRole("checkbox", { name: names[REACH_MAX]! }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("combobox", { name: t("projects.dialog.repository") }));
    fireEvent.click(screen.getByRole("option", { name: /^web/ }));
    expect(screen.queryByRole("checkbox", { name: "web" })).toBeNull();
    expect((screen.getByRole("checkbox", { name: names[REACH_MAX]! }) as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0].reach).not.toContain(WEB);
    expect(onStart.mock.calls[0][0].reach).toHaveLength(REACH_MAX - 1);
  });

  it("a tool without addDir (Codex): one sentence says the others need their own session, and there are no checkboxes", () => {
    const onStart = open({ ...planInProject(base, TRIO), tool: "codex", model: "" });
    expect(screen.queryAllByRole("checkbox", { name: /^(web|docs)$/ })).toHaveLength(0);
    expect(screen.getByText(t("projects.dialog.reachOwnSession"))).toBeTruthy();
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0].reach).toBeUndefined();
  });

  it("a project of one member offers nothing to reach, and a start with no project none either", () => {
    const solo: ProjectChoice = { ...SHOP, members: [SHOP.members[0]!] };
    open(planInProject(base, solo), addDirFacts({ projects: [solo] }));
    expect(screen.queryAllByRole("checkbox", { name: /^(web|docs)$/ })).toHaveLength(0);
    expect(screen.queryByText(t("projects.dialog.reachOwnSession"))).toBeNull();
    cleanup();
    open(base);
    expect(screen.queryAllByRole("checkbox", { name: /^(web|docs)$/ })).toHaveLength(0);
  });

  it("switching to a tool without addDir drops the ticks, and switching back does not bring them back", () => {
    const onStart = open(planInProject(base, TRIO));
    fireEvent.click(screen.getByRole("checkbox", { name: "web" }));
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(screen.queryAllByRole("checkbox", { name: /^(web|docs)$/ })).toHaveLength(0);
    fireEvent.click(screen.getByRole("radio", { name: "Claude" }));
    expect((screen.getByRole("checkbox", { name: "web" }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0].reach).toBeUndefined();
  });

  it("a tick of a member that left the project is never passed; a plan on Codex never passes reach", () => {
    const onStart = open({ ...planInProject(base, TRIO), reach: [WEB, "/code/gone"] });
    fireEvent.click(startButton());
    expect(onStart.mock.calls[0][0].reach).toEqual([WEB]);
    cleanup();
    const o2 = open({ ...planInProject(base, TRIO), tool: "codex", model: "", reach: [WEB] });
    fireEvent.click(startButton());
    expect(o2.mock.calls[0][0].reach).toBeUndefined();
  });

  it("the start passes one --reach per ticked member, on both the hosted and the terminal call", async () => {
    const { d, hostStart, startInTerminal } = deps(async () => ({ cwd: API }));
    const plan = { ...planInProject(base, TRIO), reach: [WEB, DOCS] };
    await dispatchV3({ type: "start", plan }, d);
    expect((hostStart.mock.calls[0] as unknown[])[3]).toEqual(expect.objectContaining({ reach: [WEB, DOCS] }));
    await dispatchV3({ type: "start", plan: { ...plan, where: "terminal" } }, d);
    expect((startInTerminal.mock.calls[0] as unknown[])[3]).toEqual(expect.objectContaining({ reach: [WEB, DOCS] }));
    expect(choiceFlags({ reach: [WEB, DOCS] })).toEqual(["--reach", WEB, "--reach", DOCS]);
  });

  it("a plain start passes no reach, a tool without addDir never passes it, and the preview shows the flags", () => {
    expect(startChoice(planInProject(base, TRIO)).reach).toBeUndefined();
    expect(startChoice({ ...planInProject(base, TRIO), tool: "codex", reach: [WEB] }).reach).toBeUndefined();
    expect(startChoice({ ...planInProject(base, TRIO), reach: [WEB] }).reach).toEqual([WEB]);
    expect(startCommand({ ...planInProject(base, TRIO), reach: [WEB] }, null)).toContain(`--reach ${WEB}`);
  });

  it("German: the checkboxes' label and the Codex sentence are German", () => {
    setLangForTests("de");
    open(planInProject(base, TRIO));
    expect(screen.getByText(t("projects.dialog.reachMore"))).toBeTruthy();
    expect(t("projects.dialog.reachMore")).not.toBe("Also reach");
    cleanup();
    open({ ...planInProject(base, TRIO), tool: "codex", model: "" });
    expect(screen.getByText(t("projects.dialog.reachOwnSession"))).toBeTruthy();
    expect(t("projects.dialog.reachOwnSession")).not.toBe("This tool reaches one repository per session; the other repositories need a session of their own.");
  });
});
