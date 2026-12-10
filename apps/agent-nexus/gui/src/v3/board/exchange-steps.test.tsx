import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { setLangForTests } from "../../i18n/index.js";
import { installMemoryStorage } from "../../redesign/engines/test-storage.js";
import { setArenaExchange } from "../../settings-store.js";
import { ArenaBoard } from "./ArenaBoard.js";
import { MatchExchangePanel } from "./ExchangePanel.js";
import type { BracketMatch, BracketView, ExchangeFileName, SideExchange } from "./types.js";

beforeEach(() => installMemoryStorage());
afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const t = (n: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, n)).toISOString();
const none: SideExchange = { files: { original: false, attacks: false, defence: false, revised: false, checks: false }, attacks: null, answers: null, revisedDiffers: null, fileTimes: {} };
const sideA: SideExchange = {
  files: { original: true, attacks: true, defence: true, revised: true, checks: false },
  attacks: { FATAL: 1, MAJOR: 0, MINOR: 0 },
  answers: { conceded: 0, rebutted: 1 },
  revisedDiffers: true,
  fileTimes: { attacks: t(1), defence: t(2), revised: t(3) },
};
const sc = { correctness: 8, requirements: 8, robustness: 8, clarity: 8, efficiency: 8 };
const m = (over: Partial<BracketMatch> = {}): BracketMatch => ({
  id: "R1M1", round: 1, a: "L001", b: "L002", winner: "L001", loser: "L002", notes: [], signals: [], appeal: null,
  verdict: { a: sc, b: sc, fatal: { a: "upheld", b: "none" }, pick: "a" },
  exchange: { a: sideA, b: none, verdictFileTime: t(4) },
  ...over,
});
const TEXT: Partial<Record<ExchangeFileName, string>> = {
  "attacks-on-a.md": "ATTACK 1 [FATAL] Leaky handle",
  "defence-a.md": "ATTACK 1: REBUT. Closed in finally",
  "original-a.md": "one\ntwo",
  "revised-a.md": "one\nthree",
};
const read = async (_id: string, name: ExchangeFileName) => TEXT[name] ?? null;

async function open(match = m()) {
  const r = render(<MatchExchangePanel match={match} read={read} />);
  await waitFor(() => expect(r.container.querySelector("[data-attack]")).not.toBeNull());
  return r;
}
const next = () => fireEvent.click(screen.getByRole("button", { name: "Next file" }));

describe("one finished match, stepped in file-time order", () => {
  it("shows today's full panel until the person steps", async () => {
    const { container } = await open();
    expect(container.textContent).toContain("Closed in finally");
    expect(container.querySelector("[data-ruling]")).not.toBeNull();
    expect(container.querySelector("[data-exchange-diff]")).not.toBeNull();
  });

  it("hides what a later file carries, and names the file and its file time", async () => {
    const { container } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Step through the files" }));
    expect(container.textContent).toContain("Step 1 of 4");
    expect(container.textContent).toContain("attacks-on-a.md");
    expect(container.textContent).toContain("file written");
    expect(container.textContent).toContain("Leaky handle");
    expect(container.textContent).not.toContain("Closed in finally");
    expect(container.querySelector("[data-exchange-diff]")).toBeNull();
    expect(container.querySelector("[data-ruling]")).toBeNull();
    next();
    expect(container.textContent).toContain("Step 2 of 4");
    expect(container.textContent).toContain("Closed in finally");
    expect(container.querySelector("[data-exchange-diff]")).toBeNull();
    next();
    expect(container.querySelector("[data-exchange-diff]")).not.toBeNull();
    expect(container.querySelector("[data-ruling]")).toBeNull();
    next();
    expect(container.textContent).toContain("verdict.json");
    expect(container.querySelector("[data-ruling=upheld]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Next file" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous file" }));
    expect(container.querySelector("[data-ruling]")).toBeNull();
  });

  it("Show all returns to the full panel", async () => {
    const { container } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Step through the files" }));
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(container.textContent).toContain("Closed in finally");
    expect(container.querySelector("[data-ruling]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Next file" })).toBeNull();
  });

  it("offers no stepper for an unfinished match or fewer than two files", async () => {
    const a = await open(m({ verdict: null }));
    expect(screen.queryByRole("button", { name: "Step through the files" })).toBeNull();
    a.unmount();
    const one = m({ exchange: { a: { ...sideA, fileTimes: { attacks: t(1) } }, b: none } });
    await open(one);
    expect(screen.queryByRole("button", { name: "Step through the files" })).toBeNull();
  });

  it("speaks German, counts through the plural keys, and shows no English", async () => {
    setLangForTests("de");
    const { container } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Durch die Dateien gehen" }));
    expect(container.textContent).toContain("Schritt 1 von 4");
    expect(container.textContent).toContain("Datei geschrieben");
    expect(container.textContent).not.toMatch(/Step \d|file written/);
    fireEvent.click(screen.getByRole("button", { name: "Nächste Datei" }));
    fireEvent.click(screen.getByRole("button", { name: "Alles zeigen" }));
    expect(screen.queryByRole("button", { name: "Alles zeigen" })).toBeNull();
  });

  it("counts through tp at 1 and 3", async () => {
    const { tp } = await import("../../i18n/index.js");
    expect(tp("arena.step.of", 1)).toBe("1 file recorded");
    expect(tp("arena.step.of", 3)).toBe("3 files recorded");
    setLangForTests("de");
    expect(tp("arena.step.of", 1)).toBe("1 Datei festgehalten");
    expect(tp("arena.step.of", 3)).toBe("3 Dateien festgehalten");
  });

  it("axe finds nothing while stepping", async () => {
    HTMLCanvasElement.prototype.getContext = () => null;
    const { container } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Step through the files" }));
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } }, resultTypes: ["violations"] });
    expect(r.violations.map((x) => x.id)).toEqual([]);
  });
});

/** The real match flyout: the board with R1M1 open. */
async function openFlyout(match = m({ verdict: { a: { ...sc, correctness: 9 }, b: sc, fatal: { a: "upheld", b: "none" }, pick: "a", critique: "Side A leaks the handle." } })) {
  setArenaExchange("live");
  const line = (id: string) => ({ id, lineage: id, status: "alive" as const, attempts: 0, eliminations: 0, cards: 0, lostTo: [], lastLoss: null, hasOutput: true, approach: "" });
  const view: BracketView = { run: "demo", dir: "agents/runtime/bracket/demo", tier: "S1", round: 1, phase: "done", champion: "L001", log: [], lines: [line("L001"), line("L002")], matches: [match] };
  const r = render(<ArenaBoard view={view} readExchange={read} />);
  fireEvent.click([...r.container.querySelectorAll("button")].find((b) => (b.textContent ?? "").includes("R1M1"))!);
  await waitFor(() => expect(r.container.querySelector("aside [data-attack]")).not.toBeNull());
  return r.container.querySelector("aside") as HTMLElement;
}
const verdictParts = (aside: HTMLElement) => {
  const text = aside.textContent ?? "";
  return { points: text.includes("Points"), winner: /Winner/.test(text), pick: text.includes("Judge's pick"), fatalRow: [...aside.querySelectorAll("dt")].some((d) => d.textContent === "FATAL"), critique: text.includes("Side A leaks the handle.") };
};
const shown = { points: true, winner: true, pick: true, fatalRow: true, critique: true };
const hidden = { points: false, winner: false, pick: false, fatalRow: false, critique: false };

describe("the real flyout while stepping", () => {
  it("hides the scores, winner, judge's pick, FATAL ruling and critique before the verdict step, and shows them at it and in Show all", async () => {
    const aside = await openFlyout();
    expect(verdictParts(aside)).toEqual(shown);
    fireEvent.click(screen.getByRole("button", { name: "Step through the files" }));
    expect(verdictParts(aside)).toEqual(hidden);
    next();
    next();
    expect(aside.textContent).toContain("Step 3 of 4");
    expect(verdictParts(aside)).toEqual(hidden);
    next();
    expect(aside.textContent).toContain("verdict.json");
    expect(verdictParts(aside)).toEqual(shown);
    fireEvent.click(screen.getByRole("button", { name: "Previous file" }));
    expect(verdictParts(aside)).toEqual(hidden);
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(verdictParts(aside)).toEqual(shown);
  });

  it("a winner chip does not mark the winner before the verdict step", async () => {
    const aside = await openFlyout();
    fireEvent.click(screen.getByRole("button", { name: "Step through the files" }));
    const chip = [...aside.querySelectorAll("button")].find((b) => b.textContent === "L001")!;
    expect(chip.className).not.toContain("text-ac-ok-text");
  });
});

describe("keyboard focus while stepping", () => {
  it("entering stepping focuses Next; leaving focuses Step through the files", async () => {
    await open();
    const start = screen.getByRole("button", { name: "Step through the files" });
    start.focus();
    fireEvent.keyDown(start, { key: "Enter" });
    fireEvent.click(start);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next file" })));
    const all = screen.getByRole("button", { name: "Show all" });
    all.focus();
    fireEvent.click(all);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Step through the files" })));
  });

  it("with two files, entering lands on an enabled Next", async () => {
    const two = m({ exchange: { a: { ...sideA, fileTimes: { attacks: t(1) } }, b: none, verdictFileTime: t(4) } });
    await open(two);
    fireEvent.click(screen.getByRole("button", { name: "Step through the files" }));
    expect((document.activeElement as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next file" }));
  });
});
