import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { carryPlan, carryPrepare } = vi.hoisted(() => ({ carryPlan: vi.fn(), carryPrepare: vi.fn() }));
vi.mock("../ipc.js", async (orig) => ({ ...(await orig<typeof import("../ipc.js")>()), carryPlan, carryPrepare }));

import { ClearDialog, ClearDialogHost, stepWords, tokensLine, type PlanState } from "./clear-dialog.js";
import { ContextChip, contextOffers } from "./context-chip.js";
import { closeClearDialog, forgetChats, publishChat, requestClearDialog, type ChatHandle } from "./clear-context.js";
import type { CarryPlan } from "../ipc.js";

const KEY = "claude/work/s1";
const plan = (over: Partial<CarryPlan> = {}): PlanState => ({
  state: "ready",
  plan: {
    ladder: [
      { kind: "handoff", available: true, reason: "agent-config writes the handoff" },
      { kind: "note", available: true, reason: "the agent writes a note", cost: "one more turn" },
      { kind: "none", available: true, reason: "nothing is carried" },
    ],
    chosen: "handoff",
    pins: [],
    budget: { tokens: 4000, used: 0 },
    ...over,
  },
});
const cold = { state: "cold" as const, ttl: null, lastResponseAt: "2026-12-06T10:00:00Z", expiresAt: null, resendTokens: 182_000, source: "transcript" as const };
const facts = { contextPct: 72, contextTokens: 720_000, windowTokens: 1_000_000, cache: cold };
const idle = { turn: false, approval: false, question: false, queued: 0, subagents: 0 };
const handle = (work = idle, ready = true): ChatHandle & { sent: object[] } => {
  const sent: object[] = [];
  return { ready, work, command: (c) => void sent.push(c), sent };
};

beforeEach(() => {
  carryPlan.mockReset();
  carryPrepare.mockReset();
  carryPrepare.mockImplementation(async (_k: string, kind: string) => ({ kind }));
});
afterEach(() => {
  cleanup();
  forgetChats();
  closeClearDialog();
});

describe("the Clear context dialog (3.3)", () => {
  it("names what stays, what goes and what is carried, with the ladder's reasons, the handoff chosen", () => {
    render(<ClearDialog facts={facts} plan={plan()} onConfirm={() => {}} onClose={() => {}} />);
    expect(screen.getByRole("dialog", { name: "Clear context" })).toBeTruthy();
    expect(document.querySelector("[data-clear-stays]")!.textContent).toMatch(/window.*history.*name.*tree.*pins/);
    expect(document.querySelector("[data-clear-goes]")!.textContent).toMatch(/memory of this chat/);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual([expect.stringContaining("agent-config writes the handoff"), expect.stringContaining("one more turn")]);
    expect(radios[0]!.getAttribute("aria-checked")).toBe("true");
  });

  it("confirms with the chosen rung; picking the note changes it; 'Clear without carry-over' is one tick", () => {
    const onConfirm = vi.fn();
    render(<ClearDialog facts={facts} plan={plan()} onConfirm={onConfirm} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear context" }));
    expect(onConfirm).toHaveBeenLastCalledWith("handoff");
    fireEvent.click(screen.getAllByRole("radio")[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Clear context" }));
    expect(onConfirm).toHaveBeenLastCalledWith("note");
    fireEvent.click(screen.getByRole("checkbox", { name: "Clear without carry-over" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear context" }));
    expect(onConfirm).toHaveBeenLastCalledWith("none");
  });

  it("an unavailable rung is shown with its reason and cannot be picked; the next available one is the default", () => {
    const p = plan({ ladder: [{ kind: "handoff", available: false, reason: "agent-config is not installed" }, { kind: "note", available: true, reason: "the agent writes a note", cost: "one more turn" }, { kind: "none", available: true, reason: "-" }], chosen: "note" });
    const onConfirm = vi.fn();
    render(<ClearDialog facts={facts} plan={p} onConfirm={onConfirm} onClose={() => {}} />);
    const [handoff, note] = screen.getAllByRole("radio");
    expect(handoff!.getAttribute("aria-disabled")).toBe("true");
    expect(handoff!.textContent).toContain("agent-config is not installed");
    expect(note!.getAttribute("aria-checked")).toBe("true");
    // AC6: without agent-config the dialog says the agent writes the note.
    expect(screen.getByText(/the agent writes the note itself/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear context" }));
    expect(onConfirm).toHaveBeenCalledWith("note");
  });

  it("a Codex chat's handoff rung says, in the window's language, why the note carries instead", () => {
    const r = stepWords({ kind: "handoff", available: false, code: "handoff.unprobed", reason: "agent-config's handoff is not known to reach a new Codex thread the window starts; the note carries instead" } as never);
    expect(r.reason).toBe("agent-config's handoff is not yet known to reach a new Codex thread, so the agent writes the note");
  });

  it("pins: the count with its token budget, and the ones that do not fit are named, never dropped silently", () => {
    const p = plan({ budget: { tokens: 1000, used: 600 }, pins: [{ id: "a", key: KEY, tokens: 600 }, { id: "b", key: KEY, tokens: 700 }] });
    render(<ClearDialog facts={facts} plan={p} onConfirm={() => {}} onClose={() => {}} />);
    const box = document.querySelector("[data-clear-pins]")!;
    expect(box.textContent).toContain("1 pinned · 600 of 1,000 tokens");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("1 pin does not fit and is not carried");
    expect(alert.textContent).toContain("700 tokens");
  });

  it("each excluded pin is named by its label and why: over the budget, or gone from the transcript (review 16)", () => {
    const p = plan({ budget: { tokens: 1000, used: 0 }, pins: [{ id: "a", key: KEY, tokens: 700, label: "keep the API stable" }, { id: "b", key: KEY, tokens: 700, label: "use pnpm" }, { id: "c", key: KEY, tokens: 0, missing: true, label: "an old decision" }] });
    render(<ClearDialog facts={facts} plan={p} onConfirm={() => {}} onClose={() => {}} />);
    const alert = screen.getByRole("alert").textContent!;
    expect(alert).toContain("use pnpm");
    expect(alert).toContain("700 tokens, over the budget");
    expect(alert).toContain("an old decision");
    expect(alert).toContain("no longer in the transcript");
    expect(document.querySelector("[data-clear-pins]")!.textContent).toContain("1 pinned");
  });

  it("the ladder is worded by its code in the current language; an unknown code shows the CLI's English reason (review 15a)", async () => {
    const { setLanguagePref } = await import("../i18n/index.js");
    const p = plan({ ladder: [{ kind: "handoff", available: false, reason: "agent-config is not installed", code: "handoff.no-agent-config" }, { kind: "note", available: true, reason: "the agent writes a note", cost: "one more turn", code: "note.available" }, { kind: "none", available: true, reason: "from the future", code: "none.v9" }] });
    try {
      setLanguagePref("de");
      const { unmount } = render(<ClearDialog facts={facts} plan={p} onConfirm={() => {}} onClose={() => {}} />);
      const text = document.querySelector("[data-clear-carried]")!.textContent!;
      expect(text).not.toContain("agent-config is not installed");
      expect(text).not.toContain("one more turn");
      expect(text).toContain("Eine Antwort mehr");
      unmount();
      setLanguagePref("en");
      render(<ClearDialog facts={facts} plan={p} onConfirm={() => {}} onClose={() => {}} />);
      expect(document.querySelector("[data-clear-carried]")!.textContent).toContain("one more turn");
    } finally {
      setLanguagePref("system");
    }
  });

  it("no pins says how to pin one", () => {
    render(<ClearDialog facts={facts} plan={plan()} onConfirm={() => {}} onClose={() => {}} />);
    expect(document.querySelector("[data-clear-pins]")!.textContent).toMatch(/No pins/);
  });

  it("the cold-cache line (F12): the cache's own words, and that a clear replaces the re-send", () => {
    render(<ClearDialog facts={facts} plan={plan()} now={Date.parse("2026-12-06T12:00:00Z")} onConfirm={() => {}} onClose={() => {}} />);
    const box = document.querySelector("[data-clear-cache]")!;
    expect(box.textContent).toContain("cold · next turn re-sends ~182k");
    expect(box.textContent).toMatch(/replaces that with what is carried over/);
    expect(box.textContent).toContain("720k of 1000k tokens");
  });

  it("while the plan loads the confirm waits; if it failed, 'without carry-over' still clears", () => {
    const { rerender } = render(<ClearDialog facts={facts} plan={{ state: "loading" }} onConfirm={() => {}} onClose={() => {}} />);
    expect((screen.getByRole("button", { name: "Clear context" }) as HTMLButtonElement).disabled).toBe(true);
    const onConfirm = vi.fn();
    rerender(<ClearDialog facts={facts} plan={{ state: "failed", reason: "boom" }} onConfirm={onConfirm} onClose={() => {}} />);
    expect(screen.getByText(/boom/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear context" }));
    expect(onConfirm).toHaveBeenCalledWith("none");
  });

  it("a hosted terminal session has no carry-over to pick: it says the terminal does it", () => {
    const onConfirm = vi.fn();
    render(<ClearDialog facts={facts} plan={{ state: "loading" }} terminal onConfirm={onConfirm} onClose={() => {}} />);
    expect(document.querySelector("[data-clear-terminal]")).toBeTruthy();
    expect(document.querySelector("[data-clear-carried]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear context" }));
    expect(onConfirm).toHaveBeenCalledWith("none");
  });

  it("the tokens line degrades without a window", () => {
    expect(tokensLine({ contextTokens: 660_200, windowTokens: 1_000_000 })).toBe("660k of 1000k tokens");
    expect(tokensLine({ contextTokens: 660_200 })).toBe("660k tokens");
    expect(tokensLine({})).toBeNull();
  });
});

describe("the dialog host: a clear goes over the chat's bridge", () => {
  it("opens on request, prepares the chosen carry, sends {cmd: clear, carry} and closes", async () => {
    carryPlan.mockResolvedValue(plan().state === "ready" ? (plan() as { plan: CarryPlan }).plan : null);
    carryPrepare.mockResolvedValue({ kind: "handoff", pins: 0 });
    const h = handle();
    publishChat(KEY, h);
    render(<ClearDialogHost s={{ key: KEY, ...facts }} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => requestClearDialog(KEY));
    await waitFor(() => expect(screen.getAllByRole("radio").length).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Clear context" }));
    await waitFor(() => expect(h.sent).toEqual([{ cmd: "clear", carry: { kind: "handoff", pins: 0 } }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(carryPrepare).toHaveBeenCalledWith(KEY, "handoff");
  });

  it("something open at confirm: the dialog stays and says the one sentence; nothing is sent", async () => {
    carryPlan.mockResolvedValue((plan() as { plan: CarryPlan }).plan);
    const h = handle({ ...idle, turn: true });
    publishChat(KEY, h);
    render(<ClearDialogHost s={{ key: KEY, ...facts }} />);
    act(() => requestClearDialog(KEY));
    await waitFor(() => expect(screen.getAllByRole("radio").length).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Clear context" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/A turn is running/));
    expect(h.sent).toEqual([]);
    expect(carryPrepare).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("a hosted terminal session hands the confirmed clear to the terminal road, with no plan read", async () => {
    const onTerminal = vi.fn();
    render(<ClearDialogHost s={{ key: KEY, ...facts }} onTerminal={onTerminal} />);
    act(() => requestClearDialog(KEY));
    fireEvent.click(await screen.findByRole("button", { name: "Clear context" }));
    expect(onTerminal).toHaveBeenCalledWith("clear");
    expect(carryPlan).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("another session's request does not open this one's dialog", () => {
    publishChat(KEY, handle());
    carryPlan.mockResolvedValue((plan() as { plan: CarryPlan }).plan);
    render(<ClearDialogHost s={{ key: KEY, ...facts }} />);
    act(() => requestClearDialog("claude/other/s2"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the context chip (D6)", () => {
  const session = { key: KEY, hosted: true, tool: "claude", ...facts };

  it("is the share, as 'ctx N%', and nothing when the context is unknown", () => {
    const { container, rerender } = render(<ContextChip s={session} />);
    expect(screen.getByText("ctx 72%")).toBeTruthy();
    expect(container.querySelector('[data-bar-chip="ctx"]')).toBeTruthy();
    rerender(<ContextChip s={{ ...session, contextPct: null }} />);
    expect(container.querySelector('[data-bar-chip="ctx"]')).toBeNull();
  });

  it("its popover gives the share, tokens and cache line, with Compact and Clear context…", () => {
    publishChat(KEY, handle());
    render(<ContextChip s={session} />);
    fireEvent.click(screen.getByRole("button", { name: /ctx 72%/ }));
    const menu = screen.getByRole("menu", { name: "Context" });
    expect(menu.textContent).toContain("72% full · 720k of 1000k tokens");
    expect(menu.textContent).toContain("Prompt cache: cold · next turn re-sends ~182k");
    expect(screen.getByRole("menuitem", { name: "Compact" }).getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Clear context…" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("Compact sends the bridge command at once; Clear context… opens the dialog", async () => {
    const h = handle();
    publishChat(KEY, h);
    carryPlan.mockResolvedValue((plan() as { plan: CarryPlan }).plan);
    render(
      <>
        <ContextChip s={session} />
        <ClearDialogHost s={session} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: /ctx 72%/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Compact" }));
    expect(h.sent).toEqual([{ cmd: "compact" }]);
    fireEvent.click(screen.getByRole("button", { name: /ctx 72%/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear context…" }));
    expect(await screen.findByRole("dialog", { name: "Clear context" })).toBeTruthy();
    expect(h.sent).toHaveLength(1);
  });

  it("with something open both rows are off and say the sentence why", () => {
    publishChat(KEY, handle({ ...idle, queued: 2 }));
    render(<ContextChip s={session} />);
    fireEvent.click(screen.getByRole("button", { name: /ctx 72%/ }));
    for (const name of ["Compact", "Clear context…"]) {
      const item = screen.getByRole("menuitem", { name });
      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(item.getAttribute("title")).toMatch(/Messages are waiting in the queue/);
    }
  });

  it("other providers: the clear entry is disabled with a reason (D9); a session in the user's own terminal is read-only", () => {
    expect(contextOffers({ hosted: true, tool: "codex" }, handle(), false)).toEqual({ compact: null, clear: null });
    expect(contextOffers({ hosted: true, tool: "codex" }, null, true).clear, "a hosted Codex terminal keeps the earlier gate: only its app-server clear was probed").toMatch(/Claude and Codex chats/);
    expect(contextOffers({ hosted: true, tool: "antigravity" }, handle(), false).clear).toMatch(/Claude and Codex chats/);
    expect(contextOffers({ hosted: false, tool: "claude" }, null, false)).toEqual({ compact: expect.stringMatching(/your own terminal/), clear: expect.stringMatching(/your own terminal/) });
    expect(contextOffers({ hosted: true, tool: "claude" }, null, true)).toEqual({ compact: null, clear: null });
    expect(contextOffers({ hosted: true, tool: "claude" }, handle(idle, false), true).clear).toMatch(/not connected/);
  });
});
