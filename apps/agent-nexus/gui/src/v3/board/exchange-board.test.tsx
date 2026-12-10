import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { setLangForTests } from "../../i18n/index.js";
import { installMemoryStorage } from "../../redesign/engines/test-storage.js";
import { setArenaExchange, setMotionFlag, type ArenaExchange } from "../../settings-store.js";
import { BOARD_FIXTURE, EXCHANGE_TEXT, fixtureExchangeFile } from "../design-fixture/board-fixture.js";
import { AppearanceSettings } from "../settings.js";
import { DEFAULT_APPEARANCE } from "../themes/resolve.js";
import { ArenaBoard } from "./ArenaBoard.js";
import { MatchExchangePanel } from "./ExchangePanel.js";
import { exchangeEffects } from "./exchange.js";
import type { BracketMatch, BracketView, ExchangeFileName, Fatal, Scores, SideExchange } from "./types.js";

beforeEach(() => installMemoryStorage());
afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const sc = (n: number): Scores => ({ correctness: n, requirements: n, robustness: n, clarity: n, efficiency: n });
const side = (over: Partial<SideExchange> = {}): SideExchange => ({ files: { original: true, attacks: true, defence: true, revised: true, checks: true }, attacks: { FATAL: 0, MAJOR: 0, MINOR: 0 }, answers: { conceded: 0, rebutted: 0 }, revisedDiffers: true, fileTimes: {}, ...over });
const line = (id: string) => ({ id, lineage: id, status: "alive" as const, attempts: 0, eliminations: 0, cards: 0, lostTo: [], lastLoss: null, hasOutput: true, approach: `${id} angle` });
const verdict = (fa: Fatal = "none", fb: Fatal = "none") => ({ a: sc(8), b: sc(6), fatal: { a: fa, b: fb }, pick: "a" as const });

/** One decided match R1M1 (L001 vs L002) with the given exchange. */
function view(ex: BracketMatch["exchange"], over: Partial<BracketMatch> = {}, n = 2): BracketView {
  const lines = Array.from({ length: n }, (_, i) => line(`L${String(i + 1).padStart(3, "0")}`));
  return {
    run: "demo",
    dir: "agents/runtime/bracket/demo",
    tier: "S1",
    round: 1,
    phase: "judging",
    champion: null,
    log: [],
    lines,
    matches: [{ id: "R1M1", round: 1, a: "L001", b: "L002", verdict: verdict(), winner: "L001", loser: "L002", notes: [], signals: [], appeal: null, exchange: ex, ...over }],
  };
}

const three = { a: side({ attacks: { FATAL: 1, MAJOR: 2, MINOR: 0 }, answers: { conceded: 2, rebutted: 1 } }), b: side() };
const one = { a: side({ attacks: { FATAL: 1, MAJOR: 0, MINOR: 0 }, answers: { conceded: 1, rebutted: 0 } }), b: side() };
const mode = (m: ArenaExchange) => setArenaExchange(m);

describe("the step strip", () => {
  it("counts through plural keys, at 1 and at 3, in English and German", () => {
    mode("live");
    const en1 = render(<ArenaBoard view={view(one)} />);
    expect(en1.container.querySelector("[data-count=attack]")!.textContent).toBe("1 attack · 1 FATAL");
    expect(en1.container.querySelector("[data-count=defence]")!.textContent).toBe("1 conceded · 0 rebutted");
    en1.unmount();
    const en3 = render(<ArenaBoard view={view(three)} />);
    expect(en3.container.querySelector("[data-count=attack]")!.textContent).toBe("3 attacks · 1 FATAL");
    expect(en3.container.querySelector("[data-count=defence]")!.textContent).toBe("2 conceded · 1 rebutted");
    en3.unmount();
    setLangForTests("de");
    const de1 = render(<ArenaBoard view={view(one)} />);
    expect(de1.container.querySelector("[data-count=attack]")!.textContent).toBe("1 Angriff · 1 FATAL");
    de1.unmount();
    const de3 = render(<ArenaBoard view={view(three)} />);
    expect(de3.container.querySelector("[data-count=attack]")!.textContent).toBe("3 Angriffe · 1 FATAL");
    expect(de3.container.querySelector("[data-count=defence]")!.textContent).toBe("2 zugestanden · 1 widerlegt");
    expect(de3.container.textContent).not.toMatch(/\battacks?\b|conceded|rebutted/);
  });

  it("says plainly that a count is not countable instead of showing a number", () => {
    mode("live");
    const { container } = render(<ArenaBoard view={view({ a: side({ attacks: null, answers: null }), b: side() })} />);
    expect(container.querySelector("[data-count=attack]")!.textContent).toBe("attacks (not countable)");
    expect(container.querySelector("[data-count=defence]")!.textContent).toBe("answers (not countable)");
  });

  it("off: no strip, no effect, and the board is the board as it was", () => {
    const withEx = render(<ArenaBoard view={view(three)} />);
    expect(withEx.container.querySelector("[data-strip]")).toBeNull();
    expect(withEx.container.querySelector("[data-effect]")).toBeNull();
    const html = withEx.container.innerHTML;
    withEx.unmount();
    const without = render(<ArenaBoard view={view(undefined)} />);
    expect(without.container.innerHTML).toBe(html);
  });

  it("after-verdict hides it on a match with no recorded verdict; live shows it", () => {
    const open = view(three, { verdict: null, winner: null, loser: null });
    mode("after-verdict");
    const a = render(<ArenaBoard view={open} />);
    expect(a.container.querySelector("[data-strip]")).toBeNull();
    a.unmount();
    const b = render(<ArenaBoard view={view(three)} />);
    expect(b.container.querySelector("[data-strip]")).not.toBeNull();
    b.unmount();
    mode("live");
    const c = render(<ArenaBoard view={open} />);
    expect(c.container.querySelector("[data-strip]")).not.toBeNull();
  });
});

describe("effects follow files and name their cause", () => {
  it("a hit names the attack file and its count; a ruling names the verdict field", () => {
    mode("live");
    const v = view({ a: side({ attacks: { FATAL: 0, MAJOR: 3, MINOR: 0 } }), b: side({ attacks: { FATAL: 1, MAJOR: 0, MINOR: 0 } }) }, { verdict: verdict("rebutted", "upheld") });
    const { container } = render(<ArenaBoard view={v} />);
    const marks = [...container.querySelectorAll("[data-effect]")].map((e) => [e.getAttribute("data-effect"), e.getAttribute("aria-label"), e.getAttribute("title")]);
    expect(marks).toEqual([
      ["hit", "attacks-on-a.md: 3 attacks", "attacks-on-a.md: 3 attacks"],
      ["struck", "verdict.json: fatal.a rebutted", "verdict.json: fatal.a rebutted"],
      ["hit", "attacks-on-b.md: 1 attack", "attacks-on-b.md: 1 attack"],
      ["knockout", "verdict.json: fatal.b upheld", "verdict.json: fatal.b upheld"],
    ]);
  });

  it("the cause is in the shown language, and an unattacked side carries no effect", () => {
    mode("live");
    setLangForTests("de");
    const { container } = render(<ArenaBoard view={view({ a: side({ attacks: { FATAL: 0, MAJOR: 2, MINOR: 0 } }), b: side() })} />);
    expect([...container.querySelectorAll("[data-effect]")].map((e) => e.getAttribute("aria-label"))).toEqual(["attacks-on-a.md: 2 Angriffe"]);
  });

  it("the motion setting still decides whether it moves: off puts data-motion=off on the board root", () => {
    mode("live");
    setMotionFlag("off");
    const { container } = render(<ArenaBoard view={view(three)} />);
    expect(container.querySelector(".ab-board")!.getAttribute("data-motion")).toBe("off");
    expect(exchangeEffects(view(three).matches[0]).length).toBeGreaterThan(0);
  });
});

/** The reader the app would call, as a spy over the fixture's texts. */
function reader() {
  const calls: string[] = [];
  const read = vi.fn(async (matchId: string, name: ExchangeFileName) => {
    calls.push(`${matchId}/${name}`);
    return fixtureExchangeFile("demo", matchId, name);
  });
  return { read, calls };
}
const fixtureView = (): BracketView => ({ ...BOARD_FIXTURE.brackets[0] });
const tile = (c: HTMLElement, id: string) => within(c).getByText(id).closest("button")!;
const token = (c: HTMLElement, id: string) => [...c.querySelectorAll("button")].find((b) => b.className.includes("min-h-[104px]") && (b.textContent ?? "").includes(id))!;

describe("the match flyout", () => {
  it("reads nothing while the board shows or polls, each file once when the flyout opens, and nothing after", async () => {
    mode("live");
    const { read, calls } = reader();
    const { container, rerender } = render(<ArenaBoard view={fixtureView()} readExchange={read} />);
    rerender(<ArenaBoard view={fixtureView()} readExchange={read} />);
    expect(calls).toEqual([]);
    fireEvent.click(tile(container, "R1M5"));
    await waitFor(() => expect(container.querySelector("[data-exchange-side=a] [data-attack]")).not.toBeNull());
    const opened = [...calls];
    // R1M5: side a has attacks, defence, checks, original+revised; side b has attacks, checks, original (no revised -> not read)
    expect(opened.sort()).toEqual(["R1M5/attacks-on-a.md", "R1M5/attacks-on-b.md", "R1M5/checks-a.txt", "R1M5/checks-b.txt", "R1M5/defence-a.md", "R1M5/original-a.md", "R1M5/revised-a.md"].sort());
    // a poll hands the board a new view and, as the page builds it, a new reader closure each time
    for (let i = 0; i < 3; i++) rerender(<ArenaBoard view={fixtureView()} readExchange={(m, n) => read(m, n)} />);
    await act(async () => undefined);
    expect(calls.length).toBe(opened.length);
  });

  it("shows the attacks with the answer to each, the ruling at the side only, the checks and the diff", async () => {
    mode("live");
    const { read } = reader();
    const { container } = render(<ArenaBoard view={fixtureView()} readExchange={read} />);
    fireEvent.click(tile(container, "R1M5"));
    await waitFor(() => expect(container.querySelector("[data-exchange-side=a] [data-attack]")).not.toBeNull());
    const a = container.querySelector("[data-exchange-side=a]")!;
    const attacks = [...a.querySelectorAll("[data-attack]")];
    expect(attacks.map((x) => x.textContent)).toEqual([expect.stringContaining("FATALThe keychain password goes on argv"), expect.stringContaining("MINORNo log line when signing fails")]);
    expect(attacks[0].querySelector("[data-answer=concede]")!.textContent).toContain("Moved the key to stdin.");
    expect(attacks[1].querySelector("[data-answer=rebut]")).not.toBeNull();
    // FATAL ruling: one per side, at the side, never inside an attack
    expect(a.querySelector("[data-ruling=upheld]")!.textContent).toContain("upheld");
    expect(container.querySelectorAll("[data-attack] [data-ruling]").length).toBe(0);
    expect(container.querySelector("[data-exchange-side=b] [data-ruling=none]")).not.toBeNull();
    expect(a.textContent).toContain("git apply OK; tsc 0; build 0; 25/25 tests pass");
    expect(a.querySelector("[data-exchange-diff]")!.textContent).toContain("log.debug");
    // an unattacked side (empty file) says so, and a side without a revision shows no diff
    const b = container.querySelector("[data-exchange-side=b]")!;
    expect(b.textContent).toContain("No attacks recorded.");
    expect(b.querySelector("[data-exchange-diff]")).toBeNull();
  });

  it("text in no expected form is shown as written, in a scroll box, with no invented count", async () => {
    mode("live");
    const { read } = reader();
    const { container } = render(<ArenaBoard view={fixtureView()} readExchange={read} />);
    fireEvent.click(tile(container, "R2M3"));
    await waitFor(() => expect(container.querySelector("[data-exchange-side=a]")).not.toBeNull());
    const a = container.querySelector("[data-exchange-side=a]")!;
    expect(a.textContent).toContain("The defender wrote this as prose");
    expect(a.querySelector("pre")).not.toBeNull();
    expect(a.querySelector("[data-attack=1] [data-answer=none]")!.textContent).toBe("No answer recorded.");
    expect(container.querySelector("[data-ruling=rebutted]")).not.toBeNull();
    expect(tile(container, "R2M3").querySelector("[data-count=defence]")!.textContent).toBe("answers (not countable)");
  });

  it("the text is gone when the flyout closes or another match opens", async () => {
    mode("live");
    const { read } = reader();
    const { container } = render(<ArenaBoard view={fixtureView()} readExchange={read} />);
    fireEvent.click(tile(container, "R1M5"));
    await waitFor(() => expect(container.textContent).toContain("The keychain password goes on argv"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(container.textContent).not.toContain("The keychain password goes on argv");
    fireEvent.click(tile(container, "R1M5"));
    await waitFor(() => expect(container.textContent).toContain("The keychain password goes on argv"));
    fireEvent.click(tile(container, "R2M3"));
    await waitFor(() => expect(container.textContent).toContain("Partial keychain is never repaired"));
    expect(container.textContent).not.toContain("The keychain password goes on argv");
  });

  it("off: the flyout shows no exchange and reads nothing", async () => {
    const { read, calls } = reader();
    const { container } = render(<ArenaBoard view={fixtureView()} readExchange={read} />);
    fireEvent.click(tile(container, "R1M5"));
    await act(async () => undefined);
    expect(container.querySelector("[data-exchange]")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("every fixture text is the exchange of a match the fixture says has files", () => {
    for (const id of Object.keys(EXCHANGE_TEXT)) expect(BOARD_FIXTURE.brackets[0].matches.find((m) => m.id === id)?.exchange).toBeTruthy();
  });
});

describe("the line flyout", () => {
  it("reads a match's before and after text only on a click, once, and drops it on hide", async () => {
    mode("live");
    const { read, calls } = reader();
    const { container } = render(<ArenaBoard view={fixtureView()} readExchange={read} />);
    fireEvent.click(token(container, "L004"));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /Show the text before and after/ }));
    await waitFor(() => expect(container.querySelector("[data-exchange-diff]")).not.toBeNull());
    expect(calls.sort()).toEqual(["R1M5/original-a.md", "R1M5/revised-a.md"]);
    fireEvent.click(screen.getByRole("button", { name: /Hide the text before and after/ }));
    expect(container.querySelector("[data-exchange-diff]")).toBeNull();
    expect(calls.length).toBe(2);
  });

  it("a line whose match has no revision offers nothing to read", () => {
    mode("live");
    const { read } = reader();
    const { container } = render(<ArenaBoard view={fixtureView()} readExchange={read} />);
    fireEvent.click(token(container, "L002"));
    expect(screen.queryAllByRole("button", { name: /Show the text before and after/ }).length).toBe(1); // R2M3 side a (L002); R1M5 side b has no revised file
  });
});

describe("the strip does not make a line card taller", () => {
  for (const n of [10, 50]) {
    it(`${n} lines: the same line cards, byte for byte, with the setting off and live`, () => {
      const v = view(three, {}, n);
      const cards = (c: HTMLElement) => [...c.querySelectorAll("button")].filter((b) => /L\d{3} angle/.test(b.textContent ?? "") && b.className.includes("min-h-[104px]")).map((b) => b.outerHTML);
      const off = render(<ArenaBoard view={v} />);
      const before = cards(off.container);
      off.unmount();
      mode("live");
      const on = render(<ArenaBoard view={v} />);
      const after = cards(on.container);
      expect(before.length).toBe(n);
      expect(after).toEqual(before);
      expect(after.some((h) => h.includes("data-strip") || h.includes("data-effect"))).toBe(false);
    });
  }
});

describe("the setting row and accessibility", () => {
  it("Appearance shows the arena-exchange setting, default off, and a pick is stored", () => {
    render(<AppearanceSettings a={DEFAULT_APPEARANCE} prefersDark onChange={() => undefined} />);
    const group = screen.getByRole("radiogroup", { name: "Arena exchange" });
    expect(within(group).getByRole("radio", { name: "Off" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(group).getByRole("radio", { name: "After verdict" }));
    expect(localStorage.getItem("agent-nexus-arena-exchange")).toBe("after-verdict");
  });

  it("axe finds nothing on the board with the exchange and an open flyout", async () => {
    HTMLCanvasElement.prototype.getContext = () => null;
    mode("live");
    const { read } = reader();
    const { container } = render(<ArenaBoard view={fixtureView()} readExchange={read} />);
    fireEvent.click(tile(container, "R1M5"));
    await waitFor(() => expect(container.querySelector("[data-exchange-side=a] [data-attack]")).not.toBeNull());
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } }, resultTypes: ["violations"] });
    expect(r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.html.slice(0, 120)).join(" | ")}`)).toEqual([]);
  });
});

describe("the flyout text follows the files", () => {
  const ex = (revisedAt: string) => ({ a: side({ files: { original: true, attacks: false, defence: false, revised: true, checks: false }, fileTimes: { revised: revisedAt } }), b: side({ files: { original: false, attacks: false, defence: false, revised: false, checks: false } }) });
  const m = (revisedAt: string): BracketMatch => view(ex(revisedAt)).matches[0];

  it("re-reads once when a file is rewritten in place (same names, new time), and not on a poll that changed nothing", async () => {
    mode("live");
    let revised = "first";
    const read = vi.fn(async (_m: string, name: ExchangeFileName) => (name === "revised-a.md" ? revised : "original"));
    const { rerender, container } = render(<MatchExchangePanel match={m("t1")} read={read} />);
    await waitFor(() => expect(container.textContent).toContain("first"));
    expect(read).toHaveBeenCalledTimes(2);
    rerender(<MatchExchangePanel match={m("t1")} read={(a, b) => read(a, b)} />);
    await act(async () => undefined);
    expect(read).toHaveBeenCalledTimes(2);
    revised = "second";
    rerender(<MatchExchangePanel match={m("t2")} read={read} />);
    await waitFor(() => expect(container.textContent).toContain("second"));
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("shows a translated message for a reader code, never the backend text", async () => {
    mode("live");
    setLangForTests("de");
    for (const code of ["too-large", "refused", "io", "weird-new-code /Users/x/secret"]) {
      const read = vi.fn(async () => { throw new Error(code); });
      const { container, unmount } = render(<MatchExchangePanel match={m("t1")} read={read} />);
      await waitFor(() => expect(container.textContent).toContain("Der Text konnte nicht gelesen werden"));
      expect(container.textContent).not.toContain(code);
      expect(container.textContent).not.toMatch(/Could not|too-large|refused/);
      unmount();
    }
  });
});
