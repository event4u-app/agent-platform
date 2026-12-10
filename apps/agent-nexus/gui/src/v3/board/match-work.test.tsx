import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { setLangForTests } from "../../i18n/index.js";
import { ArenaBoard } from "./ArenaBoard.js";
import type { BracketMatch, BracketView } from "./types.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const line = (id: string) => ({ id, lineage: id, status: "alive" as const, attempts: 0, eliminations: 0, cards: 0, lostTo: [], lastLoss: null, hasOutput: true, approach: `${id} angle` });
const view = (extra: Partial<BracketMatch>): BracketView => ({
  run: "demo", dir: "agents/runtime/bracket/demo", tier: "S1", round: 1, phase: "judging", champion: null, log: [],
  lines: [line("L001"), line("L002")],
  matches: [{ id: "R1M3", round: 1, a: "L001", b: "L002", verdict: null, winner: null, loser: null, notes: [], signals: [], appeal: null, ...extra }],
});

const cases: Array<[string, Partial<BracketMatch>, string, string]> = [
  ["judge", { judging: { agentId: "x" } }, "Judging", "Wird bewertet"],
  ["attack-a", { working: { role: "attack", side: "a", agentId: "x" } }, "Attacking side B", "Greift Seite B an"],
  ["attack-b", { working: { role: "attack", side: "b", agentId: "x" } }, "Attacking side A", "Greift Seite A an"],
  ["defend-b", { working: { role: "defend", side: "b", agentId: "x" } }, "Defending side B", "Verteidigt Seite B"],
  ["other", { working: { role: "other", agentId: "x" } }, "An agent works on this match", "Ein Agent arbeitet an diesem Duell"],
];

describe("a match says who works on it", () => {
  for (const [name, extra, en, de] of cases) {
    it(`${name}: en and de words on the tile`, () => {
      const a = render(<ArenaBoard view={view(extra)} />);
      expect(a.container.textContent).toContain(en);
      a.unmount();
      setLangForTests("de");
      const b = render(<ArenaBoard view={view(extra)} />);
      expect(b.container.textContent).toContain(de);
      expect(b.container.textContent).not.toContain(en);
    });
  }
});
