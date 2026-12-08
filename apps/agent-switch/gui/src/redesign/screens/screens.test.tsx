import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AcRoot } from "../../ui/AcRoot.js";
import type { Actions } from "../../vm/actions.js";
import { emptyViewModel } from "../../vm/load.js";
import { ASProvider, useAS, type Overlay, type Screen } from "../../vm/store.js";
import type { Account, Session, ViewModel } from "../../vm/types.js";
import { OverlayHost, ScreenHost } from "../Hosts.js";
import { startPlan, startPreview, startProblem } from "./start-session.js";
import { terminalRun } from "./terminal-sheet.js";
import { ARM_CACHE_SENTENCE, ARM_CLICK_SENTENCE } from "./session-sheet.js";

// jsdom has no canvas/matchMedia for xterm and no Tauri pty: stub both.
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    loadAddon() {}
    open() {}
    focus() {}
    onData() {}
    write() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
// The pty never opens, but a test can still end the command through `term.sink`.
const term = vi.hoisted(() => ({ sink: null as null | ((e: { kind: "exit"; code: number | null }) => void) }));
vi.mock("../../terminal.js", async (orig) => ({
  ...(await orig<typeof import("../../terminal.js")>()),
  tauriBackend: {
    open: (_a: string[], _r: number, _c: number, onEvent: (e: { kind: "exit"; code: number | null }) => void) => {
      term.sink = onEvent;
      return new Promise(() => {});
    },
    write: async () => {},
    resize: async () => {},
    close: async () => {},
  },
}));
const ipcLink = vi.hoisted(() => ({
  decideSwitchRequest: vi.fn(async () => {}),
  claimSwitchRequest: vi.fn(async (id: string): Promise<{ applied: boolean; request: Record<string, unknown> }> => ({ applied: true, request: { id, state: "executing" } })),
  finishSwitchRequest: vi.fn(async () => {}),
}));
vi.mock("../../ipc.js", async (orig) => ({
  ...(await orig<typeof import("../../ipc.js")>()),
  decideSwitchRequest: ipcLink.decideSwitchRequest,
  claimSwitchRequest: ipcLink.claimSwitchRequest,
  finishSwitchRequest: ipcLink.finishSwitchRequest,
}));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

const NOW = 1_800_000_000_000;

function acc(name: string, over: Partial<Account> = {}): Account {
  return {
    id: `claude:${name}`,
    tool: "claude",
    name,
    identity: `${name}@example.test`,
    plan: null,
    label: null,
    color: "blue",
    isDefault: false,
    state: "ready",
    windows: [{ key: "5h", label: "5h", utilization: 40, resetsAt: null }],
    checkedAt: NOW - 60_000,
    resetCredits: null,
    threshold: 98,
    protection: null,
    auth: null,
    surfaces: [],
    liveSessions: 0,
    pools: [],
    ...over,
  };
}

function ses(id: string, over: Partial<Session> = {}): Session {
  return {
    id: `claude:${id}`,
    tool: "claude",
    accountId: "claude:work",
    project: id,
    cwd: `/Users/x/dev/${id}`,
    branch: null,
    title: `${id} task`,
    state: "working",
    startedAt: NOW - 3_600_000,
    lastActiveAt: NOW - 1000,
    contextPct: 64,
    model: null,
    summary: null,
    why: [],
    protectionNote: null,
    surface: null,
    ...over,
  };
}

function fixture(over: Partial<ViewModel> = {}): ViewModel {
  const work = acc("work", { isDefault: true, liveSessions: 1 });
  const side = acc("side", { state: "near-limit", windows: [{ key: "5h", label: "5h", utilization: 94, resetsAt: null }] });
  return {
    ...emptyViewModel(NOW),
    platform: "mac",
    readiness: "ready",
    accounts: [work, side],
    sessions: [ses("agent-config"), ses("budmigo", { state: "idle", accountId: side.id }), ses("old", { state: "done" })],
    attention: [{ id: "limit:claude:side", kind: "near-limit", title: "side is at 94 % of its 5h window", detail: "Reset time not reported.", accountId: side.id, primary: "Decide", at: NOW - 120_000 }],
    ...over,
  };
}

function Where() {
  const s = useAS();
  return (
    <>
      <p data-testid="where">{`${s.screen}/${s.overlay.kind}`}</p>
      <p data-testid="toasts">{s.toasts.map((x) => x.text).join("\n")}</p>
    </>
  );
}

/** Stands in for the app's refresh: a click applies `fn` to the store. */
function Drive({ fn }: { fn: (s: ReturnType<typeof useAS>) => void }) {
  const s = useAS();
  return (
    <button type="button" data-testid="drive" onClick={() => fn(s)}>
      drive
    </button>
  );
}

function mount(vm: ViewModel, opts: { screen?: Screen; overlay?: Overlay; act?: Actions; drive?: (s: ReturnType<typeof useAS>) => void } = {}) {
  return render(
    <AcRoot>
      <ASProvider initial={vm} startScreen={opts.screen} startOverlay={opts.overlay} actions={opts.act ? () => opts.act! : undefined}>
        <ScreenHost />
        <OverlayHost />
        <Where />
        {opts.drive && <Drive fn={opts.drive} />}
      </ASProvider>
    </AcRoot>,
  );
}

afterEach(cleanup);

describe("Overview", () => {
  it("lists a session waiting on you under Needs you", () => {
    const vm = fixture();
    vm.sessions = vm.sessions.map((x) => (x.id === "claude:budmigo" ? { ...x, state: "needs-you" as const } : x));
    mount(vm);
    const section = screen.getByRole("region", { name: /Needs you/ });
    expect(within(section).getByText("budmigo")).toBeTruthy();
    expect(within(section).getByText(String(vm.attention.length + 1))).toBeTruthy();
  });

  it("shows needs, running sessions and what is left", () => {
    mount(fixture());
    expect(screen.getByText("2 of 2 accounts ready · 1 session working · 1 needs you")).toBeTruthy();
    expect(screen.getByText("side is at 94 % of its 5h window")).toBeTruthy();
    expect(screen.getByText("agent-config")).toBeTruthy();
    expect(screen.queryByText("old")).toBeNull();
    expect(screen.getByText("Near limit")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Decide" }));
    expect(screen.getByTestId("where").textContent).toBe("home/limit");
  });

  it("shows the first-run state once loaded without accounts", () => {
    mount(fixture({ accounts: [], sessions: [], attention: [], providers: [{ id: "claude", installed: true, binaryPath: null, binName: "claude", cli: true, gui: false }] }));
    expect(screen.getByText("Let's add your first account")).toBeTruthy();
    expect(screen.getByText("Claude CLI")).toBeTruthy();
  });

  it("offers agent-config only while it is not installed", () => {
    mount(fixture({ agentConfig: { status: "not-installed", port: null, pid: null, version: null, latest: null, checkedAt: NOW } }));
    fireEvent.click(screen.getByRole("button", { name: /Install/ }));
    expect(screen.getByTestId("where").textContent).toBe("home/terminal");
    cleanup();
    mount(fixture({ agentConfig: { status: "live", port: 1, pid: 1, version: "1", latest: null, checkedAt: NOW } }));
    expect(screen.queryByText(/Supercharge your AI agents/)).toBeNull();
  });
});

describe("Sessions", () => {
  it("lists open sessions with counts and an empty state", () => {
    mount(fixture(), { screen: "sessions" });
    expect(screen.getByRole("radio", { name: "Open 2" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Done 1" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /Trash/ })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Paused 0" }));
    expect(screen.getByText("No sessions here.")).toBeTruthy();
  });
});

describe("Session sheet", () => {
  it("renders details, gates trash while running and confirms a live switch", () => {
    const rebind = vi.fn(() => Promise.resolve());
    mount(fixture(), { screen: "sessions", overlay: { kind: "session", id: "claude:agent-config" }, act: { rebind, trashSession: vi.fn() } });
    expect(screen.getByText("agent-config · agent-config task")).toBeTruthy();
    expect(screen.getByText("64 % of the window")).toBeTruthy();
    expect(screen.getByText("No reason recorded for this session.")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Move to trash/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    expect(screen.getByText("Switch agent-config to side?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    expect(rebind).toHaveBeenCalledWith("claude:agent-config", "claude:side");
  });

  it("arms a switch for the end of the turn behind a dialog that says the cache moves only within one organization and nothing switches without the click", () => {
    const armRebind = vi.fn(() => Promise.resolve());
    const vm = fixture();
    vm.sessions = vm.sessions.map((x) => (x.id === "claude:agent-config" ? { ...x, liveSource: "registry" as const } : x));
    mount(vm, { overlay: { kind: "session", id: "claude:agent-config" }, act: { rebind: vi.fn(), armRebind } });
    fireEvent.click(screen.getByRole("button", { name: "When this turn ends" }));
    expect(armRebind).not.toHaveBeenCalled();
    expect(screen.getByText("Switch agent-config to side when this turn ends?")).toBeTruthy();
    const body = screen.getByText(/The prompt cache moves only within one organization/).textContent ?? "";
    expect(body).toContain(ARM_CACHE_SENTENCE);
    expect(body).toContain(ARM_CLICK_SENTENCE);
    expect(ARM_CACHE_SENTENCE).toBe("The prompt cache moves only within one organization: on an account of another organization, the first turn reads the whole conversation again, uncached.");
    expect(ARM_CLICK_SENTENCE).toBe("Nothing switches without this click.");
    fireEvent.click(screen.getByRole("button", { name: "Switch when the turn ends" }));
    expect(armRebind).toHaveBeenCalledWith("claude:agent-config", "claude:side");
  });

  it("refuses to arm a session that is live only by its folder, with the reason", () => {
    const vm = fixture();
    vm.sessions = vm.sessions.map((x) => (x.id === "claude:agent-config" ? { ...x, liveSource: "cwd" as const } : x));
    mount(vm, { overlay: { kind: "session", id: "claude:agent-config" }, act: { rebind: vi.fn(), armRebind: vi.fn() } });
    const btn = screen.getByRole("button", { name: "When this turn ends" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toMatch(/does not report this session's state/);
  });

  it("shows an armed switch in the row and the sheet, and cancels it", () => {
    const cancelArm = vi.fn(() => Promise.resolve());
    const vm = fixture();
    vm.sessions = vm.sessions.map((x) =>
      x.id === "claude:agent-config" ? { ...x, liveSource: "registry" as const, armedSwitch: { target: "claude:side", expiresAt: NOW + 60_000 } } : x,
    );
    mount(vm, { screen: "sessions", overlay: { kind: "session", id: "claude:agent-config" }, act: { rebind: vi.fn(), armRebind: vi.fn(), cancelArm } });
    expect(screen.getAllByText(/Switches to side when this turn ends/).length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByRole("button", { name: "Cancel switch" }));
    expect(cancelArm).toHaveBeenCalledWith("claude:agent-config");
  });

  it("takes a Claude Desktop session over to another account's Desktop window; trash, live switch and hand off stay out", () => {
    const vm = fixture();
    vm.sessions = vm.sessions.map((x) => (x.id === "claude:old" ? { ...x, surface: "desktop-app" as const } : x));
    mount(vm, { overlay: { kind: "session", id: "claude:old" }, act: { trashSession: vi.fn() } });
    const trash = screen.getByRole("button", { name: /Move to trash/ }) as HTMLButtonElement;
    expect(trash.disabled).toBe(true);
    expect(trash.title).toBe("Started in Claude Desktop — delete it there.");
    expect(screen.getByText(/Started in Claude Desktop/, { selector: "p" }).textContent).toMatch(/quit the Desktop window it runs in/);
    expect(screen.getByRole("radio", { name: "Switch live" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("radio", { name: "Hand off" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("radio", { name: "Take over" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("switch", { name: "Keep a copy" })).toBeNull();
    expect(screen.getByText(/to that account's Claude Desktop window/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Take over on / }));
    expect(screen.getByTestId("where").textContent).toBe("home/terminal");
  });

  it("disables live switching off macOS with the reason", () => {
    mount(fixture({ platform: "linux" }), { overlay: { kind: "session", id: "claude:agent-config" } });
    const sw = screen.getByRole("radio", { name: "Switch live" });
    expect(sw.getAttribute("aria-disabled")).toBe("true");
    expect(sw.getAttribute("title")).toBe("Live switching works on macOS only today.");
  });

  it("hands take over to the built-in terminal", () => {
    mount(fixture(), { overlay: { kind: "session", id: "claude:agent-config" } });
    fireEvent.click(screen.getByRole("radio", { name: "Take over" }));
    fireEvent.click(screen.getByRole("button", { name: "Take over on side" }));
    expect(screen.getByTestId("where").textContent).toBe("home/terminal");
  });
});

describe("Start session", () => {
  it("resolves the default account and disables tools without accounts", () => {
    mount(fixture(), { overlay: { kind: "start" } });
    expect(screen.getByText("Where and with what?")).toBeTruthy();
    expect(screen.getByText("Automatic → work")).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Gemini" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Antigravity" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("radio", { name: "Claude app" }).getAttribute("title")).toBe("No Claude app found on this computer");
    const preview = document.querySelector('[title^="agent-switch run work --provider claude --cwd "]');
    expect(preview?.textContent).toMatch(/ \$ claude$/);
    expect(screen.queryByText(/Not available here: starting in/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Start Claude/ }));
    expect(screen.getByTestId("where").textContent).toBe("home/terminal");
  });

  it("starts the terminal in the chosen folder via --cwd and previews `<folder> $ claude`", () => {
    const work = acc("work");
    const ready = { ...work, isDefault: true };
    const plan = startPlan(ready, "claude", "terminal", null, "/Users/x/dev/app");
    expect(plan).toEqual({ kind: "terminal", args: ["run", "work", "--provider", "claude", "--cwd", "/Users/x/dev/app"] });
    // Only an absolute folder is passed on: anything else (an unexpanded `~`, an
    // encoded transcript dir) can't be found by the CLI, so Start stays off.
    expect(startPlan(ready, "claude", "terminal", null, "-Users-x-dev-app")).toBeNull();
    expect(startPlan(ready, "claude", "terminal", null, "~/dev/app")).toBeNull();
    expect(startPlan(ready, "claude", "terminal", null, "")).toEqual({ kind: "terminal", args: ["run", "work", "--provider", "claude"] });
    expect(startPlan(ready, "claude", "terminal", null, "C:\\dev\\app")?.kind).toBe("terminal");
    expect(startPlan(ready, "claude", "terminal", null, "\\\\srv\\share")?.kind).toBe("terminal");
  });

  it("won't start on a disabled account, and says how to get it back", () => {
    const off = { ...acc("work"), disabled: true };
    expect(startPlan(off, "claude", "terminal", null, "")).toBeNull();
    expect(startProblem(off, "claude", "terminal", "")).toBe("work is disabled — turn it back on first (Accounts → work → ⋯ → Turn back on).");
  });

  it("says why Start is off instead of a silently disabled button", () => {
    const work = acc("work");
    expect(startProblem({ ...work, state: "signed-out" }, "claude", "terminal", "/x")).toMatch(/work is signed out — sign in again/);
    expect(startProblem(work, "claude", "terminal", "-Users-x-dev-app")).toMatch(/not a full folder path/);
    expect(startProblem(null, "codex", "terminal", "")).toBe("No Codex account to start on.");
    expect(startProblem(work, "claude", "terminal", "/Users/x/dev/app")).toBeNull();
    expect(startProblem(work, "claude", "desktop-app", "-x")).toBeNull();
    expect(startPreview("codex", "terminal", "/tmp/app", null, "work")).toEqual({ prompt: "/tmp/app", command: "codex" });
    expect(startPreview("claude", "terminal", "  ", null, "work").prompt).toBe("~/.agent-switch");
    expect(startPreview("claude", "desktop-app", "/tmp/app", "claude-desktop", "work").command).toBe("agent-switch open claude-desktop work");
  });

  it("Automatic runs with the account the CLI resolves for the folder, and shows its why", async () => {
    const explainFolder = vi.fn(async () => ({ profile: "claude/side", configDir: "/c", why: ["Mapped /Users/x/dev → side"] }));
    mount(fixture({ accounts: [acc("work", { isDefault: true }), acc("side")] }), {
      overlay: { kind: "start", cwd: "/Users/x/dev/app/sub" },
      act: { explainFolder },
    });
    expect(await screen.findByText("Automatic → side")).toBeTruthy();
    expect(explainFolder).toHaveBeenCalledWith("/Users/x/dev/app/sub", "claude");
    expect(screen.getByText("· Mapped /Users/x/dev → side")).toBeTruthy();
    expect(document.querySelector('[title^="agent-switch run side --provider claude --cwd /Users/x/dev/app/sub"]')).toBeTruthy();
  });

  it("falls back to the local match when the CLI doesn't answer", async () => {
    const explainFolder = vi.fn(async () => {
      throw new Error("offline");
    });
    const rule = {
      id: "r",
      match: { kind: "folder" as const, value: "/Users/x/dev/app" },
      tool: "claude" as const,
      target: { kind: "account" as const, accountId: "claude:side" },
      enabled: true,
      hits: null,
    };
    mount(fixture({ accounts: [acc("work", { isDefault: true }), acc("side")], rules: [rule] }), {
      overlay: { kind: "start", cwd: "/Users/x/dev/app/sub" },
      act: { explainFolder },
    });
    expect(await screen.findByText("Automatic → side")).toBeTruthy();
    expect(screen.getByText(/agent-switch didn't answer \(offline\)/)).toBeTruthy();
  });

  it("a typed folder starting with - is refused; Escape in the field does not close the dialog", () => {
    mount(fixture(), { overlay: { kind: "start" } });
    fireEvent.click(screen.getByRole("combobox", { name: "Folder" }));
    fireEvent.click(screen.getByRole("option", { name: "Choose another folder …" }));
    const field = screen.getByRole("textbox", { name: "Folder path" });
    fireEvent.change(field, { target: { value: "-rf" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toMatch(/can't start with/);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.getByTestId("where").textContent).toBe("home/start");
    expect((screen.getByRole("textbox", { name: "Folder path" }) as HTMLInputElement).value).toBe("");
  });

  it("cannot start without a default account", () => {
    mount(fixture({ accounts: [acc("work")] }), { overlay: { kind: "start" } });
    expect((screen.getByRole("button", { name: /Start Claude/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Near-limit sheet", () => {
  const freeWork = () => {
    const f = fixture();
    return { ...f, accounts: f.accounts.map((a) => (a.name === "work" ? { ...a, liveSessions: 0 } : a)) };
  };

  it("does not offer a live switch onto an account running its own session", () => {
    mount(fixture(), { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind: vi.fn(), handoffBrief: vi.fn() } });
    expect((screen.getByRole("radio", { name: /Switch this session/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/running a session of its own/)).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Continue/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("a confirmed switch rebinds the session to the chosen account", async () => {
    const rebind = vi.fn(async () => {});
    mount(freeWork(), { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind, handoffBrief: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Switch to work" }));
    await waitFor(() => expect(rebind).toHaveBeenCalledWith("claude:budmigo", "claude:work"));
  });

  const askFor = (id: string, session: string, over: Record<string, unknown> = {}) => ({
    id,
    rev: 1,
    session,
    account: "claude/side",
    reason: { window: "five_hour", fill: 94, resetsAt: null },
    raisedBy: "ac",
    raisedAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + 3_600_000).toISOString(),
    state: "open",
    candidates: [],
    ...over,
  });
  afterEach(() => {
    ipcLink.decideSwitchRequest.mockClear();
    ipcLink.claimSwitchRequest.mockClear();
    ipcLink.finishSwitchRequest.mockClear();
  });

  it("an agent-config question shows; a confirmed switch claims it first, moves, then finishes it", async () => {
    const order: string[] = [];
    const rebind = vi.fn(async () => void order.push("rebind"));
    ipcLink.claimSwitchRequest.mockImplementationOnce(async (id: string) => (order.push("claim"), { applied: true, request: { id, state: "executing" } }));
    mount({ ...freeWork(), switchRequests: [askFor("req-1", "claude/side/budmigo")] }, { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind, handoffBrief: vi.fn() } });
    expect(screen.getByText("agent-config asked")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Switch to work" }));
    await waitFor(() => expect(ipcLink.finishSwitchRequest).toHaveBeenCalledWith("req-1", true, "rebound in the app"));
    expect(ipcLink.claimSwitchRequest).toHaveBeenCalledWith("req-1", { to: "claude/work", how: "now" });
    expect(order).toEqual(["claim", "rebind"]);
    expect(ipcLink.decideSwitchRequest).not.toHaveBeenCalled();
  });

  it("a request agent-config already approved is not moved a second time: the sheet closes and says so", async () => {
    const rebind = vi.fn(async () => {});
    ipcLink.claimSwitchRequest.mockImplementationOnce(async (id: string) => ({
      applied: false,
      request: { id, state: "approved", decision: { kind: "approve", target: "claude/work", how: "after-turn", by: "ac:claude", at: "" } },
    }));
    mount({ ...freeWork(), switchRequests: [askFor("req-1", "claude/side/budmigo")] }, { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind, handoffBrief: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Switch to work" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("home/none"));
    expect(rebind).not.toHaveBeenCalled();
    expect(ipcLink.finishSwitchRequest).not.toHaveBeenCalled();
    expect(screen.getByTestId("toasts").textContent).toContain("This question was already answered elsewhere");
  });

  it("a move that fails finishes the claimed request as failed, with the error", async () => {
    const rebind = vi.fn(async () => {
      throw new Error("rebind refused: busy");
    });
    mount({ ...freeWork(), switchRequests: [askFor("req-1", "claude/side/budmigo")] }, { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind, handoffBrief: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Switch to work" }));
    await waitFor(() => expect(ipcLink.finishSwitchRequest).toHaveBeenCalledWith("req-1", false, "rebind refused: busy"));
  });

  it("without a request the sheet moves as before and records nothing", async () => {
    const rebind = vi.fn(async () => {});
    mount(freeWork(), { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind, handoffBrief: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Switch to work" }));
    await waitFor(() => expect(rebind).toHaveBeenCalled());
    expect(ipcLink.claimSwitchRequest).not.toHaveBeenCalled();
    expect(ipcLink.finishSwitchRequest).not.toHaveBeenCalled();
  });

  it("a request agent-config approved before the sheet opened is not moved again: the sheet closes and says so", async () => {
    const rebind = vi.fn(async () => {});
    const approved = askFor("req-1", "claude/side/budmigo", {
      state: "approved",
      decision: { kind: "approve", target: "claude/work", how: "after-turn", by: "ac:claude", at: new Date(NOW).toISOString() },
    });
    mount({ ...freeWork(), switchRequests: [approved] }, { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind, handoffBrief: vi.fn() } });
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("home/none"));
    expect(screen.getByTestId("toasts").textContent).toContain("This question was already answered elsewhere");
    expect(rebind).not.toHaveBeenCalled();
    expect(ipcLink.claimSwitchRequest).not.toHaveBeenCalled();
  });

  it("an account-level request already executing in the service is not moved a second time", async () => {
    const rebind = vi.fn(async () => {});
    const executing = askFor("req-1", null as unknown as string, {
      session: null,
      state: "executing",
      decision: { kind: "approve", target: "claude/work", how: "now", by: "ac:claude", at: new Date(NOW).toISOString() },
    });
    mount({ ...freeWork(), switchRequests: [executing] }, { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind, handoffBrief: vi.fn() } });
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("home/none"));
    expect(rebind).not.toHaveBeenCalled();
  });

  it("a request the app itself answered earlier does not block a new move", async () => {
    const rebind = vi.fn(async () => {});
    const mine = askFor("req-1", "claude/side/budmigo", {
      state: "done",
      decision: { kind: "approve", target: "claude/work", how: "now", by: "as-gui", at: new Date(NOW).toISOString() },
    });
    mount({ ...freeWork(), switchRequests: [mine] }, { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind, handoffBrief: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Switch to work" }));
    await waitFor(() => expect(rebind).toHaveBeenCalled());
  });

  it("a Codex move finishes its claim only when the terminal's takeover exits: 0 is done, anything else failed", async () => {
    const codex = (name: string, over: Partial<Account> = {}) => acc(name, { id: `codex:${name}`, tool: "codex", ...over });
    const vm = (): ViewModel => ({
      ...fixture(),
      accounts: [codex("cxwork"), codex("cxside", { state: "near-limit", windows: [{ key: "5h", label: "5h", utilization: 94, resetsAt: null }] })],
      sessions: [ses("cxs", { id: "codex:cxs", tool: "codex", accountId: "codex:cxside" })],
      attention: [{ id: "limit:codex:cxside", kind: "near-limit", title: "cxside is at 94 %", detail: "", accountId: "codex:cxside", sessionId: "codex:cxs", primary: "Decide", at: NOW }],
      switchRequests: [askFor("req-cx", "codex/cxside/cxs", { account: "codex/cxside" })] as unknown as ViewModel["switchRequests"],
    });
    const moveAndContinueArgs = vi.fn(() => ["takeover", "cxs", "--to", "cxwork"]);
    for (const [code, ok, detail] of [
      [0, true, "moved in the app's terminal"],
      [3, false, "takeover exited with code 3"],
    ] as const) {
      ipcLink.finishSwitchRequest.mockClear();
      term.sink = null;
      const view = mount(vm(), { overlay: { kind: "limit", attentionId: "limit:codex:cxside" }, act: { moveAndContinueArgs } });
      fireEvent.click(screen.getByRole("radio", { name: /Move this session/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue on cxwork" }));
      await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("home/terminal"));
      await waitFor(() => expect(term.sink).not.toBeNull());
      expect(ipcLink.claimSwitchRequest).toHaveBeenLastCalledWith("req-cx", { to: "codex/cxwork", how: "now" });
      expect(ipcLink.finishSwitchRequest).not.toHaveBeenCalled();
      term.sink!({ kind: "exit", code });
      await waitFor(() => expect(ipcLink.finishSwitchRequest).toHaveBeenCalledWith("req-cx", ok, detail));
      expect(ipcLink.finishSwitchRequest).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });

  it("closing the terminal before a Codex move ends finishes the claim as failed", async () => {
    const codex = (name: string, over: Partial<Account> = {}) => acc(name, { id: `codex:${name}`, tool: "codex", ...over });
    mount(
      {
        ...fixture(),
        accounts: [codex("cxwork"), codex("cxside", { state: "near-limit", windows: [{ key: "5h", label: "5h", utilization: 94, resetsAt: null }] })],
        sessions: [ses("cxs", { id: "codex:cxs", tool: "codex", accountId: "codex:cxside" })],
        attention: [{ id: "limit:codex:cxside", kind: "near-limit", title: "cxside is at 94 %", detail: "", accountId: "codex:cxside", sessionId: "codex:cxs", primary: "Decide", at: NOW }],
        switchRequests: [askFor("req-cx", "codex/cxside/cxs", { account: "codex/cxside" })] as unknown as ViewModel["switchRequests"],
      },
      { overlay: { kind: "limit", attentionId: "limit:codex:cxside" }, act: { moveAndContinueArgs: () => ["takeover", "cxs"] } },
    );
    fireEvent.click(screen.getByRole("radio", { name: /Move this session/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue on cxwork" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("home/terminal"));
    fireEvent.click(screen.getByTitle("Closing ends the command"));
    await waitFor(() => expect(ipcLink.finishSwitchRequest).toHaveBeenCalledWith("req-cx", false, "the terminal was closed before the move finished"));
  });

  it("closes itself when the question it shows is answered elsewhere while it is open", async () => {
    mount(
      { ...freeWork(), switchRequests: [askFor("req-1", "claude/side/budmigo")] },
      {
        overlay: { kind: "limit", attentionId: "limit:claude:side" },
        act: { rebind: vi.fn(), handoffBrief: vi.fn() },
        drive: (s) =>
          s.update((vm) => ({
            switchRequests: vm.switchRequests.map((r) => ({ ...r, state: "approved", decision: { kind: "approve", target: "claude/work", how: "after-turn", by: "ac:claude", at: "" } })),
          })),
      },
    );
    expect(screen.getByText("agent-config asked")).toBeTruthy();
    fireEvent.click(screen.getByTestId("drive"));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("home/none"));
    expect(screen.getByTestId("toasts").textContent).toContain("This question was already answered elsewhere");
    expect(ipcLink.claimSwitchRequest).not.toHaveBeenCalled();
  });

  it("one decision per session: after session A moved, the account's sheet targets session B and B's own request", async () => {
    const rebind = vi.fn(async () => {});
    const vm = freeWork();
    vm.sessions = [...vm.sessions, ses("second", { state: "working", accountId: "claude:side", lastActiveAt: NOW - 60_000 })];
    vm.sessions = vm.sessions.map((x) => (x.id === "claude:budmigo" ? { ...x, state: "working" as const } : x));
    const item = vm.attention[0];
    mount(
      { ...vm, switchRequests: [askFor("req-a", "claude/side/budmigo"), askFor("req-b", "claude/side/second")] },
      {
        overlay: { kind: "limit", attentionId: "limit:claude:side" },
        act: { rebind, handoffBrief: vi.fn() },
        // The next refresh: A now runs on work, its request is done, the account is still near its limit.
        drive: (s) =>
          s.update((v) => ({
            sessions: v.sessions.map((x) => (x.id === "claude:budmigo" ? { ...x, accountId: "claude:work" } : x)),
            switchRequests: v.switchRequests.map((r) => (r.id === "req-a" ? { ...r, state: "done" } : r)),
            attention: [item],
          })),
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch to work" }));
    await waitFor(() => expect(ipcLink.finishSwitchRequest).toHaveBeenCalledWith("req-a", true, "rebound in the app"));
    expect(rebind).toHaveBeenLastCalledWith("claude:budmigo", "claude:work");
    fireEvent.click(screen.getByTestId("drive"));
    fireEvent.click(screen.getByRole("button", { name: "Decide" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch to work" }));
    await waitFor(() => expect(ipcLink.finishSwitchRequest).toHaveBeenCalledWith("req-b", true, "rebound in the app"));
    expect(ipcLink.claimSwitchRequest).toHaveBeenLastCalledWith("req-b", { to: "claude/work", how: "now" });
    expect(rebind).toHaveBeenLastCalledWith("claude:second", "claude:work");
  });

  it("offers only what the backend can do", () => {
    mount(freeWork(), { overlay: { kind: "limit", attentionId: "limit:claude:side" }, act: { rebind: vi.fn(), handoffBrief: vi.fn() } });
    const pause = screen.getByRole("radio", { name: /Pause at 98 %/ }) as HTMLButtonElement;
    expect(pause.disabled).toBe(true);
    expect(screen.getByText(/Pausing needs the protection engine/)).toBeTruthy();
    expect((screen.getByRole("radio", { name: /Keep going on side/ }) as HTMLButtonElement).disabled).toBe(true);
    const sw = screen.getByRole("radio", { name: /Switch this session/ });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Switch to work" })).toBeTruthy();
  });
});

describe("terminal overlay", () => {
  it("maps tool installs and runs to agent-switch args", () => {
    expect(terminalRun({ kind: "terminal", toolId: "rtk", action: "update" }).args).toEqual(["tooling", "upgrade", "rtk"]);
    expect(terminalRun({ kind: "terminal", run: { args: ["run", "work"], title: "t" } }).args).toEqual(["run", "work"]);
  });
});

describe("Quit confirmation", () => {
  it("quits only after the user confirms", () => {
    const quit = vi.fn(() => Promise.resolve());
    mount(fixture(), { overlay: { kind: "quit" }, act: { quit } });
    expect(screen.getByRole("dialog", { name: "Quit Agent Switch?" })).toBeTruthy();
    expect(quit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Quit" }));
    expect(quit).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("where").textContent).toMatch(/\/none$/);
  });

  it("cancel keeps the app running", () => {
    const quit = vi.fn(() => Promise.resolve());
    mount(fixture(), { overlay: { kind: "quit" }, act: { quit } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(quit).not.toHaveBeenCalled();
    expect(screen.getByTestId("where").textContent).toMatch(/\/none$/);
  });
});
