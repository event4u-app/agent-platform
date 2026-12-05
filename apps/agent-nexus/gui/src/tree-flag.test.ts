import { describe, expect, it } from "vitest";
import { treeFlag } from "./ipc.js";

describe("treeFlag", () => {
  it("sends nothing when the choice is the repository default, so a start inside a tree stays in it", () => {
    expect(treeFlag(true, true)).toEqual([]);
    expect(treeFlag(false, false)).toEqual([]);
    expect(treeFlag(false)).toEqual([]);
  });
  it("sends the flag that overrides the default", () => {
    expect(treeFlag(true, false)).toEqual(["--worktree"]);
    expect(treeFlag(false, true)).toEqual(["--no-worktree"]);
  });
});
