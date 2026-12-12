// Crowd roadmap CQ1, arena 2026-12-12 (16 of 16): the explorers' display name is
// "explorers" in English and "Erkunder" in German; the CLI's internal noun
// (`EXPLORER_NOUN` in src/swarm-target.ts) stays apart from this label.
import { describe, expect, it } from "vitest";

import { swarm as de } from "./de/swarm";
import { swarm as en } from "./en/swarm";

describe("explorers label (CQ1)", () => {
  it("names the members explorers in English and Erkunder in German", () => {
    expect(en["swarm.target.line"]).toMatch(/^Explorers\b/);
    expect(de["swarm.target.line"]).toMatch(/^Erkunder\b/);
  });

  it("uses no other word for them in either language", () => {
    const words = (o: Record<string, string>) => Object.values(o).join("\n");
    expect(words(en)).not.toMatch(/\b(scouts?|visitors? agents?|testers?)\b/i);
    expect(words(de)).not.toMatch(/\b(Späher|Scouts?|Entdecker)\b/);
  });
});
