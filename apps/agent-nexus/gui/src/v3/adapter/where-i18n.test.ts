/** The reply location of a session outside Nexus ("your terminal") follows the app language. */
import { afterEach, describe, expect, it } from "vitest";
import type { SessionRow } from "../../transforms.js";
import { setLangForTests } from "../../i18n/index.js";
import { emptyViewModel } from "../../vm/load.js";
import { DEFAULT_APPEARANCE } from "../themes/resolve.js";
import { toV3Data, type AdapterEnv } from "./data.js";
import { emptyFeeds } from "./useFeeds.js";

afterEach(() => setLangForTests("en"));

const NOW = Date.parse("2026-11-03T15:00:00");
const env = (): AdapterEnv => ({
  now: NOW,
  appearance: DEFAULT_APPEARANCE,
  prefersDark: true,
  focusTerminal: true,
  engineDownSince: null,
  plan: { folder: "/r/app", gitState: null, worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" },
  terminalApp: "Terminal.app",
  changes: new Map(),
  wantChanges: () => {},
});
const row = (over: Partial<SessionRow>): SessionRow => ({ provider: "claude", profile: "work", sessionId: "x", projectDir: "-r", cwd: "/r/app", mtimeMs: NOW - 60_000, live: true, summary: "task", ...over });
const build = (rows: SessionRow[]) => toV3Data({ ...emptyViewModel(NOW), sessionRows: rows }, emptyFeeds(), env());

describe("where a session outside Nexus runs", () => {
  it("'your terminal' is English by default and 'deinem Terminal' in German; product names stay", () => {
    const rows = [row({ provider: "codex", sessionId: "c" }), row({ sessionId: "unread" }), row({ sessionId: "desk", surface: "desktop-app" })];
    expect(build(rows).bar("codex/work/c")?.where).toBe("your terminal");
    setLangForTests("de");
    const d = build(rows);
    expect(d.bar("codex/work/c")?.where).toBe("deinem Terminal");
    expect(d.bar("claude/work/unread")?.where).toBe("deinem Terminal");
    expect(d.bar("claude/work/desk")?.where).toBe("Claude Desktop");
  });
});
