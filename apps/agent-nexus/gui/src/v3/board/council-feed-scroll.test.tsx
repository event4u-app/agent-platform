import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import { CouncilBoard } from "./CouncilBoard.js";
import type { CouncilLive, CouncilView } from "./types.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const live = (n: number): CouncilLive => ({
  stem: "c-live",
  subcommand: "run",
  status: "running",
  listening: false,
  turn: 1,
  refused: 0,
  said: [],
  feed: Array.from({ length: n }, (_, i) => ({ at: `2026-11-24T10:00:0${i}Z`, text: `line ${i}`, kind: "seat" as const })),
  seats: [{ id: "anthropic#architect", member: "anthropic", model: "sonnet", role: "Architect", state: "answered", turn: 1, headline: "ok" }],
});
const view = (l: CouncilLive): CouncilView => ({ name: "c-live", kind: "run", ask: "Ship it?", members: [], seats: [], rounds: [], absent: [], open: false, live: l });

describe("council feed keeps the table in view", () => {
  for (const [w, h] of [[1440, 900], [1280, 800]] as const) {
    it(`a new feed line scrolls only the feed box at ${w}x${h}`, () => {
      Object.defineProperty(window, "innerWidth", { value: w, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: h, configurable: true });
      const spy = vi.fn();
      Element.prototype.scrollIntoView = spy;
      const { rerender } = render(<CouncilBoard council={view(live(2))} />);
      const ol = within(screen.getByRole("region", { name: "Speaker area" })).getAllByRole("list")[0]!;
      let top = 0;
      Object.defineProperty(ol, "scrollHeight", { value: 640, configurable: true });
      Object.defineProperty(ol, "clientHeight", { value: 220, configurable: true });
      Object.defineProperty(ol, "scrollTop", { get: () => top, set: (v: number) => void (top = v), configurable: true });
      rerender(<CouncilBoard council={view(live(3))} />);
      expect(spy).not.toHaveBeenCalled();
      expect(top).toBe(640);
    });
  }
});

describe("the feed follows the newest line once it is full", () => {
  it("scrolls when line 41 replaces line 1 and the length stays at 40", () => {
    const feed = (from: number) => Array.from({ length: 40 }, (_, i) => ({ at: `2026-11-24T10:00:${String(from + i).padStart(2, "0")}Z`, text: `line ${from + i}`, kind: "seat" as const }));
    const withFeed = (f: ReturnType<typeof feed>) => view({ ...live(0), feed: f });
    const { rerender } = render(<CouncilBoard council={withFeed(feed(0))} />);
    const ol = within(screen.getByRole("region", { name: "Speaker area" })).getAllByRole("list")[0]!;
    let top = 0;
    Object.defineProperty(ol, "scrollHeight", { value: 900, configurable: true });
    Object.defineProperty(ol, "scrollTop", { get: () => top, set: (v: number) => void (top = v), configurable: true });
    rerender(<CouncilBoard council={withFeed(feed(1))} />);
    expect(top).toBe(900);
  });
});
