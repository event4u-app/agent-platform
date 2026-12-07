/**
 * Projects in the window (road-to-projects-that-know-their-repositories 2.5, 3.1, 3.2; J4, J13): the Projects page
 * from the left stripe, one click from it starts in the main repository, the header switcher scopes the lists while
 * Needs you stays global and says how many wait elsewhere, and the header's + opens the dialog on the project in scope.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { ProjectJson } from "../ipc.js";
import type { ProjectsPageNav } from "./projects.js";
import { V3Window, type V3Data, type V3Slots } from "./window.js";
import { data, slots } from "./window-fixture.js";
import { installMemoryStorage } from "../redesign/engines/test-storage.js";
import type { TableSession } from "./pages.js";

installMemoryStorage();
afterEach(cleanup);

const SHOP: ProjectJson = { id: "p-1a2b3c4d", name: "Shop", revision: 1, pinned: false, archived: false, order: 0, members: [{ kind: "repo", path: "/code/api", remote: null, main: true, present: true }, { kind: "repo", path: "/code/web", remote: null, main: false, present: true }] };
const BLOG: ProjectJson = { ...SHOP, id: "p-0000beef", name: "Blog", members: [{ kind: "repo", path: "/code/blog", remote: null, main: true, present: true }] };

const tableRow = (key: string, projectId: string | null, over: Partial<TableSession> = {}): TableSession => ({ key, title: key, state: "working", live: true, tool: "claude", account: { name: "work", color: "teal" }, branch: null, pr: null, model: null, thinking: null, contextPct: null, lastActiveMs: Date.now(), projectId, ...over });

function setup(over: Partial<V3Data> = {}) {
  const d = data();
  d.sessions = [
    { key: "s1", title: "Event store", state: "working", account: { name: "work", nearLimit: false }, branch: "feat/store", pr: null, children: [], needsYou: false },
    { key: "s2", title: "Blog post", state: "needs-you", account: { name: "work", nearLimit: false }, branch: "main", pr: null, children: [], needsYou: true },
  ];
  d.table = [tableRow("s1", SHOP.id), tableRow("s2", BLOG.id, { state: "needs-you" })];
  d.projects = [SHOP, BLOG];
  d.newSession = { ...d.newSession, facts: { ...d.newSession.facts, projects: [SHOP, BLOG].map((p) => ({ id: p.id, name: p.name, revision: p.revision, members: p.members.map((m) => ({ path: m.path, name: m.path.split("/").pop()!, main: m.main, present: m.present })) })) } };
  Object.assign(d, over);
  const navs: ProjectsPageNav[] = [];
  const s: V3Slots = { ...slots, projects: (nav) => (navs.push(nav), <section aria-label="Projects page"><button type="button" onClick={() => nav.start(SHOP)}>quick start Shop</button></section>) };
  const act = vi.fn();
  render(<V3Window data={d} slots={s} act={act} platform="mac" />);
  return { act, navs, d };
}

const switcher = () => screen.getByRole("combobox", { name: "Project scope" });
const pick = (name: string) => (fireEvent.click(switcher()), fireEvent.click(screen.getByRole("option", { name })));

describe("3.1 / 2.5 the Projects page and its one-click start", () => {
  it("opens from the left stripe; one click there starts in the project's main repository, through the resolution", () => {
    const { act } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(screen.getByRole("region", { name: "Projects page" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "quick start Shop" }));
    expect(act).toHaveBeenCalledWith({ type: "start", plan: expect.objectContaining({ project: { id: SHOP.id, name: "Shop" }, folder: "/code/api", tool: "claude" }) });
    const plan = act.mock.calls.find((c) => c[0].type === "start")![0].plan;
    expect(plan.repo).toBeUndefined();
  });

  it("where the start needs an answer first (choose an account), the dialog opens on the project instead", () => {
    const d = data();
    const { act } = setup({ newSession: { ...d.newSession, facts: { ...d.newSession.facts, ask: [{ name: "work", color: "teal" }], projects: [{ id: SHOP.id, name: "Shop", revision: 1, members: [{ path: "/code/api", name: "api", main: true, present: true }] }] } } });
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    fireEvent.click(screen.getByRole("button", { name: "quick start Shop" }));
    expect(act).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start" }));
    expect(act).toHaveBeenCalledWith({ type: "start-draft", plan: expect.objectContaining({ project: { id: SHOP.id, name: "Shop" } }) });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("without stored projects: no Projects button and no switcher (J2)", () => {
    setup({ projects: [] });
    expect(screen.queryByRole("combobox", { name: "Project scope" })).toBeNull();
    cleanup();
    const d = data();
    render(<V3Window data={d} slots={slots} act={vi.fn()} platform="mac" />);
    expect(screen.queryByRole("button", { name: "Projects" })).toBeNull();
  });
});

describe("3.2 the header switcher (J13)", () => {
  const sessionsWindow = () => screen.getByRole("complementary", { name: "Sessions window" });
  const tab = (name: RegExp) => within(sessionsWindow()).getByRole("radio", { name });

  it("scopes Current to the project; the Needs you count stays global and the header says how many wait elsewhere", () => {
    setup();
    const needsBefore = tab(/Needs you/).textContent;
    const bell = screen.getByRole("button", { name: "Notifications" }).textContent;
    fireEvent.click(tab(/Current/));
    expect(within(sessionsWindow()).getByText("Event store")).toBeTruthy();
    expect(within(sessionsWindow()).getByText("Blog post")).toBeTruthy();
    pick("Shop");
    expect(within(sessionsWindow()).getByText("Event store")).toBeTruthy();
    expect(within(sessionsWindow()).queryByText("Blog post")).toBeNull();
    expect(tab(/Needs you/).textContent).toBe(needsBefore);
    expect(screen.getByRole("button", { name: "Notifications" }).textContent).toBe(bell);
    expect(document.querySelector("[data-elsewhere]")!.textContent).toBe("1 waits in another project");
    // Needs you itself still lists the session that waits in Blog.
    fireEvent.click(tab(/Needs you/));
    expect(within(sessionsWindow()).getByText("Blog post")).toBeTruthy();
    pick("All projects");
    expect(document.querySelector("[data-elsewhere]")).toBeNull();
  });

  it("All sessions reads the scope too", () => {
    setup();
    pick("Blog");
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.click(screen.getByRole("option", { name: /All sessions/ }));
    // The table names its rows by title (the key here); the sidebar and tabs name them "Event store" and "Blog post".
    expect(screen.getAllByText("s2").length).toBeGreaterThan(0);
    expect(screen.queryByText("s1")).toBeNull();
  });

  it("the header's + opens the dialog on the project in scope (its main repository)", () => {
    const { act } = setup();
    pick("Shop");
    fireEvent.click(screen.getByRole("button", { name: /Start session/ }));
    expect(act).toHaveBeenCalledWith({ type: "start-draft", plan: expect.objectContaining({ project: { id: SHOP.id, name: "Shop" }, folder: "/code/api" }) });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("3.5 the search's Projects tab", () => {
  it("lists the stored projects with their members; opening one opens the Projects page on it", () => {
    const { navs } = setup();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const search = screen.getByRole("dialog", { name: "Go to or do" });
    fireEvent.click(within(search).getByRole("tab", { name: /Projects/ }));
    expect(within(search).getAllByRole("option").map((o) => o.textContent)).toEqual(["Shopapi · web", "Blogblog"]);
    fireEvent.click(within(search).getByRole("option", { name: /Blog/ }));
    expect(screen.getByRole("region", { name: "Projects page" })).toBeTruthy();
    expect(navs.at(-1)!.selected).toBe(BLOG.id);
  });

  it("without a Projects page the search offers no projects", () => {
    const d = data();
    d.projects = [SHOP];
    render(<V3Window data={d} slots={slots} act={vi.fn()} platform="mac" />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(screen.queryByRole("option", { name: /Shop/ })).toBeNull();
  });
});
