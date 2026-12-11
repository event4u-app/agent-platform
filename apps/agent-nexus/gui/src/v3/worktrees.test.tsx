import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { setLangForTests, t } from "../i18n/index.js";
import type { ProjectJson, WorktreesJson } from "../ipc.js";
import { shapeFor } from "../cli-allowlist-match.js";
import { WorktreesPage, groupByProject } from "./worktrees.js";
import { WorktreesSlot } from "./adapter/worktrees.js";
import { V3Window } from "./window.js";
import { data, slots } from "./window-fixture.js";
import { paneTab } from "./pane-tabs.test-helper.js";
import { leftItems } from "./frame.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const KEY = "claude/work/0b6f1c2e-1111-4222-8333-944455556666";
const row = (path: string, over: Partial<WorktreesJson[number]["worktrees"][number]> = {}): WorktreesJson[number]["worktrees"][number] => ({
  path,
  head: "abc",
  branch: null,
  locked: false,
  main: false,
  maker: "other",
  removable: "unknown",
  reasons: [],
  sessions: [],
  pr: null,
  ...over,
});

/** One repository with a tree of each of the five makers, beside its main checkout. */
const FIXTURE: WorktreesJson = [
  {
    repository: "/code/app",
    verdicts: "agent-config",
    worktrees: [
      row("/code/app", { main: true, branch: "main", reasons: ["main checkout"], removable: false }),
      row("/code/app/.worktrees/event-store-k3x9", { maker: "nexus", branch: "worktree-event-store-k3x9", sessions: [KEY], removable: true, pr: { number: 42, url: "https://github.com/o/r/pull/42", lifecycle: "MERGED", ci: "SUCCESS" } }),
      row("/code/app.worktrees/claude-20261123-090507", { maker: "nexus-earlier", branch: "agent-switch/claude-20261123-090507", removable: false, reasons: ["dirty"] }),
      row("/code/app/.claude/worktrees/quiet-fox", { maker: "claude", branch: "worktree-quiet-fox", locked: true }),
      row("/code/app/.worktrees/feat/login", { maker: "agent-config", branch: "feat/login", pr: { number: 7, url: "https://github.com/o/r/pull/7", lifecycle: "OPEN", ci: "FAILURE" } }),
      row("/tmp/scratch", { maker: "other" }),
    ],
  },
];

const on = () => ({ openSession: vi.fn(), openEditor: vi.fn(), openTerminal: vi.fn(), openPr: vi.fn(), remove: vi.fn() });

describe("Worktrees view (road-to-a-tree-of-its-own-and-one-step-to-ship 4.4)", () => {
  it("lists every tree with its maker, branch, session, PR and CI, and whether it can go", () => {
    render(<WorktreesPage repos={FIXTURE} error={null} on={on()} />);
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    const text = rows.map((r) => r.textContent ?? "");
    expect(text[0]).toContain("Agent Nexus");
    expect(text[0]).toContain("worktree-event-store-k3x9");
    expect(text[0]).toContain("#42");
    expect(text[0]).toContain("merged");
    expect(text[0]).toContain("Can go");
    expect(text[1]).toContain("Agent Nexus (earlier)");
    expect(text[1]).toContain("dirty");
    expect(text[2]).toContain("Claude Code");
    expect(text[2]).toContain("Locked");
    expect(text[3]).toContain("agent-config");
    expect(text[3]).toContain("CI failing");
    expect(text[4]).toContain("Other");
    expect(text[4]).toContain("Unknown");
    // The main checkout is named once, never offered for removal.
    expect(screen.getByText("/code/app")).toBeTruthy();
  });

  it("acts through the existing actions: session, editor, terminal, PR; remove only where it can go", () => {
    const o = on();
    render(<WorktreesPage repos={FIXTURE} error={null} on={o} />);
    const nexus = screen.getAllByRole("listitem")[0]!;
    fireEvent.click(within(nexus).getByRole("button", { name: "Open session" }));
    fireEvent.click(within(nexus).getByRole("button", { name: "Open in editor" }));
    fireEvent.click(within(nexus).getByRole("button", { name: "Open terminal" }));
    fireEvent.click(within(nexus).getByRole("button", { name: "Open PR #42" }));
    fireEvent.click(within(nexus).getByRole("button", { name: "Remove tree" }));
    expect(o.openSession).toHaveBeenCalledWith(KEY);
    expect(o.openEditor).toHaveBeenCalledWith(KEY);
    expect(o.openTerminal).toHaveBeenCalledWith(KEY);
    expect(o.openPr).toHaveBeenCalledWith("https://github.com/o/r/pull/42");
    expect(o.remove).toHaveBeenCalledWith("/code/app/.worktrees/event-store-k3x9");
    // No session: the session, editor and terminal actions say why they are off.
    const other = screen.getAllByRole("listitem")[4]!;
    expect((within(other).getByRole("button", { name: "Open session" }) as HTMLButtonElement).disabled).toBe(true);
    // Not removable, or locked: no remove. Unknown (no agent-config): offered, and Nexus's own rule decides.
    for (const i of [1, 2]) expect(within(screen.getAllByRole("listitem")[i]!).queryByRole("button", { name: "Remove tree" })).toBeNull();
    expect(within(other).getByRole("button", { name: "Remove tree" })).toBeTruthy();
  });

  it("speaks German when German is chosen", () => {
    setLangForTests("de");
    render(<WorktreesPage repos={FIXTURE} error={null} on={on()} />);
    expect(screen.getByText("Worktrees")).toBeTruthy();
    expect(screen.getAllByRole("listitem")[0]!.textContent).toContain("Kann weg");
    expect(screen.getAllByRole("button", { name: "Sitzung öffnen" }).length).toBeGreaterThan(0);
  });

  it("the slot asks before removing, removes one tree, and shows git's refusal as it is", async () => {
    const read = vi.fn(async () => FIXTURE);
    const remove = vi.fn(async () => ({ path: "/code/app/.worktrees/event-store-k3x9", branch: "x", removed: false, by: "git" as const, refused: "fatal: '/code/app/.worktrees/event-store-k3x9' contains modified or untracked files, use --force to delete it" }));
    const toast = vi.fn();
    const confirm = vi.fn(async () => true);
    render(<WorktreesSlot open={vi.fn()} openUrl={vi.fn()} toast={toast} confirm={confirm} read={read} remove={remove} openIn={vi.fn(async () => {})} />);
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(5));
    fireEvent.click(within(screen.getAllByRole("listitem")[0]!).getByRole("button", { name: "Remove tree" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("/code/app/.worktrees/event-store-k3x9"));
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ tone: "alert", text: expect.stringContaining("contains modified or untracked files, use --force to delete it") }));
  });

  describe("the merged branch, as its own second question (second pass 3.4)", () => {
    const TREE = "/code/app/.worktrees/event-store-k3x9";
    const BRANCH = "worktree-event-store-k3x9";
    const HEAD = "0123456789abcdef0123456789abcdef01234567";
    const removed = vi.fn(async () => ({ path: TREE, branch: BRANCH, removed: true, by: "git" as const, main: "/code/app", nexusBranch: true, head: HEAD }));
    async function removeWith(o: { offer: boolean; answers: boolean[]; deleteBranch?: ReturnType<typeof vi.fn> }) {
      const answers = [...o.answers];
      const confirm = vi.fn(async (_r: { title: string; body: string; ok: string }) => answers.shift() ?? false);
      const toast = vi.fn();
      const deleteBranch = o.deleteBranch ?? vi.fn(async (main: string, branch: string, tip: string) => ({ main, branch, deleted: true, tip }));
      const readOffer = vi.fn(async () => o.offer);
      render(<WorktreesSlot open={vi.fn()} openUrl={vi.fn()} toast={toast} confirm={confirm} read={vi.fn(async () => FIXTURE)} remove={removed} openIn={vi.fn(async () => {})} readOffer={readOffer} deleteBranch={deleteBranch} />);
      await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(5));
      fireEvent.click(within(screen.getAllByRole("listitem")[0]!).getByRole("button", { name: /^(Remove tree|Worktree entfernen)$/ }));
      await waitFor(() => expect(removed).toHaveBeenCalled());
      await waitFor(() => expect(toast).toHaveBeenCalled());
      return { confirm, toast, deleteBranch, readOffer };
    }

    it("with the setting off, removing a tree asks once and never touches its branch", async () => {
      const { confirm, deleteBranch } = await removeWith({ offer: false, answers: [true, true] });
      await new Promise((r) => setTimeout(r, 0));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(deleteBranch).not.toHaveBeenCalled();
    });

    it("with the setting on, a second, separate question; declined, the branch stays", async () => {
      const { confirm, deleteBranch } = await removeWith({ offer: true, answers: [true, false] });
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
      expect(confirm.mock.calls[1]![0]).toMatchObject({ title: `Delete the branch ${BRANCH} too?`, ok: "Delete branch" });
      expect(confirm.mock.calls[1]![0].body).toContain("git checks again");
      await new Promise((r) => setTimeout(r, 0));
      expect(deleteBranch).not.toHaveBeenCalled();
    });

    it("confirmed, it deletes that branch in the main checkout and says so; git's refusal is shown as it is", async () => {
      const ok = await removeWith({ offer: true, answers: [true, true] });
      await waitFor(() => expect(ok.deleteBranch).toHaveBeenCalledWith("/code/app", BRANCH, HEAD));
      // git branch -d deletes the branch's reflog too: the toast names the tip and the way back.
      await waitFor(() => expect(ok.toast).toHaveBeenLastCalledWith({ tone: "info", text: `Deleted the branch ${BRANCH}. To restore it: git branch ${BRANCH} ${HEAD}` }));
      cleanup();
      const refusal = "error: the branch 'worktree-event-store-k3x9' is not fully merged.";
      const no = await removeWith({ offer: true, answers: [true, true], deleteBranch: vi.fn(async (main: string, branch: string, _tip: string) => ({ main, branch, deleted: false, refused: refusal })) });
      await waitFor(() => expect(no.toast).toHaveBeenLastCalledWith({ tone: "alert", text: expect.stringContaining(refusal) }));
    });

    it("a removal that names no head is never offered: there is no tip to bind the deletion to", async () => {
      removed.mockResolvedValueOnce({ path: TREE, branch: BRANCH, removed: true, by: "git" as const, main: "/code/app", nexusBranch: true, head: undefined as unknown as string });
      const { confirm, readOffer } = await removeWith({ offer: true, answers: [true, true] });
      await new Promise((r) => setTimeout(r, 0));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(readOffer).not.toHaveBeenCalled();
    });

    it("the settings text never claims the reflog keeps the branch", () => {
      for (const lang of ["en", "de"] as const) {
        setLangForTests(lang);
        expect(t("worktrees.branchOffer.detail")).not.toMatch(/reflog/i);
      }
    });

    it("in German too", async () => {
      setLangForTests("de");
      const { confirm } = await removeWith({ offer: true, answers: [true, false] });
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
      expect(confirm.mock.calls[1]![0].title).toBe(`Auch den Branch ${BRANCH} löschen?`);
    });

    it("a tree whose branch Agent Nexus did not make is never offered", async () => {
      removed.mockResolvedValueOnce({ path: TREE, branch: "feat/login", removed: true, by: "git" as const, main: "/code/app", nexusBranch: false, head: HEAD });
      const { confirm, readOffer } = await removeWith({ offer: true, answers: [true, true] });
      await new Promise((r) => setTimeout(r, 0));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(readOffer).not.toHaveBeenCalled();
    });
  });

  it("NEXUS_BRANCH accepts the same sample names as the CLI's nexusBranch (tests/worktrees.test.ts)", () => {
    const samples: [string, boolean][] = [
      ["worktree-event-store-k3x9", true],
      ["worktree-a.b_c", true],
      ["agent-switch/claude-20261123-090507", true],
      ["agent-switch/a/b", true],
      ["agent-switch/überarbeitung", false],
      ["worktree-über", false],
      ["worktree-a b", false],
      ["agent-switch/a b", false],
      ["worktree-a..b", false],
      ["agent-switch/../x", false],
      ["worktree--x", false],
      ["agent-switch/-x", false],
      ["worktree-a/b", false],
      ["worktree-", false],
      ["feat/login", false],
      ["-D", false],
    ];
    for (const [b, ok] of samples) expect(!!shapeFor({ window: "main", args: ["worktrees", "delete-branch", "/code/app", b, "--tip", "0123456789abcdef0123456789abcdef01234567", "--yes", "--json"] }), b).toBe(ok);
  });

  it("the branch calls it makes are allowed in the main window only, never with -D or --force", () => {
    const tip = "0123456789abcdef0123456789abcdef01234567";
    const del = (branch: string, ...rest: string[]) => ["worktrees", "delete-branch", "/code/app", branch, ...rest];
    expect(shapeFor({ window: "main", args: del("worktree-x", "--tip", tip, "--yes", "--json") })).toBeDefined();
    expect(shapeFor({ window: "main", args: del("agent-switch/claude-1", "--tip", tip, "--yes", "--json") })).toBeDefined();
    expect(shapeFor({ window: "main", args: del("worktree-x", "--tip", "a".repeat(64), "--yes", "--json") })).toBeDefined();
    expect(shapeFor({ window: "main", args: del("worktree-x", "--yes", "--json") })).toBeUndefined();
    expect(shapeFor({ window: "main", args: del("worktree-x", "--tip", "not-a-sha", "--yes", "--json") })).toBeUndefined();
    expect(shapeFor({ window: "main", args: del("worktree-x", "--tip", tip.slice(1), "--yes", "--json") })).toBeUndefined();
    expect(shapeFor({ window: "tray", args: del("worktree-x", "--tip", tip, "--yes", "--json") })).toBeUndefined();
    expect(shapeFor({ window: "main", args: del("worktree-x", "--tip", tip, "--json") })).toBeUndefined();
    expect(shapeFor({ window: "main", args: del("-D", "--tip", tip, "--yes", "--json") })).toBeUndefined();
    expect(shapeFor({ window: "main", args: del("--force", "--tip", tip, "--yes", "--json") })).toBeUndefined();
    expect(shapeFor({ window: "main", args: del("feat/login", "--tip", tip, "--yes", "--json") })).toBeUndefined();
    expect(shapeFor({ window: "main", args: ["worktree-branch-offer", "status", "--json"] })).toBeDefined();
    expect(shapeFor({ window: "main", args: ["worktree-branch-offer", "on"] })).toBeDefined();
    expect(shapeFor({ window: "tray", args: ["worktree-branch-offer", "on"] })).toBeUndefined();
  });

  it("the CLI calls it makes are allowed in the main window only", () => {
    expect(shapeFor({ window: "main", args: ["worktrees", "--json"] })).toBeDefined();
    expect(shapeFor({ window: "main", args: ["worktrees", "remove", "/code/app/.worktrees/x", "--yes", "--json"] })).toBeDefined();
    expect(shapeFor({ window: "tray", args: ["worktrees", "remove", "/code/app/.worktrees/x", "--yes", "--json"] })).toBeUndefined();
    expect(shapeFor({ window: "main", args: ["worktrees", "remove", "--force", "--yes", "--json"] })).toBeUndefined();
  });

  it("\"N trees can go\" sits under Needs you › System and opens the Worktrees page; the stripe has it only when the page exists", () => {
    const item = { id: "w", kind: "update" as const, subject: "worktrees", who: "2 trees", what: "2 trees can go", verb: "Show trees", since: new Date(0).toISOString(), version: "v" };
    const page = vi.fn(() => <p>trees page</p>);
    render(<V3Window data={{ ...data(), needs: [item] }} slots={{ ...slots, worktrees: page }} act={vi.fn()} />);
    const win = within(screen.getByLabelText("Sessions window"));
    paneTab("Needs you");
    fireEvent.click(win.getByRole("radio", { name: /^System/ }));
    fireEvent.click(win.getByRole("button", { name: "Show trees" }));
    expect(screen.getByText("trees page")).toBeTruthy();
    expect(leftItems(false, undefined, 0, false, true).some((i) => i.id === "worktrees")).toBe(true);
    expect(leftItems(false).some((i) => i.id === "worktrees")).toBe(false);
  });
});

const project = (id: string, name: string, paths: string[], over: Partial<ProjectJson> = {}): ProjectJson => ({ id, name, revision: 1, members: paths.map((path, i) => ({ kind: "repo", path, remote: null, main: i === 0, present: true })), pinned: false, archived: false, order: 0, ...over });
const repoOf = (repository: string): WorktreesJson[number] => ({ repository, verdicts: "agent-config", worktrees: [row(repository, { main: true, branch: "main" }), row(`${repository}/.worktrees/set-one`, { maker: "nexus", branch: "worktree-set-one" })] });

describe("Worktrees by project (road-to-projects-that-know-their-repositories 4.5, J8)", () => {
  it("lists a project's trees under the project and a repository in no project under its own name", () => {
    const repos = [repoOf("/code/api"), repoOf("/code/web"), repoOf("/code/solo")];
    render(<WorktreesPage repos={repos} error={null} on={on()} projects={[project("p-1", "Shop", ["/code/api", "/code/web"])]} />);
    const head = screen.getByRole("heading", { name: /Shop/ });
    expect(head.textContent).toContain("2 repositories");
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["/code/api", "/code/web", "/code/solo"]);
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
    // The same trees under the same name show in both repositories of the set.
    expect(screen.getAllByText("worktree-set-one")).toHaveLength(3);
  });

  it("without projects, or with only archived ones or none matching, the page is as before: no heading", () => {
    const repos = [repoOf("/code/api")];
    for (const projects of [undefined, null, [], [project("p-1", "Old", ["/code/api"], { archived: true })], [project("p-2", "Other", ["/elsewhere"])]]) {
      const { unmount } = render(<WorktreesPage repos={repos} error={null} on={on()} projects={projects} />);
      expect(screen.queryAllByRole("heading", { level: 2 })).toHaveLength(0);
      expect(screen.getAllByRole("region")).toHaveLength(1);
      unmount();
    }
  });

  it("groupByProject: member paths match across slashes and Windows case; a repository sits under the first project that has it", () => {
    const repos = [repoOf("C:\\Code\\Api"), repoOf("/code/web")];
    const g = groupByProject(repos, [project("p-1", "A", ["c:/code/api/"]), project("p-2", "B", ["c:/code/api", "/code/web"])]);
    expect(g.map((x) => [x.project?.name ?? null, x.repos.map((r) => r.repository)])).toEqual([["A", ["C:\\Code\\Api"]], ["B", ["/code/web"]]]);
  });

  it("speaks German when German is chosen", () => {
    setLangForTests("de");
    render(<WorktreesPage repos={[repoOf("/code/api")]} error={null} on={on()} projects={[project("p-1", "Shop", ["/code/api"])]} />);
    expect(screen.getByRole("heading", { name: /Shop/ }).textContent).toContain("1 Repository");
  });

  it("the slot reads the stored projects and groups by them", async () => {
    render(<WorktreesSlot open={vi.fn()} openUrl={vi.fn()} toast={vi.fn()} confirm={vi.fn(async () => true)} read={vi.fn(async () => [repoOf("/code/api")])} readProjects={vi.fn(async () => [project("p-1", "Shop", ["/code/api"])])} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: /Shop/ })).toBeTruthy());
  });
});
