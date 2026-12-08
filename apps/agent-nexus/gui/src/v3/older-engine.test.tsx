// An older engine behind a newer CLI (road-to-parts-that-say-what-they-can-do 1.6): the window
// reads `engine status --json` and says what the running engine cannot do, with the restart,
// as `capabilityNote` does in the CLI. The answers are the CLI's own shapes; no engine runs.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { emptyViewModel } from "../vm/load.js";
import { DEFAULT_APPEARANCE } from "./themes/resolve.js";
import { engineShortfall, parseEngine } from "./adapter/feeds.js";
import { toV3Data, type AdapterEnv } from "./adapter/data.js";
import { emptyFeeds } from "./adapter/useFeeds.js";
import { V3Window } from "./window.js";
import { data, slots } from "./window-fixture.js";

const NOW = Date.parse("2026-12-08T10:00:00");
const env: AdapterEnv = {
  now: NOW,
  appearance: DEFAULT_APPEARANCE,
  prefersDark: true,
  focusTerminal: true,
  engineDownSince: null,
  plan: { folder: "~", gitState: null, worktree: false, tool: "claude", model: "", thinking: "", where: "terminal" },
  terminalApp: "",
  changes: new Map(),
  wantChanges: () => {},
};

const base = { running: true, address: "/s", protocol: 1, pid: 56066, driver: "node:sqlite", hostedRunning: 0, service: "not-installed" };
/** Today's engine: the whole catalog. */
const TODAY = { ...base, capabilities: { ingest: 1, hook: 1, sessions: 1, children: 1, watch: 1, timeline: 1 } };
/** An engine from before the map: today's CLI prints `capabilities: null` (the probed answer). */
const NO_MAP = { ...base, capabilities: null };
/** An engine whose map lacks `watch` and has `timeline` at another contract. */
const NO_WATCH = { ...base, capabilities: { ingest: 1, hook: 1, sessions: 1, children: 1, timeline: 0 } };
/** A CLI from before `capabilities` was printed: the window cannot tell what its engine can do. */
const OLDER_CLI = { running: true, address: "/s", protocol: 1, pid: 1, driver: "node:sqlite", hostedRunning: 0, service: "not-installed" };

const healthOf = (answer: unknown) => toV3Data(emptyViewModel(NOW), { ...emptyFeeds(), engine: parseEngine(JSON.parse(JSON.stringify(answer))) }, env).health;

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

describe("older engine (1.6)", () => {
  it("parseEngine keeps protocol and the capability map; an absent map stays absent", () => {
    expect(parseEngine(TODAY)).toMatchObject({ running: true, protocol: 1, capabilities: TODAY.capabilities });
    expect(parseEngine(NO_MAP)).toMatchObject({ protocol: 1, capabilities: null });
    expect("capabilities" in parseEngine(OLDER_CLI)).toBe(false);
  });

  it("the shortfall: null map → unknown, missing keys named in catalog order, today's engine none", () => {
    expect(engineShortfall(parseEngine(NO_MAP))).toEqual({ missing: null });
    expect(engineShortfall(parseEngine(NO_WATCH))).toEqual({ missing: ["watch", "timeline"] });
    expect(engineShortfall(parseEngine(TODAY))).toBeNull();
    expect(engineShortfall(parseEngine(OLDER_CLI))).toBeNull();
    // A stopped engine is the down banner's, not this one's.
    expect(engineShortfall(parseEngine({ running: false, reason: "x", hostedRunning: 0, capabilities: null }))).toBeNull();
  });

  it("the adapter carries it on a ready health; today's answer and an older CLI carry none", () => {
    expect(healthOf(NO_MAP)).toEqual({ state: "ready", older: { missing: null } });
    expect(healthOf(NO_WATCH)).toEqual({ state: "ready", older: { missing: ["watch", "timeline"] } });
    expect(healthOf(TODAY)).toEqual({ state: "ready" });
    expect(healthOf(OLDER_CLI)).toEqual({ state: "ready" });
  });

  it("the window shows the line with the restart, in English", () => {
    const act = vi.fn();
    render(<V3Window data={{ ...data(), health: healthOf(NO_MAP) }} slots={slots} act={act} />);
    expect(screen.getByText("An older engine runs that does not say what it can do. Restart it to run the one of this version: agent-nexus engine restart.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restart engine" }));
    expect(act).toHaveBeenCalledWith({ type: "restart-engine" });
    cleanup();
    render(<V3Window data={{ ...data(), health: healthOf(NO_WATCH) }} slots={slots} act={vi.fn()} />);
    expect(screen.getByText("An older engine runs that cannot: watch, timeline. Restart it to run the one of this version: agent-nexus engine restart.")).toBeTruthy();
  });

  it("the window shows the line in German", () => {
    setLangForTests("de");
    render(<V3Window data={{ ...data(), health: healthOf(NO_MAP) }} slots={slots} act={vi.fn()} />);
    expect(screen.getByText("Hier läuft eine ältere Engine, die nicht sagt, was sie kann. Starte sie neu, damit die dieser Version läuft: agent-nexus engine restart.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Engine neu starten" })).toBeTruthy();
    cleanup();
    render(<V3Window data={{ ...data(), health: healthOf(NO_WATCH) }} slots={slots} act={vi.fn()} />);
    expect(screen.getByText("Hier läuft eine ältere Engine, die Folgendes nicht kann: watch, timeline. Starte sie neu, damit die dieser Version läuft: agent-nexus engine restart.")).toBeTruthy();
  });

  it("today's answer shows no line", () => {
    render(<V3Window data={{ ...data(), health: healthOf(TODAY) }} slots={slots} act={vi.fn()} />);
    expect(screen.queryByText(/older engine/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Restart engine" })).toBeNull();
  });
});
