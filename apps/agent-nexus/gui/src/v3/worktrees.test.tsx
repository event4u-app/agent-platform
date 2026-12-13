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

  it("a removal whose registration stayed (environment-repository 5.5d) says so as an alert, in English and German", async () => {
    const left = "its registration /code/app/.git/worktrees/event-store-k3x9 stayed (EACCES); git worktree prune removes it";
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      const remove = vi.fn(async () => ({ path: "/code/app/.worktrees/event-store-k3x9", branch: "x", removed: true, by: "git" as const, registrationLeft: left }));
      const toast = vi.fn();
      render(<WorktreesSlot open={vi.fn()} openUrl={vi.fn()} toast={toast} confirm={vi.fn(async () => true)} read={vi.fn(async () => FIXTURE)} remove={remove} openIn={vi.fn(async () => {})} readOffer={vi.fn(async () => false)} />);
      await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(5));
      fireEvent.click(within(screen.getAllByRole("listitem")[0]!).getByRole("button", { name: /^(Remove tree|Worktree entfernen)$/ }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith({ tone: "alert", text: t("worktrees.toast.registrationLeft", { path: "/code/app/.worktrees/event-store-k3x9", reason: left }) }));
      expect(t("worktrees.toast.registrationLeft", { path: "p", reason: "r" })).toMatch(lang === "de" ? /entfernt/ : /^Removed p, but r\.$/);
      cleanup();
    }
    setLangForTests("en");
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

  it("groupByProject: a repository on a Windows network share matches its member path without case", () => {
    const g = groupByProject([repoOf("\\\\Server\\Share\\Api")], [project("p-1", "A", ["//server/share/api/"])]);
    expect(g.map((x) => [x.project?.name ?? null, x.repos.map((r) => r.repository)])).toEqual([["A", ["\\\\Server\\Share\\Api"]]]);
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

describe("A tree an environment uses (environments roadmap 2.4)", () => {
  const TREE = "/code/app/.worktrees/env-tree";
  const envRow = (environments: { id: string; state: string }[]) =>
    row(TREE, { maker: "nexus", branch: "worktree-env-tree", removable: false, environment: { reason: "environment app.env runs in it", environments } });
  const repo = (w: ReturnType<typeof row>): WorktreesJson => [{ repository: "/code/app", verdicts: "agent-config", worktrees: [row("/code/app", { main: true, branch: "main", removable: false }), w] }];
  const gone = { path: TREE, branch: "b", removed: true, by: "git" as const };
  async function mount(w: ReturnType<typeof row>, o: { answers?: boolean[]; remove?: ReturnType<typeof vi.fn> } = {}) {
    const answers = [...(o.answers ?? [true, true])];
    const confirm = vi.fn(async (_r: { title: string; body: string; ok: string }) => answers.shift() ?? false);
    const toast = vi.fn();
    const remove = o.remove ?? vi.fn(async () => gone);
    const stop = vi.fn(async (_id: string) => ({ ok: true as const, value: {} }));
    const copy = vi.fn(async (_t: string) => {});
    const read = vi.fn(async () => repo(w));
    render(<WorktreesSlot open={vi.fn()} openUrl={vi.fn()} toast={toast} confirm={confirm} read={read} remove={remove} stop={stop} copy={copy} openIn={vi.fn(async () => {})} readOffer={vi.fn(async () => false)} />);
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    return { confirm, toast, remove, stop, copy, read };
  }
  const clickRemove = () => fireEvent.click(within(screen.getAllByRole("listitem")[0]!).getByRole("button", { name: /^(Remove tree|Worktree entfernen)$/ }));

  it("review: the list is read again before acting — an environment gone since the page loaded removes as usual", async () => {
    const m = await mount(envRow([{ id: "app.env", state: "ready" }]), { answers: [true] });
    m.read.mockResolvedValue(repo(row(TREE, { maker: "nexus", branch: "worktree-env-tree", removable: true })));
    clickRemove();
    await waitFor(() => expect(m.remove).toHaveBeenCalledWith(TREE));
    expect(m.stop).not.toHaveBeenCalled();
    expect(m.confirm.mock.calls[0]![0].ok).toBe("Remove");
  });

  it("review: no answer from Agent Environment reads the list again", async () => {
    const m = await mount(envRow([]));
    const before = m.read.mock.calls.length;
    clickRemove();
    await waitFor(() => expect(m.toast).toHaveBeenCalledWith({ tone: "alert", text: expect.stringContaining("did not answer") }));
    await waitFor(() => expect(m.read.mock.calls.length).toBeGreaterThan(before + 1));
  });

  it("the verdict names the environment and its state, and Remove stays offered", () => {
    render(<WorktreesPage repos={repo(envRow([{ id: "app.env", state: "ready" }]))} error={null} on={on()} />);
    const text = screen.getAllByRole("listitem")[0]!.textContent ?? "";
    expect(text).toContain("Stays · an environment uses it");
    expect(text).toContain("app.env");
    expect(text).toContain("running");
    expect(text).not.toContain("Can go");
    expect(screen.getByRole("button", { name: "Remove tree" })).toBeTruthy();
  });

  it("a running environment: Remove offers to stop it, stops it, never calls remove", async () => {
    const m = await mount(envRow([{ id: "app.env", state: "ready" }]), { answers: [true, false] });
    clickRemove();
    await waitFor(() => expect(m.stop).toHaveBeenCalledWith("app.env"));
    expect(m.confirm.mock.calls[0]![0].body).toContain(TREE);
    expect(m.confirm.mock.calls[0]![0].body).toContain("app.env");
    expect(m.confirm.mock.calls[0]![0].ok).toBe("Stop environment");
    await waitFor(() => expect(m.confirm).toHaveBeenCalledTimes(2));
    expect(m.remove).not.toHaveBeenCalled();
    expect(m.copy).not.toHaveBeenCalled();
    expect(m.toast).toHaveBeenCalledWith({ tone: "info", text: expect.stringContaining("app.env") });
  });

  it("declining the stop stops nothing", async () => {
    const m = await mount(envRow([{ id: "app.env", state: "degraded" }]), { answers: [false, false] });
    clickRemove();
    // Declined stop, then the copy offer (also declined).
    await waitFor(() => expect(m.confirm).toHaveBeenCalledTimes(2));
    expect(m.copy).not.toHaveBeenCalled();
    expect(m.stop).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
  });

  it("a failing stop says why", async () => {
    const m = await mount(envRow([{ id: "app.env", state: "ready" }]), { answers: [true, false] });
    m.stop.mockResolvedValueOnce({ ok: false, reason: "failed", message: "docker is down", code: 1 } as never);
    clickRemove();
    await waitFor(() => expect(m.toast).toHaveBeenCalledWith({ tone: "alert", text: expect.stringContaining("docker is down") }));
  });

  it("a stopped environment: only the copy offer, copying the exact command", async () => {
    const m = await mount(envRow([{ id: "app.env", state: "stopped" }]));
    clickRemove();
    await waitFor(() => expect(m.copy).toHaveBeenCalledWith("agent-environment remove app.env --data"));
    expect(m.confirm).toHaveBeenCalledTimes(1);
    expect(m.confirm.mock.calls[0]![0].ok).toBe("Copy command");
    expect(m.stop).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
  });

  it("two environments: one command per line", async () => {
    const m = await mount(envRow([{ id: "a.env", state: "parked" }, { id: "b.env", state: "failed" }]));
    clickRemove();
    await waitFor(() => expect(m.copy).toHaveBeenCalledWith("agent-environment remove a.env --data\nagent-environment remove b.env --data"));
  });

  it("a removal refused with environments (row had none) goes to the same flow", async () => {
    const remove = vi.fn(async () => ({ path: TREE, branch: "b", removed: false, by: "git" as const, refused: "environment app.env runs in it", environments: [{ id: "app.env", state: "stopped" }] }));
    const m = await mount(row(TREE, { maker: "nexus", removable: true }), { remove, answers: [true, true] });
    clickRemove();
    await waitFor(() => expect(m.copy).toHaveBeenCalledWith("agent-environment remove app.env --data"));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(m.stop).not.toHaveBeenCalled();
  });

  it("no answer from Agent Environment: an alert, no stop, no remove", async () => {
    const m = await mount(envRow([]));
    clickRemove();
    await waitFor(() => expect(m.toast).toHaveBeenCalledWith({ tone: "alert", text: "Agent Environment did not answer; the tree stays." }));
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.stop).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
  });

  it("a tree without an environment removes as before", async () => {
    const m = await mount(row(TREE, { maker: "nexus", removable: true }), { answers: [true] });
    clickRemove();
    await waitFor(() => expect(m.remove).toHaveBeenCalledWith(TREE));
    expect(m.stop).not.toHaveBeenCalled();
    expect(m.copy).not.toHaveBeenCalled();
  });

  it("speaks German", async () => {
    setLangForTests("de");
    const m = await mount(envRow([{ id: "app.env", state: "ready" }]), { answers: [true, false] });
    expect(screen.getAllByRole("listitem")[0]!.textContent).toContain("Bleibt · eine Umgebung nutzt ihn");
    expect(screen.getAllByRole("listitem")[0]!.textContent).toContain("läuft");
    clickRemove();
    await waitFor(() => expect(m.stop).toHaveBeenCalledWith("app.env"));
    expect(m.confirm.mock.calls[0]![0].ok).toBe("Umgebung stoppen");
  });
});

describe("task folders (road-to-an-environment-repository-per-project 5.3)", () => {
  const tf = (task: string, member: string) => ({ root: "/env", task, member });
  const TASKS: WorktreesJson = [
    {
      repository: "/env/team/api",
      verdicts: "unknown",
      worktrees: [
        row("/env/team/api", { main: true, branch: "main", removable: false }),
        row("/env/.worktrees/task-one/team/api", { maker: "task-folder", branch: "worktree-task-one", taskFolder: tf("task-one", "team/api"), sessions: [KEY] }),
        row("/env/team/api/.worktrees/solo", { maker: "nexus", branch: "worktree-solo" }),
      ],
    },
    {
      repository: "/env/lib",
      verdicts: "unknown",
      worktrees: [row("/env/lib", { main: true, branch: "main", removable: false }), row("/env/.worktrees/task-one/lib", { maker: "task-folder", branch: "worktree-task-one", taskFolder: tf("task-one", "lib"), removable: false, reasons: ["dirty"] })],
    },
  ];

  it("groupTaskFolders takes the task-folder trees out of their repositories and groups them by task folder, members in order", async () => {
    const { groupTaskFolders } = await import("./worktrees.js");
    const g = groupTaskFolders(TASKS);
    expect(g.tasks.map((x) => [x.task, x.folder, x.members.map((m) => [m.tree.taskFolder!.member, m.repository])])).toEqual([["task-one", "/env/.worktrees/task-one", [["team/api", "/env/team/api"], ["lib", "/env/lib"]]]]);
    expect(g.repos.map((r) => r.worktrees.map((w) => w.path))).toEqual([["/env/team/api", "/env/team/api/.worktrees/solo"], ["/env/lib"]]);
    expect(groupTaskFolders(FIXTURE).tasks).toEqual([]);
    expect(groupTaskFolders(FIXTURE).repos).toEqual(FIXTURE);
    // Windows: one task folder whatever the slashes or the drive's case.
    const win: WorktreesJson = [
      { repository: "C:\\env\\api", verdicts: "unknown", worktrees: [row("C:\\env\\.worktrees\\t\\api", { maker: "task-folder", branch: "worktree-t", taskFolder: { root: "C:\\env", task: "t", member: "api" } })] },
      { repository: "c:/env/lib", verdicts: "unknown", worktrees: [row("c:/env/.worktrees/t/lib", { maker: "task-folder", branch: "worktree-t", taskFolder: { root: "c:/env", task: "t", member: "lib" } })] },
    ];
    expect(groupTaskFolders(win).tasks.map((x) => x.members.length)).toEqual([2]);
  });

  it("shows one section per task folder, its member trees each with their own Remove; a member that stays offers none", () => {
    const o = on();
    render(<WorktreesPage repos={TASKS} error={null} on={o} />);
    const section = screen.getByRole("region", { name: "Task folder task-one" });
    expect(section.textContent).toContain("/env/.worktrees/task-one");
    const members = within(section).getAllByRole("listitem");
    expect(members.map((m) => m.getAttribute("data-tree"))).toEqual(["/env/.worktrees/task-one/team/api", "/env/.worktrees/task-one/lib"]);
    expect(members[0]!.textContent).toContain("Task folder");
    expect(members[0]!.textContent).toContain("team/api");
    fireEvent.click(within(members[0]!).getByRole("button", { name: "Remove tree" }));
    expect(o.remove).toHaveBeenCalledWith("/env/.worktrees/task-one/team/api");
    expect(within(members[1]!).queryByRole("button", { name: "Remove tree" })).toBeNull();
    // The member repositories list only their other trees.
    const api = screen.getByRole("region", { name: "/env/team/api" });
    expect(within(api).getAllByRole("listitem").map((m) => m.getAttribute("data-tree"))).toEqual(["/env/team/api/.worktrees/solo"]);
    expect(within(screen.getByRole("region", { name: "/env/lib" })).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("speaks German", () => {
    setLangForTests("de");
    render(<WorktreesPage repos={TASKS} error={null} on={on()} />);
    const section = screen.getByRole("region", { name: "Aufgabenordner task-one" });
    expect(section.textContent).toContain("Jeder Worktree wird einzeln entfernt");
    expect(within(section).getAllByRole("listitem")[0]!.textContent).toContain("Aufgabenordner");
  });
});
