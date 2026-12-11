/**
 * Roadmap 4.1 (figures on cards) — the removal test (AC-4). Every assertion here is a
 * condition the experiment must keep; one red removes the figure code, never this test.
 *
 * What jsdom can and cannot measure: it does no layout, so a card's pixel height is not
 * observable here. What it can see is every byte that could change the height — the card's
 * own classes and children — so "no taller card" is asserted as: the card with the figure,
 * minus the figure element, is byte-identical to the card without it, and the figure's
 * declared box is no taller than the row it sits in (council: the 20 px provider badge;
 * arena: the 13 px × 1.5 line of the line id). Decoded image memory is likewise computed
 * from the one sheet the DOM references (width × height × 4 bytes), not read from a browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";

import boardCss from "./board.css?raw";
import { setLangForTests } from "../../i18n/index.js";
import { installMemoryStorage } from "../../redesign/engines/test-storage.js";
import { BOARD_FIGURES_KEY, getBoardFigures, onBoardFiguresChange, setBoardFigures, setMotionFlag } from "../../settings-store.js";
import { ONE_X_FRAME_H, ONE_X_FRAME_W, ROWS, SHEET_COLS, SHEET_ROWS } from "../../pet/model.js";
import { AppearanceSettings } from "../settings.js";
import { DEFAULT_APPEARANCE } from "../themes/resolve.js";
import { ArenaBoard } from "./ArenaBoard.js";
import { CouncilBoard } from "./CouncilBoard.js";
import { FIGURE_H, FIGURE_W, LINE_REACTION, SEAT_REACTION, figureSheet } from "./figures.js";
import type { BracketView, CouncilView, LiveSeat, LiveSeatState } from "./types.js";
import { useBoardFigures } from "./use-board-figures.js";

beforeEach(() => installMemoryStorage());
afterEach(() => {
  cleanup();
  setLangForTests("en");
  setHidden(false);
  vi.restoreAllMocks();
});

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
  Object.defineProperty(document, "visibilityState", { value: hidden ? "hidden" : "visible", configurable: true });
}

const STATES: LiveSeatState[] = ["thinking", "answered", "failed", "waiting", "skipped"];
/** Fifteen seats at a live table, every drawn state present. */
function council15(): CouncilView {
  const seats: LiveSeat[] = Array.from({ length: 15 }, (_, i) => ({ id: `s${i + 1}`, member: `anthropic/m${i + 1}`, model: `m${i + 1}`, role: `Seat ${i + 1}`, state: STATES[i % STATES.length], turn: 1, headline: `take ${i + 1}` }));
  return { name: "c15", kind: "run", ask: "Ship it?", members: [], seats: [], rounds: [], absent: [], open: false, live: { stem: "c15", subcommand: "run", status: "running", seats, said: [], refused: 0, feed: [], turn: 1, listening: false } };
}

/** Fifty lines; L001 beat L002 in R1M1. */
function arena50(): BracketView {
  const lines = Array.from({ length: 50 }, (_, i) => {
    const id = `L${String(i + 1).padStart(3, "0")}`;
    return { id, lineage: id, status: (i === 1 ? "eliminated" : "alive") as "alive", attempts: 0, eliminations: 0, cards: 0, lostTo: [], lastLoss: null, hasOutput: true, approach: `${id} angle` };
  });
  const sc = { correctness: 8, requirements: 8, robustness: 8, clarity: 8, efficiency: 8 };
  return { run: "demo", dir: "d", tier: "S1", round: 1, phase: "judging", champion: null, log: [], lines, matches: [{ id: "R1M1", round: 1, a: "L001", b: "L002", verdict: { a: sc, b: { ...sc, correctness: 2 }, fatal: { a: "none", b: "none" }, pick: "a" }, winner: "L001", loser: "L002", notes: [], signals: [], appeal: null }] };
}

const lineCards = (c: HTMLElement) => [...c.querySelectorAll("button")].filter((b) => b.className.includes("min-h-[104px]"));
const seatCards = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>(".ct-seat")];
const figures = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>("[data-figure]")];
const sheetUrls = (root: Element) => new Set([...root.innerHTML.matchAll(/pets\/[^"')]+?spritesheet[^"')]*\.webp/g)].map((m) => m[0]));
const withoutFigures = (el: HTMLElement) => {
  const clone = el.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[data-figure]").forEach((f) => f.remove());
  return clone.outerHTML;
};
const px = (v: string) => Number.parseFloat(v);

const boards = [
  { name: "council, 15 seats", el: () => <CouncilBoard council={council15()} />, cards: seatCards, n: 15, rowPx: 20 },
  { name: "arena, 50 lines", el: () => <ArenaBoard view={arena50()} />, cards: lineCards, n: 50, rowPx: 13 * 1.5 },
] as const;

describe("figures on cards: the removal test", () => {
  for (const b of boards) {
    it(`${b.name}: renders, same cards per screen, no taller card`, () => {
      const off = render(b.el());
      const before = b.cards(off.container).map((c) => c.outerHTML);
      expect(figures(off.container)).toEqual([]);
      off.unmount();

      setBoardFigures("on");
      const on = render(b.el());
      const cards = b.cards(on.container);
      expect(before.length).toBe(b.n);
      expect(cards.length).toBe(before.length);
      // One figure per card, and the card around it unchanged byte for byte.
      for (const c of cards) expect(figures(c).length).toBe(1);
      expect(cards.map(withoutFigures)).toEqual(before);
      for (const f of figures(on.container)) {
        expect(px(f.style.height)).toBeLessThanOrEqual(b.rowPx);
        expect(f.getAttribute("aria-hidden")).toBe("true");
        expect(f.textContent).toBe("");
      }
    });

    it(`${b.name}: one shared 1× sheet, decoded under 8 MB`, () => {
      setBoardFigures("on");
      const { container } = render(b.el());
      const urls = sheetUrls(container);
      expect(urls.size).toBe(1);
      const [url] = [...urls];
      expect(url).toMatch(/spritesheet-1x\.webp$/);
      const sheet = figureSheet("agent-switch");
      expect(sheet.width).toBe(ONE_X_FRAME_W * SHEET_COLS);
      expect(sheet.height).toBe(ONE_X_FRAME_H * SHEET_ROWS);
      expect(sheet.width * sheet.height * 4).toBeLessThan(8 * 1024 * 1024);
    });

    it(`${b.name}: off, closed or hidden → no figure, no sheet URL`, () => {
      const off = render(b.el());
      expect(figures(document)).toEqual([]);
      expect(sheetUrls(document.body).size).toBe(0);
      off.unmount();

      setBoardFigures("on");
      setHidden(true);
      const hidden = render(b.el());
      expect(figures(document)).toEqual([]);
      expect(sheetUrls(document.body).size).toBe(0);
      act(() => {
        setHidden(false);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(figures(document).length).toBe(b.n);
      act(() => {
        setHidden(true);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(figures(document)).toEqual([]);
      act(() => {
        setHidden(false);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      hidden.unmount();
      expect(figures(document)).toEqual([]);
      expect(sheetUrls(document.body).size).toBe(0);
    });

    it(`${b.name}: the figures start no timer, on, off or hidden`, () => {
      if (!("requestAnimationFrame" in window)) Object.defineProperty(window, "requestAnimationFrame", { value: () => 0, configurable: true, writable: true });
      const count = (setup: () => void) => {
        setup();
        const st = vi.spyOn(window, "setTimeout");
        const si = vi.spyOn(window, "setInterval");
        const raf = vi.spyOn(window, "requestAnimationFrame");
        const r = render(b.el());
        act(() => setMotionFlag("on"));
        const n = st.mock.calls.length + si.mock.calls.length + raf.mock.calls.length;
        r.unmount();
        vi.restoreAllMocks();
        setHidden(false);
        return n;
      };
      const off = count(() => setBoardFigures("off"));
      const on = count(() => setBoardFigures("on"));
      const hidden = count(() => {
        setBoardFigures("on");
        setHidden(true);
      });
      expect(on).toBe(off);
      expect(hidden).toBe(off);
    });

    it(`${b.name}: motion off → first frame only; motion on → a CSS steps() animation`, () => {
      setBoardFigures("on");
      setMotionFlag("off");
      const r = render(b.el());
      for (const f of figures(r.container)) {
        expect(f.classList.contains("ab-figure-anim")).toBe(false);
        expect(f.style.backgroundPosition).toMatch(/^0(px)? /);
      }
      act(() => setMotionFlag("on"));
      for (const f of figures(r.container)) expect(f.classList.contains("ab-figure-anim")).toBe(true);
    });
  }

  it("board.css animates figures with steps() and stops them with reduced motion", () => {
    const css = boardCss.replace(/\r\n/g, "\n");
    expect(css).toMatch(/\.ab-figure-anim\s*\{[^}]*animation:[^;}]*steps\(/);
    expect(css).toMatch(/\.ab-board:not\(\[data-motion="on"\]\) \.ab-figure-anim/);
    expect(css).toMatch(/\.ab-figure\s*\{[^}]*image-rendering:\s*pixelated/);
  });

  it("the figure box fits both rows", () => {
    expect(FIGURE_H).toBeLessThanOrEqual(13 * 1.5);
    expect(FIGURE_H / FIGURE_W).toBeCloseTo(ONE_X_FRAME_H / ONE_X_FRAME_W, 9);
  });
});

describe("card state → reaction", () => {
  it("council seats: thinking runs, an answer is under review, a failure fails, a wait waits; an empty chair draws no one", () => {
    expect(SEAT_REACTION).toEqual({ thinking: "running", answered: "review", failed: "failed", waiting: "waiting", skipped: "idle", absent: null });
  });
  it("arena lines: fighting runs, the champion jumps, out is failed, pending waits", () => {
    expect(LINE_REACTION).toEqual({ champion: "jumping", fighting: "running", writing: "running", appealing: "review", alive: "idle", pending: "waiting", out: "failed", duplicate: "failed", "no-output": "failed" });
  });
  it("every mapped reaction is a row of the sheet", () => {
    for (const r of [...Object.values(SEAT_REACTION), ...Object.values(LINE_REACTION)]) if (r) expect(ROWS[r]).toBeDefined();
  });
});

describe("the board-figures setting", () => {
  it("is off by default, on when set, off for an unknown value or a removed key", () => {
    expect(getBoardFigures()).toBe("off");
    setBoardFigures("on");
    expect(localStorage.getItem(BOARD_FIGURES_KEY)).toBe("on");
    expect(getBoardFigures()).toBe("on");
    localStorage.setItem(BOARD_FIGURES_KEY, "sometimes");
    expect(getBoardFigures()).toBe("off");
    localStorage.removeItem(BOARD_FIGURES_KEY);
    expect(getBoardFigures()).toBe("off");
    expect(BOARD_FIGURES_KEY).toBe("agent-nexus-board-figures");
  });
  it("tells listeners about a change and lets them go", () => {
    const fn = vi.fn();
    const off = onBoardFiguresChange(fn);
    setBoardFigures("on");
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    setBoardFigures("off");
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("a change reaches an open board", () => {
    const { container } = render(<ArenaBoard view={arena50()} />);
    expect(figures(container)).toEqual([]);
    act(() => setBoardFigures("on"));
    expect(figures(container).length).toBe(50);
    act(() => setBoardFigures("off"));
    expect(figures(container)).toEqual([]);
  });
  it("Appearance shows it, default off, in English and German, and a pick is stored", () => {
    const en = render(<AppearanceSettings a={DEFAULT_APPEARANCE} prefersDark onChange={() => undefined} />);
    const group = screen.getByRole("radiogroup", { name: "Figures on boards" });
    expect(within(group).getByRole("radio", { name: "Off" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(group).getByRole("radio", { name: "On" }));
    expect(localStorage.getItem(BOARD_FIGURES_KEY)).toBe("on");
    en.unmount();
    setLangForTests("de");
    render(<AppearanceSettings a={DEFAULT_APPEARANCE} prefersDark onChange={() => undefined} />);
    expect(screen.getByRole("radiogroup", { name: "Figuren auf Boards" })).toBeTruthy();
  });
});

describe("while the document is hidden (AC-1)", () => {
  const SETTING = ["storage", "agent-nexus:board-figures"];
  const live = (add: ReturnType<typeof vi.spyOn>, remove: ReturnType<typeof vi.spyOn>) => {
    const n = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter((c) => SETTING.includes(String(c[0]))).length;
    return n(add) - n(remove);
  };
  const flip = (hidden: boolean) =>
    act(() => {
      setHidden(hidden);
      document.dispatchEvent(new Event("visibilitychange"));
    });

  it("keeps only the visibilitychange listener, reads nothing on a setting change, and reads once on show", () => {
    setBoardFigures("on");
    setHidden(true);
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const getItem = vi.spyOn(localStorage, "getItem");
    const reads = () => getItem.mock.calls.filter((c) => c[0] === BOARD_FIGURES_KEY).length;
    const { result, unmount } = renderHook(() => useBoardFigures());
    expect(result.current).toBeNull();
    expect(live(add, remove)).toBe(0);
    const before = reads();
    act(() => setBoardFigures("off"));
    act(() => setBoardFigures("on"));
    window.dispatchEvent(new StorageEvent("storage", { key: BOARD_FIGURES_KEY }));
    expect(reads()).toBe(before);
    flip(false);
    expect(reads()).toBe(before + 1);
    expect(live(add, remove)).toBe(SETTING.length);
    expect(result.current).toMatch(/spritesheet-1x\.webp$/);
    flip(true);
    expect(live(add, remove)).toBe(0);
    expect(result.current).toBeNull();
    unmount();
    expect(live(add, remove)).toBe(0);
  });
});
