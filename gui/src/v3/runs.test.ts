import { describe, expect, it } from "vitest";
import { runName, runRows, runningCounts } from "./runs.js";
import type { ChildModel } from "./sessions.js";

const c = (id: string, label: string, kind: ChildModel["kind"], state: ChildModel["state"], children?: ChildModel[]): ChildModel => ({ id, label, kind, state, source: "files", ...(children ? { children } : {}) });

describe("runs", () => {
  const sessions = [
    { key: "a", title: "Arena session", children: [c("board:a|arena:x", "Arena · x · round 2", "arena-board", "working", [c("board:a|workflow:w1", "x-arena-judge · 1/2", "workflow", "working")]), c("board:a|council", "Council", "council-board", "done")] },
    { key: "b", title: "Panel session", children: [c("board:b|workflow:p", "panel-decide · 2/4", "workflow", "working"), c("board:b|workflow:q", "build · 1/1", "workflow", "done"), c("s1", "Explore", "subagent", "working")] },
  ];
  it("finds arenas, councils and panels at the top level only", () => {
    const rows = runRows(sessions);
    expect(rows.map((r) => [r.kind, r.id])).toEqual([
      ["arena", "board:a|arena:x"],
      ["council", "board:a|council"],
      ["panel", "board:b|workflow:p"],
    ]);
    expect(runningCounts(rows)).toEqual({ arena: 1, council: 0, panel: 1 });
  });
  it("drops the kind prefix from the name", () => {
    expect(runName(runRows(sessions)[0])).toBe("x · round 2");
  });
  it("counts a Workflow run named as an arena when no bracket claims it, running while it runs (audit 85)", () => {
    const rows = runRows([{ key: "w", title: "Workflow arena", children: [c("board:w|workflow:r1", "pr-gate-arena · 3/10", "workflow", "working"), c("board:w|workflow:r2", "classify-ui · 1/1", "workflow", "done")] }]);
    expect(rows.map((r) => [r.kind, r.id, r.running])).toEqual([["arena", "board:w|workflow:r1", true]]);
    expect(runningCounts(rows).arena).toBe(1);
  });
  it("lists each /panel run the session shows; it opens the session (audit 86)", () => {
    const rows = runRows([{ key: "p", title: "Plan review", children: [], panels: [{ command: "panel:decide", args: "plan.md §3", running: false }, { command: "panel:review", args: "", running: true }] }]);
    expect(rows.map((r) => [r.kind, r.id, runName(r), r.running])).toEqual([
      ["panel", "panel:p#0", "decide · plan.md §3", false],
      ["panel", "panel:p#1", "review", true],
    ]);
  });
  it("an arena several sessions name is one row, on the session that drove it", () => {
    const board = (key: string, kids?: ChildModel[]) => ({ key, title: key, cwd: "/r", children: [c(`board:${key}|arena:x`, "Arena · x · L007 wins", "arena-board", "done", kids)] });
    const rows = runRows([board("reader"), board("driver", [c("board:driver|workflow:w", "x-lines · 9/9", "workflow", "done")]), { ...board("elsewhere"), cwd: "/other" }]);
    expect(rows.map((r) => r.sessionKey)).toEqual(["driver", "elsewhere"]);
  });
});
