/** Visible text the v3 view model builds in data.ts follows the app language (i18n round 4).
 *  English stays byte-identical; prompts handed to the agent stay English. */
import { afterEach, describe, expect, it } from "vitest";
import type { SessionRow } from "../../transforms.js";
import { setLangForTests } from "../../i18n/index.js";
import { emptyViewModel } from "../../vm/load.js";
import { DEFAULT_APPEARANCE } from "../themes/resolve.js";
import { NEW_CHAT, folderGitState, nextStep, promptAction, toV3Data, type AdapterEnv } from "./data.js";
import { emptyFeeds } from "./useFeeds.js";

afterEach(() => setLangForTests("en"));

const NOW = Date.parse("2026-11-03T15:00:00");
const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({
  now: NOW,
  appearance: DEFAULT_APPEARANCE,
  prefersDark: true,
  focusTerminal: true,
  engineDownSince: null,
  plan: { folder: "/r/app", gitState: null, worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" },
  terminalApp: "Terminal.app",
  changes: new Map(),
  wantChanges: () => {},
  ...over,
});
const row = (over: Partial<SessionRow>): SessionRow => ({ provider: "claude", profile: "work", sessionId: "x", projectDir: "-r", cwd: "/r/app", mtimeMs: NOW - 60_000, live: true, summary: "task", ...over });
const build = (rows: SessionRow[], over: Partial<AdapterEnv> = {}) => toV3Data({ ...emptyViewModel(NOW), sessionRows: rows }, emptyFeeds(), env(over));

const pr = (over: Record<string, unknown>) =>
  ({ number: 7, url: "https://github.com/o/r/pull/7", lifecycle: "OPEN", ci: "SUCCESS", mergeable: "MERGEABLE", review: null, failingChecks: [], ...over }) as never;
const withPr = (p: never): SessionRow => row({ git: { branch: "b", upstream: "origin/b", ahead: 0, behind: 0, changed: 0, remote: "github.com/o/r" } as never, prs: [p] } as never);

describe("next step", () => {
  it("keeps its English words", () => {
    expect(nextStep(row({}), true)).toMatchObject({ text: "Waits for you in its terminal", action: "Focus terminal" });
    expect(nextStep(withPr(pr({ ci: "FAILURE", failingChecks: ["lint"] })), false)).toMatchObject({ text: "CI failing: lint", action: "Open checks" });
    expect(nextStep(withPr(pr({ mergeable: "CONFLICTING" })), false)).toMatchObject({ text: "PR #7 has a merge conflict", action: "Open PR" });
    expect(nextStep(withPr(pr({ review: "CHANGES_REQUESTED" })), false)).toMatchObject({ text: "Changes requested on PR #7", action: "Open PR" });
    expect(promptAction(true)).toBe("Send to agent");
    expect(promptAction(false)).toBe("Copy prompt");
  });
  it("reads German; the prompt for the agent stays English", () => {
    setLangForTests("de");
    expect(nextStep(row({}), true)).toMatchObject({ text: "Wartet in seinem Terminal auf dich", action: "Terminal in den Vordergrund" });
    const ci = nextStep(withPr(pr({ ci: "FAILURE", failingChecks: [] })), false)!;
    expect(ci).toMatchObject({ text: "CI schlägt fehl: Checks", action: "Checks öffnen" });
    expect(nextStep(withPr(pr({ mergeable: "CONFLICTING" })), false)).toMatchObject({ text: "PR #7 hat einen Merge-Konflikt", action: "PR öffnen" });
    const cr = nextStep(withPr(pr({ review: "CHANGES_REQUESTED" })), false)!;
    expect(cr.text).toBe("Änderungen angefordert an PR #7");
    expect(cr.prompt).toMatch(/^Changes were requested on PR #7/);
    expect(promptAction(true)).toBe("An den Agenten senden");
    expect(promptAction(false)).toBe("Prompt kopieren");
  });
});

describe("review findings", () => {
  it("a PR number is never grouped like an amount", () => {
    expect(nextStep(withPr(pr({ number: 1234, mergeable: "CONFLICTING" })), false)!.text).toBe("PR #1234 has a merge conflict");
    setLangForTests("de");
    expect(nextStep(withPr(pr({ number: 1234, review: "CHANGES_REQUESTED" })), false)!.text).toBe("Änderungen angefordert an PR #1234");
  });
  it("German uses the Review action's words; one day is singular", () => {
    setLangForTests("de");
    expect(promptAction(true)).toBe("An den Agenten senden");
    const d = build([row({ sessionId: "one", kept: { state: "at-risk", daysLeft: 1 } } as never)]);
    expect(d.summary("claude/work/one")!.more.library).toBe("Claude entfernt sie in 1 Tag");
  });
  it("the folder's git state in the New-session dialog follows the language", () => {
    const git = (over: Record<string, unknown>) => row({ sessionId: String(Math.random()), git: { branch: "main", changed: 0, dirty: false, ...over } as never });
    expect(folderGitState("/r/app", [git({})])).toBe("main · clean");
    expect(folderGitState("/r/app", [git({ changed: 3, branch: "feat/x" })])).toBe("feat/x · 3 changed");
    setLangForTests("de");
    expect(folderGitState("/r/app", [git({})])).toBe("main · sauber");
    expect(folderGitState("/r/app", [git({ changed: 3, branch: "feat/x" })])).toBe("feat/x · 3 geändert");
    expect(folderGitState("/r/app", [git({ dirty: true })])).toBe("main · geändert");
    expect(folderGitState("/r/app", [git({ branch: null })])).toBe("losgelöst · sauber");
  });
});

describe("summary facts and palette", () => {
  const rows = [
    row({ sessionId: "kept", kept: { state: "kept" } } as never),
    row({ sessionId: "risk", kept: { state: "at-risk", daysLeft: 3 } } as never),
    row({ sessionId: "lost", kept: { state: "lost" } } as never),
    row({ sessionId: "none" }),
  ];
  it("keep their English words", () => {
    const d = build(rows);
    expect(d.summary("claude/work/kept")!.more.library).toBe("Kept in the vault");
    expect(d.summary("claude/work/risk")!.more.library).toBe("Claude removes it in 3 days");
    expect(d.summary("claude/work/lost")!.more.library).toBe("Transcript gone");
    expect(d.summary("claude/work/none")!.more.library).toBe("Not in the library");
    expect(d.summary("claude/work/none")!.more.host).toBe("Your terminal");
    expect(d.palette.find((p) => p.id === NEW_CHAT)).toMatchObject({ title: "New session in chat view", meta: "Claude, in this window" });
  });
  it("read German; product names stay", () => {
    setLangForTests("de");
    const d = build([...rows, row({ sessionId: "desk", surface: "desktop-app" })]);
    expect(d.summary("claude/work/kept")!.more.library).toBe("Im Tresor aufbewahrt");
    expect(d.summary("claude/work/risk")!.more.library).toBe("Claude entfernt sie in 3 Tagen");
    expect(d.summary("claude/work/lost")!.more.library).toBe("Transkript weg");
    expect(d.summary("claude/work/none")!.more.library).toBe("Nicht in der Bibliothek");
    expect(d.summary("claude/work/none")!.more.host).toBe("Dein Terminal");
    expect(d.summary("claude/work/desk")!.more.host).toBe("Claude Desktop");
    expect(d.palette.find((p) => p.id === NEW_CHAT)).toMatchObject({ title: "Neue Sitzung in der Chat-Ansicht", meta: "Claude, in diesem Fenster" });
  });
  it("the thinking note of a chat session reads German", () => {
    setLangForTests("de");
    const d = build([row({ sessionId: "c" })], { chats: new Map([["claude/work/c", {}]]) as never });
    expect(d.models!("claude/work/c")?.thinkingWhy).toBe("Wird beim Start des Chats festgelegt; wechsle zur Terminal-Ansicht, um es zu ändern.");
  });
});
