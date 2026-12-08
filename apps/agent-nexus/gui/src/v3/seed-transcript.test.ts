import { describe, expect, it } from "vitest";

// The render harness's seeded home. The CLI reads a session's activity from its last recorded event (capped by the file time), so a
// seeded live session must end its transcript at its "last active" time, or the window files it under 24h and Current stays empty.
const seed = (await import(/* @vite-ignore */ "../../scripts/screenshots/" + "seed.mjs")) as {
  SESSIONS: { live: boolean; lastAgo: number; startAgo: number; summary: string }[];
  sessionTranscript: (s: unknown, cwd: string, now: number) => string;
};
const CURRENT_MS = 3_600_000;

const lastEventMs = (text: string) =>
  Math.max(...text.trim().split("\n").map((l) => Date.parse((JSON.parse(l) as { timestamp?: string }).timestamp ?? "")).filter((n) => !Number.isNaN(n)));

describe("the seeded home's transcripts", () => {
  const now = Date.UTC(2026, 11, 8, 12, 0, 0);
  it("end at each session's last-active time, so a live one stays Current", () => {
    for (const s of seed.SESSIONS) {
      const last = lastEventMs(seed.sessionTranscript(s, "/x/dev/p", now));
      expect(last, s.summary).toBe(now - s.lastAgo);
      if (s.live) expect(now - last, s.summary).toBeLessThanOrEqual(CURRENT_MS);
    }
  });
  it("keep the events in order, none before the start", () => {
    for (const s of seed.SESSIONS) {
      const ts = seed.sessionTranscript(s, "/x/dev/p", now).trim().split("\n").map((l) => Date.parse((JSON.parse(l) as { timestamp?: string }).timestamp ?? "")).filter((n) => !Number.isNaN(n));
      expect([...ts].sort((a, b) => a - b), s.summary).toEqual(ts);
      expect(ts[0]).toBeGreaterThanOrEqual(now - s.startAgo);
    }
  });
});
