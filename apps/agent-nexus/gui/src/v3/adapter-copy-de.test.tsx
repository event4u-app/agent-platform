import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { pausedFacts, quietLabel, relativeAge, toV3Data } from "./adapter/data.js";
import { emptyViewModel } from "../vm/load.js";
import { emptyFeeds } from "./adapter/useFeeds.js";
import { DEFAULT_APPEARANCE } from "./themes/resolve.js";
import type { ChangesExtra } from "./adapter/feeds.js";
import { checkedAgo, checkedLine } from "./kit.js";
import { ToolsPage } from "./tools.js";
import type { SessionRow } from "../transforms.js";
import { isolatedLabel } from "../redesign/screens/tools.js";
import type { Account } from "../vm/types.js";

const row = (over: Partial<SessionRow>): SessionRow => ({ sessionId: "s1", status: "paused", live: false, ...over }) as SessionRow;
const NOW = 1_800_000_000_000;

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

describe("text built in .ts that a view shows, in German", () => {
  it("names a paused session's state in the chosen language", () => {
    setLangForTests("de");
    expect(pausedFacts(row({})).note).toBe("Pausiert · läuft nicht");
    expect(pausedFacts(row({ launch: { uncertain: true } } as Partial<SessionRow>)).note).toBe("Pausiert · läuft vielleicht noch");
    expect(pausedFacts(row({ launch: { resumeError: "x" } } as Partial<SessionRow>)).note).toBe("Fortsetzen fehlgeschlagen");
    expect(pausedFacts(row({ status: "interrupted" })).note).toBe("Unterbrochen, bevor es gespeichert hat");
    expect(pausedFacts(row({ status: "failed" })).note).toBe("Nicht gestartet");
    expect(pausedFacts(row({ status: "unknown" })).note).toBe("Unklar, ob es läuft");
    setLangForTests("en");
    expect(pausedFacts(row({})).note).toBe("Paused · not running");
  });

  it("says how old a shelf, stash or snapshot is, and never 'now ago'", () => {
    setLangForTests("de");
    expect(relativeAge(NOW - 5 * 60_000, NOW)).toBe("vor 5m");
    expect(relativeAge(NOW - 10_000, NOW)).toBe("jetzt");
    setLangForTests("en");
    expect(relativeAge(NOW - 3 * 3600_000, NOW)).toBe("3h ago");
    expect(relativeAge(NOW - 10_000, NOW)).toBe("now");
  });

  it("says how long a running child session has been quiet", () => {
    setLangForTests("de");
    expect(quietLabel(NOW - 34 * 60_000, NOW)).toBe("seit 34m keine Meldung");
    setLangForTests("en");
    expect(quietLabel(NOW - 34 * 60_000, NOW)).toBe("no update in 34m");
  });

  it("renders a limit row's check age and stale note in German", () => {
    setLangForTests("de");
    expect(checkedAgo(10_000)).toBe("soeben geprüft");
    expect(checkedAgo(4 * 60_000)).toBe("vor 4m geprüft");
    expect(checkedLine(4 * 60_000, "wird aktualisiert")).toBe("vor 4m geprüft · veraltet, wird aktualisiert");
    expect(checkedLine(4 * 60_000, null)).toBe("vor 4m geprüft");
  });

  it("renders a tool row's place line in German (path kept, label translated)", () => {
    setLangForTests("de");
    const accounts = [{ tool: "claude" }, { tool: "claude" }] as unknown as Account[];
    const where = ["/usr/local/bin/claude", isolatedLabel("claude", accounts)].filter(Boolean).join(" · ");
    render(<ToolsPage rows={[{ id: "claude", name: "Claude Code", where, version: "2.1.0", status: "ok", latest: null }]} checking={false} on={{ check: () => {}, update: () => {}, install: () => {} }} />);
    expect(screen.getByText("/usr/local/bin/claude · 2 Konten isoliert")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Jetzt prüfen/ })).toBeTruthy();
  });

  it("the adapter hands the window German rows: a quiet session, its shelves and stashes, the local snapshot", () => {
    setLangForTests("de");
    const MIN = 60_000;
    const row = { provider: "claude", profile: "work", sessionId: "p", projectDir: "-r", cwd: "/r", mtimeMs: NOW - 40 * MIN, live: true, summary: "p", runtime: { state: "working", source: "host", observedAt: NOW - 34 * MIN, unconfirmed: true } } as unknown as SessionRow;
    const extra: ChangesExtra = { source: { kind: "local", snapshot: NOW - 5 * MIN }, shelves: [{ id: "s1", message: "wip", created: NOW - 5 * MIN, kind: "local", full: false, files: 2 }], stashes: [{ ref: "stash@{0}", message: "x", branch: null, created: NOW - 10_000, files: 1 }] };
    const d = toV3Data({ ...emptyViewModel(NOW), sessionRows: [row] }, emptyFeeds(), { now: NOW, appearance: DEFAULT_APPEARANCE, prefersDark: true, focusTerminal: true, engineDownSince: null, plan: { folder: "/r", gitState: null, worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" }, terminalApp: "Terminal.app", changes: new Map(), wantChanges: () => {}, changesExtra: new Map([["claude/work/p", extra]]) });
    expect(d.sessions.find((x) => x.key === "claude/work/p")!.quiet).toBe("seit 34m keine Meldung");
    expect(d.shelves!("claude/work/p")[0]!.ago).toBe("vor 5m");
    expect(d.stashes!("claude/work/p")[0]!.ago).toBe("jetzt");
    expect(d.changesSource!("claude/work/p")).toEqual({ kind: "local", snapshot: "vor 5m" });
  });
});
