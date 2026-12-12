import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { EnvironmentRecord } from "@event4u/environment-ui";

import type { EnvironmentAnswer } from "../ipc.js";
import { setLangForTests } from "../i18n/index.js";
import { V3Tray } from "./tray.js";
import { TrayEnvironments, runningOf, useTrayEnvironments, type TrayEnvironmentsIo } from "./tray-environments.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const NOW = new Date("2026-12-12T10:00:00Z");
const clock = (deadline: string | null) => ({ value: "8h", deadline, source: "setting" as const });
const env = (id: string, over: Partial<EnvironmentRecord> = {}): EnvironmentRecord =>
  ({
    schema: 1,
    id,
    project: "shop",
    tree: id.split(".")[1] ?? "main",
    slot: 1,
    port: 8101,
    composeProject: id,
    manifest: "/w/shop/environment.yml",
    url: `http://${id}.localhost:8101`,
    state: "ready",
    reason: null,
    trees: { shop: { dir: "/w/shop", source: "main" } },
    clocks: { lifetime: clock("2026-12-12T12:05:00Z"), retention: clock(null), share: clock(null) },
    databases: [],
    secretKeys: [],
    links: [],
    switches: {},
    bind: { address: "127.0.0.1", shared: false },
    op: null,
    created: "2026-12-12T08:00:00Z",
    updated: "2026-12-12T08:00:00Z",
    ...over,
  }) as EnvironmentRecord;
const okAnswer = (envs: EnvironmentRecord[], warnings: unknown[] = []): EnvironmentAnswer => ({ ok: true, value: { contract: 1, environments: envs, warnings } });
const handlers = () => ({ copy: vi.fn(), extend: vi.fn(), stop: vi.fn() });

describe("runningOf", () => {
  it("keeps the running environments of an answer; absent, too old, not answering or loading show none", () => {
    const view = { kind: "ok" as const, environments: [env("shop.main"), env("shop.old", { state: "stopped" }), env("shop.x", { state: "starting" })], warnings: [] };
    expect(runningOf(view).map((e) => e.id)).toEqual(["shop.main", "shop.x"]);
    for (const v of [{ kind: "absent" }, { kind: "lacking" }, { kind: "loading" }, { kind: "unavailable", message: "x" }] as const) expect(runningOf(v)).toEqual([]);
  });
});

describe("TrayEnvironments (roadmap 3.1)", () => {
  it("draws nothing while no environment runs", () => {
    const { container } = render(<TrayEnvironments envs={[]} warned={new Set()} now={NOW} busy={new Set()} copied={null} error={null} on={handlers()} />);
    expect(container.textContent).toBe("");
  });

  it("names each running environment with its address and time left; copy, extend and stop act on that one", () => {
    const on = handlers();
    render(<TrayEnvironments envs={[env("shop.main"), env("shop.feature-x")]} warned={new Set()} now={NOW} busy={new Set()} copied={null} error={null} on={on} />);
    const section = screen.getByRole("region", { name: "Environments" });
    expect(within(section).getByText("shop.main")).toBeTruthy();
    expect(within(section).getByText("http://shop.main.localhost:8101")).toBeTruthy();
    expect(section.textContent).toMatch(/2 h 5 min/);
    fireEvent.click(within(section).getByRole("button", { name: "Copy the address of shop.feature-x" }));
    expect(on.copy).toHaveBeenCalledWith("http://shop.feature-x.localhost:8101", "shop.feature-x");
    fireEvent.click(within(section).getByRole("button", { name: "Extend shop.main by 1 h" }));
    expect(on.extend).toHaveBeenCalledWith("shop.main");
    fireEvent.click(within(section).getByRole("button", { name: "Stop shop.feature-x" }));
    expect(on.stop).toHaveBeenCalledWith("shop.feature-x");
  });

  it("an environment kept indefinitely shows no time left; one an action is under way for has its buttons disabled", () => {
    render(<TrayEnvironments envs={[env("shop.main", { clocks: { lifetime: clock(null), retention: clock(null), share: clock(null) } })]} warned={new Set()} now={NOW} busy={new Set(["shop.main"])} copied={null} error={null} on={handlers()} />);
    const section = screen.getByRole("region", { name: "Environments" });
    expect(section.textContent).not.toMatch(/\d+ (h|min)/);
    for (const name of ["Extend shop.main by 1 h", "Stop shop.main"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a warned lifetime is marked, a copied address says so, a failed action says why", () => {
    render(<TrayEnvironments envs={[env("shop.main")]} warned={new Set(["shop.main"])} now={NOW} busy={new Set()} copied="shop.main" error="stop failed: busy" on={handlers()} />);
    expect(screen.getByTestId("tray-env-left-shop.main").className).toMatch(/warn/);
    expect(screen.getByText("Copied")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("stop failed: busy");
  });

  it("speaks German when the tray does", () => {
    setLangForTests("de");
    render(<TrayEnvironments envs={[env("shop.main")]} warned={new Set()} now={NOW} busy={new Set()} copied={null} error={null} on={handlers()} />);
    expect(screen.getByRole("region", { name: "Umgebungen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "shop.main um 1 h verlängern" })).toBeTruthy();
  });
});

describe("the tray card places environments above its footer", () => {
  it("between the sessions box and Open / Start", () => {
    const on = { verb: vi.fn(), moreNeeds: vi.fn(), away: vi.fn(), session: vi.fn(), moreSessions: vi.fn(), account: vi.fn(), signIn: vi.fn(), start: vi.fn(), open: vi.fn() };
    const { container } = render(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[]} on={on} environments={<div>ENV-SLOT</div>} />);
    const text = container.textContent!;
    expect(text.indexOf("ENV-SLOT")).toBeGreaterThan(text.indexOf("Claude"));
    expect(text.indexOf("ENV-SLOT")).toBeLessThan(text.lastIndexOf("Open Agent Nexus"));
  });
});

function fakeIo(answers: EnvironmentAnswer[] = []) {
  const queue = [...answers];
  const io = {
    status: vi.fn(async () => queue.shift() ?? okAnswer([env("shop.main")])),
    stop: vi.fn(async (): Promise<EnvironmentAnswer> => ({ ok: true, value: {} })),
    extend: vi.fn(async (): Promise<EnvironmentAnswer> => ({ ok: true, value: {} })),
  } satisfies TrayEnvironmentsIo;
  return io;
}

describe("useTrayEnvironments: one reading each time the tray is shown, no timer", () => {
  it("reads when it mounts and again on each tick, never on its own", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const io = fakeIo();
      const { result, rerender } = renderHook(({ tick }) => useTrayEnvironments(io, tick), { initialProps: { tick: 0 } });
      await waitFor(() => expect(result.current.envs.map((e) => e.id)).toEqual(["shop.main"]));
      await act(async () => void vi.advanceTimersByTime(10 * 60_000));
      expect(io.status).toHaveBeenCalledTimes(1);
      rerender({ tick: 1 });
      await waitFor(() => expect(io.status).toHaveBeenCalledTimes(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it("an older answer arriving after a newer one is dropped", async () => {
    let releaseFirst: (a: EnvironmentAnswer) => void = () => {};
    const io = fakeIo();
    io.status.mockImplementationOnce(() => new Promise<EnvironmentAnswer>((r) => (releaseFirst = r)));
    io.status.mockImplementationOnce(async () => okAnswer([env("shop.new")]));
    const { result, rerender } = renderHook(({ tick }) => useTrayEnvironments(io, tick), { initialProps: { tick: 0 } });
    rerender({ tick: 1 });
    await waitFor(() => expect(result.current.envs.map((e) => e.id)).toEqual(["shop.new"]));
    await act(async () => releaseFirst(okAnswer([env("shop.old")])));
    expect(result.current.envs.map((e) => e.id)).toEqual(["shop.new"]);
  });

  it("stop and extend run once per environment at a time, read again after, and a failure is said", async () => {
    let release: (a: EnvironmentAnswer) => void = () => {};
    const io = fakeIo();
    io.stop.mockImplementationOnce(() => new Promise<EnvironmentAnswer>((r) => (release = r)));
    const { result } = renderHook(() => useTrayEnvironments(io, 0));
    await waitFor(() => expect(result.current.envs).toHaveLength(1));
    act(() => {
      void result.current.stop("shop.main");
      void result.current.extend("shop.main");
    });
    expect(result.current.busy.has("shop.main")).toBe(true);
    expect(io.extend).not.toHaveBeenCalled();
    await act(async () => release({ ok: false, reason: "busy", message: "another operation runs", code: 4 }));
    await waitFor(() => expect(result.current.error).toMatch(/another operation runs/));
    expect(result.current.busy.size).toBe(0);
    expect(io.status).toHaveBeenCalledTimes(2);
    await act(async () => void (await result.current.extend("shop.main")));
    expect(io.extend).toHaveBeenCalledWith("shop.main", "1h");
    expect(result.current.error).toBeNull();
  });

  it("marks environments whose lifetime warns", async () => {
    const io = fakeIo([okAnswer([env("shop.main"), env("shop.b")], [{ env: "shop.b", clock: "lifetime", deadline: "2026-12-12T10:10:00Z", minutes: 10, message: "" }])]);
    const { result } = renderHook(() => useTrayEnvironments(io, 0));
    await waitFor(() => expect([...result.current.warned]).toEqual(["shop.b"]));
  });
});

describe("review findings (roadmap 3.1)", () => {
  it("an environment without a deadline cannot be extended", () => {
    render(<TrayEnvironments envs={[env("shop.main", { clocks: { lifetime: clock(null), retention: clock(null), share: clock(null) } })]} warned={new Set()} now={NOW} busy={new Set()} copied={null} error={null} on={handlers()} />);
    expect((screen.getByRole("button", { name: "Extend shop.main by 1 h" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Stop shop.main" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a warned lifetime says so in words, and Copied is announced", () => {
    render(<TrayEnvironments envs={[env("shop.main")]} warned={new Set(["shop.main"])} now={NOW} busy={new Set()} copied="shop.main" error={null} on={handlers()} />);
    expect(screen.getByText("Ends soon")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Copied");
  });

  it("the list scrolls instead of pushing the footer out of the card", () => {
    render(<TrayEnvironments envs={[env("shop.a"), env("shop.b")]} warned={new Set()} now={NOW} busy={new Set()} copied={null} error={null} on={handlers()} />);
    expect(screen.getByRole("list").className).toMatch(/max-h-\[\d+px\].*overflow-y-auto|overflow-y-auto.*max-h-\[\d+px\]/);
  });

  it("a row stays busy until the reading after its action has come", async () => {
    let releaseStatus: (a: EnvironmentAnswer) => void = () => {};
    const io = fakeIo();
    const { result } = renderHook(() => useTrayEnvironments(io, 0));
    await waitFor(() => expect(result.current.envs).toHaveLength(1));
    io.status.mockImplementationOnce(() => new Promise<EnvironmentAnswer>((r) => (releaseStatus = r)));
    let done: Promise<void> = Promise.resolve();
    act(() => void (done = result.current.stop("shop.main")));
    await waitFor(() => expect(io.status).toHaveBeenCalledTimes(2));
    expect(result.current.busy.has("shop.main")).toBe(true);
    await act(async () => {
      releaseStatus(okAnswer([]));
      await done;
    });
    expect(result.current.busy.size).toBe(0);
  });

  it("a copy the clipboard refuses is said", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    try {
      const { result } = renderHook(() => useTrayEnvironments(fakeIo(), 0));
      act(() => result.current.copy("shop.main", "http://x"));
      await waitFor(() => expect(result.current.error).toBe("Could not copy the address."));
      expect(result.current.copied).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

