import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { NewSessionDialog, initialSwarmDraft, type NewSessionFacts, type NewSessionPlan } from "./dialogs.js";
import { MAX_MEMBERS, SwarmsPage, liveDot, swarmMembers, swarmOptions, swarmReady, type SwarmDraft } from "./swarm.js";
import { SwarmsSlot, taskFromEvents } from "./adapter/swarms.js";
import { setLangForTests } from "../i18n/index.js";
import { leftItems } from "./frame.js";
import { dispatchV3 } from "./adapter/actions.js";
import { swarmMemberArg, type SwarmJson, type SwarmPlacementJson, type SwarmStatusJson } from "../ipc.js";
import { shapeFor } from "../cli-allowlist-match.js";

const isAllowed = (window: string, args: string[]) => shapeFor({ window, args }) !== undefined;

afterEach(cleanup);

const plan: NewSessionPlan = { folder: "/repo", gitState: "main · clean", worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" };
const facts = (over: Partial<NewSessionFacts> = {}): NewSessionFacts => ({
  terminalApp: "Terminal.app",
  hosting: "persistent",
  thinkingLevels: { claude: ["low", "medium", "high", "max"], codex: ["minimal", "low", "medium", "high"], antigravity: [] },
  account: { name: "work", color: "teal", reason: "most room", limits: { key: "claude/work", tool: "claude", name: "work", color: "teal", protect: 98, next: true, signIn: false, checkedMs: 0, windows: [] }, why: [], paceText: null },
  command: "agent-nexus host start --provider claude --cwd /repo",
  nowMs: 0,
  models: { claude: [{ id: "opus", label: "Opus" }, { id: "sonnet", label: "Sonnet" }], codex: [{ id: "gpt-5", label: "GPT-5" }], antigravity: [] },
  folders: ["/repo"],
  home: "/Users/me",
  accounts: { claude: [{ name: "work", color: "teal" }], codex: [{ name: "cx", color: "green" }], antigravity: [] },
  ...over,
});

const options = swarmOptions(facts().models as never);

describe("swarm draft (pure)", () => {
  it("offers each tool's default and its models, Claude first", () => {
    expect(options.map((o) => o.key)).toEqual(["claude:", "claude:opus", "claude:sonnet", "codex:", "codex:gpt-5"]);
  });

  it("expands counts into one member per agent, each with its tool's thinking", () => {
    const d: SwarmDraft = { picks: { "codex:gpt-5": 2, "claude:opus": 1 }, thinking: { claude: "max", codex: "medium" }, prompt: "go" };
    expect(swarmMembers(d, options)).toEqual([
      { tool: "claude", model: "opus", effort: "max" },
      { tool: "codex", model: "gpt-5", effort: "medium" },
      { tool: "codex", model: "gpt-5", effort: "medium" },
    ]);
  });

  it("is ready with agents, a message, a folder and hosting — and not past the member cap", () => {
    const d: SwarmDraft = { picks: { "claude:": 1 }, thinking: { claude: "high", codex: "high" }, prompt: "go" };
    expect(swarmReady(d, true, "/repo")).toBe(true);
    expect(swarmReady({ ...d, prompt: "  " }, true, "/repo")).toBe(false);
    expect(swarmReady({ ...d, picks: {} }, true, "/repo")).toBe(false);
    expect(swarmReady(d, false, "/repo")).toBe(false);
    expect(swarmReady(d, true, "~")).toBe(false);
    expect(swarmReady({ ...d, picks: { "claude:": MAX_MEMBERS + 1 } }, true, "/repo")).toBe(false);
  });

  it("opens on the plan's tool and model as one agent; Antigravity falls back to Claude's default", () => {
    expect(initialSwarmDraft(plan, facts().thinkingLevels).picks).toEqual({ "claude:opus": 1 });
    expect(initialSwarmDraft({ ...plan, tool: "codex", model: "gpt-5", thinking: "max" }, facts().thinkingLevels)).toMatchObject({ picks: { "codex:gpt-5": 1 }, thinking: { claude: "max", codex: "high" } });
    expect(initialSwarmDraft({ ...plan, tool: "antigravity", model: "" }, facts().thinkingLevels).picks).toEqual({ "claude:": 1 });
  });

  it("members reach the CLI in the form the allowlist accepts", () => {
    const members = ["claude:opus@max", "codex", "codex:gpt-5@medium"].join(",");
    expect(swarmMemberArg({ tool: "claude", model: "opus", effort: "max" })).toBe("claude:opus@max");
    expect(swarmMemberArg({ tool: "codex", model: "", effort: "" })).toBe("codex");
    expect(isAllowed("main", ["swarm", "start", "--cwd", "/repo", "--members", members, "--prompt", "Plan\nit", "--worktree", "--json"])).toBe(true);
    expect(isAllowed("main", ["swarm", "evaluate", "sw-20261202-abc123", "--mode", "panel", "--message", "focus on cost", "--json"])).toBe(true);
  });
});

describe("New session dialog › New swarm", () => {
  it("without a swarm handler the dialog has no switch", () => {
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole("radio", { name: "New swarm" })).toBeNull();
  });

  it("switches to New swarm, picks agents, takes the message and starts them all", () => {
    const onStart = vi.fn();
    const onSwarm = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={onStart} onClose={vi.fn()} swarm={{ onStart: onSwarm }} />);
    fireEvent.click(screen.getByRole("radio", { name: "New swarm" }));
    expect(screen.getByRole("heading", { name: "Swarm in /repo" })).toBeTruthy();
    // No account picker in a swarm: the accounts are spread automatically.
    expect(screen.queryByText("Choose another…")).toBeNull();
    const start = () => screen.getByRole("button", { name: /Start swarm/ }) as HTMLButtonElement;
    expect(start().disabled).toBe(true); // no message yet
    fireEvent.click(screen.getByRole("checkbox", { name: "Codex · GPT-5" }));
    fireEvent.click(screen.getByRole("button", { name: "One Codex · GPT-5 more" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Each agent in its own worktree" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "  Analyse the cache  " } });
    expect(start().textContent).toMatch(/Start swarm \(3\)/);
    fireEvent.click(start());
    expect(onStart).not.toHaveBeenCalled();
    expect(onSwarm).toHaveBeenCalledWith({
      folder: "/repo",
      worktree: true,
      prompt: "Analyse the cache",
      members: [
        { tool: "claude", model: "opus", effort: "high" },
        { tool: "codex", model: "gpt-5", effort: "high" },
        { tool: "codex", model: "gpt-5", effort: "high" },
      ],
    });
  });

  it("shows each picked tool's own thinking levels", () => {
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: vi.fn() }} initialMode="swarm" />);
    expect(screen.getByRole("radiogroup", { name: "Thinking · Claude" })).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Thinking · Codex" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Codex · default" }));
    expect(screen.getByRole("radiogroup", { name: "Thinking · Codex" })).toBeTruthy();
  });

  it("never goes past 12 agents: at the cap a newly ticked model is not added", () => {
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: vi.fn() }} initialMode="swarm" />);
    const more = screen.getByRole("button", { name: "One Claude · Opus more" }) as HTMLButtonElement;
    for (let i = 1; i < MAX_MEMBERS; i++) fireEvent.click(more);
    expect(screen.getByText(`${MAX_MEMBERS} agents`)).toBeTruthy();
    expect(more.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Codex · default" }));
    expect((screen.getByRole("checkbox", { name: "Codex · default" }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(`${MAX_MEMBERS} agents`)).toBeTruthy();
  });

  it("without tmux it says why and does not start", () => {
    render(<NewSessionDialog initial={plan} facts={facts({ hosting: "ephemeral" })} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: vi.fn() }} initialMode="swarm" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "go" } });
    expect(screen.getByRole("alert").textContent).toMatch(/tmux/);
    expect((screen.getByRole("button", { name: /Start swarm/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("⌘↵ starts the swarm when it is ready", () => {
    const onSwarm = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: onSwarm }} initialMode="swarm" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "go" } });
    fireEvent.keyDown(window, { key: "Enter", metaKey: true });
    expect(onSwarm).toHaveBeenCalledTimes(1);
  });
});

const swarm = (over: Partial<SwarmJson> = {}): SwarmJson => ({
  id: "sw-20261202-abc123",
  createdAt: "2026-12-02T10:00:00.000Z",
  folder: "/repo",
  prompt: "Plan the cache",
  worktree: true,
  members: [
    { tool: "claude", model: "opus", effort: "high", account: "work", state: "started", key: "claude/work/1", cwd: "/repo.worktrees/claude-1" },
    { tool: "codex", model: "", effort: "", account: null, state: "failed", error: "no codex account to start on" },
  ],
  evaluations: [],
  ...over,
});

describe("Swarms page", () => {
  it("lists the swarm's agents with account, state and why one did not start", () => {
    render(<SwarmsPage swarms={[swarm()]} nowMs={Date.parse("2026-12-02T11:00:00Z")} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText("Plan the cache")).toBeTruthy();
    expect(screen.getByText("work")).toBeTruthy();
    expect(screen.getByText(/Did not start · no codex account to start on/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Open/ })).toHaveLength(1);
  });

  it("compares with the chosen mode and the instruction", async () => {
    const onCompare = vi.fn(() => Promise.resolve());
    render(<SwarmsPage swarms={[swarm()]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={onCompare} onRemove={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Arena" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction (optional)" }), { target: { value: "cheapest first" } });
    fireEvent.click(screen.getByRole("button", { name: "Compare with Arena" }));
    expect(onCompare).toHaveBeenCalledWith("sw-20261202-abc123", "arena", "cheapest first");
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Instruction (optional)" }) as HTMLTextAreaElement).value).toBe(""));
  });

  it("a swarm with no started agent offers no comparison", () => {
    render(<SwarmsPage swarms={[swarm({ members: [swarm().members[1]!] })]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText(/nothing to compare/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Compare with/ })).toBeNull();
  });

  it("shows earlier comparisons and opens their session", () => {
    const open = vi.fn();
    render(<SwarmsPage swarms={[swarm({ evaluations: [{ mode: "council", note: "be strict", at: "2026-12-02T10:30:00Z", key: "claude/work/9" }, { mode: "panel", note: "", at: "2026-12-02T10:40:00Z", error: "tmux is gone" }] })]} nowMs={0} open={open} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText(/be strict/)).toBeTruthy();
    expect(screen.getByText(/Did not start: tmux is gone/)).toBeTruthy();
    fireEvent.click(screen.getByTitle("Open the session that runs this comparison"));
    expect(open).toHaveBeenCalledWith("claude/work/9");
  });

  it("empty, loading and error states say so", () => {
    const { rerender } = render(<SwarmsPage swarms={[]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText(/No swarms yet/)).toBeTruthy();
    rerender(<SwarmsPage swarms={null} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText(/Reading swarms/)).toBeTruthy();
    rerender(<SwarmsPage swarms={null} error="boom" nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toMatch(/boom/);
  });
});

describe("Swarms slot", () => {
  it("reads the swarms, compares, then opens the comparison's new session", async () => {
    const read = vi.fn(() => Promise.resolve({ hostable: true, swarms: [swarm()] }));
    const evaluate = vi.fn(() => Promise.resolve("claude/work/42"));
    const openNew = vi.fn();
    render(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} openNew={openNew} exists={() => true} toast={vi.fn()} read={read} evaluate={evaluate} remove={vi.fn()} />);
    await screen.findByText("Plan the cache");
    fireEvent.click(screen.getByRole("button", { name: "Compare with Council" }));
    await waitFor(() => expect(openNew).toHaveBeenCalledWith("claude/work/42"));
    expect(evaluate).toHaveBeenCalledWith("sw-20261202-abc123", "council", "");
  });

  it("a comparison that fails is a toast, and the list is read again", async () => {
    const read = vi.fn(() => Promise.resolve({ hostable: true, swarms: [swarm()] }));
    const toast = vi.fn();
    render(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => true} toast={toast} read={read} evaluate={() => Promise.reject(new Error("no claude account to start on"))} remove={vi.fn()} />);
    await screen.findByText("Plan the cache");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Compare with Council" })));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ tone: "alert", text: "Compare: no claude account to start on" }));
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("stripe and action", () => {
  it("Swarms sits between Live sessions and Councils, only where the page exists", () => {
    const ids = (on: boolean) => leftItems(false, undefined, 0, on).map((i) => i.id);
    expect(ids(false)).not.toContain("swarms");
    const withIt = ids(true);
    expect(withIt.indexOf("swarms")).toBe(withIt.indexOf("live") + 1);
    expect(withIt.indexOf("councils")).toBe(withIt.indexOf("swarms") + 1);
  });

  it("swarm-start starts the members and names the ones that did not start", async () => {
    const toast = vi.fn();
    const refresh = vi.fn();
    const startSwarm = vi.fn(() => Promise.resolve(swarm()));
    await dispatchV3({ type: "swarm-start", swarm: { folder: "/repo", worktree: true, prompt: "go", members: [{ tool: "claude", model: "opus", effort: "high" }] } }, { ipc: { startSwarm }, toast, refresh } as never);
    expect(startSwarm).toHaveBeenCalledWith({ folder: "/repo", worktree: true, prompt: "go", members: [{ tool: "claude", model: "opus", effort: "high" }] });
    expect(toast).toHaveBeenCalledWith({ tone: "alert", text: "1 agent did not start: no codex account to start on" });
    expect(refresh).toHaveBeenCalled();
  });
});

describe("New swarm › placement before start (swarm roadmap 1.8)", () => {
  const kinds: SwarmPlacementJson[] = [
    { tool: "claude", model: "opus", effort: "high", account: "work", placed: "best" },
    { tool: "claude", model: "opus", effort: "high", account: "work", placed: "shared" },
    { tool: "codex", model: "gpt-5", effort: "high", account: "a", placed: "asked", candidates: ["a", "b"] },
    { tool: "codex", model: "gpt-5", effort: "high", account: null, error: "no codex account to start on" },
  ];

  it("shows the dry-run per agent: best, shared, asked (first candidate taken) and one that would not start", async () => {
    const place = vi.fn(() => Promise.resolve(kinds));
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: vi.fn(), place }} initialMode="swarm" />);
    fireEvent.click(screen.getByRole("button", { name: "One Claude · Opus more" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Codex · GPT-5" }));
    fireEvent.click(screen.getByRole("button", { name: "One Codex · GPT-5 more" }));
    const list = await screen.findByRole("list", { name: "Where each agent would start" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("data-placed"))).toEqual(["best", "shared", "asked", "error"]);
    expect(rows[0]!.textContent).toMatch(/Claude · Opus.*work.*routing's pick/);
    expect(rows[1]!.textContent).toMatch(/shared — every Claude account already has an agent/);
    expect(rows[2]!.textContent).toMatch(/Codex · GPT-5.*a.*routing would ask; first candidate taken \(a, b\)/);
    expect(rows[3]!.textContent).toMatch(/would not start: no codex account to start on/);
    // The last read is for the agents as picked now, in the dialog's folder, and it starts nothing.
    expect(place).toHaveBeenLastCalledWith({
      folder: "/repo",
      members: [
        { tool: "claude", model: "opus", effort: "high" },
        { tool: "claude", model: "opus", effort: "high" },
        { tool: "codex", model: "gpt-5", effort: "high" },
        { tool: "codex", model: "gpt-5", effort: "high" },
      ],
    });
  });

  it("says so while reading and when the placement cannot be read; the start stays possible", async () => {
    let fail: (e: Error) => void = () => {};
    const place = vi.fn(() => new Promise<SwarmPlacementJson[]>((_, rej) => (fail = rej)));
    const onSwarm = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: onSwarm, place }} initialMode="swarm" />);
    await screen.findByText("Reading where each agent would start…");
    await waitFor(() => expect(place).toHaveBeenCalled());
    await act(async () => fail(new Error("routing is broken")));
    expect(screen.getByText("Where each agent starts could not be read: routing is broken")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "go" } });
    fireEvent.click(screen.getByRole("button", { name: /Start swarm/ }));
    expect(onSwarm).toHaveBeenCalledTimes(1);
  });

  it("in German", async () => {
    setLangForTests("de");
    try {
      render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: vi.fn(), place: () => Promise.resolve(kinds) }} initialMode="swarm" />);
      const list = await screen.findByRole("list", { name: "Wo jeder Agent starten würde" });
      const rows = within(list).getAllByRole("listitem");
      expect(rows[2]!.textContent).toMatch(/die Kontozuordnung würde fragen; das erste mögliche Konto genommen \(a, b\)/);
      expect(rows[3]!.textContent).toMatch(/würde nicht starten: no codex account to start on/);
    } finally {
      setLangForTests("en");
    }
  });
});

const status = (over: Partial<SwarmStatusJson> = {}): SwarmStatusJson => ({
  id: "sw-20261202-abc123",
  createdAt: "2026-12-02T10:00:00.000Z",
  folder: "/repo",
  worktree: true,
  taskSha: "f".repeat(64),
  textOnly: false,
  endedAt: null,
  members: [
    { n: 1, tool: "claude", model: "opus", effort: "high", account: "work", key: "claude/work/1", cwd: "/repo.worktrees/claude-1", state: "needs-you", why: "timeline: an approval is open", change: "patch", label: null },
    { n: 2, tool: "codex", model: "", effort: "", account: null, key: null, cwd: null, state: "gone", why: "never started", change: "unavailable", label: null },
  ],
  gate: { ready: false, waiting: [{ n: 1, state: "needs-you" }] },
  modes: { council: "advisory", arena: "advisory", panel: "advisory" },
  bundle: null,
  ...over,
});
const schema2 = (over: Partial<SwarmJson> = {}): SwarmJson => {
  const { prompt: _p, ...rest } = swarm(over);
  return { ...rest, taskSha: "f".repeat(64) };
};

describe("Swarms page › member states (swarm roadmap 2.2)", () => {
  it("each member shows its live state with the session list's dot, and why", () => {
    const states = ["working", "needs-you", "done", "turn-failed", "gone"] as const;
    const st = status({ members: states.map((state, i) => ({ ...status().members[0]!, n: i + 1, key: `claude/work/${i + 1}`, state, why: `why ${state}` })) });
    const sw = schema2({ members: states.map((_, i) => ({ ...swarm().members[0]!, key: `claude/work/${i + 1}` })) });
    render(<SwarmsPage swarms={[sw]} status={{ [sw.id]: st }} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    const card = document.querySelector(`[data-swarm="${sw.id}"]`) as HTMLElement;
    const rows = Array.from(card.querySelectorAll("[data-member-state]"));
    expect(rows.map((r) => r.getAttribute("data-member-state"))).toEqual([...states]);
    // The same marks the session list draws for these states.
    expect(rows.map((r) => r.querySelector("[data-shape]")!.getAttribute("data-shape"))).toEqual(["dot", "dot", "ring", "ring", "dot"]);
    expect(states.map(liveDot)).toEqual(["working", "needs-you", "idle", "idle", "done"]);
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringMatching(/Working/), expect.stringMatching(/Needs you/), expect.stringMatching(/Done/), expect.stringMatching(/Turn failed/), expect.stringMatching(/Gone/)]);
    expect(rows[3]!.querySelector("[title='why turn-failed']")).toBeTruthy();
  });

  it("a waiting member is a Needs-you item on the page; opening it opens its session", () => {
    const open = vi.fn();
    const sw = schema2();
    render(<SwarmsPage swarms={[sw]} status={{ [sw.id]: status() }} tasks={{ [sw.id]: "Plan the cache" }} nowMs={0} open={open} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    const needs = screen.getByRole("region", { name: "Needs you" });
    const items = within(needs).getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(items[0]!.textContent).toMatch(/Claude · opus.*Plan the cache.*an approval is open/);
    fireEvent.click(within(needs).getByRole("button", { name: /Open/ }));
    expect(open).toHaveBeenCalledWith("claude/work/1");
  });

  it("nothing waiting: no Needs-you section; without a status read the stored state stays", () => {
    const sw = schema2();
    render(<SwarmsPage swarms={[sw]} status={{ [sw.id]: status({ members: [{ ...status().members[0]!, state: "working" }] }) }} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
    cleanup();
    render(<SwarmsPage swarms={[sw]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText(/^Started/)).toBeTruthy();
  });

  it("the task is shown only when it was read from a member's transcript", () => {
    const sw = schema2();
    const { rerender } = render(<SwarmsPage swarms={[sw]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.queryByText("Plan the cache")).toBeNull();
    rerender(<SwarmsPage swarms={[sw]} tasks={{ [sw.id]: "Plan the cache" }} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText("Plan the cache")).toBeTruthy();
  });

  it("in German", () => {
    setLangForTests("de");
    try {
      const sw = schema2();
      render(<SwarmsPage swarms={[sw]} status={{ [sw.id]: status() }} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
      expect(screen.getByRole("region", { name: "Braucht dich" })).toBeTruthy();
      expect(document.querySelector("[data-swarm] [data-member-state='needs-you']")!.textContent).toMatch(/Braucht dich/);
    } finally {
      setLangForTests("en");
    }
  });
});

describe("Swarms slot › status and task (swarm roadmap 2.2, 1.1)", () => {
  const sha = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))).map((b) => b.toString(16).padStart(2, "0")).join("");

  it("taskFromEvents: the first user message whose sha is the swarm's; none → null", async () => {
    const want = await sha("Plan the cache");
    const events = [
      { t: "message", id: "0", role: "user", text: "something else", images: 0 },
      { t: "message", id: "1", role: "assistant", text: "Plan the cache", images: 0 },
      { t: "message", id: "2", role: "user", text: "  Plan the cache\n", images: 0 },
    ] as never;
    expect(await taskFromEvents(events, want)).toBe("Plan the cache");
    expect(await taskFromEvents(events, "0".repeat(64))).toBeNull();
  });

  it("reads each running swarm's status and its task from a member's transcript, never storing it", async () => {
    const sw = { ...schema2(), taskSha: await sha("Plan the cache") };
    const read = vi.fn(() => Promise.resolve({ hostable: true, swarms: [sw] }));
    const readStatus = vi.fn(() => Promise.resolve(status()));
    const timeline = vi.fn(() => Promise.resolve({ events: [{ t: "message", id: "1", role: "user", text: "Plan the cache", images: 0 }] as never }));
    render(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => true} toast={vi.fn()} read={read} status={readStatus} timeline={timeline} evaluate={vi.fn()} remove={vi.fn()} />);
    await screen.findByText("Plan the cache");
    expect(readStatus).toHaveBeenCalledWith(sw.id);
    expect(timeline).toHaveBeenCalledWith("claude/work/1");
    expect(await screen.findByRole("region", { name: "Needs you" })).toBeTruthy();
  });

  it("an ended swarm or one with no started member is not asked for its status", async () => {
    const read = vi.fn(() => Promise.resolve({ hostable: true, swarms: [schema2({ endedAt: "2026-12-02T12:00:00Z" }), schema2({ id: "sw-2", members: [swarm().members[1]!] })] }));
    const readStatus = vi.fn(() => Promise.resolve(status()));
    render(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => true} toast={vi.fn()} read={read} status={readStatus} timeline={vi.fn(() => Promise.resolve({ events: [] }))} evaluate={vi.fn()} remove={vi.fn()} />);
    await waitFor(() => expect(read).toHaveBeenCalled());
    await act(async () => {});
    expect(readStatus).not.toHaveBeenCalled();
  });
});
