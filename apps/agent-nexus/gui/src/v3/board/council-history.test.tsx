// Roadmap boards-that-show-what-the-run-recorded 3.1: council history at the existing table.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { setLangForTests } from "../../i18n/index.js";
import { foldLive, parseLiveEvents } from "../../../../src/council-live-fold.js";
import { CouncilBoard } from "./CouncilBoard.js";
import type { CouncilHistory, CouncilSeat, CouncilView } from "./types.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
  vi.restoreAllMocks();
});

const ev = (o: Record<string, unknown>, s: number) => JSON.stringify({ v: 1, at: `2026-11-24T10:00:${String(s).padStart(2, "0")}Z`, ...o });
const HEAD = ev({ type: "run.started", subcommand: "run", seats: [{ id: "anthropic#architect", member: "anthropic", model: "sonnet", role: "Architect" }, { id: "openai#skeptic", member: "openai", model: "gpt-5", role: "Skeptic" }] }, 0);
const LINES = [
  HEAD,
  ev({ type: "seat.started", seat: "anthropic#architect", turn: 1 }, 1),
  ev({ type: "seat.finished", seat: "anthropic#architect", turn: 1, ok: true, headline: "Verdict: ship it" }, 2),
  ev({ type: "human.said", text: "Mind the upgrade path.", before: "openai#skeptic" }, 3),
  ev({ type: "seat.started", seat: "openai#skeptic", turn: 1 }, 4),
  ev({ type: "seat.finished", seat: "openai#skeptic", turn: 1, ok: true, headline: "Verdict: hold" }, 5),
];
const FINISHED = [...LINES, ev({ type: "run.finished", status: "completed" }, 6)];
const events = (lines: string[]) => parseLiveEvents(lines.join("\r\n") + "\r\n");

const answer = (seatId: string, provider: string, model: string, text: string, blindLabel?: string): CouncilSeat => ({ member: `${provider}/${model}`, provider, model, text, truncated: false, headline: text.split("\n")[0]!.replace(/\*/g, ""), seatId, outputTokens: 321, ...(blindLabel ? { blindLabel } : {}) });

function view(lines: string[], sessionLive = true): CouncilView {
  const live = foldLive(events(lines), "c-hist", sessionLive)!;
  return {
    name: "c-hist",
    kind: "run",
    ask: "Ship it?",
    members: [],
    seats: [answer("anthropic#architect", "anthropic", "sonnet", "**Verdict: ship it**\nThe plan holds."), answer("openai#skeptic", "openai", "gpt-5", "**Verdict: hold**\nThe migration breaks old installs.", "Response-B")],
    rounds: [],
    absent: [],
    open: live.listening,
    costUsd: 1.25,
    decision: "Hold until the migration is fixed.",
    live,
  };
}

const history = (lines: string[], extra: Partial<CouncilHistory> = {}): CouncilHistory => ({ council: "c-hist", total: events(lines).length, pruned: false, sessionLive: true, events: events(lines), ...extra });
const seatTexts = (c: HTMLElement) => [...c.querySelectorAll(".ct-seat")].map((n) => n.textContent);

async function openHistory() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "History" }));
  });
}

describe("council history (3.1)", () => {
  it("reads nothing until History opens, then once; closing returns to the live table", async () => {
    const load = vi.fn(async () => history(FINISHED));
    const { rerender } = render(<CouncilBoard council={view(FINISHED)} history={load} />);
    expect(load).not.toHaveBeenCalled();
    rerender(<CouncilBoard council={view(FINISHED)} history={load} />);
    expect(load).not.toHaveBeenCalled();
    await openHistory();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("c-hist");
    rerender(<CouncilBoard council={view(FINISHED)} history={load} />);
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("region", { name: "History" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(screen.queryByRole("region", { name: "History" })).toBeNull();
    expect(screen.getByRole("region", { name: "Speaker area" })).toBeTruthy();
  });

  it("the last frame of a finished log equals today's table", async () => {
    const { container } = render(<CouncilBoard council={view(FINISHED)} history={async () => history(FINISHED)} />);
    const today = seatTexts(container);
    await openHistory();
    expect(seatTexts(container)).toEqual(today);
    expect(screen.getByText("Hold until the migration is fixed.")).toBeTruthy();
    expect(screen.getByText("$1.25")).toBeTruthy();
  });

  it("an unfinished log never shows the response file's decision, cost or blind labels, not even at its last frame (F3)", async () => {
    for (const [lines, sessionLive] of [[LINES, false], [LINES, true], [LINES.slice(0, 5), true]] as const) {
      // the live board has meanwhile refreshed the response file: decision, cost, blind label
      const { container, unmount } = render(<CouncilBoard council={view([...lines], sessionLive)} history={async () => history([...lines], { sessionLive })} />);
      await openHistory();
      const table = seatTexts(container).join("|");
      expect(table).not.toContain("SkepticB");
      expect(screen.queryByText("Hold until the migration is fixed.")).toBeNull();
      expect(screen.queryByText("$1.25")).toBeNull();
      unmount();
    }
  });

  it("the history of a finished log reveals the decision and blind labels only from run.finished on (F3)", async () => {
    const { container } = render(<CouncilBoard council={view(FINISHED)} history={async () => history(FINISHED)} />);
    await openHistory();
    const list = within(screen.getByRole("region", { name: "History" }));
    fireEvent.click(list.getByRole("button", { name: /Skeptic: Verdict: hold/ }));
    expect(seatTexts(container).join("|")).toContain("Verdict: hold");
    expect(seatTexts(container).join("|")).not.toContain("SkepticB");
    expect(screen.queryByText("Hold until the migration is fixed.")).toBeNull();
    fireEvent.click(list.getByRole("button", { name: /The table finished/ }));
    expect(seatTexts(container).join("|")).toContain("SkepticB");
    expect(screen.getByText("Hold until the migration is fixed.")).toBeTruthy();
  });

  it("every feed line is reachable; a step back hides later answers, headlines and blind labels", async () => {
    const { container } = render(<CouncilBoard council={view(FINISHED)} history={async () => history(FINISHED)} />);
    await openHistory();
    const list = within(screen.getByRole("region", { name: "History" }));
    expect(list.getAllByRole("listitem")).toHaveLength(6);
    expect(seatTexts(container).join("|")).toContain("Verdict: hold");
    fireEvent.click(list.getByRole("button", { name: /Architect: Verdict: ship it/ }));
    const table = seatTexts(container).join("|");
    expect(table).not.toContain("Verdict: hold");
    expect(table).not.toContain("SkepticB");
    expect(seatTexts(container)[0]).toContain("321 t");
    expect(seatTexts(container)[1]).not.toContain("321");
    expect(screen.queryByText("Hold until the migration is fixed.")).toBeNull();
    expect(screen.queryByText("$1.25")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Skeptic, / }));
    const panel = within(screen.getByRole("complementary"));
    expect(panel.queryByText(/The migration breaks old installs/)).toBeNull();
    expect(panel.getByText("gpt-5", { exact: false })).toBeTruthy();
    fireEvent.click(list.getByRole("button", { name: "Next line" }));
    fireEvent.click(list.getByRole("button", { name: "Next line" }));
    expect(seatTexts(container).join("|")).toContain("thinking · turn 1");
    expect(seatTexts(container).join("|")).not.toContain("Verdict: hold");
    fireEvent.click(list.getByRole("button", { name: "Next line" }));
    expect(seatTexts(container).join("|")).toContain("Verdict: hold");
    expect(seatTexts(container).join("|")).not.toContain("SkepticB");
    expect(panel.getByText(/The migration breaks old installs/)).toBeTruthy();
    fireEvent.click(list.getByRole("button", { name: "Next line" }));
    expect(seatTexts(container).join("|")).toContain("SkepticB");
    fireEvent.click(list.getByRole("button", { name: "Previous line" }));
    fireEvent.click(list.getByRole("button", { name: "Previous line" }));
    expect(panel.queryByText(/The migration breaks old installs/)).toBeNull();
  });

  it("history shows no say, pause or stop control, even while the table listens", async () => {
    const speak = vi.fn(async () => {});
    render(<CouncilBoard council={view(LINES.slice(0, 5))} speak={speak} history={async () => history(LINES.slice(0, 5))} />);
    expect(screen.getByRole("button", { name: /Raise hand/ })).toBeTruthy();
    await openHistory();
    for (const name of [/Say it/, /Raise hand/, /Lower hand/, /Stop the table/]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(speak).not.toHaveBeenCalled();
  });

  it("a pruned log says so", async () => {
    render(<CouncilBoard council={view(FINISHED)} history={async () => history(FINISHED.slice(3), { pruned: true })} />);
    await openHistory();
    expect(screen.getByText(/longer than the app reads/)).toBeTruthy();
  });

  it("German", async () => {
    setLangForTests("de");
    render(<CouncilBoard council={view(FINISHED)} history={async () => history(FINISHED.slice(3), { pruned: true })} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Verlauf" }));
    });
    const region = screen.getByRole("region", { name: "Verlauf" });
    expect(region.textContent).not.toMatch(/History|longer|line/);
    expect(within(region).getByText(/länger, als die App liest/)).toBeTruthy();
  });

  it("a run whose log was cut before its start still offers History, and history says why there is none (F4)", async () => {
    const cut = FINISHED.slice(3);
    const council: CouncilView = { name: "c-hist", kind: "run", members: [], seats: [], rounds: [], absent: [], open: false, livePruned: true };
    const load = vi.fn(async () => history(cut, { pruned: true }));
    render(<CouncilBoard council={council} history={load} />);
    await openHistory();
    expect(load).toHaveBeenCalledWith("c-hist");
    expect(screen.getByText(/its first lines, with the table's start, are cut/)).toBeTruthy();
  });

  it("the feed speaks the window's language, live and in history; a remark and a headline stay as written (F8)", async () => {
    setLangForTests("de");
    const paused = [...LINES.slice(0, 4), ev({ type: "run.paused" }, 4)];
    const { unmount } = render(<CouncilBoard council={view(paused)} history={async () => history(paused)} />);
    const speaker = screen.getByRole("region", { name: "Sprecherbereich" }).textContent ?? "";
    expect(speaker).toContain("Architect denkt nach (Antwort 1)");
    expect(speaker).toContain("Hand gehoben — der Tisch wartet");
    expect(speaker).toContain("Du: Mind the upgrade path.");
    expect(speaker).toContain("Architect: Verdict: ship it");
    expect(speaker).not.toMatch(/is thinking|Hand raised|You:/);
    unmount();
    render(<CouncilBoard council={view(FINISHED)} history={async () => history(FINISHED)} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Verlauf" }));
    });
    const region = screen.getByRole("region", { name: "Verlauf" }).textContent ?? "";
    expect(region).toContain("Skeptic denkt nach (Antwort 1)");
    expect(region).toContain("Der Tisch ist fertig");
    expect(region).not.toMatch(/is thinking|The table finished|You:/);
  });
});
