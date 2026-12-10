// An open board hears run files (road-to-boards-that-show-what-the-run-recorded 1.5):
// it listens for `runs` beside `sessions` only while mounted (AC-1), and it never has
// two reads of `workflows --json` in flight (F9).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

import { NoticeHub, setNoticeSource } from "../adapter/engine-notices.js";
import { BoardPage } from "./BoardPage.js";
import type { Orchestration } from "./types.js";

const empty = (): Orchestration => ({ workflows: [], brackets: [], councils: [] }) as unknown as Orchestration;

let restore: () => void;
let hub: NoticeHub;
beforeEach(() => {
  vi.useFakeTimers();
  hub = new NoticeHub();
  hub.setWatching(true);
  restore = setNoticeSource(hub);
});
afterEach(() => {
  cleanup();
  restore();
  vi.useRealTimers();
});

describe("the board and run files", () => {
  it("asks for `runs` while open and lets go when closed; a `runs` notice reads again", async () => {
    const demand: boolean[] = [];
    hub.onDemand("runs", (on) => demand.push(on));
    const read = vi.fn(async () => empty());
    const view = render(<BoardPage sessionKey="k" title="t" live read={read} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(read).toHaveBeenCalledTimes(1);
    expect(demand).toEqual([true]);
    hub.emit("runs");
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(read).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(demand).toEqual([true, false]);
    hub.emit("runs");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("one read in flight: notices and timers during a pending read wait for it, then one more", async () => {
    const settles: ((o: Orchestration) => void)[] = [];
    let open = 0;
    let most = 0;
    const read = vi.fn(() => {
      most = Math.max(most, ++open);
      return new Promise<Orchestration>((r) => settles.push((o) => (open--, r(o))));
    });
    render(<BoardPage sessionKey="k" title="t" live read={read} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(read).toHaveBeenCalledTimes(1);
    hub.emit("sessions");
    hub.emit("runs");
    await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      settles[0]!(empty());
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
  });
});
