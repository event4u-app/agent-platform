import { describe, it, expect, vi, beforeEach } from "vitest";

const { create, execute } = vi.hoisted(() => {
  const execute = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
  const create = vi.fn(() => ({ execute }));
  return { create, execute };
});
vi.mock("./cli-command.js", () => ({ Command: { create } }));

import * as ipc from "./ipc.js";

describe("v3 IPC calls", () => {
  beforeEach(() => {
    create.mockClear();
    execute.mockReset();
    execute.mockResolvedValue({ code: 0, stdout: "{}", stderr: "" });
  });

  it.each([
    [() => ipc.engineStatus(), ["engine", "status", "--json"]],
    [() => ipc.engineRestart(), ["engine", "restart"]],
    [() => ipc.hostList(), ["host", "list", "--json"]],
    [() => ipc.prStatus(), ["pr", "status", "--json"]],
    [() => ipc.openTargetsGlobal(), ["open-targets", "--json"]],
    [() => ipc.setOpenDefault("finder", "/r"), ["open-default", "finder", "--repo", "/r"]],
    [() => ipc.setOpenDefault("vscode"), ["open-default", "vscode"]],
    [() => ipc.setOpenTerminal("iterm"), ["open-terminal", "iterm"]],
    [() => ipc.openSessionIn("claude/w/1"), ["open", "claude/w/1"]],
    [() => ipc.openSessionIn("claude/w/1", "cursor"), ["open", "claude/w/1", "--with", "cursor"]],
    [() => ipc.focusSessionTerminal("claude/w/1"), ["focus", "claude/w/1"]],
    [() => ipc.libraryList(), ["sessions", "library", "--json"]],
    [() => ipc.setLibraryFlag("k", "pin", true), ["sessions", "pin", "k"]],
    [() => ipc.setLibraryFlag("k", "archive", false), ["sessions", "unarchive", "k"]],
    [() => ipc.setAutoKeep(false), ["sessions", "keep", "auto", "off"]],
    [() => ipc.dismissLaunch("l_abc123"), ["launches", "dismiss", "l_abc123"]],
    [() => ipc.setPromptSuggestions(false), ["prompt-suggestions", "off"]],
    [() => ipc.setBranchOffer(true), ["worktree-branch-offer", "on"]],
    [() => ipc.deleteMergedBranch("/r", "worktree-a", "0123456789abcdef0123456789abcdef01234567"), ["worktrees", "delete-branch", "/r", "worktree-a", "--tip", "0123456789abcdef0123456789abcdef01234567", "--yes", "--json"]],
    [() => ipc.setActiveCliRepair(true), ["active-cli-repair", "on"]],
    [() => ipc.sessionChanges("k"), ["changes", "k", "--json"]],
    [() => ipc.hostStart("claude", "/r", "work"), ["host", "start", "work", "--provider", "claude", "--cwd", "/r", "--json"]],
    [() => ipc.hostStart("claude", "/r", "work", { model: "opus", effort: "high", worktree: true }), ["host", "start", "work", "--provider", "claude", "--cwd", "/r", "--model", "opus", "--effort", "high", "--worktree", "--json"]],
    [() => ipc.hostStart("claude", "/r", undefined, { effort: "high", advisor: "opus" }), ["host", "start", "--provider", "claude", "--cwd", "/r", "--effort", "high", "--advisor", "opus", "--json"]],
    [() => ipc.hostStart("codex", "/r", undefined, { effort: "low" }), ["host", "start", "--provider", "codex", "--cwd", "/r", "--effort", "low", "--json"]],
    [() => ipc.hostEnd("k"), ["host", "end", "k", "--yes"]],
    [() => ipc.hostRespawn("k", { effort: "high" }), ["host", "respawn", "k", "--effort", "high"]],
    [() => ipc.cleanupMerged(), ["sessions", "cleanup", "--yes", "--json"]],
    [() => ipc.reviewAct("k", "stage", "a b.ts", "h1"), ["diff", "k", "stage", "--file", "a b.ts", "--hunk", "h1", "--json"]],
    [() => ipc.reviewAct("k", "discard", "img.png", undefined, "f1"), ["diff", "k", "discard", "--file", "img.png", "--file-hash", "f1", "--json"]],
    [() => ipc.continueSession("k"), ["continue", "k"]],
    [() => ipc.continueSession("k", "fix lint"), ["continue", "k", "--text", "fix lint"]],
    [() => ipc.environmentUp({ project: "p-0123abcd" }, "8h"), ["environment", "up", "--project", "p-0123abcd", "--for", "8h", "--machine", "local", "--json"]],
    [() => ipc.environmentUp({ project: "p-0123abcd" }, "8h", {}), ["environment", "up", "--project", "p-0123abcd", "--for", "8h", "--machine", "local", "--json"]],
    [() => ipc.environmentUp({ dir: "/Users/me/shop", tree: "feature-x" }, "4h", { search: "off", gps: "on" }), ["environment", "up", "--dir", "/Users/me/shop", "--tree", "feature-x", "--for", "4h", "--switch=gps=on", "--switch=search=off", "--machine", "local", "--json"]],
    [() => ipc.setEnvironmentNotices(true), ["environment-notices", "on"]],
    [() => ipc.setEnvironmentNotices(false), ["environment-notices", "off"]],
    [() => ipc.setEnvironmentAutosweep(true), ["environment", "autosweep", "on"]],
    [() => ipc.setEnvironmentAutosweep(false), ["environment", "autosweep", "off"]],
  ] as const)("%# runs the exact CLI line", async (call, args) => {
    await call();
    expect(create).toHaveBeenCalledWith("agent-nexus", [...args]);
  });

  it("Create PR sends everything the confirm bound, push URL and PR repository included", async () => {
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ ok: true, url: "https://github.com/o/r/pull/1" }), stderr: "" });
    await ipc.prCreate("k", { branch: "feat", head: "abc", remote: "origin", ref: "refs/heads/feat", pushUrl: "git@github.com:o/r.git", repo: "o/r", base: "main", title: "T" });
    expect(create).toHaveBeenCalledWith("agent-nexus", ["pr", "create", "k", "--base", "main", "--title", "T", "--expect-branch", "feat", "--expect-head", "abc", "--expect-remote", "origin", "--expect-ref", "refs/heads/feat", "--expect-push-url", "git@github.com:o/r.git", "--expect-repo", "o/r", "--yes", "--json"]);
  });

  it("Clean up's branches are kept only with a path, a branch, a main checkout and a head", async () => {
    const head = "0123456789abcdef0123456789abcdef01234567";
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ removed: ["/r/.worktrees/a"], skipped: [], branches: [{ path: "/r/.worktrees/a", branch: "worktree-a", main: "/r", head }, { path: "/r/.worktrees/b", branch: "worktree-b", main: "/r" }] }), stderr: "" });
    expect((await ipc.cleanupMerged()).branches).toEqual([{ path: "/r/.worktrees/a", branch: "worktree-a", main: "/r", head }]);
  });

  it("the environment notices setting reads `environment-notices status --json`; anything but true is off", async () => {
    execute.mockResolvedValueOnce({ code: 0, stdout: '{"enabled":true}', stderr: "" });
    expect(await ipc.getEnvironmentNotices()).toBe(true);
    expect(create).toHaveBeenLastCalledWith(expect.anything(), ["environment-notices", "status", "--json"]);
    execute.mockResolvedValueOnce({ code: 0, stdout: '{"enabled":false}', stderr: "" });
    expect(await ipc.getEnvironmentNotices()).toBe(false);
  });

  it("the autosweep switch reads `environment autosweep status --json`; anything but enabled true is off, a CLI without it is null", async () => {
    execute.mockResolvedValueOnce({ code: 0, stdout: '{"contract":1,"autosweep":{"enabled":true,"everyMs":300000}}', stderr: "" });
    expect(await ipc.environmentAutosweep()).toBe(true);
    expect(create).toHaveBeenLastCalledWith(expect.anything(), ["environment", "autosweep", "status", "--json"]);
    execute.mockResolvedValueOnce({ code: 0, stdout: '{"contract":1,"autosweep":{"enabled":"yes"}}', stderr: "" });
    expect(await ipc.environmentAutosweep()).toBe(false);
    execute.mockResolvedValueOnce({ code: 0, stdout: "{}", stderr: "" });
    expect(await ipc.environmentAutosweep()).toBe(false);
    execute.mockResolvedValueOnce({ code: 1, stdout: "", stderr: "usage: agent-nexus environment …" });
    expect(await ipc.environmentAutosweep()).toBeNull();
  });

  it("a failed environment call keeps the product's error object as detail", async () => {
    const error = { exit: 3, message: "held", needs: "capacity", capacity: { wouldHold: ["x"] } };
    execute.mockResolvedValueOnce({ code: 3, stdout: JSON.stringify({ error }), stderr: "" });
    expect(await ipc.environmentStart("e-1")).toEqual({ ok: false, reason: "failed", message: "held", code: 3, detail: error });
  });

  it("a failing engine call reads as a stopped engine", async () => {
    execute.mockResolvedValue({ code: 1, stdout: "", stderr: "boom" });
    expect(await ipc.engineStatus()).toEqual({ running: false, reason: "boom", hostedRunning: 0 });
  });

  it("changes and the review carry the count of files past the cap", async () => {
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ files: [{ status: "M", path: "a b.ts", added: 1, removed: 0 }], more: 4 }), stderr: "" });
    // A CLI that names no source, shelf or stash: git, and none of either (Changes | Shelf | Stash, 2026-11-27).
    expect(await ipc.sessionChanges("k")).toEqual({ files: [{ status: "M", path: "a b.ts", added: 1, removed: 0 }], more: 4, source: { kind: "git" }, stashes: [], shelves: [] });
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ files: [], shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, more: 4, fingerprint: "f" }), stderr: "" });
    expect(await ipc.sessionReview("k", "uncommitted")).toMatchObject({ more: 4 });
  });

  it("the review's base is sent only for Branch vs main, and its bases are read defensively", async () => {
    const body = { files: [], shared: [], base: null, baseRef: "main", note: null, omitted: 0, fingerprint: "f" };
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ ...body, bases: ["main", "side"] }), stderr: "" });
    expect(await ipc.sessionReview("k", "worktree", "fp", "/r", "side")).toMatchObject({ bases: ["main", "side"] });
    expect(create).toHaveBeenLastCalledWith("agent-nexus", ["diff", "k", "--repo", "/r", "--scope", "worktree", "--json", "--since", "fp", "--base", "side"]);
    await ipc.sessionReview("k", "uncommitted", undefined, undefined, "side");
    expect(create).toHaveBeenLastCalledWith("agent-nexus", ["diff", "k", "--scope", "uncommitted", "--json"]);
    await ipc.sessionReview("k", "worktree");
    expect(create).toHaveBeenLastCalledWith("agent-nexus", ["diff", "k", "--scope", "worktree", "--json"]);
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ ...body, bases: ["main", 3] }), stderr: "" });
    expect("bases" in ((await ipc.sessionReview("k", "worktree")) as object)).toBe(false);
  });

  it("the review's baseDefault is a ref or null, anything else is left out", async () => {
    const body = { files: [], shared: [], base: null, baseRef: "main", note: null, omitted: 0, fingerprint: "f" };
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ ...body, baseDefault: "main" }), stderr: "" });
    expect(await ipc.sessionReview("k", "worktree")).toMatchObject({ baseDefault: "main" });
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ ...body, baseDefault: null }), stderr: "" });
    expect(await ipc.sessionReview("k", "worktree")).toMatchObject({ baseDefault: null });
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ ...body, baseDefault: 3 }), stderr: "" });
    expect("baseDefault" in ((await ipc.sessionReview("k", "worktree")) as object)).toBe(false);
  });

  it("a resume check keeps its stable id and values; malformed ones are dropped from the extras", async () => {
    const body = { key: "k", target: "same_cwd", suggestion: "", cwd: null, commandLines: [], checks: [
      { ok: true, text: "a", id: "folder.exists", params: { cwd: "/r", pct: 4, bad: { x: 1 } } },
      { ok: false, text: "b" },
      { ok: true, text: "c", id: 7, params: "no" },
    ] };
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify(body), stderr: "" });
    expect((await ipc.resumePreflight("k")).checks).toEqual([
      { ok: true, text: "a", id: "folder.exists", params: { cwd: "/r", pct: 4 } },
      { ok: false, text: "b" },
      { ok: true, text: "c" },
    ]);
  });

  it("owner questions: the list reads `needs questions --json`; opening sends the path and the id only", async () => {
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ schema: 1, count: 1, repos: [{ repo: "/r", name: "r", questions: [{ id: "OQ-1", title: "T", trees: [{ path: "/r", branch: null }] }], unreadable: [{ path: "/r", branch: "x", reason: "symlink" }], error: "git-failed" }] }), stderr: "" });
    const got = await ipc.listOwnerQuestions();
    expect(create).toHaveBeenLastCalledWith("agent-nexus", ["needs", "questions", "--json"]);
    expect(got.count).toBe(1);
    expect(got.repos[0]).toMatchObject({ name: "r", error: "git-failed", unreadable: [{ reason: "symlink" }] });
    expect(got.repos[0]!.questions[0]!.trees[0]!.branch).toBeNull();
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ ok: true, target: "vscode", line: 3 }), stderr: "" });
    await ipc.openOwnerQuestion("/r", "OQ-1");
    expect(create).toHaveBeenLastCalledWith("agent-nexus", ["needs", "question-open", "--tree", "/r", "--id", "OQ-1", "--json"]);
  });

  it("--nth goes along only for a second or later occurrence", async () => {
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ ok: true, target: "vscode", line: 3 }), stderr: "" });
    await ipc.openOwnerQuestion("/r", "OQ-1", 2);
    expect(create).toHaveBeenLastCalledWith("agent-nexus", ["needs", "question-open", "--tree", "/r", "--id", "OQ-1", "--nth", "2", "--json"]);
    await ipc.openOwnerQuestion("/r", "OQ-1", 1);
    expect(create).toHaveBeenLastCalledWith("agent-nexus", ["needs", "question-open", "--tree", "/r", "--id", "OQ-1", "--json"]);
    await ipc.openOwnerQuestion("/r", "OQ-1", undefined);
    expect(create).toHaveBeenLastCalledWith("agent-nexus", ["needs", "question-open", "--tree", "/r", "--id", "OQ-1", "--json"]);
  });

  it("nth on a tree entry is read as an optional positive integer", async () => {
    const tree = (nth: unknown) => ({ path: "/r", branch: "b", nth });
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ schema: 1, count: 1, repos: [{ repo: "/r", name: "r", questions: [{ id: "OQ-1", title: "T", trees: [tree(2), tree(0), tree("3"), tree(1.5), tree(undefined)] }], unreadable: [] }] }), stderr: "" });
    const w = (await ipc.listOwnerQuestions()).repos[0]!.questions[0]!.trees;
    expect(w.map((x) => x.nth)).toEqual([2, undefined, undefined, undefined, undefined]);
  });

  it("a refused open throws the CLI's error", async () => {
    execute.mockResolvedValue({ code: 2, stdout: JSON.stringify({ ok: false, error: "gone" }), stderr: "" });
    await expect(ipc.openOwnerQuestion("/r", "OQ-1")).rejects.toThrow("gone");
  });

  it("needs carries its history", async () => {
    execute.mockResolvedValue({ code: 0, stdout: JSON.stringify({ items: [], away: null, history: [{ id: "1", kind: "ci", who: "w", what: "x", doneAt: "t" }] }), stderr: "" });
    expect((await ipc.listNeeds()).history).toHaveLength(1);
  });
});

describe("hostInterrupt", () => {
  beforeEach(() => {
    create.mockClear();
    execute.mockReset();
  });
  const line = (o: object) => JSON.stringify(o) + "\n";

  it("runs host interrupt <key> --json and returns its answer", async () => {
    const a = { v: 1, op: "interrupt", key: "claude/w/1", via: "host", status: "interrupted", reason: "the turn in claude/w/1 was interrupted; the session keeps running" };
    execute.mockResolvedValue({ code: 0, stdout: line(a), stderr: "" });
    await expect(ipc.hostInterrupt("claude/w/1")).resolves.toEqual(a);
    expect(create).toHaveBeenCalledWith("agent-nexus", ["host", "interrupt", "claude/w/1", "--json"]);
  });

  it("a refusal exits 1 with its JSON on stdout: still the answer, not a throw", async () => {
    const a = { v: 1, op: "interrupt", key: "claude/w/1", via: "host", status: "refused", reason: "no turn is running in claude/w/1", code: "not_running" };
    execute.mockResolvedValue({ code: 1, stdout: line(a), stderr: "" });
    await expect(ipc.hostInterrupt("claude/w/1")).resolves.toEqual(a);
  });

  it("no answer on stdout: throws the CLI's error text", async () => {
    execute.mockResolvedValue({ code: 1, stdout: "", stderr: "agent-nexus: tmux is not running\n" });
    await expect(ipc.hostInterrupt("claude/w/1")).rejects.toThrow("tmux is not running");
  });

  it("an answer of another shape is not taken for one", async () => {
    execute.mockResolvedValue({ code: 0, stdout: line({ ok: true }), stderr: "" });
    await expect(ipc.hostInterrupt("claude/w/1")).rejects.toThrow();
  });
});
