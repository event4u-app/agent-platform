// The board's reads (road-to-boards-that-show-what-the-run-recorded, review M3, M4, M6): a hidden window adds no
// read for a notice, only one when shown again; the newest started read alone sets the board; a match file is read
// in the folder the run was found in.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

import { NoticeHub, setNoticeSource } from "./engine-notices.js";
import { boardExchangeReader } from "./board-exchange.js";
import type { BracketView, Orchestration } from "../board/types.js";

const arena = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));
vi.mock("../board/ArenaBoard.js", () => ({
  ArenaBoard: (p: Record<string, unknown>) => {
    arena.props.push(p);
    return null;
  },
}));

const { BoardPage } = await import("../board/BoardPage.js");

const bracket = (over: Partial<BracketView> = {}): BracketView => ({ run: "demo", dir: "agents/runtime/bracket/demo", round: 1, lines: [], matches: [], log: [], champion: null, phase: "judging", ...over });
const orch = (b?: Partial<BracketView>): Orchestration => ({ key: "k", live: true, workflows: [], brackets: b ? [bracket(b)] : [], councils: [] }) as unknown as Orchestration;
const lastView = () => arena.props[arena.props.length - 1]?.view as BracketView | undefined;

let restore: () => void;
let hub: NoticeHub;
let hidden = false;
beforeEach(() => {
  vi.useFakeTimers();
  arena.props.length = 0;
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  hub = new NoticeHub();
  hub.setWatching(true);
  restore = setNoticeSource(hub);
});
afterEach(() => {
  cleanup();
  restore();
  vi.useRealTimers();
});
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const visibility = (h: boolean) => act(async () => {
  hidden = h;
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
});

describe("M3: a hidden window adds no read for a notice", () => {
  it("a sessions or runs notice while hidden only marks the board stale; shown again, it reads once", async () => {
    const read = vi.fn(async () => orch());
    render(<BoardPage sessionKey="k" title="t" live read={read} />);
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    await visibility(true);
    hub.emit("sessions");
    hub.emit("runs");
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    await visibility(false);
    expect(read).toHaveBeenCalledTimes(2);
    await visibility(true);
    await visibility(false);
    expect(read).toHaveBeenCalledTimes(2);
    hub.emit("sessions");
    await flush();
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe("M6: only the newest started read sets the board", () => {
  it("a poll that started before a rename's refresh and returns after it never brings the old name back", async () => {
    const pending: ((o: Orchestration) => void)[] = [];
    let calls = 0;
    const read = vi.fn(() => {
      calls++;
      if (calls === 1) return Promise.resolve(orch({ name: "Old" }));
      return new Promise<Orchestration>((r) => pending.push(r));
    });
    const rename = vi.fn(async () => undefined);
    render(<BoardPage sessionKey="k" title="t" live read={read} rename={rename} />);
    await flush();
    expect(lastView()?.name).toBe("Old");
    hub.emit("sessions");
    await flush();
    expect(read).toHaveBeenCalledTimes(2); // the poll, pending
    await act(async () => {
      await (arena.props[arena.props.length - 1]!.rename as (f: string, t: string) => Promise<void>)("name", "New");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(read).toHaveBeenCalledTimes(3); // the rename's refresh, pending
    await act(async () => {
      pending[1]!(orch({ name: "New" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(lastView()?.name).toBe("New");
    await act(async () => {
      pending[0]!(orch({ name: "Old" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(lastView()?.name).toBe("New");
  });
});

describe("M4: a match file is read in the folder the run was found in", () => {
  it("the board passes the run's own cwd to the reader", async () => {
    const readExchange = vi.fn(async () => "text");
    render(<BoardPage sessionKey="k" title="t" live read={async () => orch({ cwd: "/work/other-tree" })} readExchange={readExchange} />);
    await flush();
    await (arena.props[arena.props.length - 1]!.readExchange as (m: string, n: string) => Promise<string | null>)("R1M2", "attacks-on-a.md");
    expect(readExchange).toHaveBeenCalledWith("k", "demo", "R1M2", "attacks-on-a.md", "/work/other-tree");
  });

  it("the app's reader uses the run's cwd, else the session row's (an older CLI), else reads nothing", async () => {
    const file = vi.fn(async () => "x");
    const r = boardExchangeReader("/work/row", file);
    await r("k", "demo", "R1M2", "attacks-on-a.md", "/work/run");
    expect(file).toHaveBeenLastCalledWith("/work/run", "demo", "R1M2", "attacks-on-a.md");
    await r("k", "demo", "R1M2", "attacks-on-a.md");
    expect(file).toHaveBeenLastCalledWith("/work/row", "demo", "R1M2", "attacks-on-a.md");
    expect(await boardExchangeReader(undefined, file)("k", "demo", "R1M2", "attacks-on-a.md")).toBeNull();
    expect(file).toHaveBeenCalledTimes(2);
  });
});
