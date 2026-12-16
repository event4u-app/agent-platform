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
    render(<SwarmsPage swarms={[swarm({ evaluations: [{ mode: "council", note: "be strict", at: "2026-12-02T10:30:00Z", key: "claude/work/9" }, { mode: "panel", note: "", at: "2026-12-02T10:40:00Z", error: "start-failed" }] })]} nowMs={0} open={open} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText(/be strict/)).toBeTruthy();
    // The store holds a fixed word for a failed start, never the child's text (swarm 4.5 review M4).
    expect(screen.getAllByText(/^Did not start/).length).toBe(2);
    expect(screen.queryByText(/start-failed/)).toBeNull();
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

  it("a Codex member whose conversation was guessed says so in its tooltip, in English and German; a bound one does not", () => {
    const base = status().members[0]!;
    const st = status({ members: [{ ...base, n: 1, key: "codex/cx/1", state: "working", why: "why one", binding: "guessed" }, { ...base, n: 2, key: "codex/cx/2", state: "working", why: "why two", binding: "bound" }] });
    const sw = schema2({ members: [{ ...swarm().members[0]!, key: "codex/cx/1" }, { ...swarm().members[0]!, key: "codex/cx/2" }] });
    const tips = () => Array.from(document.querySelectorAll(`[data-swarm="${sw.id}"] [data-member-state] [title]`)).map((e) => e.getAttribute("title"));
    const { unmount } = render(<SwarmsPage swarms={[sw]} status={{ [sw.id]: st }} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(tips()).toEqual(expect.arrayContaining(["why one. Its conversation is matched by folder and start time, not by its hook.", "why two"]));
    unmount();
    setLangForTests("de");
    try {
      render(<SwarmsPage swarms={[sw]} status={{ [sw.id]: st }} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
      expect(tips()).toEqual(expect.arrayContaining(["why one. Seine Unterhaltung wird über Ordner und Startzeit zugeordnet, nicht über seinen Hook.", "why two"]));
    } finally {
      setLangForTests("en");
    }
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

describe("New swarm › same-folder start says what it means (swarm roadmap 1.7)", () => {
  const gitTree = (on: boolean) => ({ tree: { on, source: "repo" as const, git: true } });
  const open = (f: Partial<NewSessionFacts>, onSwarm = vi.fn()) => {
    render(<NewSessionDialog initial={plan} facts={facts(f)} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: onSwarm }} initialMode="swarm" />);
    return onSwarm;
  };
  const box = (name = "Each agent in its own worktree") => screen.getByRole("checkbox", { name }) as HTMLInputElement;
  const twoAgents = (name = "One Claude · Opus more") => fireEvent.click(screen.getByRole("button", { name }));
  const warning = /same folder/;

  it("a git folder starts with the worktree box ticked, whatever the repository default says", () => {
    open(gitTree(false));
    expect(box().checked).toBe(true);
    expect(screen.queryByText(warning)).toBeNull();
  });

  it("an untick with two agents warns and sends worktree false against the repository default (--no-worktree)", () => {
    const onSwarm = open(gitTree(true));
    twoAgents();
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.click(box());
    expect(box().checked).toBe(false);
    expect(screen.getByText(warning)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "go" } });
    fireEvent.click(screen.getByRole("button", { name: /Start swarm/ }));
    expect(onSwarm).toHaveBeenCalledWith(expect.objectContaining({ worktree: false, treeDefault: true }));
  });

  it("a non-git folder with two agents warns and names the git reason", () => {
    open({ tree: { on: false, source: "install", git: false } });
    twoAgents();
    expect(screen.getByText(warning)).toBeTruthy();
    expect(screen.getByText(/need a git repository/)).toBeTruthy();
  });

  it("one agent gets no warning, even unticked", () => {
    open(gitTree(true));
    fireEvent.click(box());
    expect(screen.queryByText(warning)).toBeNull();
  });

  it("the warning reads in German", () => {
    setLangForTests("de");
    try {
      open(gitTree(true));
      twoAgents("Ein Claude · Opus mehr");
      fireEvent.click(box("Jeder Agent in einem eigenen Worktree"));
      expect(screen.getByText(/selben Ordner/)).toBeTruthy();
    } finally {
      setLangForTests("en");
    }
  });
});

// ---------- road-to-a-swarm-judged-by-its-work 4.1, 4.7, 6.3 ----------

const noop = { open: vi.fn(), onNew: vi.fn(), onRemove: vi.fn() };
const allModes = (v: "advisory" | "unavailable") => ({ council: v, arena: v, panel: v });

describe("Swarms page › a mode is offered only when its command is there (4.1)", () => {
  it("a profile without the commands shows three unavailable modes with their reasons, and starts nothing", () => {
    const onCompare = vi.fn(async () => {});
    const sw = swarm();
    const reasons = { council: "no council command in this profile", arena: "no arena command in this profile", panel: "no panel command in this profile" };
    render(<SwarmsPage swarms={[sw]} modes={allModes("unavailable")} modeReasons={reasons} nowMs={0} onCompare={onCompare} {...noop} />);
    for (const name of ["Council", "Arena", "Panel"]) {
      const b = screen.getByRole("radio", { name }) as HTMLButtonElement;
      expect(b.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(b);
    }
    // The reason is text on the card, not only a tooltip.
    const list = screen.getByRole("list", { name: "Comparison modes" });
    for (const r of Object.values(reasons)) expect(within(list).getByText(new RegExp(r))).toBeTruthy();
    expect(within(list).getAllByText(/unavailable/i)).toHaveLength(3);
    const run = screen.getByRole("button", { name: /Compare with/ }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    fireEvent.click(run);
    expect(onCompare).not.toHaveBeenCalled();
  });

  it("available modes show advisory; the status read of the swarm wins over the list's", () => {
    const sw = schema2();
    const st = status({ modes: { council: "advisory", arena: "unavailable", panel: "advisory" }, modeReasons: { arena: "arena needs its command" } });
    render(<SwarmsPage swarms={[sw]} status={{ [sw.id]: st }} modes={allModes("advisory")} nowMs={0} onCompare={vi.fn()} {...noop} />);
    const list = screen.getByRole("list", { name: "Comparison modes" });
    expect(within(list).getAllByText("advisory")).toHaveLength(2);
    expect(within(list).getByText(/arena needs its command/)).toBeTruthy();
    expect((screen.getByRole("radio", { name: "Arena" })).getAttribute("aria-disabled")).toBe("true");
    expect((screen.getByRole("radio", { name: "Council" })).getAttribute("aria-disabled")).toBeNull();
  });

  it("an older CLI without modes offers all three, as before", () => {
    render(<SwarmsPage swarms={[swarm()]} nowMs={0} onCompare={vi.fn()} {...noop} />);
    for (const name of ["Council", "Arena", "Panel"]) expect(screen.getByRole("radio", { name }).getAttribute("aria-disabled")).toBeNull();
  });

  it("with the first mode unavailable the card opens on the first available one and runs it", async () => {
    const onCompare = vi.fn(async () => {});
    render(<SwarmsPage swarms={[swarm()]} modes={{ council: "unavailable", arena: "advisory", panel: "advisory" }} modeReasons={{ council: "none" }} nowMs={0} onCompare={onCompare} {...noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Compare with Arena" }));
    await waitFor(() => expect(onCompare).toHaveBeenCalledWith("sw-20261202-abc123", "arena", ""));
  });

  it("in German", () => {
    setLangForTests("de");
    try {
      render(<SwarmsPage swarms={[swarm()]} modes={allModes("unavailable")} modeReasons={{ council: "kein Befehl" }} nowMs={0} onCompare={vi.fn()} {...noop} />);
      const list = screen.getByRole("list", { name: "Vergleichsarten" });
      expect(within(list).getAllByText(/nicht verfügbar/)).toHaveLength(3);
    } finally {
      setLangForTests("en");
    }
  });
});

describe("Swarms page › Take this one (4.7)", () => {
  const sw = () => schema2({ members: [swarm().members[0]!, { ...swarm().members[0]!, tool: "codex", model: "", key: "codex/cx/2" }] });
  const st = (over: Partial<SwarmStatusJson> = {}) => status({ taken: null, members: [{ ...status().members[0]!, state: "done" }, { ...status().members[0]!, n: 2, tool: "codex", model: "", key: "codex/cx/2", state: "done" }], ...over });

  it("each started member has the button; it calls take with the 1-based number and marks that member", async () => {
    const onTake = vi.fn(async () => ({ lines: ["would end codex/cx/2"] }));
    const s = sw();
    render(<SwarmsPage swarms={[s]} status={{ [s.id]: st() }} nowMs={0} onCompare={vi.fn()} onTake={onTake} onEndOthers={vi.fn()} onOthersPlan={vi.fn()} {...noop} />);
    const buttons = screen.getAllByRole("button", { name: "Take this one" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]!);
    expect(onTake).toHaveBeenCalledWith(s.id, 2);
    await waitFor(() => expect(document.querySelector("[data-taken='true']")).toBeTruthy());
    const rows = Array.from(document.querySelectorAll("li[data-member-state]"));
    expect(rows[1]!.querySelector("[data-taken='true']")).toBeTruthy();
    expect(rows[0]!.querySelector("[data-taken='true']")).toBeNull();
    // The rest lines are in the confirmation.
    expect(screen.getByText("would end codex/cx/2")).toBeTruthy();
  });

  it("End the others asks first, then calls end keeping the member it shows; cancel calls nothing", async () => {
    const onEndOthers = vi.fn(async () => {});
    const onTake = vi.fn(async () => ({ lines: ["would end claude/work/1"] }));
    const s = sw();
    render(<SwarmsPage swarms={[s]} status={{ [s.id]: st() }} nowMs={0} onCompare={vi.fn()} onTake={onTake} onEndOthers={onEndOthers} onOthersPlan={vi.fn()} {...noop} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Take this one" })[1]!);
    await screen.findByText("would end claude/work/1");
    expect(onEndOthers).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByText("would end claude/work/1")).toBeNull();
    expect(onEndOthers).not.toHaveBeenCalled();
    // The offer stays reachable from the taken member's card, and confirming ends the rest.
    const again = vi.fn(async () => ({ lines: ["would end claude/work/1"] }));
    cleanup();
    render(<SwarmsPage swarms={[s]} status={{ [s.id]: st({ taken: { member: 2, at: "2026-12-07T10:00:00.000Z" } }) }} nowMs={0} onCompare={vi.fn()} onTake={onTake} onEndOthers={onEndOthers} onOthersPlan={again} {...noop} />);
    fireEvent.click(screen.getByRole("button", { name: "End the others" }));
    await screen.findByText("would end claude/work/1");
    expect(again).toHaveBeenCalledWith(s.id, 2);
    fireEvent.click(screen.getByRole("button", { name: "End the others" }));
    await waitFor(() => expect(onEndOthers).toHaveBeenCalledWith(s.id, 2));
  });

  it("the taken member is marked from the status read alone, so it survives a re-render", () => {
    const s = sw();
    const taken = { member: 1, at: "2026-12-07T10:00:00.000Z" };
    const { rerender } = render(<SwarmsPage swarms={[s]} status={{ [s.id]: st({ taken }) }} nowMs={0} onCompare={vi.fn()} onTake={vi.fn()} onEndOthers={vi.fn()} onOthersPlan={vi.fn()} {...noop} />);
    expect(document.querySelectorAll("[data-taken='true']")).toHaveLength(1);
    rerender(<SwarmsPage swarms={[{ ...s }]} status={{ [s.id]: st({ taken }) }} nowMs={1} onCompare={vi.fn()} onTake={vi.fn()} onEndOthers={vi.fn()} onOthersPlan={vi.fn()} {...noop} />);
    expect(document.querySelectorAll("[data-taken='true']")).toHaveLength(1);
    expect(document.querySelectorAll("li[data-member-state]")[0]!.querySelector("[data-taken='true']")).toBeTruthy();
  });

  it("an ended swarm keeps the mark from the stored taken and offers nothing more", () => {
    const s = { ...sw(), endedAt: "2026-12-07T11:00:00.000Z", taken: { member: 1, at: "2026-12-07T10:00:00.000Z" } };
    render(<SwarmsPage swarms={[s]} nowMs={0} onCompare={vi.fn()} onTake={vi.fn()} onEndOthers={vi.fn()} onOthersPlan={vi.fn()} {...noop} />);
    expect(document.querySelectorAll("[data-taken='true']")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Take this one" })).toBeNull();
    expect(screen.queryByRole("button", { name: "End the others" })).toBeNull();
  });

  it("an older CLI (status without `taken`) shows no Take button", () => {
    const s = sw();
    const { taken: _t, ...old } = st();
    render(<SwarmsPage swarms={[s]} status={{ [s.id]: old as SwarmStatusJson }} nowMs={0} onCompare={vi.fn()} onTake={vi.fn()} onEndOthers={vi.fn()} onOthersPlan={vi.fn()} {...noop} />);
    expect(screen.queryByRole("button", { name: "Take this one" })).toBeNull();
  });

  it("the slot wires take, plan and end --keep N with the member shown, and a failure is a toast", async () => {
    const s = sw();
    const read = vi.fn(async () => ({ hostable: true, swarms: [s] }));
    const statusRead = vi.fn(async () => st());
    const take = vi.fn(async () => ({ id: s.id, taken: { member: 1, at: "x" }, rest: ["would end codex/cx/2"] }));
    const end = vi.fn(async () => ({ ended: [], removed: [], kept: [], plan: ["would end codex/cx/2"] }));
    const toast = vi.fn();
    render(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => true} toast={toast} read={read as never} status={statusRead} take={take as never} end={end as never} timeline={async () => ({ events: [] })} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Take this one" }))[0]!);
    expect(take).toHaveBeenCalledWith(s.id, 1);
    await screen.findByText("would end codex/cx/2");
    fireEvent.click(screen.getByRole("button", { name: "End the others" }));
    await waitFor(() => expect(end).toHaveBeenCalledWith(s.id, true, 1));
    take.mockRejectedValueOnce(new Error("member 2 has not started"));
    // Member 1 is the taken one now, so the only button left is member 2's.
    fireEvent.click(await screen.findByRole("button", { name: "Take this one" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ tone: "alert", text: expect.stringContaining("member 2 has not started") }));
  });

  it("in German", () => {
    setLangForTests("de");
    try {
      const s = sw();
      render(<SwarmsPage swarms={[s]} status={{ [s.id]: st({ taken: { member: 1, at: "x" } }) }} nowMs={0} onCompare={vi.fn()} onTake={vi.fn()} onEndOthers={vi.fn()} onOthersPlan={vi.fn()} {...noop} />);
      expect(screen.getByRole("button", { name: "Die anderen beenden" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Den nehmen" })).toBeTruthy();
    } finally {
      setLangForTests("en");
    }
  });
});

describe("New swarm › saved line-ups (6.3)", () => {
  const lineup = { name: "Cheap trio", shape: "compete" as const, mode: "arena" as const, members: [{ tool: "claude" as const, model: "opus", effort: "max" }, { tool: "codex" as const, model: "gpt-5", effort: "low" }, { tool: "codex" as const, model: "gpt-5", effort: "low" }] };
  const open = (over: { read?: () => Promise<unknown>; save?: ReturnType<typeof vi.fn>; remove?: ReturnType<typeof vi.fn> } = {}) => {
    const lineups = { read: (over.read ?? (async () => [lineup])) as never, save: (over.save ?? vi.fn(async () => {})) as never, remove: (over.remove ?? vi.fn(async () => {})) as never };
    const onStart = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart, lineups }} initialMode="swarm" />);
    return { lineups, onStart };
  };

  it("picking a line-up fills the agents, their thinking and the comparison mode", async () => {
    const { onStart } = open();
    fireEvent.click(await screen.findByRole("button", { name: "Use Cheap trio" }));
    expect((screen.getByRole("checkbox", { name: "Claude · Opus" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Codex · GPT-5" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("2", { selector: "span.font-ac-mono" })).toBeTruthy();
    expect(within(screen.getByRole("radiogroup", { name: "Thinking · Claude" })).getByRole("radio", { name: "Max" }).getAttribute("aria-checked")).toBe("true");
    expect(within(screen.getByRole("radiogroup", { name: "Thinking · Codex" })).getByRole("radio", { name: "Low" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Arena" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "go" } });
    fireEvent.click(screen.getByRole("button", { name: /Start swarm \(3\)/ }));
    // Review 6: the line-up's comparison mode reaches the start, so the swarm's card opens on it.
    expect(onStart.mock.calls[0]![0].compare).toBe("arena");
    expect(onStart.mock.calls[0]![0].members).toEqual([{ tool: "claude", model: "opus", effort: "max" }, { tool: "codex", model: "gpt-5", effort: "low" }, { tool: "codex", model: "gpt-5", effort: "low" }]);
  });

  it("a gone model is shown as gone and is not silently substituted", async () => {
    const gone = { ...lineup, members: [{ tool: "claude" as const, model: "opus", effort: "high" }, { tool: "claude" as const, model: "fable-9", effort: "high" }, { tool: "codex" as const, model: "", effort: "" }] };
    open({ read: async () => [gone] });
    const item = (await screen.findByRole("button", { name: "Use Cheap trio" })).closest("li") as HTMLElement;
    const marks = item.querySelectorAll("[data-gone='true']");
    expect(marks).toHaveLength(1);
    expect(marks[0]!.textContent).toMatch(/fable-9/);
    expect(marks[0]!.textContent).toMatch(/gone/i);
    fireEvent.click(within(item).getByRole("button", { name: "Use Cheap trio" }));
    // The gone agent is left out and the note says so; the default Codex (empty model) is never gone.
    expect(screen.getByRole("status").textContent).toMatch(/fable-9/);
    expect((screen.getByRole("checkbox", { name: "Claude · Opus" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Codex · default" }) as HTMLInputElement).checked).toBe(true);
    expect(document.querySelectorAll("[data-swarm-option] [data-gone]").length).toBe(0);
    expect((screen.getByRole("button", { name: /Start swarm/ }) as HTMLButtonElement).textContent).toMatch(/\(2\)/);
  });

  it("saves the current agents and mode under a name of at most 40 characters on one line, and never the message", async () => {
    const save = vi.fn(async () => {});
    open({ save, read: async () => [] });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Codex · GPT-5" }));
    fireEvent.click(screen.getByRole("radio", { name: "Panel" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "SECRET TASK TEXT" } });
    const name = screen.getByRole("textbox", { name: "Line-up name" }) as HTMLInputElement;
    expect(name.maxLength).toBe(40);
    fireEvent.change(name, { target: { value: "  two\nlines  " } });
    expect(name.value).not.toMatch(/\n/);
    fireEvent.change(name, { target: { value: "  Cheap duo  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save as line-up" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledWith({ name: "Cheap duo", members: [{ tool: "claude", model: "opus", effort: "high" }, { tool: "codex", model: "gpt-5", effort: "high" }], mode: "panel" });
    expect(JSON.stringify(save.mock.calls)).not.toMatch(/SECRET/);
  });

  it("Save is off without a name and for one the CLI would read as a flag", async () => {
    open({ read: async () => [] });
    await screen.findByRole("textbox", { name: "Line-up name" });
    const save = screen.getByRole("button", { name: "Save as line-up" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Line-up name" }), { target: { value: "-x" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Line-up name" }), { target: { value: "x-" } });
    expect(save.disabled).toBe(false);
  });

  it("removing asks first; confirming removes by name, keeping removes nothing", async () => {
    const remove = vi.fn(async () => {});
    open({ remove });
    fireEvent.click(await screen.findByRole("button", { name: "Remove Cheap trio" }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove Cheap trio" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove line-up" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("Cheap trio"));
  });

  it("a CLI without line-ups or a failed read shows no section and no error", async () => {
    const { CliLacksCommand } = await import("../ipc.js");
    open({ read: async () => { throw new CliLacksCommand("swarm lineup list"); } });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Line-up name" })).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    open({ read: async () => { throw new Error("boom"); } });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Line-up name" })).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("without a lineups handler the dialog has no line-up section", () => {
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: vi.fn() }} initialMode="swarm" />);
    expect(screen.queryByRole("textbox", { name: "Line-up name" })).toBeNull();
  });

  it("in German", async () => {
    setLangForTests("de");
    try {
      open();
      expect(await screen.findByRole("button", { name: "Cheap trio verwenden" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Als Aufstellung speichern" })).toBeTruthy();
    } finally {
      setLangForTests("en");
    }
  });
});

describe("swarm commands reach the CLI as the allowlist takes them", () => {
  it("take, end --keep N and the line-up commands are allowed shapes; a name that starts like a flag is not", () => {
    expect(isAllowed("main", ["swarm", "take", "sw-20261202-abc123", "2", "--json"])).toBe(true);
    expect(isAllowed("main", ["swarm", "end", "sw-20261202-abc123", "--yes", "--keep", "2", "--json"])).toBe(true);
    expect(isAllowed("main", ["swarm", "lineup", "save", "--name", "Cheap trio", "--members", "claude:opus@max,codex", "--mode", "arena", "--json"])).toBe(true);
    expect(isAllowed("main", ["swarm", "lineup", "save", "--name", "-flag", "--members", "codex", "--mode", "arena", "--json"])).toBe(false);
  });
});

// ---------- independent review of 1.7 / 4.1 / 4.7 / 6.3 ----------

describe("swarm review fixes", () => {
  it("6: a swarm started with a comparison mode opens its card on that mode; an unavailable one falls back to the first available", () => {
    render(<SwarmsPage swarms={[swarm({ compare: "panel" })]} nowMs={0} onCompare={vi.fn()} {...noop} />);
    expect(screen.getByRole("button", { name: "Compare with Panel" })).toBeTruthy();
    cleanup();
    render(<SwarmsPage swarms={[swarm({ compare: "panel" })]} modes={{ council: "advisory", arena: "advisory", panel: "unavailable" }} nowMs={0} onCompare={vi.fn()} {...noop} />);
    expect(screen.getByRole("button", { name: "Compare with Council" })).toBeTruthy();
  });

  it("6: without a line-up nothing is sent as the comparison mode; picking one in the section is", () => {
    const onStart = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart }} initialMode="swarm" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "go" } });
    fireEvent.click(screen.getByRole("button", { name: /Start swarm/ }));
    expect(onStart.mock.calls[0]![0].compare).toBeUndefined();
  });

  it("8: a line-up whose agents of one tool saved different thinking says which level they all run at now", async () => {
    const mixed = { name: "Split", shape: "compete" as const, mode: "council" as const, members: [{ tool: "claude" as const, model: "opus", effort: "high" }, { tool: "claude" as const, model: "opus", effort: "low" }] };
    const lineups = { read: async () => [mixed], save: vi.fn(async () => {}), remove: vi.fn(async () => {}) };
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: vi.fn(), lineups }} initialMode="swarm" />);
    fireEvent.click(await screen.findByRole("button", { name: "Use Split" }));
    const note = screen.getByRole("status").textContent ?? "";
    expect(note).toMatch(/Claude/);
    expect(note).toMatch(/High/);
    expect(note).toMatch(/Low/);
  });

  it("8: one thinking level per tool says nothing", async () => {
    const same = { name: "Same", shape: "compete" as const, mode: "council" as const, members: [{ tool: "claude" as const, model: "opus", effort: "high" }, { tool: "claude" as const, model: "sonnet", effort: "high" }] };
    const lineups = { read: async () => [same], save: vi.fn(async () => {}), remove: vi.fn(async () => {}) };
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart: vi.fn(), lineups }} initialMode="swarm" />);
    fireEvent.click(await screen.findByRole("button", { name: "Use Same" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("9: a mode's reason and the plan of ending the others read in German, with keys, paths and files as they are", async () => {
    setLangForTests("de");
    try {
      const missing = { arena: { code: "missing-file" as const, tool: "claude" as const, account: "work", file: "commands/arena.md" }, council: { code: "no-account" as const, tool: "codex" as const } };
      const s = schema2({ members: [swarm().members[0]!, { ...swarm().members[0]!, tool: "codex", model: "", key: "codex/cx/2" }] });
      const st = status({ taken: null, modes: { council: "unavailable", arena: "unavailable", panel: "advisory" }, modeReasons: { arena: "the claude profile work has no commands/arena.md", council: "no codex account to run the comparison on" }, modeMissing: missing, members: [{ ...status().members[0]!, state: "done" }, { ...status().members[0]!, n: 2, tool: "codex", model: "", key: "codex/cx/2", state: "done" }] });
      const onTake = vi.fn(async () => ({ lines: ["would end codex/cx/2", "would remove its bundle /b/1"], steps: { end: ["codex/cx/2"], remove: ["/repo.worktrees/codex-2"], bundle: "/b/1" } }));
      render(<SwarmsPage swarms={[s]} status={{ [s.id]: st }} nowMs={0} onCompare={vi.fn()} onTake={onTake} onEndOthers={vi.fn()} onOthersPlan={vi.fn()} {...noop} />);
      const list = screen.getByRole("list", { name: "Vergleichsarten" });
      expect(within(list).queryByText(/has no/)).toBeNull();
      expect(within(list).getByText(/work/).textContent).toMatch(/commands\/arena\.md/);
      expect(within(list).getByText(/Codex-Konto/)).toBeTruthy();
      fireEvent.click(screen.getAllByRole("button", { name: "Den nehmen" })[0]!);
      await screen.findByText(/codex\/cx\/2/);
      const plan = screen.getByRole("group", { name: /beim Beenden der anderen/ });
      expect(plan.textContent).not.toMatch(/would/);
      expect(plan.textContent).toMatch(/Sitzung codex\/cx\/2 beenden/);
      expect(plan.textContent).toMatch(/\/repo\.worktrees\/codex-2/);
      expect(plan.textContent).toMatch(/\/b\/1/);
    } finally {
      setLangForTests("en");
    }
  });

  it("9: an older CLI without the structured fields shows its own lines and reasons as they are", async () => {
    const s = schema2({ members: [swarm().members[0]!, { ...swarm().members[0]!, tool: "codex", model: "", key: "codex/cx/2" }] });
    const st = status({ taken: null, modes: { council: "advisory", arena: "unavailable", panel: "advisory" }, modeReasons: { arena: "old reason text" }, members: [{ ...status().members[0]!, state: "done" }, { ...status().members[0]!, n: 2, tool: "codex", model: "", key: "codex/cx/2", state: "done" }] });
    render(<SwarmsPage swarms={[s]} status={{ [s.id]: st }} nowMs={0} onCompare={vi.fn()} onTake={vi.fn(async () => ({ lines: ["would end codex/cx/2"] }))} onEndOthers={vi.fn()} onOthersPlan={vi.fn()} {...noop} />);
    expect(within(screen.getByRole("list", { name: "Comparison modes" })).getByText("old reason text")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Take this one" })[0]!);
    expect(await screen.findByText("would end codex/cx/2")).toBeTruthy();
  });
});

// ---------- second review round ----------

describe("swarm review fixes, round 2", () => {
  const sw = () => schema2({ members: [swarm().members[0]!, { ...swarm().members[0]!, tool: "codex", model: "", key: "codex/cx/2" }] });
  const st = (over: Partial<SwarmStatusJson> = {}) => status({ taken: null, members: [{ ...status().members[0]!, state: "done" }, { ...status().members[0]!, n: 2, tool: "codex", model: "", key: "codex/cx/2", state: "done" }], ...over });
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };

  it("2: a preview that answers an older request is dropped, and confirming ends keeping the member the shown preview is for", async () => {
    const d1 = deferred<{ lines: string[] }>();
    const d2 = deferred<{ lines: string[] }>();
    const onTake = vi.fn((_id: string, n: number) => (n === 1 ? d1.promise : d2.promise));
    const onEndOthers = vi.fn(async () => {});
    const s = sw();
    render(<SwarmsPage swarms={[s]} status={{ [s.id]: st() }} nowMs={0} onCompare={vi.fn()} onTake={onTake} onEndOthers={onEndOthers} onOthersPlan={vi.fn()} {...noop} />);
    const [one, two] = screen.getAllByRole("button", { name: "Take this one" });
    fireEvent.click(one!);
    fireEvent.click(two!);
    await act(async () => d2.resolve({ lines: ["plan keeping 2"] }));
    await act(async () => d1.resolve({ lines: ["plan keeping 1"] }));
    expect(screen.getByText("plan keeping 2")).toBeTruthy();
    expect(screen.queryByText("plan keeping 1")).toBeNull();
    fireEvent.click(within(screen.getByRole("group", { name: /Ending the others/ })).getByRole("button", { name: "End the others" }));
    await waitFor(() => expect(onEndOthers).toHaveBeenCalledWith(s.id, 2));
  });

  it("2: a preview read for member 2 keeps sending 2 when the poll moves the mark meanwhile; the CLI then refuses it as stale", async () => {
    const onEndOthers = vi.fn(async () => {});
    const s = sw();
    const at = "2026-12-07T10:00:00.000Z";
    const { rerender } = render(<SwarmsPage swarms={[s]} status={{ [s.id]: st({ taken: { member: 2, at } }) }} nowMs={0} onCompare={vi.fn()} onTake={vi.fn()} onEndOthers={onEndOthers} onOthersPlan={vi.fn(async () => ({ lines: ["plan keeping 2"] }))} {...noop} />);
    fireEvent.click(screen.getByRole("button", { name: "End the others" }));
    await screen.findByText("plan keeping 2");
    rerender(<SwarmsPage swarms={[s]} status={{ [s.id]: st({ taken: { member: 1, at: "2026-12-07T11:00:00.000Z" } }) }} nowMs={0} onCompare={vi.fn()} onTake={vi.fn()} onEndOthers={onEndOthers} onOthersPlan={vi.fn()} {...noop} />);
    fireEvent.click(within(screen.getByRole("group", { name: /Ending the others/ })).getByRole("button", { name: "End the others" }));
    await waitFor(() => expect(onEndOthers).toHaveBeenCalledWith(s.id, 2));
  });

  it("3: after a take here, a newer take read from the CLI wins the mark; an older one does not", async () => {
    const s = sw();
    const onTake = vi.fn(async () => ({ lines: [], taken: { member: 1, at: "2026-12-07T10:00:00.000Z" } }));
    const page = (taken: { member: number; at: string } | null) => <SwarmsPage swarms={[s]} status={{ [s.id]: st({ taken }) }} nowMs={0} onCompare={vi.fn()} onTake={onTake} onEndOthers={vi.fn()} onOthersPlan={vi.fn()} {...noop} />;
    const { rerender } = render(page(null));
    fireEvent.click(screen.getAllByRole("button", { name: "Take this one" })[0]!);
    await waitFor(() => expect(document.querySelectorAll("li[data-member-state]")[0]!.querySelector("[data-taken='true']")).toBeTruthy());
    rerender(page({ member: 2, at: "2026-12-07T09:00:00.000Z" }));
    expect(document.querySelectorAll("li[data-member-state]")[0]!.querySelector("[data-taken='true']")).toBeTruthy();
    rerender(page({ member: 2, at: "2026-12-07T11:00:00.000Z" }));
    expect(document.querySelectorAll("li[data-member-state]")[1]!.querySelector("[data-taken='true']")).toBeTruthy();
    expect(document.querySelectorAll("[data-taken='true']")).toHaveLength(1);
  });

  const openLineup = (members: { tool: "claude" | "codex"; model: string; effort: string }[]) => {
    const l = { name: "L", shape: "compete" as const, mode: "council" as const, members };
    const onStart = vi.fn();
    render(<NewSessionDialog initial={plan} facts={facts()} onStart={vi.fn()} onClose={vi.fn()} swarm={{ onStart, lineups: { read: async () => [l], save: vi.fn(async () => {}), remove: vi.fn(async () => {}) } }} initialMode="swarm" />);
    return onStart;
  };

  it("4: an empty saved thinking level sets the tool back to its default", async () => {
    const onStart = openLineup([{ tool: "claude", model: "opus", effort: "" }]);
    fireEvent.click(await screen.findByRole("button", { name: "Use L" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "go" } });
    fireEvent.click(screen.getByRole("button", { name: /Start swarm/ }));
    expect(onStart.mock.calls[0]![0].members).toEqual([{ tool: "claude", model: "opus", effort: "" }]);
  });

  it("4: a saved level the dialog does not offer is said on screen, naming the level kept", async () => {
    openLineup([{ tool: "claude", model: "opus", effort: "ultra" }]);
    fireEvent.click(await screen.findByRole("button", { name: "Use L" }));
    const note = screen.getByRole("status").textContent ?? "";
    expect(note).toMatch(/Claude/);
    expect(note).toMatch(/Ultra/);
    expect(note).toMatch(/High/);
  });

  it("6: a tree that stayed after End the others is named with its reason, the path as it is", async () => {
    const s = sw();
    const toast = vi.fn();
    const end = vi.fn(async () => ({ ended: ["codex/cx/2"], removed: [], kept: [{ path: "/repo.worktrees/codex-2", reason: "has uncommitted changes" }], plan: [] }));
    render(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => true} toast={toast} read={vi.fn(async () => ({ hostable: true, swarms: [s] })) as never} status={vi.fn(async () => st({ taken: { member: 1, at: "x" } }))} take={vi.fn() as never} end={end as never} timeline={async () => ({ events: [] })} />);
    fireEvent.click(await screen.findByRole("button", { name: "End the others" }));
    fireEvent.click(within(await screen.findByRole("group", { name: /Ending the others/ })).getByRole("button", { name: "End the others" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringMatching(/\/repo\.worktrees\/codex-2.*has uncommitted changes/) })));
  });

  it("9: the CLI's stale-keep and not-taken refusals are worded here, in German too; other errors keep their text", async () => {
    const s = sw();
    const toast = vi.fn();
    const end = vi.fn(async (_id: string, yes: boolean) => {
      if (!yes) return { ended: [], removed: [], kept: [], plan: ["would end codex/cx/2"] };
      throw new Error("error: keep-stale: member 1 is not the taken one: member 2 is (taken again since?). Nothing was ended");
    });
    setLangForTests("de");
    try {
      render(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => true} toast={toast} read={vi.fn(async () => ({ hostable: true, swarms: [s] })) as never} status={vi.fn(async () => st({ taken: { member: 1, at: "x" } }))} take={vi.fn() as never} end={end as never} timeline={async () => ({ events: [] })} />);
      fireEvent.click(await screen.findByRole("button", { name: "Die anderen beenden" }));
      fireEvent.click(within(await screen.findByRole("group", { name: /beim Beenden der anderen/ })).getByRole("button", { name: "Die anderen beenden" }));
      await waitFor(() => expect(toast).toHaveBeenCalled());
      const text = toast.mock.calls.at(-1)![0].text as string;
      expect(text).not.toMatch(/taken again/);
      expect(text).toMatch(/inzwischen/i);
    } finally {
      setLangForTests("en");
    }
  });
});

describe("Swarms page › a member held by the machine", () => {
  const held = (over: Partial<SwarmStatusJson["members"][number]> = {}): SwarmStatusJson => ({
    ...status(),
    members: [{ n: 1, tool: "claude", model: "opus", effort: "high", account: "work", key: null, cwd: null, state: "waiting", why: "held", change: "unavailable", label: null, waitReason: "memory-low", waitingSince: "2026-12-10T10:00:00Z", ...over }],
    gate: { ready: false, waiting: [{ n: 1, state: "waiting" }] },
  });
  const renderHeld = (st: SwarmStatusJson, onStartAnyway = vi.fn().mockResolvedValue(undefined)) => {
    render(<SwarmsPage swarms={[swarm({ members: [swarm().members[0]!] })]} status={{ [swarm().id]: st }} nowMs={Date.parse("2026-12-10T10:12:00Z")} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} onStartAnyway={onStartAnyway} />);
    return onStartAnyway;
  };

  it("shows Waiting with the reason and how long it has waited", () => {
    renderHeld(held());
    const row = document.querySelector("[data-swarm] li[data-member-state='waiting']")!;
    expect(row.textContent).toContain("Waiting · the machine is short on memory · 12m");
  });

  it("words an unknown reason code generically", () => {
    renderHeld(held({ waitReason: "brand-new-code" }));
    expect(document.querySelector("li[data-member-state='waiting']")!.textContent).toContain("waiting for room on this machine");
  });

  it("leaves the time out when the CLI gave no waitingSince", () => {
    const { waitingSince: _w, ...rest } = held().members[0]!;
    renderHeld({ ...held(), members: [rest] });
    expect(document.querySelector("li[data-member-state='waiting']")!.textContent).toContain("Waiting · the machine is short on memory");
    expect(document.querySelector("li[data-member-state='waiting']")!.textContent).not.toMatch(/\d+m/);
  });

  it("Start anyway starts that member by its 1-based number", async () => {
    const onStartAnyway = renderHeld(held());
    fireEvent.click(screen.getByRole("button", { name: "Start anyway" }));
    await waitFor(() => expect(onStartAnyway).toHaveBeenCalledWith(swarm().id, 1));
  });

  it("has no Start anyway for a member that is not waiting", () => {
    renderHeld(held({ state: "working" }));
    expect(screen.queryByRole("button", { name: "Start anyway" })).toBeNull();
  });

  it("is German", () => {
    setLangForTests("de");
    try {
      renderHeld(held());
      expect(document.querySelector("li[data-member-state='waiting']")!.textContent).toContain("Wartet · dem Rechner geht der Arbeitsspeicher aus · 12m");
      expect(screen.getByRole("button", { name: "Trotzdem starten" })).toBeTruthy();
    } finally {
      setLangForTests("en");
    }
  });
});

describe("Swarms page › a held member without a live read (review 12)", () => {
  const stored = swarm({ members: [{ tool: "claude", model: "opus", effort: "high", account: "work", state: "failed", error: "x" }, { tool: "claude", model: "", effort: "", account: "work", state: "waiting", waitReason: "memory-low", waitingSince: "2026-12-10T10:00:00Z" }] });

  it("draws the stored waiting member as Waiting with its reason and time, and offers Start anyway", async () => {
    const onStartAnyway = vi.fn().mockResolvedValue(undefined);
    render(<SwarmsPage swarms={[stored]} status={{}} nowMs={Date.parse("2026-12-10T10:12:00Z")} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} onStartAnyway={onStartAnyway} />);
    const row = document.querySelector("[data-swarm] li[data-member-state='waiting']")!;
    expect(row.textContent).toContain("Waiting · the machine is short on memory · 12m");
    expect(row.textContent).not.toContain("Planned");
    fireEvent.click(screen.getByRole("button", { name: "Start anyway" }));
    await waitFor(() => expect(onStartAnyway).toHaveBeenCalledWith(stored.id, 2));
  });

  it("reads the status of a swarm whose only live members wait", async () => {
    const status = vi.fn(async () => { throw new Error("busy"); });
    render(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => false} toast={vi.fn()} read={vi.fn(async () => ({ hostable: true, swarms: [stored] })) as never} status={status as never} timeline={async () => ({ events: [] })} />);
    await waitFor(() => expect(status).toHaveBeenCalledWith(stored.id));
  });

  it("words the waits the CLI adds itself, in English and German", () => {
    for (const [code, en, de] of [["interrupted", "its swarm's start was interrupted", "der Start seines Schwarms wurde unterbrochen"], ["task-unread", "its task cannot be read yet", "seine Aufgabe ist noch nicht lesbar"]] as const) {
      cleanup();
      render(<SwarmsPage swarms={[swarm({ members: [{ ...stored.members[1]!, waitReason: code }] })]} status={{}} nowMs={Date.parse("2026-12-10T10:12:00Z")} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
      expect(document.querySelector("li[data-member-state='waiting']")!.textContent).toContain(en);
      setLangForTests("de");
      try {
        cleanup();
        render(<SwarmsPage swarms={[swarm({ members: [{ ...stored.members[1]!, waitReason: code }] })]} status={{}} nowMs={Date.parse("2026-12-10T10:12:00Z")} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
        expect(document.querySelector("li[data-member-state='waiting']")!.textContent).toContain(de);
      } finally {
        setLangForTests("en");
      }
    }
  });
});

describe("Swarm target and roles", () => {
  const withTarget = (confirmed?: true): SwarmJson => {
    const base = swarm();
    return { ...base, target: { origin: "https://shop.example.com", path: "/checkout", host: "shop.example.com:443", class: "production", ...(confirmed ? { confirmed } : {}) }, members: [{ ...base.members[0]!, role: "checkout flow" }, base.members[1]!] };
  };
  const show = (sw: SwarmJson) => render(<SwarmsPage swarms={[sw]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);

  it("shows the target, its class, whether you confirmed it, and each member's role", () => {
    show(withTarget(true));
    const line = document.querySelector("[data-swarm-target]")!;
    expect(line.textContent).toContain("https://shop.example.com/checkout");
    expect(line.textContent).toContain("Production");
    expect(line.textContent).toContain("confirmed by you");
    expect(screen.getByText("checkout flow")).toBeTruthy();
  });

  it("omits the confirmed note when not confirmed, and the line when there is no target", () => {
    const { unmount } = show({ ...withTarget(), target: { origin: "http://localhost:3000", path: "", host: "localhost:3000", class: "local" } });
    expect(document.querySelector("[data-swarm-target]")!.textContent).not.toContain("confirmed by you");
    unmount();
    show(swarm());
    expect(document.querySelector("[data-swarm-target]")).toBeNull();
  });

  it("speaks German too", () => {
    setLangForTests("de");
    try {
      show(withTarget(true));
      expect(document.querySelector("[data-swarm-target]")!.textContent).toContain("von dir bestätigt");
    } finally {
      setLangForTests("en");
    }
  });
});

describe("Swarms page › whose family judged (4.5)", () => {
  const judged = (judgeFamily: "outside" | "competed" | undefined, everyFamilyCompeted?: boolean) =>
    swarm({ ...(everyFamilyCompeted !== undefined ? { everyFamilyCompeted } : {}), evaluations: [{ mode: "council", at: "2026-12-02T10:30:00Z", key: "claude/work/9", ...(judgeFamily ? { judgeFamily } : {}) }] });

  it("says the judge's family also competed; with every family in the swarm it says that instead; an outside judge or an older CLI says nothing", () => {
    const { rerender } = render(<SwarmsPage swarms={[judged("competed", false)]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    const line = screen.getByText("The judge's family also competed");
    expect(line.className).toMatch(/text-\[11px\]/);
    expect(screen.queryByText("Every family competed")).toBeNull();
    rerender(<SwarmsPage swarms={[judged("competed", true)]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText("Every family competed")).toBeTruthy();
    expect(screen.queryByText("The judge's family also competed")).toBeNull();
    rerender(<SwarmsPage swarms={[judged("outside", false)]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.queryByText(/competed/)).toBeNull();
    rerender(<SwarmsPage swarms={[judged(undefined)]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.queryByText(/competed/)).toBeNull();
  });

  it("in German", () => {
    setLangForTests("de");
    try {
      const { rerender } = render(<SwarmsPage swarms={[judged("competed", false)]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
      expect(screen.getByText("Die Familie des Richters war auch im Wettbewerb")).toBeTruthy();
      rerender(<SwarmsPage swarms={[judged("competed", true)]} nowMs={0} open={vi.fn()} onNew={vi.fn()} onCompare={vi.fn()} onRemove={vi.fn()} />);
      expect(screen.getByText("Jede Familie war im Wettbewerb")).toBeTruthy();
    } finally {
      setLangForTests("en");
    }
  });
});
