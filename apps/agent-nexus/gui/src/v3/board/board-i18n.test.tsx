import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { setLangForTests } from "../../i18n/index.js";
import { phaseLabel, reasonLabel } from "./arena-model.js";
import { ArenaBoard } from "./ArenaBoard.js";
import { CouncilBoard } from "./CouncilBoard.js";
import { WorkflowBoard } from "./WorkflowBoard.js";
import type { BracketView, CouncilView, Scores, WorkflowRun } from "./types.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const sc = (n: number): Scores => ({ correctness: n, requirements: n, robustness: n, clarity: n, efficiency: n });
const line = (id: string, status: BracketView["lines"][number]["status"], extra: Partial<BracketView["lines"][number]> = {}) => ({ id, lineage: id, status, attempts: 0, eliminations: 0, cards: 0, lostTo: [], lastLoss: null, hasOutput: true, approach: `${id} angle`, ...extra });

const bracket = (): BracketView => ({
  run: "demo",
  dir: "agents/runtime/bracket/demo",
  taskTitle: "Sign the app",
  tier: "S1",
  round: 2,
  phase: "judging",
  champion: null,
  log: [],
  lines: [line("L001", "alive"), line("L002", "eliminated", { lostTo: ["L001"], eliminations: 1, lastLoss: { match: "R1M1", upheldFatal: false } }), line("L003", "alive")],
  matches: [
    { id: "R1M1", round: 1, a: "L001", b: "L002", verdict: { a: sc(8), b: sc(6), fatal: { a: "none", b: "none" }, pick: "b" }, winner: "L001", loser: "L002", notes: ["pick b overruled by points (80 vs 60)"], signals: [], appeal: "declined" },
    { id: "R2M1", round: 2, a: "L001", b: "L003", verdict: null, winner: null, loser: null, notes: [], signals: [], appeal: null, judging: { agentId: "j1", doing: "Bash · npm test" } },
  ],
});

describe("board i18n (German view shows no English display text)", () => {
  it("phase text is translated; English stays", () => {
    expect(phaseLabel(bracket())).toBe("Round 2 — judges at work");
    setLangForTests("de");
    expect(phaseLabel(bracket())).not.toMatch(/Round|judges/);
    expect(phaseLabel({ phase: "appeals", round: 2, champion: null })).not.toMatch(/appeals/);
    expect(phaseLabel({ phase: "done", round: 2, champion: "L001" })).toContain("L001");
  });

  it("elimination reasons are translated in the arena view", () => {
    setLangForTests("de");
    const { container } = render(<ArenaBoard view={bracket()} />);
    expect(container.textContent).not.toMatch(/on points|pick overruled|judges at work/);
    expect(reasonLabel("on points")).not.toBe("on points");
    setLangForTests("en");
    expect(reasonLabel("on points (pick overruled)")).toBe("on points (pick overruled)");
    expect(reasonLabel("something else")).toBe("something else");
  });

  it("progress count uses the plural of the total", () => {
    const open = () => {
      const b = bracket();
      render(<ArenaBoard view={{ ...b, matches: b.matches.slice(1) }} />);
      fireEvent.click(screen.getAllByText("R2M1")[0].closest("button")!);
      return screen.getByRole("complementary").textContent ?? "";
    };
    expect(open()).toMatch(/0 of at least 1 match decided/);
    cleanup();
    setLangForTests("de");
    expect(open()).toMatch(/0 von mindestens 1 Duell entschieden/);
  });

  it("council quorum shows a translated state word", () => {
    const council = { name: "c", seats: [], absent: [], rounds: [], quorum: { status: "concluded", total: 3, present: 2 }, open: false, decision: "x" } as unknown as CouncilView;
    setLangForTests("de");
    const { container } = render(<CouncilBoard council={council} />);
    expect(container.textContent).not.toMatch(/concluded/);
  });

  it("workflow chip tooltip shows a translated state", () => {
    const run: WorkflowRun = { runId: "w", name: "n", status: "running", phases: ["P"], resumed: false, agents: [{ agentId: "a", label: "judge:1", phase: "P", state: "failed", attempts: 2 }] };
    setLangForTests("de");
    const { container } = render(<WorkflowBoard runs={[run]} />);
    expect(container.querySelector("button")!.getAttribute("title")).not.toMatch(/failed/);
  });
});
