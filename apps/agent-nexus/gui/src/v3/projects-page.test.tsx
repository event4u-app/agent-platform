/**
 * Projects are a place (road-to-projects-that-know-their-repositories 3.1, 3.3, 3.4; J10): the page lists the stored
 * projects with members (main first), sessions, open PRs and last activity; a project with no session shows and starts;
 * Settings reads each per-repository setting from its own file and an account rule edited there writes mappings.json
 * and nothing else; the Git view reads on open, fetches only selected rows, and shows an unreachable member as unknown.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { setLangForTests, t } from "../i18n/index.js";
import type { MappingRow, ProjectGitJson, ProjectGitMemberJson, ProjectJson, TreeDefaultJson } from "../ipc.js";
import { ProjectsSlot, type ProjectsIo, type ProjectsNav } from "./adapter/projects.js";
import { gitSummary, mainFirst, projectFacts } from "./projects.js";
import type { TableSession } from "./pages.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const API = "/code/api";
const WEB = "/code/web";
const SHOP: ProjectJson = {
  id: "p-1a2b3c4d",
  name: "Shop",
  revision: 2,
  pinned: false,
  archived: false,
  order: 0,
  members: [
    { kind: "repo", path: WEB, remote: null, main: false, present: true },
    { kind: "repo", path: API, remote: null, main: true, present: true, startFolder: "app" },
  ],
};
const EMPTY: ProjectJson = { ...SHOP, id: "p-00000000", name: "Quiet", members: [{ kind: "repo", path: "/code/quiet", remote: null, main: true, present: true }] };
const NOW = Date.parse("2026-12-07T12:00:00Z");
const row = (key: string, over: Partial<TableSession> = {}): TableSession => ({ key, title: key, state: "waiting", live: true, tool: "claude", account: { name: "work", color: "teal" }, branch: "main", pr: null, model: null, thinking: null, contextPct: null, lastActiveMs: NOW - 120_000, projectId: SHOP.id, projectRoot: API, ...over });

const gitRow = (over: Partial<ProjectGitMemberJson>): ProjectGitMemberJson => ({ path: API, name: "api", kind: "repo", main: true, state: "ok", branch: "main", headSha: "0f3c", upstream: "origin/main", ahead: 0, behind: 2, dirty: false, changed: 0, lastCommit: { sha: "0f3c", subject: "Fix the login", at: "2026-12-06T18:00:00Z" }, ...over });
const GIT: ProjectGitJson = { readAt: "2026-12-07T11:59:00Z", members: [gitRow({ path: WEB, name: "web", main: false, state: "unknown", reason: "missing", branch: null, headSha: null, upstream: null, ahead: null, behind: null, dirty: null, changed: null, lastCommit: null }), gitRow({})], fetched: null };

function io(over: Partial<ProjectsIo> = {}): ProjectsIo & Record<keyof ProjectsIo, ReturnType<typeof vi.fn>> {
  return {
    git: vi.fn(async (_id: string, fetch?: string) => ({ ...GIT, fetched: fetch ? { member: fetch, ok: true } : null })),
    mappings: vi.fn(async (): Promise<MappingRow[]> => [{ path: API, provider: "claude", target: "work" }]),
    map: vi.fn(async () => {}),
    unmap: vi.fn(async () => {}),
    tree: vi.fn(async (cwd: string): Promise<TreeDefaultJson> => ({ on: cwd === API, source: cwd === API ? "repo" : "install", repo: cwd, git: true, shared: [] })),
    ...over,
  } as never;
}

function page(over: Partial<ProjectsNav> = {}, x = io()) {
  const nav: ProjectsNav = {
    projects: [SHOP, EMPTY],
    error: null,
    reload: vi.fn(),
    sessions: [row("claude/work/a", { pr: { number: 12, ci: "SUCCESS", lifecycle: "OPEN" } }), row("claude/work/b", { live: false, lastActiveMs: NOW - 3_600_000 })],
    waiting: new Set(["claude/work/a"]),
    nowMs: NOW,
    accounts: { claude: ["work", "side"], codex: ["cx"], antigravity: [] },
    open: vi.fn(),
    start: vi.fn(),
    files: vi.fn(),
    selected: null,
    ...over,
  };
  const toast = vi.fn();
  render(<ProjectsSlot nav={nav} toast={toast} io={x} />);
  return { nav, io: x, toast };
}

describe("3.1 the Projects page", () => {
  it("lists the projects; the first shows its members' count, live and waiting sessions, open PRs and last activity; the list is read again on open", () => {
    const { nav } = page();
    expect(nav.reload).toHaveBeenCalledTimes(1);
    const list = screen.getByRole("navigation", { name: "Stored projects" });
    expect(within(list).getAllByRole("button").map((b) => b.textContent)).toEqual(["Shop2 repositories · 1 waiting on you", "Quiet1 repository"]);
    const shop = screen.getByRole("region", { name: "Shop" });
    expect(within(shop).getByText(/2 repositories · 1 live · 1 waiting on you · 1 open PR · Last activity/)).toBeTruthy();
    expect(within(shop).getByText(t("projects.page.prsFrom"))).toBeTruthy();
  });

  it("a project with zero sessions shows and starts (one click, in its main repository)", () => {
    const { nav } = page();
    fireEvent.click(screen.getByRole("button", { name: /Quiet/ }));
    const quiet = screen.getByRole("region", { name: "Quiet" });
    expect(within(quiet).getByText(t("projects.sessions.empty"))).toBeTruthy();
    expect(within(quiet).getByText(/0 live · 0 waiting on you · 0 open PRs · No activity yet/)).toBeTruthy();
    fireEvent.click(within(quiet).getByRole("button", { name: /New session/ }));
    expect(nav.start).toHaveBeenCalledWith(EMPTY);
  });

  it("Sessions tab: waiting first, then live, then earlier; a row opens its session", () => {
    const { nav } = page();
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Shop", "Waiting on you", "Earlier"]);
    fireEvent.click(screen.getByRole("button", { name: /claude\/work\/a/ }));
    expect(nav.open).toHaveBeenCalledWith("claude/work/a");
  });

  it("Repositories tab: main first with its start folder; Start here starts in that member; Files opens the tree on the project", () => {
    const { nav } = page();
    fireEvent.click(screen.getByRole("radio", { name: "Repositories" }));
    expect([...document.querySelectorAll("[data-member]")].map((e) => e.getAttribute("data-member"))).toEqual([API, WEB]);
    expect(screen.getByText(/starts in app/)).toBeTruthy();
    fireEvent.click(within(document.querySelector<HTMLElement>(`[data-member="${WEB}"]`)!).getByRole("button", { name: /Start here/ }));
    expect(nav.start).toHaveBeenCalledWith(SHOP, WEB);
    fireEvent.click(screen.getByRole("button", { name: /Files/ }));
    expect(nav.files).toHaveBeenCalledWith(SHOP);
  });

  it("a missing main repository: New session is off and the page says why", () => {
    const gone = { ...SHOP, members: SHOP.members.map((m) => (m.main ? { ...m, present: false } : m)) };
    page({ projects: [gone] });
    expect(screen.getByRole("alert").textContent).toBe(t("projects.error.missing-main"));
    expect((screen.getByRole("button", { name: /New session/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("pure parts: main first; facts count only this project's sessions", () => {
    expect(mainFirst(SHOP.members).map((m) => m.path)).toEqual([API, WEB]);
    const f = projectFacts(SHOP.id, [row("x"), row("y", { projectId: "p-other" })], new Set());
    expect(f.sessions.map((s) => s.key)).toEqual(["x"]);
  });
});

describe("3.3 Settings: start defaults and per-repository settings from their own files", () => {
  it("shows where a start lands, each repository's account rule (mappings.json) and tree default (worktree-default)", async () => {
    const x = io();
    page({}, x);
    fireEvent.click(screen.getByRole("radio", { name: "Settings" }));
    expect(screen.getByText(`In ${API}/app`)).toBeTruthy();
    await waitFor(() => expect(within(document.querySelector<HTMLElement>(`[data-settings-member="${API}"]`)!).getByText("Claude → work")).toBeTruthy());
    expect(x.tree).toHaveBeenCalledWith(API);
    expect(x.tree).toHaveBeenCalledWith(WEB);
    await waitFor(() => expect(screen.getByText(/a new session gets a tree of its own \(set for this repository\)/)).toBeTruthy());
    expect(within(document.querySelector<HTMLElement>(`[data-settings-member="${WEB}"]`)!).getByText(t("projects.settings.noRule"))).toBeTruthy();
  });

  it("editing an account rule writes mappings.json (map), nothing else", async () => {
    const x = io();
    const { toast } = page({}, x);
    fireEvent.click(screen.getByRole("radio", { name: "Settings" }));
    const web = await waitFor(() => document.querySelector<HTMLElement>(`[data-settings-member="${WEB}"]`)!);
    await waitFor(() => expect(within(web).getByText(t("projects.settings.noRule"))).toBeTruthy());
    fireEvent.click(within(web).getByRole("button", { name: "Change…" }));
    fireEvent.click(within(web).getByRole("combobox", { name: "Account" }));
    fireEvent.click(screen.getByRole("option", { name: "side" }));
    fireEvent.click(within(web).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(x.map).toHaveBeenCalledWith("claude", { profile: "side" }, WEB));
    expect(x.map).toHaveBeenCalledTimes(1);
    expect(x.unmap).not.toHaveBeenCalled();
    // Only reads besides it: the rules again after the write, the tree defaults, never Git.
    expect(x.git).not.toHaveBeenCalled();
    await waitFor(() => expect(x.mappings).toHaveBeenCalledTimes(2));
    expect(toast).toHaveBeenCalledWith({ tone: "info", text: "Account rule for web saved in mappings.json" });
  });

  it("removing a rule is unmap for that tool and path only", async () => {
    const x = io();
    page({}, x);
    fireEvent.click(screen.getByRole("radio", { name: "Settings" }));
    const api = await waitFor(() => document.querySelector<HTMLElement>(`[data-settings-member="${API}"]`)!);
    fireEvent.click(await within(api).findByRole("button", { name: "Remove rule" }));
    await waitFor(() => expect(x.unmap).toHaveBeenCalledWith(API, "claude"));
    expect(x.map).not.toHaveBeenCalled();
  });
});

describe("3.4 the project's Git view (J10)", () => {
  it("is read when it opens, main first; an unreachable member shows unknown, never clean", async () => {
    const x = io();
    page({}, x);
    expect(x.git).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Git$/ }));
    await waitFor(() => expect(x.git).toHaveBeenCalledWith(SHOP.id, undefined));
    await screen.findByText(/Fix the login/);
    const rows = [...document.querySelectorAll("[data-git-member]")];
    expect(rows.map((e) => e.getAttribute("data-git-member"))).toEqual([API, WEB]);
    const web = rows[1] as HTMLElement;
    expect(web.querySelector("[data-git-state]")!.textContent).toBe("unknown · the folder is gone");
    expect(web.textContent).not.toMatch(/clean/);
    expect((rows[0] as HTMLElement).querySelector("[data-git-state]")!.textContent).toBe("clean");
    expect(screen.getByText(/origin\/main · 0 ahead · 2 behind/)).toBeTruthy();
    // No checkbox to fetch a member git cannot read.
    expect(within(web).queryByRole("checkbox")).toBeNull();
  });

  it("Fetch acts on the selected rows only, one call each, and says what came of it", async () => {
    const x = io();
    const { toast } = page({}, x);
    fireEvent.click(screen.getByRole("radio", { name: "Git" }));
    await screen.findByText(/Fix the login/);
    const fetch = screen.getByRole("button", { name: "Fetch selected" }) as HTMLButtonElement;
    expect(fetch.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select api" }));
    fireEvent.click(fetch);
    await waitFor(() => expect(x.git).toHaveBeenCalledWith(SHOP.id, API));
    expect(x.git.mock.calls.filter((c) => c[1])).toEqual([[SHOP.id, API]]);
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ tone: "info", text: "Fetched api" }));
  });

  it("gitSummary: a missing dirty flag on an ok row is unknown too", () => {
    expect(gitSummary(gitRow({ dirty: null })).state).toBe("unknown");
    expect(gitSummary(gitRow({ dirty: true, changed: 3 })).state).toBe("3 changed");
    expect(gitSummary(gitRow({ state: "no-git", dirty: null })).state).toBe("not in a repository");
  });

  it("in German: unbekannt, never sauber", async () => {
    setLangForTests("de");
    page();
    fireEvent.click(screen.getByRole("button", { name: /^Git$/ }));
    await screen.findByText(/Fix the login/);
    expect(document.querySelectorAll("[data-git-state]")[1]!.textContent).toBe("unbekannt · der Ordner fehlt");
  });
});
