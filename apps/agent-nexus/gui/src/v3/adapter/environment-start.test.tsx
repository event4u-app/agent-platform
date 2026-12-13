/** The start dialog (road-to-environments-started-from-nexus 2.2): the package's StartDialog fed by `plan --json`,
 *  starting through `up --json`. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { EnvironmentAnswer, EnvironmentPlace } from "../../ipc.js";
import { setLangForTests, t } from "../../i18n/index.js";
import { useState } from "react";
import { StartEnvironmentDialog, startPlanOf, treePlaceOf, type EnvironmentStartIo } from "./environment-start.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const planAnswer = (over: Record<string, unknown> = {}): EnvironmentAnswer => ({
  ok: true,
  value: {
    contract: 1,
    plan: {
      id: "shop.main",
      weight: { memoryMiB: 1120 },
      clocks: { lifetime: { value: "4h", source: "manifest" }, retention: { value: "7d", source: "built-in" }, share: { value: "2h", source: "built-in" } },
      switches: [
        { name: "gps", kind: "switch", value: "off", values: ["on", "off"], source: "manifest" },
        { name: "search", kind: "switch", value: "on", values: ["on", "off"], source: "manifest" },
        { name: "payments", kind: "stack", value: "shared", values: ["off", "shared", "own"], source: "manifest" },
        { name: "web", kind: "dev", value: "watch", values: ["built", "watch"], source: "tree" },
      ],
      ...over,
    },
  },
});

function io(plan: EnvironmentAnswer, up: EnvironmentAnswer = { ok: true, value: { contract: 1, op: "op-1" } }): EnvironmentStartIo & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    plan: vi.fn(async (place: EnvironmentPlace) => (calls.push(["plan", place]), plan)),
    up: vi.fn(async (place: EnvironmentPlace, forValue: string, switches: Record<string, "on" | "off">) => (calls.push(["up", place, forValue, switches]), up)),
  };
}

async function open(fake: EnvironmentStartIo, onClose = vi.fn(), refresh = vi.fn(async () => {})) {
  render(<StartEnvironmentDialog place={{ project: "p-0123abcd" }} target="Shop" io={fake} onClose={onClose} refresh={refresh} />);
  await act(async () => {});
  return { onClose, refresh };
}

describe("startPlanOf", () => {
  it("reads the resolved lifetime, the on/off switches and the weight", () => {
    expect(startPlanOf(planAnswer())).toEqual({ ok: true, id: "shop.main", defaultLifetime: { value: "4h", source: "manifest" }, switches: { gps: "off", search: "on" }, weightMiB: 1120 });
  });

  it("the weight is the plan's own number, none from an older product that prints none", () => {
    for (const weight of [undefined, null, { memoryMiB: "lots" }, { memoryMiB: -1 }]) {
      const p = startPlanOf(planAnswer({ weight }));
      expect(p.ok && "weightMiB" in p).toBe(false);
    }
  });

  it("a plan without a lifetime clock starts from the built-in 8h", () => {
    const p = startPlanOf(planAnswer({ clocks: {} }));
    expect(p.ok && p.defaultLifetime).toEqual({ value: "8h", source: "built-in" });
  });

  it("a refused plan is its message", () => {
    const p = startPlanOf({ ok: false, reason: "no-manifest", message: "no environment.yml here", code: 2 });
    expect(p).toEqual({ ok: false, message: t("environments.start.planError", { message: "no environment.yml here" }) });
  });
});

describe("StartEnvironmentDialog", () => {
  it("asks for the plan of the place and shows the package's dialog with its default, switches and weight", async () => {
    const fake = io(planAnswer());
    await open(fake);
    expect(fake.calls).toEqual([["plan", { project: "p-0123abcd" }]]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByTestId("env-start-default").textContent).toContain("4h");
    expect((screen.getByRole("checkbox", { name: "gps" }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("checkbox", { name: "search" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/1120 MiB/)).toBeTruthy();
    // A lifetime of never is not the window's (roadmap 2.3).
    expect(screen.queryByRole("radio", { name: /never/i })).toBeNull();
  });

  it("an older product's plan has no weight: the dialog shows none", async () => {
    await open(io(planAnswer({ weight: undefined })));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByText(/MiB/)).toBeNull();
  });

  it("a refused plan shows the message and no dialog", async () => {
    await open(io({ ok: false, reason: "no-manifest", message: "no environment.yml here", code: 2 }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("no environment.yml here");
  });

  it("Start sends only the switches the person changed, then closes and reads status again", async () => {
    const fake = io(planAnswer());
    const { onClose, refresh } = await open(fake);
    fireEvent.click(screen.getByRole("checkbox", { name: "gps" }));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Start" })));
    expect(fake.calls[1]).toEqual(["up", { project: "p-0123abcd" }, "4h", { gps: "on" }]);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("a refused start keeps the dialog and shows the product's message", async () => {
    const fake = io(planAnswer(), { ok: false, reason: "capacity", message: "not enough memory", code: 5 });
    const { onClose, refresh } = await open(fake);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Start" })));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("not enough memory");
    expect(onClose).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("a start that would have been held does not close at once: it says why, with a Close button, and still reads status", async () => {
    const capacity = { verdict: "hold", wouldHold: ["the machine holds new starts (memory-low)"], machine: { verdict: "hold", reason: "memory-low", source: "nexus", holds: true }, engine: { verdict: "go", reason: "ok" } };
    const fake = io(planAnswer(), { ok: true, value: { contract: 1, op: "op-1", capacity } });
    const { onClose, refresh } = await open(fake);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Start" })));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Started. It would have waited: The machine is short of memory.");
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a start with nothing holding closes at once, as before", async () => {
    const capacity = { verdict: "go", wouldHold: [], machine: { verdict: "go", reason: "ok" }, engine: { verdict: "go", reason: "ok" } };
    const fake = io(planAnswer(), { ok: true, value: { contract: 1, capacity } });
    const { onClose } = await open(fake);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Start" })));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a start refused for capacity shows the translated reason, not the product's sentence, in German too", async () => {
    setLangForTests("de");
    const detail = { exit: 3, needs: "capacity", capacity: { wouldHold: ["the machine holds new starts (memory-low)"], machine: { verdict: "hold", reason: "memory-low" }, engine: { verdict: "go", reason: "ok" } } };
    const fake = io(planAnswer(), { ok: false, reason: "failed", message: "shop.main is not started: the machine holds new starts (memory-low)", code: 3, detail });
    await open(fake);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Start/i })));
    expect(screen.getByRole("alert").textContent).toBe("Nicht gestartet: Der Rechner hat zu wenig Arbeitsspeicher.");
  });

  it("one start at a time: a second click while the first runs sends nothing", async () => {
    const fake = io(planAnswer());
    let finish: () => void = () => {};
    fake.up = vi.fn(() => new Promise<EnvironmentAnswer>((r) => (finish = () => r({ ok: true, value: { contract: 1 } }))));
    await open(fake);
    const start = screen.getByRole("button", { name: "Start" });
    await act(async () => {
      fireEvent.click(start);
      fireEvent.click(start);
    });
    await act(async () => finish());
    expect(fake.up).toHaveBeenCalledTimes(1);
  });

  it("Cancel closes without starting", async () => {
    const fake = io(planAnswer());
    const { onClose } = await open(fake);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(fake.up).not.toHaveBeenCalled();
  });
});

describe("a tree's start (review finding: the tree, not main)", () => {
  const MAIN = "/Users/me/shop";
  const SIBLING = "/Users/me/shop.worktrees/feature-x";
  const parts = (dir: string, source: string) => [{ repository: "shop", dir, source }];

  it("treePlaceOf runs from the main checkout and names the tree by its folder, whatever the layout", () => {
    expect(treePlaceOf(MAIN, SIBLING)).toEqual({ dir: MAIN, tree: "feature-x" });
    expect(treePlaceOf(MAIN, "/Users/me/shop/.claude/worktrees/fix-1")).toEqual({ dir: MAIN, tree: "fix-1" });
    expect(treePlaceOf(MAIN, "/Users/me/shop/.worktrees/feature-x")).toEqual({ dir: MAIN, tree: "feature-x" });
    expect(treePlaceOf("C:\\work\\shop", "C:\\work\\shop.worktrees\\feature-x\\")).toEqual({ dir: "C:\\work\\shop", tree: "feature-x" });
    // Agent Environment's tree name is letters, digits, ., _ and -; anything else becomes a dash.
    expect(treePlaceOf(MAIN, "/Users/me/shop.worktrees/my tree!")).toEqual({ dir: MAIN, tree: "my-tree-" });
  });

  it("a task-folder tree (environment-repository 5.3) is named by its task, not by its member folder, so every member's start is the task's", () => {
    expect(treePlaceOf("/env/team/api", "/env/.worktrees/task-one/team/api", "task-one")).toEqual({ dir: "/env/team/api", tree: "task-one" });
    expect(treePlaceOf("/env/lib", "/env/.worktrees/task-one/lib", "task-one")).toEqual({ dir: "/env/lib", tree: "task-one" });
  });

  it("a sibling-layout tree: the plan is asked again with the main repository in the tree's folder, and the dialog names the plan's id", async () => {
    const first = planAnswer({ id: "shop.feature-x", parts: parts(MAIN, "main") });
    const second = planAnswer({ id: "shop.feature-x", parts: parts(SIBLING, "flag") });
    const fake = io(first);
    fake.plan = vi.fn(async (place: EnvironmentPlace) => (fake.calls.push(["plan", place]), "treeDir" in place && place.treeDir ? second : first));
    render(<StartEnvironmentDialog place={treePlaceOf(MAIN, SIBLING)} treeDir={SIBLING} target="feat/x" io={fake} onClose={vi.fn()} refresh={vi.fn(async () => {})} />);
    await act(async () => {});
    const resolved = { dir: MAIN, tree: "feature-x", treeDir: { repo: "shop", dir: SIBLING } };
    expect(fake.calls).toEqual([
      ["plan", { dir: MAIN, tree: "feature-x" }],
      ["plan", resolved],
    ]);
    expect(screen.getByRole("dialog").textContent).toContain("shop.feature-x");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Start" })));
    expect(fake.calls[2]).toEqual(["up", resolved, "4h", {}]);
  });

  it("a .worktrees tree the product already resolves is planned once", async () => {
    const dir = "/Users/me/shop/.worktrees/feature-x";
    const fake = io(planAnswer({ id: "shop.feature-x", parts: parts(dir, "tree") }));
    render(<StartEnvironmentDialog place={treePlaceOf(MAIN, dir)} treeDir={dir} target="feat/x" io={fake} onClose={vi.fn()} refresh={vi.fn(async () => {})} />);
    await act(async () => {});
    expect(fake.calls).toEqual([["plan", { dir: MAIN, tree: "feature-x" }]]);
    expect(screen.getByRole("dialog").textContent).toContain("shop.feature-x");
  });

  // road-to-environments-started-from-nexus 6.1: Windows compares paths without case, on a drive and on a share alike.
  it.each([
    ["a drive", "C:\\Work\\Shop", "c:/work/shop/", "C:\\Work\\Shop.worktrees\\feature-x"],
    ["a network share", "\\\\Server\\Share\\Shop", "//server/share/shop/", "\\\\Server\\Share\\Shop.worktrees\\feature-x"],
  ])("on Windows the main checkout on %s is found whatever the case and slashes the product prints", async (_where, main, printed, tree) => {
    const first = planAnswer({ id: "shop.feature-x", parts: parts(printed, "main") });
    const second = planAnswer({ id: "shop.feature-x", parts: parts(tree, "flag") });
    const fake = io(first);
    fake.plan = vi.fn(async (place: EnvironmentPlace) => (fake.calls.push(["plan", place]), "treeDir" in place && place.treeDir ? second : first));
    render(<StartEnvironmentDialog place={treePlaceOf(main, tree)} treeDir={tree} target="feat/x" io={fake} onClose={vi.fn()} refresh={vi.fn(async () => {})} />);
    await act(async () => {});
    expect(fake.calls[1]).toEqual(["plan", { dir: main, tree: "feature-x", treeDir: { repo: "shop", dir: tree } }]);
    expect(screen.getByRole("dialog").textContent).toContain("shop.feature-x");
  });

  it("a plan that puts no repository in the tree and none in the main checkout starts nothing", async () => {
    const fake = io(planAnswer({ id: "shop.feature-x", parts: parts("/elsewhere", "main") }));
    render(<StartEnvironmentDialog place={treePlaceOf(MAIN, SIBLING)} treeDir={SIBLING} target="feat/x" io={fake} onClose={vi.fn()} refresh={vi.fn(async () => {})} />);
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(t("environments.start.treeUnresolved", { dir: SIBLING }));
  });
});

describe("a start that ends after its dialog closed (review finding)", () => {
  it("does not close the dialog opened after it", async () => {
    const fake = io(planAnswer());
    let finish: () => void = () => {};
    fake.up = vi.fn(() => new Promise<EnvironmentAnswer>((r) => (finish = () => r({ ok: true, value: { contract: 1 } }))));
    function Host() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            reopen
          </button>
          {open && <StartEnvironmentDialog place={{ project: "p-0123abcd" }} target="Shop" io={fake} onClose={() => setOpen(false)} refresh={vi.fn(async () => {})} />}
        </>
      );
    }
    render(<Host />);
    await act(async () => {});
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Start" })));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "reopen" }));
    await act(async () => {});
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => finish());
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
