/**
 * No project record (road-to-projects-that-know-their-repositories AC1, J2): the whole chain from `sessions --json`
 * rows without `project` to the drawn window. Whether `project list` was not read yet (null), says "none" ([]) or the
 * CLI lacks it (older-cli: none), every row is derived from its repository as at the pin, no row carries a stored
 * project, the dialog has no Project field and the header has no switcher — also with the Projects page slot present,
 * as the real window always has it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { SessionRow } from "../transforms.js";
import { emptyViewModel } from "../vm/load.js";
import type { Account, ViewModel } from "../vm/types.js";
import { DEFAULT_APPEARANCE } from "./themes/resolve.js";
import { toV3Data, type AdapterEnv } from "./adapter/data.js";
import { emptyFeeds } from "./adapter/useFeeds.js";
import { V3Window } from "./window.js";
import { slots } from "./window-fixture.js";
import { installMemoryStorage } from "../redesign/engines/test-storage.js";

installMemoryStorage();
afterEach(cleanup);

const NOW = Date.parse("2026-11-03T15:00:00");

const account = (name: string): Account => ({
  id: `claude:${name}`,
  tool: "claude",
  name,
  identity: `${name}@example.com`,
  plan: "max",
  label: null,
  color: "blue",
  isDefault: false,
  state: "ready",
  windows: [],
  checkedAt: NOW - 1000,
  resetCredits: null,
  threshold: 90,
  protection: null,
  auth: null,
  surfaces: [],
  liveSessions: 0,
  pools: [],
});

const git = (toplevel: string, repoRoot: string, branch: string) => ({ toplevel, repoRoot, branch, headSha: "a", dirty: false, changed: 0, ahead: 0, behind: 0, upstream: null, remote: null, worktree: toplevel !== repoRoot, cwd: toplevel, cwdSource: "hook" as const });

/** `sessions --json` rows as the CLI answers them with no projects.json: no `project`, no `repositories`. */
const ROWS: SessionRow[] = [
  { provider: "claude", profile: "work", sessionId: "main", projectDir: "-code-shop", cwd: "/code/shop", mtimeMs: NOW - 60_000, live: true, summary: "on main", git: git("/code/shop", "/code/shop", "main") },
  { provider: "claude", profile: "work", sessionId: "tree", projectDir: "-code-shop", cwd: "/code/shop/.worktrees/x", mtimeMs: NOW - 120_000, live: true, summary: "in a tree", git: git("/code/shop/.worktrees/x", "/code/shop", "worktree-x") },
  { provider: "claude", profile: "work", sessionId: "plain", projectDir: "-tmp-scratch", cwd: "/tmp/scratch", mtimeMs: NOW - 180_000, live: true, summary: "no git", git: null },
];

function env(projects: AdapterEnv["projects"] | "omit"): AdapterEnv {
  return {
    now: NOW,
    appearance: DEFAULT_APPEARANCE,
    prefersDark: true,
    focusTerminal: true,
    engineDownSince: null,
    plan: { folder: "/code/shop", gitState: null, worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" },
    terminalApp: "Terminal.app",
    changes: new Map(),
    wantChanges: () => {},
    ...(projects === "omit" ? {} : { projects }),
  };
}

const vm = (): ViewModel => ({ ...emptyViewModel(NOW), accounts: [account("work")], sessionRows: ROWS });

describe("AC1: no project record", () => {
  for (const [label, projects] of [["not read yet", null], ["read: none", []], ["not passed", "omit"]] as const) {
    it(`${label}: rows derive their project from the repository as at the pin; nothing is stored`, () => {
      const d = toV3Data(vm(), emptyFeeds(), env(projects as AdapterEnv["projects"] | "omit"));
      expect(d.table.map((r) => [r.key, r.project, r.projectRoot, r.projectId])).toEqual([
        ["claude/work/main", "shop", "/code/shop", null],
        ["claude/work/tree", "shop", "/code/shop", null],
        ["claude/work/plain", "scratch", "/tmp/scratch", null],
      ]);
      expect(d.bar("claude/work/tree")?.place?.project).toBe("shop");
      expect(d.bar("claude/work/plain")?.place?.project).toBe("scratch");
      // No checkouts list for a one-repository session (4.1: only with two or more).
      expect(d.bar("claude/work/main")?.place && "checkouts" in d.bar("claude/work/main")!.place!).toBe(false);
      expect(d.newSession.facts.projects).toBeUndefined();
      expect(d.projects ?? []).toEqual([]);
    });
  }

  it("the window, with the Projects page slot present as in the app: no switcher, and the dialog has no Project field", () => {
    const d = toV3Data(vm(), emptyFeeds(), env([]));
    render(<V3Window data={d} slots={{ ...slots, projects: () => <section aria-label="Projects page" /> }} act={vi.fn()} platform="mac" />);
    expect(screen.queryByRole("combobox", { name: "Project scope" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /New session/ })[0]!);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("combobox", { name: "Project" })).toBeNull();
    expect(within(dialog).getByRole("combobox", { name: "Folder" })).toBeTruthy();
  });

  // The two entry points this roadmap added (3.1, 3.5) stay with no record: the stripe's Projects button is how the
  // window reads the stored projects again and its page says how to add one; the search's Projects tab lists nothing.
  // Additive, nothing at the pin changed (decision recorded at AC1).
  it("the Projects button and the search's Projects tab are there and empty; nothing existing changed", () => {
    render(<V3Window data={toV3Data(vm(), emptyFeeds(), env([]))} slots={{ ...slots, projects: () => <section aria-label="Projects page" /> }} act={vi.fn()} platform="mac" />);
    expect(screen.getByRole("button", { name: "Projects" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const search = screen.getByRole("dialog", { name: "Go to or do" });
    fireEvent.click(within(search).getByRole("tab", { name: /Projects/ }));
    expect(within(search).queryAllByRole("option")).toEqual([]);
  });
});
