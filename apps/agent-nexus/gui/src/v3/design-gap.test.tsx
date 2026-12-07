/**
 * The v3 design gap (road-to-v3-design-gap): frame elements that were missing
 * or wired differently from the boards, each checked through the real window.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { V3Window, type V3Data } from "./window.js";
import { paneTab } from "./pane-tabs.test-helper.js";
import { data, slots } from "./window-fixture.js";

afterEach(cleanup);

function mount(over: Partial<V3Data> = {}) {
  const act = vi.fn();
  const view = render(<V3Window data={{ ...data(), ...over }} slots={slots} act={act} />);
  return { act, view };
}
const openSession = () => fireEvent.click(screen.getAllByText("Event store")[0]);

describe("two-line rows by default (5.2)", () => {
  const two = (): Partial<V3Data> => ({ sessions: [data().sessions[0], { ...data().sessions[0], key: "s2", title: "Checkout flow", branch: "feat/checkout", account: { name: "side", nearLimit: false } }] });
  const win = () => within(screen.getByLabelText("Sessions window"));

  it("a fresh layout shows every row's second line (account · branch), not only the selected one", () => {
    render(<V3Window data={{ ...data(), ...two() }} slots={slots} act={vi.fn()} layout={{ load: () => null, save: vi.fn() }} />);
    expect(win().getByText("feat/checkout")).toBeTruthy();
  });

  it("a saved compact choice stays compact, and Density switches it back", () => {
    const store = { load: vi.fn(() => ({ tabs: [], active: "s1", comfortable: false })), save: vi.fn() };
    render(<V3Window data={{ ...data(), ...two() }} slots={slots} act={vi.fn()} layout={store} />);
    expect(win().queryByText("feat/checkout")).toBeNull();
    fireEvent.click(screen.getByLabelText("Select · density · show pinned"));
    fireEvent.click(within(screen.getByRole("menu", { name: "Sessions view" })).getByText("Density"));
    expect(win().getByText("feat/checkout")).toBeTruthy();
  });
});

describe("Open in (spec §7.7)", () => {
  const targets = [
    { target: "phpstorm", label: "PhpStorm", kind: "editor" as const, installed: true },
    { target: "vscode", label: "VS Code", kind: "editor" as const, installed: true },
    { target: "cursor", label: "Cursor", kind: "editor" as const, installed: false },
    { target: "finder", label: "Finder", kind: "files" as const, installed: true },
    { target: "terminal", label: "Terminal", kind: "terminal" as const, installed: true },
  ];
  const withTargets = (): Partial<V3Data> => ({
    openIn: { targets, defaultTarget: "phpstorm", lastUsed: "vscode", perRepo: {}, focusTerminal: true, agentApps: [{ id: "claude-desktop", label: "Claude Desktop", tool: "claude" }, { id: "codex-desktop", label: "Codex", tool: "codex" }] },
    sessions: [{ ...data().sessions[0], key: "claude/work/s1" }],
    bar: () => ({ ...data().bar("s1")!, key: "claude/work/s1" }),
    summary: () => ({ next: null, pr: { number: 142, url: "https://github.com/o/r/pull/142", ci: "SUCCESS", lifecycle: "open", mergeable: "MERGEABLE", review: "", failingChecks: [] }, git: null, limit: null, more: { id: "", host: "", library: "", children: "" } }),
  });

  it("is a split button: the main part opens the default target with its monogram", () => {
    const { act } = mount(withTargets());
    openSession();
    const main = screen.getByTitle("Open in PhpStorm (default) · ⌘O");
    expect(main.textContent).toContain("PS");
    fireEvent.click(main);
    expect(act).toHaveBeenCalledWith({ type: "open-in", key: "claude/work/s1", pick: { kind: "default" } });
  });

  it("names the repository's own default where one is set, as the click opens it (audit)", () => {
    const perRepo = (repo: Record<string, string>): Partial<V3Data> => ({ ...withTargets(), openIn: { ...withTargets().openIn!, perRepo: repo }, bar: () => ({ ...data().bar("s1")!, key: "claude/work/s1", repo: "/code/shop" }) });
    mount(perRepo({ "/code/shop": "vscode" }));
    openSession();
    expect(screen.getByTitle("Open in VS Code (default) · ⌘O")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    const items = within(screen.getByRole("menu", { name: "Open in" })).getAllByRole("menuitem").map((b) => b.textContent);
    expect(items[0]).toBe("VSVS Codedefault1");
    cleanup();
    // Another repository's default, or one that is not installed, leaves the global default.
    mount(perRepo({ "/code/other": "vscode" }));
    openSession();
    expect(screen.getByTitle("Open in PhpStorm (default) · ⌘O")).toBeTruthy();
    cleanup();
    mount(perRepo({ "/code/shop": "cursor" }));
    openSession();
    expect(screen.getByTitle("Open in PhpStorm (default) · ⌘O")).toBeTruthy();
  });

  it("the caret opens the menu outside the clipping session bar", () => {
    mount(withTargets());
    openSession();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    const menu = screen.getByRole("menu", { name: "Open in" });
    // Not a child of the 40 px bar, which keeps overflow-hidden.
    expect(menu.closest(".overflow-hidden.h-10")).toBeNull();
    const items = within(menu).getAllByRole("menuitem").map((b) => b.textContent);
    expect(items).toEqual(["PSPhpStormdefault1", "VSVS Codelast used2", "Editor", "Agent app", "Terminal", "Files", "WebPR #142", "Configure targets…"]);
  });

  it("closes on a press outside it, and the caret toggles it", () => {
    mount(withTargets());
    openSession();
    const caret = screen.getByRole("button", { name: "Open in…" });
    fireEvent.click(caret);
    // A press inside the menu keeps it open.
    fireEvent.pointerDown(screen.getByRole("menuitem", { name: /Editor/ }));
    expect(screen.queryByRole("menu", { name: "Open in" })).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu", { name: "Open in" })).toBeNull();
    // The caret opens it and, pressed again, closes it (never close-then-reopen).
    fireEvent.click(caret);
    fireEvent.pointerDown(caret);
    fireEvent.click(caret);
    expect(screen.queryByRole("menu", { name: "Open in" })).toBeNull();
  });

  it("every anchored popover closes on a press outside it", () => {
    const models = () => ({ models: [{ id: "opus", label: "Opus", hint: "deepest" }], current: "opus", thinking: ["high"], currentThinking: "high" });
    mount({ ...withTargets(), models });
    openSession();
    fireEvent.click(screen.getByTitle("Model and thinking for the next turn"));
    expect(screen.queryByRole("dialog", { name: "Model and thinking" })).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog", { name: "Model and thinking" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Session actions/ }));
    expect(screen.queryByRole("menu", { name: "Session actions" })).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu", { name: "Session actions" })).toBeNull();
  });

  it("a hosted session attaches in the user's terminal: one shared session, typing on either side reaches the same agent", () => {
    const { act } = mount({ ...withTargets(), bar: () => ({ ...data().bar("s1")!, key: "claude/work/s1", attachable: true }) });
    openSession();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Terminal/ }));
    const sub = screen.getByRole("menu", { name: "Terminal" });
    expect(sub.textContent).toContain("One shared session: typing on either side goes to the same agent.");
    fireEvent.click(within(sub).getByRole("menuitem", { name: /Attach in Terminal/ }));
    expect(act).toHaveBeenCalledWith({ type: "open-in", key: "claude/work/s1", pick: { kind: "attach" } });
  });

  it("a session without a hosted window offers no attach", () => {
    mount(withTargets());
    openSession();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Terminal/ }));
    expect(within(screen.getByRole("menu", { name: "Terminal" })).queryByRole("menuitem", { name: /Attach/ })).toBeNull();
  });

  it("offers only the agent app of the session's own tool, as opening on the session's account", () => {
    const { act } = mount(withTargets());
    openSession();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    // Hover opens the submenu, and the click that follows keeps it open.
    fireEvent.mouseEnter(screen.getByRole("menuitem", { name: /Agent app/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Agent app/ }));
    const sub = screen.getByRole("menu", { name: "Agent app" });
    expect(sub.textContent).toContain("Claude Desktop");
    // It launches the app on the session's account; no folder or session is passed (audit).
    expect(sub.textContent).toContain("opens on work");
    expect(sub.textContent).not.toContain("opens this project");
    expect(sub.textContent).not.toContain("Codex");
    fireEvent.click(within(sub).getByRole("menuitem", { name: /Claude Desktop/ }));
    expect(act).toHaveBeenCalledWith({ type: "open-in", key: "claude/work/s1", pick: { kind: "app", app: "claude-desktop" } });
  });

  it("the Editor submenu names a missing editor as not installed and disables it", () => {
    mount(withTargets());
    openSession();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Editor/ }));
    const cursor = within(screen.getByRole("menu", { name: "Editor" })).getByRole("menuitem", { name: /Cursor/ });
    expect(cursor.getAttribute("aria-disabled")).toBe("true");
    expect(cursor.textContent).toContain("not installed");
  });

  it("Configure targets… opens Settings › Open in", () => {
    mount(withTargets());
    openSession();
    fireEvent.click(screen.getByRole("button", { name: "Open in…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Configure targets/ }));
    expect(screen.getByText(/What “Open in” offers/)).toBeTruthy();
    expect(screen.queryByRole("menu", { name: "Open in" })).toBeNull();
  });
});

describe("Sessions window header (spec §5)", () => {
  it("has the title, + for a new session and ⋯ for the view", () => {
    mount();
    const win = screen.getByLabelText("Sessions window");
    fireEvent.click(within(win).getByRole("button", { name: /New session/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("⋯ offers select, density and pinned only; the list has no sort or group control", () => {
    const store = { load: vi.fn(() => null), save: vi.fn() };
    const d = data();
    render(
      <V3Window
        data={{
          ...d,
          sessions: [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow" }],
          table: [{ key: "s1", project: "agent-switch", projectRoot: "/code/agent-switch" }, { key: "s2", project: "shop", projectRoot: "/code/shop" }] as never,
          library: [{ key: "s2", pinned: true }] as never,
        }}
        slots={slots}
        act={vi.fn()}
        layout={store}
      />,
    );
    const view = () => (fireEvent.click(screen.getByLabelText("Select · density · show pinned")), screen.getByRole("menu", { name: "Sessions view" }));
    expect(within(view()).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Select", "DensityComfortable", "Show pinned only"]);
    fireEvent.click(screen.getByLabelText("Select · density · show pinned"));
    const win = screen.getByLabelText("Sessions window");
    // Newest activity on top, always: no sort, no groups, nothing to fold (owner, 2026-11-25).
    expect(within(win).queryByTitle("Sort and group")).toBeNull();
    expect(within(win).queryByRole("button", { expanded: true })).toBeNull();
    fireEvent.click(within(view()).getByText("Show pinned only"));
    expect(within(win).queryByText("Event store")).toBeNull();
    expect(within(win).getByText("Checkout flow")).toBeTruthy();
    fireEvent.click(within(view()).getByText("Density"));
    expect(store.save).toHaveBeenLastCalledWith(expect.objectContaining({ comfortable: false, pinnedOnly: true }));
    fireEvent.click(within(view()).getByText("Select"));
    expect(within(win).getAllByRole("checkbox").length).toBeGreaterThan(0);
  });
});

describe("start on a session (gap §4a)", () => {
  it("opens the first live session when nothing was saved", () => {
    mount();
    expect(screen.getByRole("tab", { name: /Event store/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("a page picked in the commit that brings the first sessions stays picked", () => {
    // The pick lands between that commit and its passive effects: a click on a
    // loaded machine can, and the startup tab must not override it.
    function ClickWhenSessions({ on }: { on: boolean }) {
      useLayoutEffect(() => {
        if (on) screen.getByLabelText("Library").click();
      }, [on]);
      return null;
    }
    const d = data();
    const ui = (sessions: V3Data["sessions"]) => (
      <>
        <V3Window data={{ ...d, sessions }} slots={slots} act={vi.fn()} />
        <ClickWhenSessions on={sessions.length > 0} />
      </>
    );
    const { rerender } = render(ui([]));
    rerender(ui(d.sessions));
    expect(screen.getByRole("tab", { name: /Library/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/Pinned sessions are kept in the vault/)).toBeTruthy();
  });

  it("restores the saved tabs and the active one", () => {
    const d = data();
    const two = [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow" }];
    render(<V3Window data={{ ...d, sessions: two }} slots={slots} act={vi.fn()} layout={{ load: () => ({ tabs: ["s1", "s2"], active: "s2" }), save: vi.fn() }} />);
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true"]);
  });

  it("a session tab closes without ending its session, and the neighbour takes over (spec §6.1)", () => {
    const d = data();
    const two = [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow" }];
    const act = vi.fn();
    render(<V3Window data={{ ...d, sessions: two }} slots={slots} act={act} layout={{ load: () => ({ tabs: ["s1", "s2"], active: "s2" }), save: vi.fn() }} />);
    fireEvent.click(screen.getByRole("tab", { name: /Checkout flow/ }).querySelector("[data-tab-close]")!);
    expect(screen.queryByRole("tab", { name: /Checkout flow/ })).toBeNull();
    expect(screen.getByRole("tab", { name: /Event store/ }).getAttribute("aria-selected")).toBe("true");
    expect(act).not.toHaveBeenCalled();
    // Still in the sidebar.
    expect(screen.getAllByText("Checkout flow").length).toBeGreaterThan(0);
  });

  it("with no sessions: the workbench empty state and the zone's one action", () => {
    const { act } = mount({ sessions: [], needs: [] });
    expect(screen.getByText("No sessions yet")).toBeTruthy();
    expect(screen.getByText("No sessions running.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Library" }));
    expect(screen.getByRole("tab", { name: /Library/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Start session/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(act).not.toHaveBeenCalled();
  });

  it("while the first read runs: no empty state, no \"No sessions running\"", () => {
    mount({ sessions: [], needs: [], loading: true });
    expect(screen.queryByText("No sessions yet")).toBeNull();
    expect(screen.queryByText("No sessions running.")).toBeNull();
    expect(screen.getByLabelText("Sessions window").getAttribute("data-loaded")).toBe("false");
  });
});

describe("one trailing glyph per row (spec §5.2)", () => {
  const kid = (state: "working" | "done") => [{ id: "c", label: "Explore", kind: "subagent", state, source: "hook" as const }];

  it("running children: the count is the slot and unfolds them; no second glyph", () => {
    const d = data();
    render(<V3Window data={{ ...d, sessions: [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow", account: { name: "work", nearLimit: false }, children: kid("working") }] }} slots={slots} act={vi.fn()} />);
    const slot = screen.getByLabelText("Show 1 subagent");
    expect(slot.textContent).toBe("1");
    expect(slot.className).not.toMatch(/opacity-0/);
    fireEvent.click(slot);
    expect(screen.getByText("Explore")).toBeTruthy();
    expect(screen.getByLabelText("Hide children")).toBeTruthy();
  });

  it("one session unfolded at a time (owner, 2026-11-24): opening another folds the first", () => {
    const d = data();
    const two = (key: string, title: string, label: string) => ({ ...d.sessions[0], key, title, account: { name: "work", nearLimit: false }, children: [{ id: `c-${key}`, label, kind: "subagent", state: "working" as const, source: "hook" as const }] });
    render(<V3Window data={{ ...d, sessions: [two("s2", "Two", "Kid two"), two("s3", "Three", "Kid three")] }} slots={slots} act={vi.fn()} />);
    const [first, second] = screen.getAllByLabelText("Show 1 subagent");
    fireEvent.click(first);
    expect(screen.getByText("Kid two")).toBeTruthy();
    fireEvent.click(second);
    expect(screen.getByText("Kid three")).toBeTruthy();
    expect(screen.queryByText("Kid two")).toBeNull();
  });

  it("finished children in an empty slot: a chevron on hover only", () => {
    const d = data();
    render(<V3Window data={{ ...d, sessions: [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow", account: { name: "work", nearLimit: false }, children: kid("done") }] }} slots={slots} act={vi.fn()} />);
    const toggle = screen.getByLabelText("Show 1 subagent");
    expect(toggle.className).toMatch(/opacity-0/);
    expect(toggle.className).toMatch(/group-hover\/row:opacity-100/);
  });

  it("a slot taken by a higher priority keeps its glyph alone (compact)", () => {
    const d = data();
    render(<V3Window data={{ ...d, sessions: [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow", account: { name: "side", nearLimit: true }, children: kid("working") }] }} slots={slots} act={vi.fn()} layout={{ load: () => ({ comfortable: false }), save: vi.fn() }} />);
    expect(screen.queryByLabelText("Show 1 subagent")).toBeNull();
    expect(screen.getByTitle("side is near its limit")).toBeTruthy();
  });

  it("a two-line row tints its title line and says why in the tooltip; the slot keeps the running count", () => {
    const d = data();
    render(<V3Window data={{ ...d, sessions: [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow", account: { name: "side", nearLimit: true }, children: kid("working") }] }} slots={slots} act={vi.fn()} />);
    expect(document.querySelector('[data-attention][title="side near its limit"]')).toBeTruthy();
    expect(screen.getByLabelText("Show 1 subagent")).toBeTruthy();
  });
});

describe("the v3 keyboard (spec §12)", () => {
  const press = (key: string, mods: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(window, { key, metaKey: true, ...mods });
  const mountMac = (over: Partial<V3Data> = {}) => {
    const act = vi.fn();
    // The engine answers here; with it stopped the answer keys wait (controls-say-what-they-do.test).
    render(<V3Window data={{ ...data(), health: { state: "ready" }, ...over }} slots={slots} act={act} platform="mac" />);
    return act;
  };

  it("⌘K palette, ⌘N new session, ⌘, settings, Esc closes", () => {
    mountMac();
    press("k");
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    press("n");
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    press(",");
    expect(screen.getByRole("tab", { name: /Settings/ })).toBeTruthy();
  });

  it("⌘J focuses the next Needs-you item with its key line; ↵ runs its verb, L defers it", () => {
    const act = mountMac({
      needs: [
        { id: "a", kind: "ci", subject: "s1", who: "Event store", what: "CI failing", verb: "Open checks", since: new Date().toISOString(), version: "1" },
        { id: "b", kind: "signin", subject: "claude/home", who: "home", what: "signed out", verb: "Sign in", since: new Date().toISOString(), version: "1" },
      ],
    });
    press("j");
    expect(screen.getByText("↵ open checks · L later")).toBeTruthy();
    fireEvent.keyDown(window, { key: "l" });
    expect(act).toHaveBeenCalledWith({ type: "need-later", id: "a" });
    expect(screen.getByText("↵ sign in · L later")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(act).toHaveBeenCalledWith(expect.objectContaining({ type: "need", item: expect.objectContaining({ id: "b" }) }));
  });

  const chatApproval = { id: "a", kind: "approval" as const, subject: "claude/work/s1", who: "Bash · npm test", what: "wants your approval in the chat", verb: "Open chat", since: new Date().toISOString(), version: "toolu_1", card: { tool: "Bash", summary: "npm test", verbs: ["run"], class: "A" as const, target: { class: "local" as const, source: "none" }, loss: null, lossState: "none" as const, undoable: "yes" as const, quote: null, doubt: [], reach: "project" as const, shadow: "allow" } };
  const answers = (act: ReturnType<typeof vi.fn>) => act.mock.calls.map(([a]) => a).filter((a) => a.type === "need-answer").map((a) => a.decision);

  it("a focused approval in this window's chat: Y once, ⇧↵ always, ⌫ deny, each with the item", () => {
    const act = mountMac({ needs: [chatApproval], chatHere: (k) => k === "claude/work/s1" });
    press("j");
    expect(screen.getByText("↵ open chat · Y once · ⇧↵ always · ⌫ deny · L later")).toBeTruthy();
    fireEvent.keyDown(window, { key: "y" });
    press("j");
    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    press("j");
    fireEvent.keyDown(window, { key: "Backspace" });
    expect(answers(act)).toEqual(["allow", "always", "deny"]);
    expect(act).toHaveBeenCalledWith({ type: "need-answer", item: chatApproval, decision: "always" });
    expect(act).not.toHaveBeenCalledWith(expect.objectContaining({ type: "need" }));
  });

  it("a chat this window does not run: ⇧↵ does nothing and is not offered; Y and ⌫ still answer", () => {
    const act = mountMac({ needs: [chatApproval], chatHere: () => false });
    press("j");
    expect(screen.getByText("↵ open chat · Y once · ⌫ deny · L later")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    expect(answers(act)).toEqual([]);
    expect(act).not.toHaveBeenCalledWith(expect.objectContaining({ type: "need" }));
    fireEvent.keyDown(window, { key: "y" });
    press("j");
    fireEvent.keyDown(window, { key: "Backspace" });
    expect(answers(act)).toEqual(["allow", "deny"]);
  });

  it("an approval without a reach in this window's chat: ⇧↵ does nothing and is not offered (3.2)", () => {
    const { card: _card, ...noReach } = chatApproval;
    const act = mountMac({ needs: [noReach], chatHere: () => true });
    press("j");
    expect(screen.getByText("↵ open chat · Y once · ⌫ deny · L later")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    expect(answers(act)).toEqual([]);
  });

  it("approval keys stay out of text fields, and other items and terminal approvals ignore them", () => {
    const ci = { id: "c", kind: "ci" as const, subject: "s1", who: "Event store", what: "CI failing", verb: "Fix", since: new Date().toISOString(), version: "1" };
    const own = { ...chatApproval, id: "t", verb: "Focus terminal" };
    const act = mountMac({ needs: [chatApproval, ci, own], chatHere: () => true });
    press("j");
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: "y" });
    fireEvent.keyDown(input, { key: "Backspace" });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    input.remove();
    press("j");
    fireEvent.keyDown(window, { key: "y" });
    fireEvent.keyDown(window, { key: "Backspace" });
    press("j");
    fireEvent.keyDown(window, { key: "y" });
    fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
    expect(answers(act)).toEqual([]);
  });

  it("⌘B hides the Sessions window, ⌘⇧M opens the decision sheet, ⌘O opens the default target", () => {
    const act = mountMac();
    press("b");
    expect(screen.queryByLabelText("Sessions window")).toBeNull();
    press("o");
    expect(act).toHaveBeenCalledWith({ type: "open-in", key: "s1", pick: { kind: "default" } });
    press("m", { shiftKey: true });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("⌘2 selects the second session tab; ⌃Tab cycles recent sessions and picks on release", () => {
    const d = data();
    mountMac({ sessions: [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow" }] });
    // A click opens in the default tab; a second tab is asked for (owner, 2026-11-25).
    fireEvent.contextMenu(within(screen.getByLabelText("Sessions window")).getByText("Checkout flow"));
    fireEvent.click(within(screen.getByRole("menu", { name: "Session" })).getByText("Open in new tab"));
    press("1");
    expect(screen.getByRole("tab", { name: /Event store/ }).getAttribute("aria-selected")).toBe("true");
    press("2");
    expect(screen.getByRole("tab", { name: /Checkout flow/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Recent sessions" })).toBeTruthy();
    fireEvent.keyUp(window, { key: "Control" });
    expect(screen.queryByRole("dialog", { name: "Recent sessions" })).toBeNull();
    // Most recently used first: the first ⌃Tab goes back to the session shown before this one.
    expect(screen.getByRole("tab", { name: /Event store/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("keys typed into the terminal stay there off macOS", () => {
    const act = vi.fn();
    render(<V3Window data={data()} slots={{ ...slots, body: () => <div data-terminal tabIndex={0}>term</div> }} act={act} platform="other" />);
    (screen.getByText("term") as HTMLElement).focus();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "K", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("Limits popover (spec §7.5)", () => {
  it("a row opens the popover with every window; the row keeps its fill; Move opens the decision sheet", () => {
    mount({ health: { state: "ready" } }); // a move waits for the engine (7.6)
    const strip = screen.getByLabelText("Limits");
    fireEvent.click(within(strip).getByText("work"));
    const pop = screen.getByRole("dialog", { name: "work limits" });
    expect(within(pop).getByText("5h")).toBeTruthy();
    expect(within(strip).getByText("work").closest("[role=button]")!.className).toMatch(/bg-ac-raise/);
    fireEvent.click(within(pop).getByText("Move its session…"));
    expect(screen.queryByRole("dialog", { name: "work limits" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("Open Accounts opens the Accounts page", () => {
    mount();
    fireEvent.click(within(screen.getByLabelText("Limits")).getByText("work"));
    fireEvent.click(screen.getByText("Open Accounts"));
    expect(screen.getByRole("tab", { name: /Accounts/ })).toBeTruthy();
  });

  it("an account not read yet says so instead of an empty bar", () => {
    const d = data();
    mount({ limits: [{ ...d.limits[0], windows: [] }] });
    expect(within(screen.getByLabelText("Limits")).getByText("no data yet")).toBeTruthy();
  });
});

describe("Model popover (spec §7.6)", () => {
  const models = () => ({ models: [{ id: "opus", label: "Opus", hint: "deepest" }, { id: "sonnet", label: "Sonnet", hint: "balanced" }], current: "opus", thinking: ["low", "high"], currentThinking: "high" });

  it("opens under the chip, marks only the chosen model and changes it for the next turn", () => {
    const { act } = mount({ models });
    fireEvent.click(screen.getByTitle("Model and thinking for the next turn"));
    const pop = screen.getByRole("dialog", { name: "Model and thinking" });
    expect(within(pop).getAllByRole("menuitemradio").map((b) => b.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    expect(within(pop).getByText("Applies from the next turn.", { exact: false })).toBeTruthy();
    fireEvent.click(within(pop).getByText("Sonnet"));
    expect(act).toHaveBeenCalledWith({ type: "set-model", key: "s1", model: "sonnet" });
    expect(screen.queryByRole("dialog", { name: "Model and thinking" })).toBeNull();
  });

  it("one chip for model and thinking (owner, 2026-11-24): the arrow says the level; the segmented control sets it", () => {
    const { act } = mount({ models });
    expect(document.querySelector("[data-thinking]")?.getAttribute("aria-label")).toMatch(/^Thinking /);
    fireEvent.click(screen.getByTitle("Model and thinking for the next turn"));
    fireEvent.click(screen.getByRole("radio", { name: "Low" }));
    expect(act).toHaveBeenCalledWith({ type: "set-thinking", key: "s1", level: "low" });
  });
});

describe("real data without placeholders (gap §5a–§5b)", () => {
  it("unknown model, thinking and 5h read as the muted field names, never a dash", () => {
    const d = data();
    mount({ bar: () => ({ ...d.bar("s1")!, model: null, thinking: null, account: { ...d.bar("s1")!.account, fiveH: null } }) });
    const bar = screen.getByTitle("Model and thinking for the next turn").parentElement!;
    expect(bar.textContent).not.toContain("—");
    expect(screen.getByTitle("Model and thinking for the next turn").textContent).toBe("Model");
    expect(document.querySelector("[data-thinking]"), "no level, no arrow").toBeNull();
  });

  it("the model chip shows the label and keeps the raw id in its tooltip", () => {
    const d = data();
    mount({ bar: () => ({ ...d.bar("s1")!, model: "Opus 4.7", modelId: "claude-opus-4-7" }) });
    expect(screen.getByTitle("claude-opus-4-7").textContent).toBe("Opus 4.7");
  });
});

describe("hover peek and engine banner (gap §4d–§4e)", () => {
  it("a row hovered for 400 ms shows one peek card; leaving hides it", () => {
    vi.useFakeTimers();
    try {
      const d = data();
      const t = { key: "s1", title: "Event store", state: "working" as const, live: true, tool: "claude" as const, account: { name: "work", color: "teal" as const }, branch: "feat/store", pr: null, model: "Opus 4.7", thinking: "high", contextPct: 40, lastActiveMs: d.nowMs - 120_000 };
      mount({ sessions: [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow" }], table: [t, { ...t, key: "s2", title: "Checkout flow", model: "Sonnet 4.6" }] });
      const win = screen.getByLabelText("Sessions window");
      // The active row (opened at start) shows its facts in the workbench, not in a peek.
      fireEvent.mouseEnter(within(win).getByText("Event store").closest("[role=button]")!);
      act(() => void vi.advanceTimersByTime(500));
      expect(screen.queryByRole("tooltip")).toBeNull();
      const row = within(win).getByText("Checkout flow").closest("[role=button]")!;
      fireEvent.mouseEnter(row);
      act(() => void vi.advanceTimersByTime(399));
      expect(screen.queryByRole("tooltip")).toBeNull();
      act(() => void vi.advanceTimersByTime(1));
      expect(screen.getByRole("tooltip").textContent).toContain("Sonnet 4.6");
      fireEvent.mouseLeave(row);
      expect(screen.queryByRole("tooltip")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the engine banner sits under the session bar with one action, Restart engine", () => {
    const { act: a } = mount();
    const banner = screen.getByRole("alert");
    expect(banner.previousElementSibling?.textContent).toContain("Terminal");
    fireEvent.click(within(banner).getByText("Restart engine"));
    expect(a).toHaveBeenCalledWith({ type: "restart-engine" });
  });
});

describe("empty home (gap §5d)", () => {
  it("no line hangs under the header when the Needs-you zone is hidden", () => {
    mount({ sessions: [], needs: [], away: null, tools: [] });
    const zone = within(screen.getByLabelText("Sessions window")).getByLabelText("Sessions");
    expect(zone.querySelector(".h-px")).toBeNull();
  });
});

describe("a long active title keeps its ellipsis (v3-render, seeded)", () => {
  it("an overflowing title is laid out anew after the row is hovered", () => {
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => (cb(0), 1));
    try {
      const d = data();
      mount({ sessions: [{ ...d.sessions[0], title: "Knowledge map: edge filter for stale links" }] });
      const title = within(screen.getByLabelText("Sessions window")).getByText("Knowledge map: edge filter for stale links");
      Object.defineProperty(title, "scrollWidth", { configurable: true, value: 257 });
      Object.defineProperty(title, "clientWidth", { configurable: true, value: 253 });
      const shown: string[] = [];
      const style = title.style;
      Object.defineProperty(title, "style", { configurable: true, value: new Proxy(style, { set: (t, k, v) => (k === "display" && shown.push(v), Reflect.set(t, k, v)) }) });
      fireEvent.mouseEnter(title.closest("[role=button]")!);
      expect(shown).toEqual(["none", ""]);
    } finally {
      raf.mockRestore();
    }
  });
});

describe("the peek says the PR's lifecycle and a detached checkout (audit 1, 2)", () => {
  it("a draft PR reads draft, not open; a checkout on no branch reads detached HEAD", () => {
    vi.useFakeTimers();
    try {
      const d = data();
      const t = { key: "s2", title: "Checkout flow", state: "idle" as const, live: true, tool: "claude" as const, account: { name: "work", color: "teal" as const }, branch: null, pr: { number: 5, ci: "SUCCESS", lifecycle: "DRAFT" }, model: "Opus 4.7", thinking: "high", contextPct: 40, lastActiveMs: d.nowMs - 120_000 };
      mount({ sessions: [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow", branch: null, noBranch: "detached", pr: { number: 5, ci: "SUCCESS", mergeable: "MERGEABLE", lifecycle: "DRAFT" } }], table: [{ ...t, key: "s1", title: "Event store" }, t] });
      fireEvent.mouseEnter(within(screen.getByLabelText("Sessions window")).getByText("Checkout flow").closest("[role=button]")!);
      act(() => void vi.advanceTimersByTime(400));
      const tip = screen.getByRole("tooltip").textContent;
      expect(tip).toContain("detached HEAD · #5 draft");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Select is offered only where a session list shows (audit 4)", () => {
  it("on Needs you › System the item is off, so no hidden selection starts", () => {
    mount();
    paneTab("Needs you");
    fireEvent.click(screen.getByRole("radio", { name: /^System/ }));
    fireEvent.click(screen.getByLabelText("Select · density · show pinned"));
    const item = within(screen.getByRole("menu", { name: "Sessions view" })).getByRole("menuitem", { name: /Select/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    paneTab("Current");
    expect(within(screen.getByLabelText("Sessions window")).queryAllByRole("checkbox")).toHaveLength(0);
  });
});
