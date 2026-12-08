/** A session that reaches several checkouts (road-to-projects-that-know-their-repositories 4.2, 4.4, J9):
 *  the bar, the details, the Live flyout, Changes and Review get one section per checkout; refs carry the checkout. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { SessionRow } from "../transforms.js";
import type { ReviewJson } from "../ipc.js";
import { checkoutKey, checkoutsOf, fileRef, othersChanged, splitCheckoutKey, type Checkout } from "./checkouts.js";
import { BarCheckouts, ChangesCheckouts, CheckoutList, ReviewCheckouts } from "./checkout-sections.js";
import { ChangesPane, type ChangesOp } from "./changes.js";
import { SummaryWindow, type ChangedFile, type SummaryFacts } from "./panels.js";
import { StatusBar } from "./workbench.js";
import { ReviewHost } from "./adapter/ReviewHost.js";
import { dispatchV3, type DispatchDeps } from "./adapter/actions.js";
import { toV3Data, type AdapterEnv } from "./adapter/data.js";
import { emptyFeeds } from "./adapter/useFeeds.js";
import { emptyViewModel } from "../vm/load.js";
import { DEFAULT_APPEARANCE } from "./themes/resolve.js";
import { liveCards } from "./live.js";
import { V3Window, type V3Data } from "./window.js";
import { data as fixture, slots } from "./window-fixture.js";

afterEach(cleanup);

const git = (toplevel: string, branch: string | null, changed: number, extra: object = {}) => ({
  toplevel,
  branch,
  headSha: "h",
  dirty: changed > 0,
  changed,
  ahead: 0,
  behind: 0,
  upstream: null,
  remote: null,
  worktree: false,
  repoRoot: toplevel,
  ...extra,
});

const WEB: Checkout = { toplevel: "/p/web", name: "web", start: true, branch: "main", read: true, worktree: false, changed: 2, ahead: 1, behind: 0 };
const API: Checkout = { toplevel: "/p/api", name: "api", start: false, branch: "feat/x", read: true, worktree: false, changed: 1, ahead: 0, behind: 0 };
const CLEAN_API: Checkout = { ...API, changed: 0 };
/** A parent folder of two repositories: no start checkout (4.4). */
const PARENT: Checkout[] = [{ ...API, start: false }, { ...WEB, start: false }];

describe("checkouts (pure)", () => {
  it("a row without `repositories` has no checkouts: today's single-checkout session", () => {
    expect(checkoutsOf({})).toBeNull();
    expect(checkoutsOf({ repositories: [] })).toBeNull();
  });

  it("lists the reached checkouts, the start one first, named by repository and branch", () => {
    const r: Pick<SessionRow, "repositories"> = {
      repositories: [
        { toplevel: "/p/api", name: "api", start: false, git: git("/p/api", "feat/x", 1) },
        { toplevel: "/p/web", name: "web", start: true, git: git("/p/web", "main", 2, { ahead: 1 }) },
        { toplevel: "/p/gone", name: "gone", start: false, git: null },
      ],
    };
    const cs = checkoutsOf(r)!;
    expect(cs.map((c) => [c.name, c.start, c.branch, c.changed])).toEqual([
      ["web", true, "main", 2],
      ["api", false, "feat/x", 1],
      ["gone", false, null, null],
    ]);
    expect(cs[0].ahead).toBe(1);
    expect(cs[2].read).toBe(false);
    expect(othersChanged(cs)).toBe(1);
  });

  it("the changed count is the Changes list's once read, so the sections and the lists agree", () => {
    const r: Pick<SessionRow, "repositories"> = { repositories: [{ toplevel: "/p/web", name: "web", start: true, git: git("/p/web", "main", 2) }, { toplevel: "/p/api", name: "api", start: false, git: git("/p/api", null, 0) }] };
    const cs = checkoutsOf(r, (t) => (t === "/p/api" ? 3 : undefined))!;
    expect(cs.map((c) => c.changed)).toEqual([2, 3]);
  });

  it("a checkout key carries the session and the checkout; a plain key is the session itself", () => {
    const k = checkoutKey("claude/w/s", "/p/api");
    expect(k).not.toBe(checkoutKey("claude/w/s", "/p/web"));
    expect(splitCheckoutKey(k)).toEqual({ key: "claude/w/s", repo: "/p/api" });
    expect(splitCheckoutKey("claude/w/s")).toEqual({ key: "claude/w/s" });
    expect(fileRef("/p/api", "src/a.ts")).not.toBe(fileRef("/p/web", "src/a.ts"));
  });
});

describe("the bar", () => {
  const place = { cwd: "/p/web", project: "p", branch: "main" };

  it("one checkout: exactly today's bar, no count of other repositories", () => {
    render(<StatusBar place={place} />);
    const bar = screen.getByRole("contentinfo");
    expect(bar.textContent).toContain("main");
    expect(bar.textContent).not.toMatch(/\+\d/);
    expect(bar.textContent).not.toMatch(/repositor/);
  });

  it("the start checkout's branch and +N when N other reached checkouts changed", () => {
    render(<StatusBar place={{ ...place, checkouts: [WEB, API] }} />);
    const more = screen.getByTitle("1 other repository has changes: api");
    expect(more.textContent).toBe("+1");
    expect(screen.getByRole("contentinfo").textContent).toContain("main");
  });

  it("no +N while the other checkouts are clean", () => {
    render(<StatusBar place={{ ...place, checkouts: [WEB, CLEAN_API] }} />);
    expect(screen.getByRole("contentinfo").textContent).not.toMatch(/\+\d/);
  });

  it("a parent folder of several repositories names how many it reaches instead of nothing", () => {
    render(<StatusBar place={{ cwd: "/p", project: "p", branch: null, checkouts: PARENT }} />);
    expect(screen.getByRole("contentinfo").textContent).toContain("2 repositories");
  });

  it("BarCheckouts alone renders nothing without checkouts", () => {
    const { container } = render(<BarCheckouts checkouts={undefined} />);
    expect(container.textContent).toBe("");
  });
});

describe("the details (Summary › Git)", () => {
  const facts = (over: Partial<SummaryFacts> = {}): SummaryFacts => ({ next: null, pr: null, git: { branch: "main", worktree: false, changed: 2, ahead: 1, behind: 0 }, limit: null, more: { id: "s", host: "h", library: "l", children: "c" }, ...over });
  const sum = (f: SummaryFacts, extra: object = {}) => <SummaryWindow f={f} onNext={vi.fn()} onCreatePr={vi.fn()} onOpenPr={vi.fn()} onHide={vi.fn()} moreOpen={false} onToggleMore={vi.fn()} {...extra} />;

  it("one checkout: today's single Git line", () => {
    render(sum(facts()));
    const git = screen.getByText("Git").closest("section")!;
    expect(git.textContent).toContain("main");
    expect(git.textContent).toContain("2 changed");
    expect(within(git).queryByRole("list")).toBeNull();
  });

  it("one section per reached checkout: name · branch · changed / ahead / behind; a changed count opens that checkout's review", () => {
    const onReviewCheckout = vi.fn();
    render(sum(facts({ checkouts: [WEB, CLEAN_API] }), { onReview: vi.fn(), onReviewCheckout }));
    const items = within(screen.getByRole("list", { name: "Repositories" })).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual([expect.stringMatching(/web.*main.*start.*2 changed.*↑1 ↓0/), expect.stringMatching(/api.*feat\/x.*clean/)]);
    fireEvent.click(screen.getByRole("button", { name: "web: 2 changed — open the review" }));
    expect(onReviewCheckout).toHaveBeenCalledWith("/p/web");
  });

  it("a parent folder (no Git of its own) still shows a section per repository", () => {
    render(sum(facts({ git: null, checkouts: PARENT })));
    expect(within(screen.getByRole("list", { name: "Repositories" })).getAllByRole("listitem")).toHaveLength(2);
  });

  it("CheckoutList says when git could not read a checkout", () => {
    render(<CheckoutList checkouts={[{ ...API, read: false, branch: null, changed: null }]} />);
    expect(screen.getByRole("listitem").textContent).toContain("git could not read it");
  });
});

describe("Changes per checkout", () => {
  const F = (path: string): ChangedFile => ({ status: "M", path, added: 1, removed: 0 });

  function mount(checkouts: Checkout[] = [WEB, API]) {
    const runs = new Map(checkouts.map((c) => [c.toplevel, vi.fn<(op: ChangesOp) => void>()]));
    const reviews = new Map(checkouts.map((c) => [c.toplevel, vi.fn<(file?: string) => void>()]));
    render(
      <ChangesCheckouts
        checkouts={checkouts}
        onHide={vi.fn()}
        pane={(c) => (
          <ChangesPane
            checkout={c}
            files={[F("src/a.ts")]}
            stashes={[{ ref: "stash@{0}", message: "WIP", ago: "1h ago", files: 1 }]}
            onReview={reviews.get(c.toplevel)!}
            onCommit={vi.fn()}
            reviewAvailable
            onRun={runs.get(c.toplevel)!}
          />
        )}
      />,
    );
    return { runs, reviews };
  }

  it("one section per checkout, named by repository and branch", () => {
    mount();
    expect(screen.getByRole("region", { name: "web · main" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "api · feat/x" })).toBeTruthy();
  });

  it("the same file name in two repositories never collides: unchecking it in one leaves the other, and its action goes to its own checkout", () => {
    const { runs, reviews } = mount();
    const web = within(screen.getByRole("region", { name: "web · main" }));
    const api = within(screen.getByRole("region", { name: "api · feat/x" }));
    fireEvent.click(web.getByLabelText("Include src/a.ts"));
    expect(web.getByRole("button", { name: /^Roll back 0 files/ })).toBeTruthy();
    expect(api.getByRole("button", { name: /^Roll back 1 file…/ })).toBeTruthy();
    fireEvent.click(api.getByRole("button", { name: /^Roll back 1 file…/ }));
    fireEvent.click(api.getByRole("button", { name: "Roll back" }));
    expect(runs.get("/p/api")).toHaveBeenCalledWith({ op: "rollback", files: ["src/a.ts"] });
    expect(runs.get("/p/web")).not.toHaveBeenCalled();
    fireEvent.click(api.getByRole("button", { name: "Review src/a.ts" }));
    expect(reviews.get("/p/api")).toHaveBeenCalledWith("src/a.ts");
    expect(reviews.get("/p/web")).not.toHaveBeenCalled();
  });

  it("stash rows say they belong to the repository, not the tree", () => {
    mount();
    const api = within(screen.getByRole("region", { name: "api · feat/x" }));
    fireEvent.click(api.getByRole("radio", { name: /Stash/ }));
    expect(api.getByText(/Stashes belong to the repository api, not to this tree/)).toBeTruthy();
    expect(api.getByText(/stash@\{0\}.*repository api/)).toBeTruthy();
  });

  it("a parent folder of several repositories gets the sections, not the no-git snapshot offer", () => {
    mount(PARENT);
    expect(screen.getAllByRole("region")).toHaveLength(2);
    expect(screen.queryByText(/Not a git repository/)).toBeNull();
  });
});

describe("Review per checkout", () => {
  it("a picker per checkout; the focused checkout opens first; each loads with its own repo", () => {
    const renderOne = vi.fn((c: Checkout) => <p>review of {c.name}</p>);
    render(<ReviewCheckouts checkouts={[WEB, API]} focusRepo="/p/api" render={renderOne} />);
    expect(screen.getByText("review of api")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /web/ }));
    expect(screen.getByText("review of web")).toBeTruthy();
  });

  it("ReviewHost with a repo reads and acts on that checkout only", async () => {
    const files: ReviewJson = { files: [{ path: "src/a.ts", status: "M", added: 1, removed: 0, hunks: [{ oldStart: 1, newStart: 1, lines: ["+a"], layer: "unstaged", hash: "h1", header: "@@ -1 +1 @@" }] }], shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, fingerprint: "f" };
    const io = { sessionReview: vi.fn(async () => files), reviewAct: vi.fn(async () => ""), reviewUndo: vi.fn(async () => ""), reviewCommit: vi.fn(async () => "") };
    render(<ReviewHost sessionKey="claude/w/s" repo="/p/api" title="t" running={false} toast={vi.fn()} askMessage={vi.fn()} io={io} />);
    await waitFor(() => expect(io.sessionReview).toHaveBeenCalledWith("claude/w/s", "uncommitted", undefined, "/p/api"));
    await waitFor(() => expect((screen.getByRole("button", { name: "Discard" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(io.reviewAct).toHaveBeenCalledWith("claude/w/s", "discard", "src/a.ts", undefined, undefined, "/p/api");
  });
});

describe("the Changes action", () => {
  it("an op from a checkout's section goes to that checkout and re-reads its list only", async () => {
    const changesOp = vi.fn(async () => {});
    const refreshChanges = vi.fn();
    const deps = { ipc: { changesOp }, refreshChanges, toast: vi.fn() } as unknown as DispatchDeps;
    await act(async () => void (await dispatchV3({ type: "changes", key: "claude/w/s", repo: "/p/api", op: "stash", files: ["src/a.ts"], message: "wip" }, deps)));
    await waitFor(() => expect(refreshChanges).toHaveBeenCalledWith(checkoutKey("claude/w/s", "/p/api")));
    expect(changesOp).toHaveBeenCalledWith("claude/w/s", { op: "stash", files: ["src/a.ts"], message: "wip" }, "/p/api");
    await dispatchV3({ type: "changes", key: "claude/w/s", repo: "/p/web", op: "refresh" }, deps);
    expect(refreshChanges).toHaveBeenLastCalledWith(checkoutKey("claude/w/s", "/p/web"));
  });
});

describe("the window's data", () => {
  const NOW = Date.parse("2026-12-07T12:00:00");
  const row = (id: string, over: Partial<SessionRow> = {}): SessionRow => ({ provider: "claude", profile: "work", sessionId: id, projectDir: "-p", cwd: "/p/web", mtimeMs: NOW - 60_000, live: true, summary: `task ${id}`, ...over });
  const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({
    now: NOW,
    appearance: DEFAULT_APPEARANCE,
    prefersDark: true,
    focusTerminal: true,
    engineDownSince: null,
    plan: { folder: "/p/web", gitState: null, worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" },
    terminalApp: "Terminal.app",
    changes: new Map(),
    wantChanges: () => {},
    ...over,
  });
  const one = row("one", { git: { ...git("/p/web", "main", 2), cwd: "/p/web", cwdSource: "hook" } });
  const two = row("two", {
    git: { ...git("/p/web", "main", 2), cwd: "/p/web", cwdSource: "hook" },
    repositories: [
      { toplevel: "/p/web", name: "web", start: true, git: git("/p/web", "main", 2) },
      { toplevel: "/p/api", name: "api", start: false, git: git("/p/api", "feat/x", 1) },
    ],
  });
  const parent = row("parent", { cwd: "/p", git: null, repositories: [{ toplevel: "/p/web", name: "web", start: false, git: git("/p/web", "main", 0) }, { toplevel: "/p/api", name: "api", start: false, git: git("/p/api", "feat/x", 1) }] });
  const data = (e: AdapterEnv = env()) => toV3Data({ ...emptyViewModel(NOW), sessionRows: [one, two, parent] }, emptyFeeds(), e);

  it("a one-checkout session carries no checkouts anywhere: bar, details and Changes are today's", () => {
    const d = data();
    expect(d.checkouts?.("claude/work/one")).toBeNull();
    expect(d.bar("claude/work/one")!.place).not.toHaveProperty("checkouts");
    expect(d.summary("claude/work/one")).not.toHaveProperty("checkouts");
  });

  it("two checkouts: the bar keeps the start branch and carries both; the details list both", () => {
    const d = data();
    const place = d.bar("claude/work/two")!.place!;
    expect(place.branch).toBe("main");
    expect(place.checkouts!.map((c) => c.name)).toEqual(["web", "api"]);
    expect(d.summary("claude/work/two")!.checkouts!.map((c) => [c.name, c.branch])).toEqual([["web", "main"], ["api", "feat/x"]]);
    expect(liveCards(d.sessions, d.bar, []).find((c) => c.key === "claude/work/two")!.checkouts).toHaveLength(2);
  });

  it("each checkout's count is its own Changes list once read, keyed by session and checkout", () => {
    const d = data(env({ changes: new Map([[checkoutKey("claude/work/two", "/p/api"), [{ status: "M", path: "src/a.ts", added: 1, removed: 0 }, { status: "M", path: "src/b.ts", added: 1, removed: 0 }]]]) }));
    expect(d.checkouts!("claude/work/two")!.map((c) => c.changed)).toEqual([2, 2]);
    expect(d.changes(checkoutKey("claude/work/two", "/p/api")).map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(d.changes(checkoutKey("claude/work/two", "/p/web"))).toEqual([]);
  });

  it("a session started in a parent folder of two repositories gets a section per repository instead of nothing", () => {
    const d = data();
    expect(d.summary("claude/work/parent")!.git).toBeNull();
    expect(d.checkouts!("claude/work/parent")!.map((c) => c.name)).toEqual(["api", "web"]);
    expect(d.bar("claude/work/parent")!.place!.checkouts).toHaveLength(2);
  });
});

describe("the window's Changes tool window", () => {
  function mount(over: Partial<V3Data>) {
    const act = vi.fn();
    const changes = vi.fn((k: string) => (k === "s1" ? [] : [{ status: "M" as const, path: "src/a.ts", added: 1, removed: 0 }]));
    render(<V3Window data={{ ...fixture(), health: { state: "ready" }, changes, ...over }} slots={slots} act={act} platform="mac" layout={{ load: () => ({ tabs: ["s1"], active: "s1" }), save: vi.fn() }} />);
    fireEvent.click(screen.getByLabelText("Changes"));
    return { act, changes };
  }

  it("one checkout: today's Changes window, read under the session's key", () => {
    const { changes } = mount({});
    expect(screen.queryByRole("region", { name: /·/ })).toBeNull();
    expect(changes).toHaveBeenCalledWith("s1");
  });

  it("two checkouts: a section each, read under the session and checkout, and each op names its checkout", () => {
    const { act, changes } = mount({ checkouts: () => [WEB, API] });
    expect(changes).toHaveBeenCalledWith(checkoutKey("s1", "/p/web"));
    expect(changes).toHaveBeenCalledWith(checkoutKey("s1", "/p/api"));
    const api = within(screen.getByRole("region", { name: "api · feat/x" }));
    fireEvent.click(api.getByRole("button", { name: "Refresh" }));
    expect(act).toHaveBeenCalledWith({ type: "changes", key: "s1", repo: "/p/api", op: "refresh" });
    expect(within(screen.getByRole("region", { name: "web · main" })).getByText("src")).toBeTruthy();
  });
});
