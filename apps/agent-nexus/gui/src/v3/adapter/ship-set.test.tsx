// road-to-projects-that-know-their-repositories 4.3 (J11, J12, AC4, AC5): Ship over several repositories is one
// sheet with a tick, a preview and an editable order per checkout, and one confirmation naming the count. The
// confirmation sends exactly what the preview it shows was read for; switching the scope, the selection or the
// project record while it is open changes nothing it acts on. After the run each repository says what happened.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { cliOut } = vi.hoisted(() => ({ cliOut: { code: 0, stdout: "{}", stderr: "", args: [] as string[][] } }));
vi.mock("../../cli-command.js", () => ({
  Command: {
    create: (_p: string, args: readonly string[]) => ({
      execute: async () => (cliOut.args.push([...args]), { code: cliOut.code, signal: null, stdout: cliOut.stdout, stderr: cliOut.stderr }),
    }),
  },
}));

import { repoListArg, shipSet as ipcShipSet, shipSetPlan as ipcShipSetPlan, type ShipPlanJson, type ShipSetAnswerJson, type ShipSetPlanJson } from "../../ipc.js";
import { setLangForTests } from "../../i18n/index.js";
import type { SessionRow } from "../../transforms.js";
import { dispatchV3, type DispatchDeps } from "./actions.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
  cliOut.code = 0;
  cliOut.stdout = "{}";
  cliOut.args.length = 0;
});

const KEY = "claude/work/a";
const OTHER = "claude/work/b";
const APP = "/p/app";
const API = "/p/api";
const WEB = "/p/web";
const NAME: Record<string, string> = { [APP]: "app", [API]: "api", [WEB]: "web" };

const plan = (over: Partial<ShipPlanJson> = {}): ShipPlanJson => ({
  owned: true,
  shared: null,
  others: [],
  files: [
    { path: "a.txt", status: "M" },
    { path: "b.txt", status: "A" },
  ],
  left: 0,
  content: "0123456789abcdef",
  branch: "feat/x",
  rename: null,
  head: "aaaaaaa1",
  remote: "origin",
  ref: "refs/heads/feat/x",
  pushUrl: "https://github.com/o/r.git",
  repo: "o/r",
  base: "main",
  title: "",
  stages: { commit: "not done", push: "not done", pr: "not done" },
  next: "commit-push-pr",
  existing: null,
  problem: null,
  later: [],
  floor: { verdict: "run", reason: "", code: "run", target: null },
  effects: "",
  ...over,
});
const NOTHING = plan({ files: [], stages: { commit: "done", push: "done", pr: "done" }, next: "nothing" });

const git = (toplevel: string, branch: string, changed: number) => ({ toplevel, branch, headSha: "h", dirty: changed > 0, changed, ahead: 0, behind: 0, upstream: null, remote: null, worktree: false, repoRoot: toplevel });
const rowWith = (tops: string[], start = APP): SessionRow =>
  ({ key: KEY, summary: "Fix the login form", repositories: tops.map((t) => ({ toplevel: t, name: NAME[t]!, start: t === start, git: git(t, `feat/${NAME[t]}`, 2) })) }) as unknown as SessionRow;

/** The hash the fake CLI gives a preview: it changes with the set and the order. */
const hashOf = (tops: readonly string[]) => tops.map((t) => NAME[t]).join("-");
const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

function deps(plans: Record<string, ShipPlanJson>, rows: Map<string, SessionRow>, over: Partial<DispatchDeps> = {}) {
  const ipc = {
    shipPlan: vi.fn(async () => plan()),
    ship: vi.fn(),
    shipSetPlan: vi.fn(async (_key: string, tops: string[], _o?: { message?: string }): Promise<ShipSetPlanJson> => ({
      set: true,
      repositories: [],
      items: tops.map((t) => ({ toplevel: t, name: NAME[t]!, plan: plans[t]! })),
      expectSet: hashOf(tops),
    })),
    shipSet: vi.fn(async (_key: string, _tops: string[], _h: string, _o?: { message?: string }): Promise<ShipSetAnswerJson> => ({ ok: true, results: [] })),
    browserOpen: vi.fn(async () => {}),
  };
  const d = {
    ipc,
    open: vi.fn(),
    toast: vi.fn(),
    openUrl: vi.fn(),
    refresh: vi.fn(),
    rows: () => rows,
    hosted: () => false,
    titleOf: () => "Fix the login form",
    ...over,
  };
  return d as unknown as DispatchDeps & { ipc: typeof ipc; open: ReturnType<typeof vi.fn>; toast: ReturnType<typeof vi.fn> };
}

/** Opens the Ship sheet for KEY and renders its body and its confirm label. */
async function openSheet(d: ReturnType<typeof deps>, at = 0) {
  await dispatchV3({ type: "ship", key: KEY }, d);
  await flush();
  const sheet = d.open.mock.calls[at]![0];
  const view = render(
    <>
      <div data-testid="body">{sheet.body}</div>
      <button data-testid="confirm">{sheet.confirm}</button>
    </>,
  );
  await flush();
  return { sheet, view };
}
const confirmText = () => screen.getByTestId("confirm").textContent;

describe("Ship over several repositories (4.3, J11)", () => {
  it("a session with two checkouts gets the set sheet; one with a single checkout keeps today's sheet", async () => {
    const one = deps({}, new Map([[KEY, { key: KEY } as unknown as SessionRow]]));
    await dispatchV3({ type: "ship", key: KEY }, one);
    expect(one.ipc.shipPlan).toHaveBeenCalledWith(KEY);
    expect(one.ipc.shipSetPlan).not.toHaveBeenCalled();

    const two = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    const { sheet } = await openSheet(two);
    expect(two.ipc.shipPlan).not.toHaveBeenCalled();
    expect(sheet).toMatchObject({ kind: "confirm", title: "Ship this session's work in several repositories?" });
    const body = screen.getByTestId("body").textContent!;
    expect(body).toContain("app · feat/app");
    expect(body).toContain("api · feat/api");
    expect(body).toContain("Commit, push and open PR · 2 files");
    expect(confirmText()).toBe("Ship 2 repositories");
  });

  it("a checkout with nothing to ship starts unticked, and the count says so", async () => {
    const d = deps({ [APP]: plan(), [API]: NOTHING }, new Map([[KEY, rowWith([APP, API])]]));
    await openSheet(d);
    expect((screen.getByLabelText("Ship app") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Ship api") as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId("body").textContent).toContain("Nothing to ship");
    expect(confirmText()).toBe("Ship 1 repository");
  });

  it("a parent folder of repositories (no start checkout) gets the set sheet too", async () => {
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API], "")]]));
    await openSheet(d);
    expect(d.ipc.shipPlan).not.toHaveBeenCalled();
    expect(d.ipc.shipSetPlan).toHaveBeenCalled();
  });

  it("changing the order re-reads the plan; the confirm carries the new order and its hash", async () => {
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    const { sheet } = await openSheet(d);
    expect(d.ipc.shipSetPlan).toHaveBeenLastCalledWith(KEY, [APP, API], { message: "Fix the login form" });
    fireEvent.click(screen.getByRole("button", { name: "Move api up" }));
    await flush();
    expect(d.ipc.shipSetPlan).toHaveBeenLastCalledWith(KEY, [API, APP], { message: "Fix the login form" });
    // The order shown is the order run: no main-last default.
    expect(screen.getAllByRole("checkbox").map((c) => c.getAttribute("aria-label"))).toEqual(["Ship api", "Ship app"]);
    sheet.onConfirm();
    await flush();
    expect(d.ipc.shipSet).toHaveBeenCalledWith(KEY, [API, APP], "api-app", { message: "Fix the login form" });
  });

  it("unticking a checkout re-reads the plan for the rest and the count follows", async () => {
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    const { sheet } = await openSheet(d);
    fireEvent.click(screen.getByLabelText("Ship app"));
    await flush();
    expect(d.ipc.shipSetPlan).toHaveBeenLastCalledWith(KEY, [API], { message: "Fix the login form" });
    expect(confirmText()).toBe("Ship 1 repository");
    sheet.onConfirm();
    await flush();
    expect(d.ipc.shipSet).toHaveBeenCalledWith(KEY, [API], "api", { message: "Fix the login form" });
  });

  it("a confirm while the plan is being read again sends nothing", async () => {
    let release!: () => void;
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    const { sheet } = await openSheet(d);
    const read = d.ipc.shipSetPlan.getMockImplementation()!;
    d.ipc.shipSetPlan.mockImplementation((k, tops, o) => new Promise((done) => (release = () => done(read(k, tops, o) as never))));
    fireEvent.click(screen.getByRole("button", { name: "Move api up" }));
    sheet.onConfirm();
    await flush();
    expect(d.ipc.shipSet).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("The plan is being read again — confirm once it shows.");
    release();
  });

  it("a checkout whose push needs the owner says so, and the set waits for the acknowledgement", async () => {
    const d = deps({ [APP]: plan({ effects: "fedcba9876543210", later: [{ kind: "migration", file: "db/1.sql", show: ["DROP TABLE x"], reason: "" }] }), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    const { sheet } = await openSheet(d);
    expect(screen.getByTestId("body").textContent).toContain("needs you");
    sheet.onConfirm();
    await flush();
    expect(d.ipc.shipSet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("I have looked at these and want them to go out"));
    sheet.onConfirm();
    await flush();
    expect(d.ipc.shipSet).toHaveBeenCalledTimes(1);
  });
});

describe("after the run (J11, AC4)", () => {
  it("with A shipped, B's hook rewriting files and C not attempted, the sheet says exactly that", async () => {
    const d = deps({ [APP]: plan(), [API]: plan(), [WEB]: plan() }, new Map([[KEY, rowWith([APP, API, WEB])]]));
    d.ipc.shipSet.mockResolvedValueOnce({
      ok: false,
      results: [
        { toplevel: APP, name: "app", outcome: "shipped", ran: ["commit", "push", "pr"], url: "https://github.com/o/app/pull/7" },
        { toplevel: API, name: "api", outcome: "refused", error: "the commit hook changed files", plan: plan({ files: [{ path: "a.txt", status: "M" }] }) },
        { toplevel: WEB, name: "web", outcome: "not attempted" },
      ],
    });
    const { sheet, view } = await openSheet(d);
    sheet.onConfirm();
    await flush();
    view.unmount();
    expect(d.open).toHaveBeenCalledTimes(2);
    const done = d.open.mock.calls[1]![0];
    expect(done.title).toBe("What happened in each repository");
    const r = render(<div>{done.body}</div>);
    const items = r.getAllByRole("listitem").map((li) => li.textContent);
    expect(items[0]).toContain("app");
    expect(items[0]).toContain("Shipped");
    expect(items[0]).toContain("https://github.com/o/app/pull/7");
    expect(items[1]).toContain("api");
    expect(items[1]).toContain("Refused: the commit hook changed files");
    expect(items[1]).toContain("The commit hook changed files: look at Ship again for this repository.");
    expect(items[2]).toContain("web");
    expect(items[2]).toContain("Not attempted");
    expect(done.confirm).toBe("Look at Ship again");
    // Looking again re-reads the same order; a second run repeats nothing outward (the CLI's per-repository lookup).
    d.ipc.shipSetPlan.mockClear();
    done.onConfirm();
    await flush();
    expect(d.ipc.shipSetPlan).toHaveBeenCalledWith(KEY, [APP, API, WEB], { message: "Fix the login form" });
  });

  it("nothing to do and failed read as such; with no refused plan the sheet only closes", async () => {
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    d.ipc.shipSet.mockResolvedValueOnce({
      ok: false,
      results: [
        { toplevel: APP, name: "app", outcome: "nothing" },
        { toplevel: API, name: "api", outcome: "failed", error: "push rejected" },
      ],
    });
    const { sheet, view } = await openSheet(d);
    sheet.onConfirm();
    await flush();
    view.unmount();
    const done = d.open.mock.calls[1]![0];
    const r = render(<div>{done.body}</div>);
    const items = r.getAllByRole("listitem").map((li) => li.textContent);
    expect(items[0]).toContain("Nothing to do");
    expect(items[1]).toContain("Failed: push rejected");
    expect(done.confirm).toBe("Close");
  });

  it("a set the CLI refuses because the plans changed shows the refusal and the plan again", async () => {
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    d.ipc.shipSet.mockResolvedValueOnce({ ok: false, results: [], error: "the plans changed since the preview — look at Ship again" });
    const { sheet, view } = await openSheet(d);
    sheet.onConfirm();
    await flush();
    view.unmount();
    expect(d.open).toHaveBeenCalledTimes(2);
    const again = d.open.mock.calls[1]![0];
    render(<div data-testid="body">{again.body}</div>);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("the plans changed since the preview — look at Ship again");
    expect(screen.getByTestId("body").textContent).toContain("app · feat/app");
  });
});

describe("an open confirmation keeps its target (J12, AC5)", () => {
  it("switching the scope, the selection or the project record while the sheet is open changes nothing it acts on", async () => {
    const rows = new Map([[KEY, rowWith([APP, API])]]);
    const d = deps({ [APP]: plan(), [API]: plan(), [WEB]: plan() }, rows);
    const { sheet } = await openSheet(d);
    // The header's project scope and the selected tab move to another session; its record now reaches other checkouts.
    rows.clear();
    rows.set(OTHER, { ...rowWith([WEB]), key: OTHER } as SessionRow);
    rows.set(KEY, rowWith([WEB, APP]));
    sheet.onConfirm();
    await flush();
    expect(d.ipc.shipSet).toHaveBeenCalledTimes(1);
    expect(d.ipc.shipSet).toHaveBeenCalledWith(KEY, [APP, API], "app-api", { message: "Fix the login form" });
  });
});

describe("German", () => {
  it("labels the set sheet in German", async () => {
    setLangForTests("de");
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    const { sheet } = await openSheet(d);
    expect(sheet.title).toBe("Die Arbeit dieser Sitzung in mehreren Repositories ausliefern?");
    expect(confirmText()).toBe("2 Repositories ausliefern");
    expect(screen.getByLabelText("app ausliefern")).toBeTruthy();
    expect(screen.getByRole("button", { name: "api nach oben" })).toBeTruthy();
  });
});

describe("ipc", () => {
  it("joins the toplevels with the platform's list separator", () => {
    expect(repoListArg(["/a b", "/c"], "other")).toBe("/a b:/c");
    expect(repoListArg(["C:\\a", "D:\\c"], "windows")).toBe("C:\\a;D:\\c");
  });

  it("previews with --repos and runs with --yes --expect-set; a refused run returns its results instead of throwing", async () => {
    cliOut.stdout = JSON.stringify({ set: true, repositories: [], items: [{ toplevel: "/a", name: "a", plan: { ...plan(), later: undefined } }], expectSet: "0123456789abcdef" });
    const p = await ipcShipSetPlan(KEY, ["/a", "/b"], { message: "m", platform: "other" });
    expect(cliOut.args.at(-1)).toEqual(["ship", KEY, "--repos", "/a:/b", "--message", "m", "--json"]);
    expect(p.expectSet).toBe("0123456789abcdef");
    expect(p.items[0]!.plan.later).toEqual([]);

    cliOut.code = 2;
    cliOut.stdout = JSON.stringify({ ok: false, results: [{ toplevel: "/a", name: "a", outcome: "refused", error: "hook", plan: plan() }, { toplevel: "/b", name: "b", outcome: "not attempted" }] });
    const r = await ipcShipSet(KEY, ["/a", "/b"], "0123456789abcdef", { platform: "windows" });
    expect(cliOut.args.at(-1)).toEqual(["ship", KEY, "--repos", "/a;/b", "--yes", "--expect-set", "0123456789abcdef", "--json"]);
    expect(r.ok).toBe(false);
    expect(r.results.map((x) => x.outcome)).toEqual(["refused", "not attempted"]);

    cliOut.stdout = "";
    cliOut.stderr = "boom";
    await expect(ipcShipSet(KEY, ["/a"], "0123456789abcdef", { platform: "other" })).rejects.toThrow("boom");
  });
});

describe("review findings (proj4 G3, G4, G9, G10, G12, G14)", () => {
  const OWNER = plan({
    effects: "fedcba9876543210",
    later: [{ kind: "migration", file: "db/1.sql", show: ["DROP TABLE x"], reason: "drops a table" }],
    floor: { verdict: "ask", reason: "", code: "production", target: { class: "production", host: "github.com" } },
  });

  it("G3: an owner row shows what is acknowledged — each later item, the push destination and the PR base", async () => {
    const d = deps({ [APP]: OWNER, [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    await openSheet(d);
    const body = screen.getByTestId("body").textContent!;
    expect(body).toContain("A migration that drops, renames or empties data");
    expect(body).toContain("db/1.sql");
    expect(body).toContain("drops a table");
    expect(body).toContain("DROP TABLE x");
    expect(body).toContain("refs/heads/feat/x");
    expect(body).toContain("https://github.com/o/r.git");
    expect(body).toContain("The push goes to github.com, a production target: it needs you.");
    expect(body).toContain("Then opens a pull request into o/r main.");
  });

  it("G3: the acknowledgement resets when the ticks, the order or the message change", async () => {
    const d = deps({ [APP]: OWNER, [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    await openSheet(d);
    const ack = () => screen.getByLabelText("I have looked at these and want them to go out") as HTMLInputElement;
    fireEvent.click(ack());
    expect(ack().checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Move api up" }));
    await flush();
    expect(ack().checked).toBe(false);
    fireEvent.click(ack());
    fireEvent.click(screen.getByLabelText("Ship api"));
    await flush();
    expect(ack().checked).toBe(false);
    fireEvent.click(ack());
    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "Other text" } });
    expect(ack().checked).toBe(false);
  });

  it("the message text is bound: an edit reads the plan again after a pause, a confirm in between is refused, the confirm sends that text", async () => {
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    const { sheet } = await openSheet(d);
    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "Fix the login form properly" } });
    expect(sheet.check()).toBe(false);
    sheet.onConfirm();
    await flush();
    expect(d.ipc.shipSet).not.toHaveBeenCalled();
    await act(() => new Promise((r) => setTimeout(r, 450)));
    await flush();
    expect(d.ipc.shipSetPlan).toHaveBeenLastCalledWith(KEY, [APP, API], { message: "Fix the login form properly" });
    expect(sheet.check()).toBe(true);
    sheet.onConfirm();
    await flush();
    expect(d.ipc.shipSet).toHaveBeenCalledWith(KEY, [APP, API], "app-api", { message: "Fix the login form properly" });
  });

  it("G9: a guard keeps the sheet open with the reason inline, ticks, order and message untouched", async () => {
    const d = deps({ [APP]: OWNER, [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    const { sheet } = await openSheet(d);
    fireEvent.click(screen.getByRole("button", { name: "Move api up" }));
    await flush();
    expect(sheet.check()).toBe(false);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("First confirm that you have looked at what changes later in production.");
    expect(screen.getAllByRole("checkbox").filter((c) => c.getAttribute("aria-label")?.startsWith("Ship ")).map((c) => [c.getAttribute("aria-label"), (c as HTMLInputElement).checked])).toEqual([
      ["Ship api", true],
      ["Ship app", true],
    ]);
    expect((screen.getByLabelText("Commit message") as HTMLTextAreaElement).value).toBe("Fix the login form");
    expect(d.toast).not.toHaveBeenCalled();
  });

  it("G10: a whole-set refusal with every repository not attempted reopens the preview with the CLI's reason, read again", async () => {
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    d.ipc.shipSet.mockResolvedValueOnce({
      ok: false,
      code: "owner",
      error: "a push in this set needs the owner",
      results: [
        { toplevel: APP, name: "app", outcome: "not attempted" },
        { toplevel: API, name: "api", outcome: "not attempted" },
      ],
    } as ShipSetAnswerJson);
    const { sheet, view } = await openSheet(d);
    const reads = d.ipc.shipSetPlan.mock.calls.length;
    sheet.onConfirm();
    await flush();
    view.unmount();
    const again = d.open.mock.calls[1]![0];
    expect(again.title).toBe("Ship this session's work in several repositories?");
    expect(d.ipc.shipSetPlan.mock.calls.length).toBeGreaterThan(reads);
    render(<div data-testid="body">{again.body}</div>);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("a push in this set needs the owner");
  });

  it("G12: a checkout whose path holds the list separator is left out with a note and never sent", async () => {
    const ODD = "/p/we:b";
    NAME[ODD] = "web";
    const d = deps({ [APP]: plan(), [API]: plan(), [ODD]: plan() }, new Map([[KEY, rowWith([APP, API, ODD])]]));
    await openSheet(d);
    expect(screen.queryByLabelText("Ship web")).toBeNull();
    expect(screen.getByTestId("body").textContent).toContain("web is left out: its path contains “:”, which cannot be passed in a repository list.");
    for (const call of d.ipc.shipSetPlan.mock.calls) expect(call[1]).not.toContain(ODD);
    expect(() => repoListArg(["/a", "/b:c"], "other")).toThrow();
    expect(() => repoListArg(["C:\\a", "D:\\b;c"], "windows")).toThrow();
  });

  it("G14: a row's problem has a translated lead and the CLI's text as detail", async () => {
    setLangForTests("de");
    const d = deps({ [APP]: plan(), [API]: plan({ problem: { message: "detached HEAD", fix: "check out a branch" } }) }, new Map([[KEY, rowWith([APP, API])]]));
    await openSheet(d);
    expect(screen.getByTestId("body").textContent).toContain("Nicht auslieferbar: detached HEAD — check out a branch");
  });

  it("G4: Create PR and Ship from one checkout's Review act on that checkout", async () => {
    const d = deps({ [APP]: plan(), [API]: plan() }, new Map([[KEY, rowWith([APP, API])]]));
    const prCreatePlan = vi.fn();
    (d.ipc as unknown as { prCreatePlan: unknown }).prCreatePlan = prCreatePlan;
    d.ipc.ship.mockResolvedValue({ ran: ["push", "pr"], url: null });
    await dispatchV3({ type: "create-pr", key: KEY, repo: API }, d);
    await flush();
    expect(prCreatePlan).not.toHaveBeenCalled();
    expect(d.ipc.shipSetPlan).not.toHaveBeenCalled();
    expect(d.ipc.shipPlan).toHaveBeenLastCalledWith(KEY, API);
    d.open.mock.calls.at(-1)![0].onConfirm();
    await flush();
    expect(d.ipc.ship).toHaveBeenLastCalledWith(KEY, expect.objectContaining({ branch: "feat/x" }), API);

    await dispatchV3({ type: "ship", key: KEY, repo: APP }, d);
    await flush();
    expect(d.ipc.shipSetPlan).not.toHaveBeenCalled();
    expect(d.ipc.shipPlan).toHaveBeenLastCalledWith(KEY, APP);
  });
});
