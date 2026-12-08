import { describe, expect, it } from "vitest";
import type { PaletteEntry } from "./overlays.js";
import { decorateSessions, paletteCommands, resumeOf, secondaryOf } from "./palette-commands.js";

const lib = (key: string, transcript: boolean, saved: boolean) => ({ key, transcript, vault: saved ? ({ state: "saved", bytes: 1 } as const) : ({ state: "none", cleanupInDays: null } as const) });
const table = [
  { key: "claude/w/live", live: true },
  { key: "claude/w/kept", live: false },
  { key: "claude/w/vault", live: false },
  { key: "claude/w/gone", live: false },
];
const library = [lib("claude/w/live", true, false), lib("claude/w/kept", true, false), lib("claude/w/vault", false, true), lib("claude/w/gone", false, false)];

describe("resumeOf", () => {
  it("a live session cannot resume; a kept one can; a vault-only one restores first; a lost one has nothing", () => {
    expect(resumeOf("claude/w/live", table, library)).toBeNull();
    expect(resumeOf("claude/w/kept", table, library)).toEqual({ fromVault: false });
    expect(resumeOf("claude/w/vault", table, library)).toEqual({ fromVault: true });
    expect(resumeOf("claude/w/gone", table, library)).toBeNull();
    expect(resumeOf("claude/w/unknown", table, library)).toBeNull();
  });
});

describe("secondaryOf", () => {
  const e = (o: Partial<PaletteEntry>): PaletteEntry => ({ id: "x", group: "sessions", title: "t", ...o });
  it("sessions, projects and branches and page commands open in a tab; action commands have none; an explicit one wins", () => {
    expect(secondaryOf(e({}))).toBe("tab");
    expect(secondaryOf(e({ group: "projects" }))).toBe("tab");
    expect(secondaryOf(e({ group: "branches", id: "pr:a" }))).toBe("tab");
    expect(secondaryOf(e({ group: "commands", id: "page:library" }))).toBe("tab");
    expect(secondaryOf(e({ group: "commands", id: "cmd:end" }))).toBeNull();
    expect(secondaryOf(e({ group: "commands", id: "chat:new" }))).toBeNull();
    expect(secondaryOf(e({ secondary: "resume" }))).toBe("resume");
  });
});

describe("decorateSessions", () => {
  it("marks a not-live resumable session row with the resume secondary and leaves the rest", () => {
    const rows: PaletteEntry[] = [
      { id: "claude/w/live", group: "sessions", title: "a" },
      { id: "claude/w/kept", group: "sessions", title: "b" },
      { id: "claude/w/gone", group: "sessions", title: "c" },
      { id: "page:library", group: "commands", title: "Library" },
    ];
    expect(decorateSessions(rows, table, library).map((r) => r.secondary)).toEqual([undefined, "resume", undefined, undefined]);
  });
});

describe("paletteCommands", () => {
  const hints = { move: "⌘⇧M", start: "⌘N" };
  const ids = (c: PaletteEntry[]) => c.map((x) => x.id);
  it("always offers a new session; no active session offers nothing else", () => {
    const c = paletteCommands({ active: null, canMove: false, resume: null, hints });
    expect(ids(c)).toEqual(["cmd:new"]);
    expect(c[0].hint).toBe("⌘N");
  });
  it("a live session: Move (when possible) and End, with the move hint, never Resume", () => {
    const c = paletteCommands({ active: { key: "k", title: "Billing", live: true }, canMove: true, resume: null, hints });
    expect(ids(c)).toEqual(["cmd:move", "cmd:end", "cmd:new"]);
    expect(c[0].title).toBe("Move Billing to another account…");
    expect(c[0].hint).toBe("⌘⇧M");
    expect(c[1].title).toBe("End Billing…");
  });
  it("a move that is not possible is left out; a kept session offers Resume instead of End", () => {
    const c = paletteCommands({ active: { key: "k", title: "Billing", live: false }, canMove: false, resume: { fromVault: false }, hints });
    expect(ids(c)).toEqual(["cmd:resume", "cmd:new"]);
    expect(c[0].title).toBe("Resume Billing…");
  });
});
