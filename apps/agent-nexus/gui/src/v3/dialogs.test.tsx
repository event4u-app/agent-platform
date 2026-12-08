import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatAccountDialog, CROWD_LIMITS, DecisionSheet, EndDialog, NewSessionDialog, TakeoverDialog, type NewSessionFacts, type NewSessionPlan } from "./dialogs.js";
import { setLangForTests, t } from "../i18n/index.js";
import { CROWD_CEILING } from "../../../src/crowd-target.js";

afterEach(cleanup);
const plan: NewSessionPlan = { folder: "~/code/agent-switch", gitState: "main · clean", worktree: false, tool: "claude", model: "Opus 5.5 · last used here", thinking: "High", where: "terminal", remembered: true };
const facts = (over: Partial<NewSessionFacts> = {}): NewSessionFacts => ({
  terminalApp: "Terminal.app",
  hosting: "persistent",
  thinkingLevels: { claude: ["Low", "Medium", "High", "Max"], codex: ["low", "medium", "high"], antigravity: ["default"] },
  account: { name: "work", color: "teal", reason: "most room in pool “day”", limits: { key: "claude/work", tool: "claude", name: "work", color: "teal", protect: 98, next: true, signIn: false, checkedMs: 0, windows: [{ label: "5h", used: 39, resetsAtMs: null, pace: null }] }, why: ["work has the most room", "side is near its limit"], paceText: "At today's pace: about 3h of Opus · High before the 5h window is full" },
  command: "CLAUDE_CONFIG_DIR=… claude",
  nowMs: 0,
  models: { claude: [{ id: "opus", label: "Opus" }, { id: "sonnet", label: "Sonnet" }], codex: [], antigravity: [] },
  folders: ["~/code/agent-switch", "~/code/other"],
  home: "/Users/me",
  accounts: { claude: [{ name: "work", color: "teal" }, { name: "side", color: "blue" }], codex: [{ name: "cx", color: "green" }], antigravity: [] },
  ...over,
});

describe("New session — audit fixes", () => {
  it("hosting that turns out available after the dialog opened is offered again, and a hosted plan stays hosted", () => {
    const onStart = vi.fn();
    const hosted = { ...plan, where: "hosted" as const };
    const { rerender } = render(<NewSessionDialog initial={hosted} facts={facts({ hosting: "ephemeral" })} onStart={onStart} onClose={vi.fn()} />);
    expect(screen.getByRole("radio", { name: /Your terminal/ }).getAttribute("aria-checked")).toBe("true");
    rerender(<NewSessionDialog initial={hosted} facts={facts({ hosting: "persistent" })} onStart={onStart} onClose={vi.fn()} />);
    expect(screen.getByRole("radio", { name: /Host in Agent Nexus/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByText(/Start here/));
    expect(onStart.mock.calls[0][0].where).toBe("hosted");
  });

  it("a tool with no account to start on: the box says so and Start is off", () => {
    render(<NewSessionDialog initial={plan} facts={facts({ noAccount: true, account: { ...facts().account, name: "—", reason: "no Claude account to start on" } })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("no Claude account to start on")).toBeTruthy();
    expect((screen.getByText(/Start in Terminal.app/).closest("button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a tool that takes no thinking choice shows a disabled control that says so, not an empty one", () => {
    render(<NewSessionDialog initial={{ ...plan, tool: "antigravity", model: "", thinking: "" }} facts={facts({ thinkingLevels: { claude: ["high"], codex: ["high"], antigravity: [] } })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Antigravity's own thinking")).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Thinking" })).toBeNull();
  });

  it("a folder of ~ starts in the home folder, never a literal ~", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={{ ...plan, folder: "~" }} facts={facts()} onStart={onStart} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText(/Start in Terminal.app/));
    expect(onStart.mock.calls[0][0].folder).toBe("/Users/me");
  });

  it("with no home known, a bare ~ cannot be started", () => {
    render(<NewSessionDialog initial={{ ...plan, folder: "~" }} facts={facts({ home: null })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect((screen.getByText(/Start in Terminal.app/).closest("button") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("New session: the advisor model (4.3)", () => {
  const advisorFacts = (over: Partial<NewSessionFacts> = {}) => facts({ advisorTools: { claude: true, codex: false, antigravity: false }, ...over });

  it("is offered beside thinking for a tool whose capability says so, and what is picked is started", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={plan} facts={advisorFacts()} onStart={onStart} onClose={vi.fn()} />);
    const advisor = screen.getByRole("combobox", { name: "Advisor model" });
    expect(advisor.textContent).toContain("None");
    fireEvent.click(advisor);
    fireEvent.click(screen.getByRole("option", { name: /Sonnet/ }));
    fireEvent.click(screen.getByText(/Start in Terminal.app/));
    expect(onStart.mock.calls[0][0].advisor).toBe("sonnet");
  });

  it("is not shown for a tool without it, and the plan keeps none", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={{ ...plan, tool: "codex", model: "", thinking: "high", advisor: "opus" }} facts={advisorFacts()} onStart={onStart} onClose={vi.fn()} />);
    expect(screen.queryByRole("combobox", { name: "Advisor model" })).toBeNull();
    fireEvent.click(screen.getByText(/Start in Terminal.app/));
    expect(onStart.mock.calls[0][0].advisor).toBeUndefined();
  });

  it("is not shown when the facts name no capability (a start as it is today)", () => {
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole("combobox", { name: "Advisor model" })).toBeNull();
  });

  it("switching to a tool without it drops the advisor", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={{ ...plan, advisor: "opus" }} facts={advisorFacts()} onStart={onStart} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    fireEvent.click(screen.getByText(/Start in Terminal.app/));
    expect(onStart.mock.calls[0][0].advisor).toBeUndefined();
  });
});

describe("New session (spec §8.1)", () => {
  it("prefilled, one primary naming the outcome, your terminal by default", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={onStart} onClose={vi.fn()} />);
    expect(screen.getByText("Claude in ~/code/agent-switch")).toBeTruthy();
    expect(screen.getByText("Remembered for this project")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Your terminal/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByText(/Start in Terminal.app/));
    expect(onStart).toHaveBeenCalledWith(plan);
  });

  it("the folder's git state comes from the facts as they are now, over the plan's", () => {
    const { rerender } = render(<NewSessionDialog initial={{ ...plan, gitState: null }} facts={facts({ gitState: "feat/x · 3 changed" })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("feat/x · 3 changed")).toBeTruthy();
    rerender(<NewSessionDialog initial={{ ...plan, gitState: null }} facts={facts({ gitState: null })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByText(/changed|clean/)).toBeNull();
  });

  it("says 'Remembered for this project' only when something was remembered", () => {
    render(<NewSessionDialog initial={{ ...plan, model: "opus", remembered: false }} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByText("Remembered for this project")).toBeNull();
    expect(screen.queryByText(/last used here/)).toBeNull();
  });

  it("another tool starts on its own default model, not the one remembered for the first", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={{ ...plan, model: "opus" }} facts={facts()} onStart={onStart} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    fireEvent.click(screen.getByText(/Start in Terminal.app/));
    expect(onStart.mock.calls[0][0].model).toBe("");
  });

  it("hosting: the primary says 'Start here'", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={onStart} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: /Host in Agent Nexus/ }));
    fireEvent.click(screen.getByText(/Start here/));
    expect(onStart.mock.calls[0][0].where).toBe("hosted");
  });

  it("without tmux hosting is off and says why; a remembered hosted start starts in the terminal", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={{ ...plan, where: "hosted" }} facts={facts({ hosting: "ephemeral" })} onStart={onStart} onClose={vi.fn()} />);
    const card = screen.getByRole("radio", { name: /Host in Agent Nexus/ });
    expect(card.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(/needs tmux/)).toBeTruthy();
    fireEvent.click(card);
    expect(screen.getByRole("radio", { name: /Your terminal/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByText(/Start in Terminal.app/));
    expect(onStart.mock.calls[0][0].where).toBe("terminal");
  });

  it("every change is reported, so the account box and the preview can follow it", () => {
    const onChange = vi.fn();
    const { rerender } = render(<NewSessionDialog initial={plan} facts={facts()} onChange={onChange} onStart={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ tool: "codex" }));
    rerender(<NewSessionDialog initial={plan} facts={facts({ command: "agent-nexus run --provider codex --cwd ~/code/agent-switch --new-window" })} onChange={onChange} onStart={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Command preview" }));
    expect(screen.getByText(/--provider codex/)).toBeTruthy();
  });

  it("switching the tool keeps a thinking level the new tool has, else high — never silently the lowest", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={{ ...plan, thinking: "max" }} facts={facts({ thinkingLevels: { claude: ["low", "high", "max"], codex: ["minimal", "low", "high"], antigravity: [] } })} onStart={onStart} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    fireEvent.click(screen.getByText(/Start in Terminal.app/));
    expect(onStart.mock.calls[0][0].thinking).toBe("high");
  });

  it("Choose another… picks the account inside the dialog; the rest of the plan stays", () => {
    const onStart = vi.fn();
    const onChange = vi.fn();
    render(<NewSessionDialog initial={{ ...plan, worktree: true, where: "hosted" }} facts={facts()} onChange={onChange} onStart={onStart} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose another…" }));
    fireEvent.click(screen.getByRole("radio", { name: /side/ }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ account: "side", worktree: true, where: "hosted" }));
    fireEvent.click(screen.getByText(/Start here/));
    expect(onStart).toHaveBeenCalledWith({ ...plan, worktree: true, where: "hosted", account: "side" });
    // Back to automatic: the CLI routes again.
    fireEvent.click(screen.getByRole("radio", { name: /Automatic/ }));
    expect(onChange.mock.calls.at(-1)![0].account).toBeUndefined();
  });

  it("the folder is picked from recent folders or typed; a typed ~ path is expanded and a dash refused", () => {
    const onChange = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onChange={onChange} onStart={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Folder" }));
    fireEvent.click(screen.getByRole("option", { name: "~/code/other" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ folder: "~/code/other" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Folder" }));
    fireEvent.click(screen.getByRole("option", { name: /Another folder/ }));
    const field = screen.getByRole("textbox", { name: "Folder path" });
    fireEvent.change(field, { target: { value: "-rf" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.change(field, { target: { value: "~/x/y" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ folder: "/Users/me/x/y" }));
  });

  it("the model is picked from the tool's models; that model is the one started", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={onStart} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Model" }));
    fireEvent.click(screen.getByRole("option", { name: "Sonnet" }));
    fireEvent.click(screen.getByText(/Start in Terminal.app/));
    expect(onStart.mock.calls[0][0].model).toBe("sonnet");
  });

  it("the tool's own thinking levels; Why? and the command preview open on demand", () => {
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("radio", { name: "Max" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(screen.queryByRole("radio", { name: "Max" })).toBeNull();
    expect(screen.queryByText("work has the most room")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Why?" }));
    expect(screen.getByText("work has the most room")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Command preview" }));
    expect(screen.getByText("CLAUDE_CONFIG_DIR=… claude")).toBeTruthy();
  });

  it("strategy ask: no account until one is picked, then the pick is the one started", () => {
    const onStart = vi.fn();
    const ask = [{ name: "work", color: "teal" as const }, { name: "side", color: "blue" as const }];
    render(<NewSessionDialog initial={plan} facts={facts({ ask })} onStart={onStart} onClose={vi.fn()} />);
    expect(screen.getByText("Ask me — choose an account")).toBeTruthy();
    expect(screen.queryByText("Automatic →")).toBeNull();
    const startBtn = screen.getByRole("button", { name: /Start in Terminal.app/ }) as HTMLButtonElement;
    expect(startBtn.disabled).toBe(true);
    fireEvent.click(startBtn);
    fireEvent.keyDown(window, { key: "Enter", metaKey: true });
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: /side/ }));
    expect(startBtn.disabled).toBe(false);
    fireEvent.keyDown(window, { key: "Enter", metaKey: true });
    expect(onStart).toHaveBeenLastCalledWith({ ...plan, account: "side" });
  });

  it("without ask the account line stays automatic and Start is ready", () => {
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Automatic →")).toBeTruthy();
    expect(screen.queryByText("Ask me — choose an account")).toBeNull();
    expect((screen.getByRole("button", { name: /Start in Terminal.app/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a chat under strategy ask: nothing starts until an account is picked", () => {
    const onStart = vi.fn();
    render(<ChatAccountDialog folder="~/r" ask={[{ name: "work", color: "teal" }, { name: "side", color: "blue" }]} onStart={onStart} onClose={vi.fn()} />);
    expect(screen.getByText("Ask me — choose an account")).toBeTruthy();
    const startBtn = screen.getByRole("button", { name: /Start here/ }) as HTMLButtonElement;
    expect(startBtn.disabled).toBe(true);
    fireEvent.click(startBtn);
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: /side/ }));
    fireEvent.click(startBtn);
    expect(onStart).toHaveBeenCalledWith("side");
  });

  it("Esc closes", () => {
    const onClose = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("decision sheet and End (spec §8.2, §8.3)", () => {
  it("an account running its own session is still a target: the session moves there instead of borrowing its login", () => {
    const onDecide = vi.fn();
    render(
      <DecisionSheet
        account="side"
        pctUsed={100}
        window="5h"
        resetsIn="1 h"
        suggestion="work"
        room={null}
        onKeep={vi.fn()}
        onClose={vi.fn()}
        onDecide={onDecide}
        targets={[{ name: "work", color: "blue", busy: true }]}
        sessions={[{ key: "a", title: "Fix wedge", model: "Opus", target: "work" }]}
      />,
    );
    const go = screen.getByRole("button", { name: "Continue on work" }) as HTMLButtonElement;
    expect(go.disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/work runs a session of its own, so this conversation moves to work and resumes there/);
    fireEvent.click(go);
    expect(onDecide).toHaveBeenCalledWith("after-turn", [{ key: "a", target: "work", via: "takeover" }]);
    onDecide.mockClear();
    fireEvent.click(screen.getByRole("radio", { name: /New session with a brief/ }));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(go);
    expect(onDecide).toHaveBeenCalledWith("brief", [{ key: "a", target: "work" }]);
    cleanup();
  });

  it("the kicker says Near limit only for an account that is near its limit (owner screenshot, 60 %)", () => {
    const base = { account: "MathiasB", window: "5h", resetsIn: "1 h 48 min", suggestion: "MBerg", room: null, onKeep: vi.fn(), onClose: vi.fn(), onDecide: vi.fn(), sessions: [{ key: "a", title: "Fix wedge", model: "Opus", target: "MBerg" }] };
    const { unmount } = render(<DecisionSheet {...base} pctUsed={60} nearLimit={false} />);
    expect(screen.queryByText("Near limit")).toBeNull();
    expect(screen.getByText("Move sessions")).toBeTruthy();
    unmount();
    render(<DecisionSheet {...base} pctUsed={96} nearLimit />);
    expect(screen.getByText("Near limit")).toBeTruthy();
  });

  it("nothing changes until a choice; the default is after this turn; unchecked sessions are not moved", () => {
    const onDecide = vi.fn();
    render(<DecisionSheet account="side" pctUsed={94} window="5h" resetsIn="1h 18m" suggestion="work" room={null} onKeep={vi.fn()} onClose={vi.fn()} onDecide={onDecide} sessions={[{ key: "a", title: "Fix wedge", model: "Opus", target: "work" }, { key: "b", title: "Docs", model: "Sonnet", target: "work" }]} />);
    expect(screen.getByText("Resets in 1h 18m. 2 active sessions on it. Nothing changes until you choose.")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("checkbox")[1]); // leave "Docs" where it is
    fireEvent.click(screen.getByText("Continue on work"));
    expect(onDecide).toHaveBeenCalledWith("after-turn", [{ key: "a", target: "work" }]);
  });

  it("a live switch counts the sessions on the account that switch along and lists them on request; a brief or a move does not", () => {
    const sessions = [{ key: "a", title: "Fix wedge", model: "Opus", target: "work" }, { key: "b", title: "Docs", model: "Sonnet", target: "work" }];
    const alsoOn = [{ key: "a", title: "Fix wedge" }, { key: "b", title: "Docs" }, { key: "c", title: "Release notes" }];
    render(<DecisionSheet account="side" pctUsed={94} window="5h" resetsIn="1h" suggestion="work" room={null} onKeep={vi.fn()} onClose={vi.fn()} onDecide={vi.fn()} sessions={sessions} alsoOn={alsoOn} />);
    // Both checked: the one outside the sheet still follows. A count, the names behind "Which ones".
    expect(screen.getByText("A live switch changes side's sign-in, so 1 more session switches along.")).toBeTruthy();
    expect(screen.queryByText("Release notes")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Which ones" }));
    expect(screen.getByText("Release notes")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("checkbox")[1]); // leave "Docs" — it follows anyway
    expect(screen.getByText("A live switch changes side's sign-in, so 2 more sessions switch along.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /New session with a brief/ }));
    expect(screen.queryByText(/switch along/)).toBeNull();
    cleanup();
    render(<DecisionSheet account="side" pctUsed={94} window="5h" resetsIn="1h" suggestion="work" room={null} onKeep={vi.fn()} onClose={vi.fn()} onDecide={vi.fn()} sessions={sessions} alsoOn={alsoOn} tool="codex" />);
    expect(screen.queryByText(/switch along/)).toBeNull();
    cleanup();
  });

  it("speaks German when German is set — no English left in the sheet", async () => {
    const { setLangForTests } = await import("../i18n/index.js");
    setLangForTests("de");
    try {
      const sessions = [{ key: "a", title: "Bild-Editor", model: "Opus", target: "work" }];
      render(<DecisionSheet account="side" pctUsed={100} window="5h" resetsIn="1 Std. 5 Min." suggestion="work" room={null} onKeep={vi.fn()} onClose={vi.fn()} onDecide={vi.fn()} sessions={sessions} alsoOn={[{ key: "a", title: "Bild-Editor" }, { key: "c", title: "WoW-Kontext" }]} />);
      expect(screen.getByText("side steht bei 100 % des 5h-Fensters")).toBeTruthy();
      expect(screen.getByText("Setzt in 1 Std. 5 Min. zurück. 1 aktive Sitzung darauf. Nichts ändert sich, bevor du wählst.")).toBeTruthy();
      expect(screen.getByText("Ein Live-Wechsel ändert die Anmeldung von side, deshalb wechselt 1 weitere Sitzung mit.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Auf work weitermachen" })).toBeTruthy();
      expect(screen.queryByText(/switch|session|Continue/i)).toBeNull();
    } finally {
      setLangForTests("en");
      cleanup();
    }
  });

  it("sessions bound for different accounts all move, each to its own; the labels stop naming one account", () => {
    const onDecide = vi.fn();
    const targets = [{ name: "work", color: "blue" as const }, { name: "lab", color: "pink" as const }];
    render(<DecisionSheet account="side" pctUsed={94} window="5h" resetsIn="1h" suggestion="work" room={null} targets={targets} onKeep={vi.fn()} onClose={vi.fn()} onDecide={onDecide} sessions={[{ key: "a", title: "Fix wedge", model: "Opus", target: "work" }, { key: "b", title: "Docs", model: "Sonnet", target: "lab" }]} />);
    expect(screen.queryByRole("button", { name: /^Continue on/ })).toBeNull();
    expect(screen.getByRole("radio", { name: /After this turn, continue on the accounts above/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Switch 2 sessions" }));
    expect(onDecide).toHaveBeenCalledWith("after-turn", [{ key: "a", target: "work" }, { key: "b", target: "lab" }]);
    // Leaving one out: what is left goes to one account, and the button names it again.
    fireEvent.click(screen.getAllByRole("checkbox")[1]);
    expect(screen.getByRole("button", { name: "Continue on work" })).toBeTruthy();
  });

  it("a brief starts one new session: with two checked it cannot go", () => {
    render(<DecisionSheet account="side" pctUsed={94} window="5h" resetsIn="1h" suggestion="work" room={null} onKeep={vi.fn()} onClose={vi.fn()} onDecide={vi.fn()} sessions={[{ key: "a", title: "Fix wedge", model: "Opus", target: "work" }, { key: "b", title: "Docs", model: "Sonnet", target: "work" }]} />);
    fireEvent.click(screen.getByRole("radio", { name: /New session with a brief/ }));
    expect((screen.getByRole("button", { name: "Continue on work" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getAllByRole("checkbox")[1]);
    expect((screen.getByRole("button", { name: "Continue on work" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("End says what stops with it and whether this session is kept (D-vault); closing the tab is its own button", () => {
    const onCloseTab = vi.fn();
    const { rerender } = render(<EndDialog title="Event store" stops={["subagent general-purpose in .claude/worktrees/agent-a1"]} kept onEnd={vi.fn()} onCloseTab={onCloseTab} onClose={vi.fn()} />);
    expect(screen.getByText("Stops with it")).toBeTruthy();
    expect(screen.getByText("Its transcript is kept in the vault.")).toBeTruthy();
    fireEvent.click(screen.getByText("Just close the tab"));
    expect(onCloseTab).toHaveBeenCalledOnce();
    rerender(<EndDialog title="x" stops={[]} kept={false} onEnd={vi.fn()} onCloseTab={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText(/pin the session to keep a copy/)).toBeTruthy();
  });
});

describe("Take over (from your terminal into Agent Nexus)", () => {
  const claude = { title: "Fix the parser", tool: "claude" as const, account: "work", where: "iTerm2", running: true };

  it("a running Claude session: says what happens, and ends the source between turns by default", () => {
    const onTakeOver = vi.fn();
    render(<TakeoverDialog facts={claude} busy={false} error={null} onTakeOver={onTakeOver} onClose={vi.fn()} />);
    expect(screen.getByText(/same conversation continues here, hosted by Agent Nexus on work/)).toBeTruthy();
    expect(screen.getByRole("radio", { name: /End it in iTerm2 for me/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    expect(onTakeOver).toHaveBeenLastCalledWith({ stopSource: true, force: false });
    fireEvent.click(screen.getByRole("radio", { name: /I end it myself/ }));
    expect(screen.getByText(/type \/exit/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    expect(onTakeOver).toHaveBeenLastCalledWith({ stopSource: false, force: false });
  });

  it("a Claude session that no longer runs: nothing to end, no choice", () => {
    render(<TakeoverDialog facts={{ ...claude, running: false }} busy={false} error={null} onTakeOver={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText(/no longer runs in iTerm2/)).toBeTruthy();
  });

  it("Codex: Agent Nexus cannot end it, so the user is told exactly what to do in the terminal first", () => {
    const onTakeOver = vi.fn();
    render(<TakeoverDialog facts={{ ...claude, tool: "codex", where: "your terminal", running: null }} busy={false} error={null} onTakeOver={onTakeOver} onClose={vi.fn()} />);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText(/Quit Codex in your terminal first: type \/quit/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    expect(onTakeOver).toHaveBeenCalledWith({ stopSource: false, force: false });
  });

  it("a refusal is shown; where the CLI allows it, 'Take over anyway' says the risk and forces", () => {
    const onTakeOver = vi.fn();
    const { rerender } = render(<TakeoverDialog facts={claude} busy={false} error={{ text: "codex is running on codex/main.", forceable: true }} onTakeOver={onTakeOver} onClose={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toContain("codex is running on codex/main.");
    fireEvent.click(screen.getByRole("button", { name: "Take over anyway" }));
    expect(onTakeOver).toHaveBeenCalledWith({ stopSource: true, force: true });
    rerender(<TakeoverDialog facts={claude} busy={false} error={{ text: "mid-turn", forceable: false }} onTakeOver={onTakeOver} onClose={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Take over anyway" })).toBeNull();
    rerender(<TakeoverDialog facts={claude} busy error={null} onTakeOver={onTakeOver} onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Taking over…" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("New session — a tree of its own (road-to-a-tree-of-its-own-and-one-step-to-ship 2.1, 2.4)", () => {
  afterEach(() => setLangForTests("en"));
  const box = () => screen.getByRole("checkbox", { name: /In a new worktree/ }) as HTMLInputElement;
  const start = () => fireEvent.click(screen.getByText(/Start in Terminal.app/));

  it("shows the repository default it read, starts with it, and can differ for one start", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts({ tree: { on: true, source: "repo", git: true } })} onStart={onStart} onClose={vi.fn()} />);
    expect(box().checked).toBe(true);
    expect(screen.getByText("This repository's default: on")).toBeTruthy();
    start();
    expect(onStart.mock.calls[0][0]).toMatchObject({ worktree: true, treeDefault: true });
    fireEvent.click(box());
    expect(box().checked).toBe(false);
    start();
    expect(onStart.mock.calls[1][0]).toMatchObject({ worktree: false, treeDefault: true });
  });

  it("the default for every repository says so; off leaves the box as before", () => {
    render(<NewSessionDialog initial={plan} facts={facts({ tree: { on: false, source: "install", git: true } })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(box().checked).toBe(false);
    expect(screen.getByText("Default for every repository: off")).toBeTruthy();
  });

  it("outside git there is no default to show", () => {
    render(<NewSessionDialog initial={plan} facts={facts({ tree: { on: false, source: "install", git: false } })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByText(/default: (on|off)/)).toBeNull();
  });

  it("two live sessions in one checkout are named and a tree is offered; Start stays on — it never refuses", () => {
    const onStart = vi.fn();
    const onJoin = vi.fn();
    const shared = [{ key: "claude/work/a", title: "Fix login", hosted: false }, { key: "codex/cx/b", title: "Refactor", hosted: true }];
    render(<NewSessionDialog initial={plan} facts={facts({ tree: { on: false, source: "install", git: true }, shared })} onStart={onStart} onClose={vi.fn()} onJoin={onJoin} />);
    expect(screen.getByText("Fix login and Refactor already work in this checkout.")).toBeTruthy();
    expect((screen.getByText(/Start in Terminal.app/).closest("button") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Open Refactor" }));
    expect(onJoin).toHaveBeenCalledWith("codex/cx/b");
    fireEvent.click(screen.getByRole("button", { name: "Use a tree of its own" }));
    expect(box().checked).toBe(true);
    expect(screen.queryByRole("button", { name: "Use a tree of its own" })).toBeNull();
    start();
    expect(onStart.mock.calls[0][0]).toMatchObject({ worktree: true });
  });

  it("speaks German when German is chosen", () => {
    setLangForTests("de");
    const shared = [{ key: "claude/work/a", title: "Login reparieren", hosted: false }];
    render(<NewSessionDialog initial={plan} facts={facts({ tree: { on: true, source: "install", git: true }, shared })} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Standard für jedes Repository: an")).toBeTruthy();
    expect(screen.getByText("Login reparieren arbeitet schon in diesem Checkout.")).toBeTruthy();
  });
});

describe("New session dialog › New crowd run (crowd 2.4)", () => {
  const crowdOf = (over: Partial<{ ask: ReturnType<typeof vi.fn>; onAsked: ReturnType<typeof vi.fn> }> = {}) => ({ ask: over.ask ?? vi.fn(() => Promise.resolve()), onAsked: over.onAsked ?? vi.fn() });
  const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
  const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
  const askButton = () => screen.getByRole("button", { name: /Ask for this run/ }) as HTMLButtonElement;
  const fill = () => {
    type("Address", "http://127.0.0.1:5173/shop");
    type("Visitors", "20");
    type("Seconds", "60");
    type("Visit file", "visits/home.js");
  };
  afterEach(() => setLangForTests("en"));

  it("is offered only when the window has crowd runs: not without, not with a swarm alone", () => {
    setLangForTests("en");
    const { rerender } = render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole("radio", { name: "New crowd run" })).toBeNull();
    rerender(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: vi.fn() }} />);
    expect(screen.getByRole("radio", { name: "New swarm" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "New crowd run" })).toBeNull();
    rerender(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} crowd={crowdOf()} />);
    expect(screen.getByRole("radio", { name: "New crowd run" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "New swarm" })).toBeNull();
  });

  it("asks with the values given and then opens the Crowd runs page; it never starts or answers anything", async () => {
    setLangForTests("en");
    const onStart = vi.fn();
    const onSwarm = vi.fn();
    const c = crowdOf();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={onStart} onClose={vi.fn()} swarm={{ onStart: onSwarm }} crowd={c} />);
    fireEvent.click(screen.getByRole("radio", { name: "New crowd run" }));
    fill();
    type("Extra hosts", "127.0.0.1:8080, localhost:9000");
    // ⌘↵ in this view starts no session.
    fireEvent.keyDown(window, { key: "Enter", metaKey: true });
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(askButton());
    await waitFor(() => expect(c.onAsked).toHaveBeenCalledTimes(1));
    expect(c.ask).toHaveBeenCalledWith({ folder: "/Users/me/code/agent-switch", url: "http://127.0.0.1:5173/shop", visitors: 20, seconds: 60, visit: "visits/home.js", allowHosts: ["127.0.0.1:8080", "localhost:9000"] });
    expect(onStart).not.toHaveBeenCalled();
    expect(onSwarm).not.toHaveBeenCalled();
    expect(screen.getByText(/Nothing starts here/)).toBeTruthy();
  });

  it("refuses what the CLI would refuse before asking: whole numbers from 1, a web address, a visit file, host:port", () => {
    setLangForTests("en");
    const c = crowdOf();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} crowd={c} />);
    fireEvent.click(screen.getByRole("radio", { name: "New crowd run" }));
    expect(askButton().disabled).toBe(true);
    fill();
    expect(askButton().disabled).toBe(false);
    for (const [name, bad, good] of [
      ["Visitors", "0", "20"],
      ["Visitors", "2.5", "20"],
      ["Seconds", "-3", "60"],
      ["Address", "ftp://example.test/", "http://127.0.0.1:5173/shop"],
      ["Address", "not a url", "http://127.0.0.1:5173/shop"],
      ["Visit file", "  ", "visits/home.js"],
      ["Extra hosts", "localhost", ""],
    ] as const) {
      type(name, bad);
      expect(askButton().disabled, `${name} ${bad}`).toBe(true);
      if (bad.trim()) expect(screen.getByRole("alert")).toBeTruthy();
      type(name, good);
      expect(askButton().disabled, `${name} ${good}`).toBe(false);
    }
    fireEvent.click(screen.getByRole("radio", { name: "New session" }));
    expect(c.ask).not.toHaveBeenCalled();
  });

  it("refuses past the CLI's ceilings with its own words, in English and German: 21 visitors, 301 seconds, port 65536", () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      const c = crowdOf();
      render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} crowd={c} />);
      fireEvent.click(screen.getByRole("radio", { name: t("crowd.ask.switch") }));
      const typeL = (key: Parameters<typeof t>[0], value: string) => fireEvent.change(screen.getByRole("textbox", { name: t(key) }), { target: { value } });
      typeL("crowd.ask.url", "http://127.0.0.1:5173/shop");
      typeL("crowd.ask.visitors", String(CROWD_LIMITS.maxVisitors));
      typeL("crowd.ask.seconds", String(CROWD_LIMITS.maxSeconds));
      typeL("crowd.ask.visit", "visits/home.js");
      typeL("crowd.ask.hosts", "127.0.0.1:65535");
      const askL = () => screen.getByRole("button", { name: new RegExp(t("crowd.ask.submit")) }) as HTMLButtonElement;
      expect(askL().disabled, `${lang} at the ceilings`).toBe(false);
      for (const [key, bad, message, good] of [
        ["crowd.ask.visitors", "21", t("crowd.ask.bad.most", { max: 20 }), "20"],
        ["crowd.ask.seconds", "301", t("crowd.ask.bad.most", { max: 300 }), "300"],
        ["crowd.ask.hosts", "127.0.0.1:65536", t("crowd.ask.bad.hosts", { max: 8 }), "127.0.0.1:65535"],
      ] as const) {
        typeL(key, bad);
        expect(askL().disabled, `${lang} ${key} ${bad}`).toBe(true);
        expect(screen.getByRole("alert").textContent).toBe(message);
        typeL(key, good);
        expect(askL().disabled, `${lang} ${key} ${good}`).toBe(false);
      }
      expect(c.ask).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("the form's ceilings are the CLI's", () => {
    expect(CROWD_LIMITS).toEqual({ maxVisitors: CROWD_CEILING.maxVisitors, maxSeconds: CROWD_CEILING.maxSeconds, maxPort: 65535 });
  });

  it("a refused ask is shown and the page is not opened", async () => {
    setLangForTests("en");
    const c = crowdOf({ ask: vi.fn(() => Promise.reject(new Error("http://example.test is unknown: a crowd on a production or unknown target is refused\nmore"))) });
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} crowd={c} />);
    fireEvent.click(screen.getByRole("radio", { name: "New crowd run" }));
    fill();
    fireEvent.click(askButton());
    await waitFor(() => expect(screen.getByText(/is unknown: a crowd on a production or unknown target is refused/)).toBeTruthy());
    expect(c.onAsked).not.toHaveBeenCalled();
  });

  it("speaks German when German is chosen", () => {
    setLangForTests("de");
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} crowd={crowdOf()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Neuer Crowd-Lauf" }));
    expect(screen.getByRole("textbox", { name: "Besucher" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Diesen Lauf anfragen/ })).toBeTruthy();
  });
});
