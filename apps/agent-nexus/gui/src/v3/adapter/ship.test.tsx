// road-to-a-tree-of-its-own-and-one-step-to-ship 3.5: "Ship…" opens one sheet with the plan and one
// confirmation; the button follows git state; the message is prefilled from the session title; Suggest
// asks the session's own agent, saying first that it costs one turn on that account.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ShipRefusedError, type ShipConfirmJson, type ShipPlanJson } from "../../ipc.js";
import { setLangForTests } from "../../i18n/index.js";
import type { AsEvent } from "../timeline.js";
import { dispatchV3, type DispatchDeps } from "./actions.js";
import { answerAfter, askSuggestion, parseSuggestion, suggestPrompt } from "./ship-suggest.js";
import { Review } from "../review.js";
import { SessionBar, type BarSession } from "../workbench.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const KEY = "claude/work/a";
const plan = (over: Partial<ShipPlanJson> = {}): ShipPlanJson => ({
  owned: true,
  shared: null,
  others: [],
  files: [
    { path: "a.txt", status: "M" },
    { path: "new.txt", status: "A" },
  ],
  left: 0,
  content: "0123456789abcdef",
  branch: "worktree-fix-login-ab12",
  rename: null,
  head: "aaaaaaa1",
  remote: "origin",
  ref: "refs/heads/worktree-fix-login-ab12",
  pushUrl: "https://github.com/o/r.git",
  repo: "o/r",
  base: "main",
  title: "",
  stages: { commit: "not done", push: "not done", pr: "not done" },
  next: "commit-push-pr",
  existing: null,
  problem: null,
  later: [],
  floor: { verdict: "run", reason: "push to a work branch", code: "run", target: { class: "development", host: "github.com" } },
  effects: "",
  ...over,
});
const flush = () => new Promise((r) => setTimeout(r, 0));

function deps(p: ShipPlanJson, over: Partial<DispatchDeps> = {}) {
  const ipc = {
    shipPlan: vi.fn(async (_key: string) => p),
    ship: vi.fn(async (_key: string, _c: ShipConfirmJson) => ({ ran: ["commit", "push", "pr"], url: "https://github.com/o/r/pull/7" })),
    sessionTimeline: vi.fn(async (_key: string, _at?: { limit?: number }) => ({ events: [] as AsEvent[] })),
    continueSession: vi.fn(async (_key: string, _text?: string) => {}),
    browserOpen: vi.fn(async () => {}),
  };
  const d = {
    ipc,
    open: vi.fn(),
    toast: vi.fn(),
    openUrl: vi.fn(),
    refresh: vi.fn(),
    rows: () => new Map(),
    hosted: () => false,
    titleOf: () => "Fix the login form",
    ...over,
  };
  return d as unknown as DispatchDeps & { ipc: typeof ipc; open: ReturnType<typeof vi.fn>; toast: ReturnType<typeof vi.fn>; openUrl: ReturnType<typeof vi.fn> };
}

describe("Ship", () => {
  it("opens one sheet with the plan and one confirmation; the message is prefilled from the session title", async () => {
    const d = deps(plan());
    await dispatchV3({ type: "ship", key: KEY }, d);
    expect(d.ipc.shipPlan).toHaveBeenCalledWith(KEY);
    expect(d.open).toHaveBeenCalledTimes(1);
    const sheet = d.open.mock.calls[0]![0];
    expect(sheet).toMatchObject({ kind: "confirm", title: "Ship this session's work?", confirm: "Commit, push and open PR" });
    const { container } = render(sheet.body);
    expect(container.textContent).toContain("Commits every changed and new file in this tree (2):");
    expect(container.textContent).toContain("A new.txt");
    expect(container.textContent).toContain("Pushes worktree-fix-login-ab12 to origin as refs/heads/worktree-fix-login-ab12");
    expect(container.textContent).toContain("Then opens a pull request into o/r main.");
    expect((screen.getByLabelText("Commit message") as HTMLTextAreaElement).value).toBe("Fix the login form");
    expect((screen.getByLabelText("PR title") as HTMLInputElement).value).toBe("Fix the login form");
    expect(d.ipc.ship).not.toHaveBeenCalled();
    sheet.onConfirm();
    await flush();
    expect(d.ipc.ship).toHaveBeenCalledWith(KEY, {
      branch: "worktree-fix-login-ab12",
      head: "aaaaaaa1",
      remote: "origin",
      ref: "refs/heads/worktree-fix-login-ab12",
      pushUrl: "https://github.com/o/r.git",
      repo: "o/r",
      content: "0123456789abcdef",
      base: "main",
      stages: "commit,push,pr",
      message: "Fix the login form",
      title: "Fix the login form",
      body: "",
      effects: "",
    });
    expect(d.openUrl).toHaveBeenCalledWith("https://github.com/o/r/pull/7");
  });

  // road-to-one-harness-under-every-product 2.7 and 4.9: what the push changes later in production is shown
  // statement by statement, and the confirmation needs its own acknowledgement, bound to that set.
  const later = plan({
    later: [{ kind: "migration", file: "database/migrations/2026_12_07_000000_drop_legacy_email.php", show: ["$table->dropColumn('legacy_email');"], reason: "a migration that drops, renames or truncates" }],
    effects: "fedcba9876543210",
  });

  it("shows each later production effect with its statement, and the push waits for an explicit acknowledgement", async () => {
    const d = deps(later);
    await dispatchV3({ type: "ship", key: KEY }, d);
    const sheet = d.open.mock.calls[0]![0];
    const { container } = render(sheet.body);
    expect(container.textContent).toContain("What this push changes later in production");
    expect(container.textContent).toContain("A migration that drops, renames or empties data");
    expect(container.textContent).toContain("database/migrations/2026_12_07_000000_drop_legacy_email.php");
    expect(container.textContent).toContain("$table->dropColumn('legacy_email');");
    sheet.onConfirm();
    await flush();
    expect(d.ipc.ship).not.toHaveBeenCalled();
    expect(d.toast).toHaveBeenCalledWith({ tone: "alert", text: "First confirm that you have looked at what changes later in production." });
    fireEvent.click(screen.getByLabelText("I have looked at these and want them to go out"));
    sheet.onConfirm();
    await flush();
    expect(d.ipc.ship.mock.calls[0]![1]).toMatchObject({ effects: "fedcba9876543210" });
  });

  it("the D4 floor's ask is shown from its code, in German without the CLI's English", async () => {
    setLangForTests("de");
    const d = deps(plan({ floor: { verdict: "ask", reason: "push to a protected branch — state change on a production target: always the owner", code: "protected", target: { class: "production", host: "github.com" } }, effects: "0011223344556677" }));
    await dispatchV3({ type: "ship", key: KEY }, d);
    const { container } = render(d.open.mock.calls[0]![0].body);
    expect(container.textContent).toContain("Was dieser Push später in Produktion ändert");
    expect(container.textContent).toContain("Der Push geht auf einen geschützten Branch: Er braucht dich.");
    expect(container.textContent).toContain("Ziel: github.com (Produktion)");
    expect(container.textContent).not.toContain("push to a protected branch");
    expect(screen.getByLabelText("Ich habe es mir angesehen und will, dass es rausgeht")).toBeTruthy();
  });

  it("an undeclared push host is named as the target and asked as production (D9)", async () => {
    const d = deps(plan({ floor: { verdict: "ask", reason: "x", code: "unknown", target: { class: "unknown", host: "github.com" } }, effects: "0011223344556677" }));
    await dispatchV3({ type: "ship", key: KEY }, d);
    const { container } = render(d.open.mock.calls[0]![0].body);
    expect(container.textContent).toContain("Target: github.com (undeclared, counts as production)");
    expect(container.textContent).toContain("The push goes to github.com, which no environment file declares, so it counts as production: it needs you.");
  });

  it("a plan with nothing to answer shows no acknowledgement", async () => {
    const d = deps(plan());
    await dispatchV3({ type: "ship", key: KEY }, d);
    const { container } = render(d.open.mock.calls[0]![0].body);
    expect(container.textContent).not.toContain("later in production");
    expect(screen.queryByLabelText("I have looked at these and want them to go out")).toBeNull();
  });

  it.each([
    ["commit-push-pr", "Commit, push and open PR"],
    ["push-pr", "Push and open PR"],
    ["pr", "Open PR"],
    ["commit-push", "Commit and push"],
  ] as const)("the button follows git state: %s → %s", async (next, label) => {
    const d = deps(plan({ next, stages: { commit: next.startsWith("commit") ? "not done" : "done", push: next === "pr" ? "done" : "not done", pr: next === "commit-push" ? "done" : "not done" } }));
    await dispatchV3({ type: "ship", key: KEY }, d);
    expect(d.open.mock.calls[0]![0].confirm).toBe(label);
  });

  it("the confirmation binds the base and the stages the sheet showed", async () => {
    // An open PR: the person agrees to commit and push only; a PR that closes meanwhile makes the CLI refuse.
    const d = deps(plan({ next: "commit-push", base: "develop", stages: { commit: "not done", push: "not done", pr: "done" }, existing: { number: 7, url: "https://github.com/o/r/pull/7" } }));
    await dispatchV3({ type: "ship", key: KEY }, d);
    d.open.mock.calls[0]![0].onConfirm();
    await flush();
    expect(d.ipc.ship.mock.calls[0]![1]).toMatchObject({ base: "develop", stages: "commit,push" });
  });

  it("an open PR is viewed, not shipped again", async () => {
    const d = deps(plan({ next: "view", stages: { commit: "done", push: "done", pr: "done" }, existing: { number: 7, url: "https://github.com/o/r/pull/7" } }));
    await dispatchV3({ type: "ship", key: KEY }, d);
    expect(d.open).not.toHaveBeenCalled();
    expect(d.openUrl).toHaveBeenCalledWith("https://github.com/o/r/pull/7");
    expect(d.ipc.ship).not.toHaveBeenCalled();
  });

  it("a shared checkout says only the staged set ships and why", async () => {
    const d = deps(plan({ owned: false, shared: "others", others: ["claude/work/b"], files: [{ path: "a.txt", status: "M" }], left: 3 }));
    await dispatchV3({ type: "ship", key: KEY }, d);
    const { container } = render(d.open.mock.calls[0]![0].body);
    expect(container.textContent).toContain("Commits only the staged file:");
    expect(container.textContent).toContain("claude/work/b also work here, so only what is staged ships.");
    expect(container.textContent).toContain("3 other changed files stay out of it.");
  });

  it("a commit hook that changed files shows the sheet again with the new plan", async () => {
    const d = deps(plan());
    const again = plan({ head: "bbbbbbb2", stages: { commit: "done", push: "not done", pr: "not done" }, next: "push-pr", files: [] });
    d.ipc.ship.mockRejectedValueOnce(new ShipRefusedError("a commit hook changed files after the preview", again));
    await dispatchV3({ type: "ship", key: KEY }, d);
    d.open.mock.calls[0]![0].onConfirm();
    await flush();
    await flush();
    expect(d.open).toHaveBeenCalledTimes(2);
    expect(d.open.mock.calls[1]![0].confirm).toBe("Push and open PR");
    expect(d.toast).toHaveBeenCalledWith({ tone: "info", text: "A commit hook changed files — look at the plan again." });
  });

  it("an empty message is refused before anything ships", async () => {
    const d = deps(plan(), { titleOf: () => null });
    await dispatchV3({ type: "ship", key: KEY }, d);
    d.open.mock.calls[0]![0].onConfirm();
    await flush();
    expect(d.ipc.ship).not.toHaveBeenCalled();
    expect(d.toast).toHaveBeenCalledWith({ tone: "alert", text: "A commit needs a message" });
  });

  it("Suggest says first that it costs one turn on the account, then fills message and PR text from the agent's answer", async () => {
    const send = vi.fn();
    const d = deps(plan(), { chatOf: () => ({ setModel: () => {}, send }) });
    let tag = "";
    send.mockImplementation((text: string) => (tag = /^\[([^\]]+)\]/.exec(text)![1]!));
    d.ipc.sessionTimeline.mockImplementation(async () => ({
      events: [
        { t: "message", id: "u", role: "user", text: suggestPrompt(tag), images: 0 },
        { t: "message", id: "a", role: "assistant", text: "Message: Fix the login form's submit\nPR title: Fix login submit\nPR body:\nThe form sent twice.", images: 0 },
        { t: "turn.end", ok: true, durationMs: 1, costUsd: null },
      ] as AsEvent[],
    }));
    await dispatchV3({ type: "ship", key: KEY }, d);
    render(d.open.mock.calls[0]![0].body);
    expect(screen.getByText("Suggest asks this session's agent for a message and PR text: one turn on work.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Suggest" }));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send one turn" }));
    await waitFor(() => expect((screen.getByLabelText("Commit message") as HTMLTextAreaElement).value).toBe("Fix the login form's submit"), { timeout: 4000 });
    expect(send).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText("PR title") as HTMLInputElement).value).toBe("Fix login submit");
    expect((screen.getByLabelText("PR text") as HTMLTextAreaElement).value).toBe("The form sent twice.");
  });

  it("without a chat or a hosted window Suggest says why it is not there", async () => {
    const d = deps(plan());
    await dispatchV3({ type: "ship", key: KEY }, d);
    render(d.open.mock.calls[0]![0].body);
    expect(screen.queryByRole("button", { name: "Suggest" })).toBeNull();
    expect(screen.getByText("Suggest needs the session open in the chat view or hosted by Agent Nexus.")).toBeTruthy();
  });

  it("the sheet speaks German when German is chosen", async () => {
    setLangForTests("de");
    const d = deps(plan());
    await dispatchV3({ type: "ship", key: KEY }, d);
    const sheet = d.open.mock.calls[0]![0];
    expect(sheet.confirm).toBe("Committen, pushen und PR öffnen");
    const { container } = render(sheet.body);
    expect(container.textContent).toContain("Committet jede geänderte und neue Datei in diesem Worktree (2):");
  });
});

describe("Suggest's reading", () => {
  it("finds the answer to its own turn once the turn ended, and reads the asked form", () => {
    const tag = "ship-suggest x1";
    const events: AsEvent[] = [
      { t: "message", id: "u0", role: "user", text: "earlier", images: 0 },
      { t: "message", id: "u", role: "user", text: suggestPrompt(tag), images: 0 },
      { t: "message", id: "a", role: "assistant", text: "**Message:** Add a thing\n**PR title:** Add it\n**PR body:**\nWhy.", images: 0 },
    ];
    expect(answerAfter(events, tag)).toBeNull();
    const done = [...events, { t: "turn.end", ok: true, durationMs: 1, costUsd: null } as AsEvent];
    expect(parseSuggestion(answerAfter(done, tag)!)).toEqual({ message: "Add a thing", title: "Add it", body: "Why." });
    expect(parseSuggestion("I would say: add a thing")).toBeNull();
  });

  it("gives up after its time with a reason, and sends exactly one turn", async () => {
    let clock = 0;
    const send = vi.fn();
    await expect(askSuggestion({ send, read: async () => [], wait: async (ms) => void (clock += ms), now: () => clock, timeoutMs: 10_000, pollMs: 2000 })).rejects.toMatchObject({ code: "timeout" });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("Ship… on the Review page and the session bar", () => {
  it("the Review page shows Ship… beside Commit and Create PR, which stay", () => {
    const ship = vi.fn();
    const noop = () => {};
    render(
      <Review
        title="t"
        scope="uncommitted"
        files={[{ path: "a.txt", status: "M", layers: ["staged"], hash: "h", added: 1, removed: 0, hunks: [] }]}
        shared={[]}
        running={false}
        loading={false}
        error={null}
        undoable={false}
        on={{ setScope: noop, stage: noop, unstage: noop, discard: noop, undo: noop, commit: noop, createPr: noop, ship }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ship…" }));
    expect(ship).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Commit 1 staged/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create PR" })).toBeTruthy();
  });

  it("the session bar shows Ship… when it is given", () => {
    const ship = vi.fn();
    const s = { key: KEY, view: "terminal", hosted: true, chatAvailable: true, account: { name: "work", color: "blue", fiveH: 10 }, model: null, thinking: null } as unknown as BarSession;
    render(<SessionBar s={s} openIn={null} on={{ view: () => {}, account: () => {}, model: () => {}, menu: () => {}, ship }} />);
    fireEvent.click(screen.getByRole("button", { name: "Ship…" }));
    expect(ship).toHaveBeenCalledTimes(1);
  });
});
