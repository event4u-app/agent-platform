import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMemoryStorage } from "../redesign/engines/test-storage.js";
import { readSnapshot, saveSnapshot } from "./snapshot.js";
import { act, cleanup, render } from "@testing-library/react";
import { emptyViewModel } from "./load.js";
import { ASProvider, TERMINAL_BUSY_TOAST, useAS, type Store } from "./store.js";
import type { ViewModel } from "./types.js";

function harness(props: { load?: () => Promise<ViewModel>; snapshotKey?: string } = {}) {
  const ref: { current: Store | null } = { current: null };
  function Grab() {
    ref.current = useAS();
    return null;
  }
  render(
    <ASProvider initial={emptyViewModel(1)} load={props.load} snapshotKey={props.snapshotKey}>
      <Grab />
    </ASProvider>,
  );
  return () => ref.current!;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((r, j) => ((resolve = r), (reject = j)));
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("store — the single overlay slot and a running terminal", () => {
  afterEach(cleanup);

  const terminal = { kind: "terminal" as const, run: { args: ["run", "work"], title: "work" } };

  it("does not replace a terminal overlay whose command is still running", () => {
    const s = harness();
    act(() => s().open(terminal));
    act(() => s().setTerminalBusy(true));
    act(() => s().open({ kind: "start" }));
    expect(s().overlay.kind).toBe("terminal");
    act(() => s().go("settings", "general"));
    expect(s().overlay.kind).toBe("terminal");
    expect(s().screen).toBe("home");
    expect(s().toasts.map((t) => t.text)).toContain(TERMINAL_BUSY_TOAST);
  });

  it("lets other overlays in once the command finished, and the terminal's own close always works", () => {
    const s = harness();
    act(() => s().open(terminal));
    act(() => s().setTerminalBusy(true));
    act(() => s().setTerminalBusy(false));
    act(() => s().open({ kind: "notifications" }));
    expect(s().overlay.kind).toBe("notifications");

    act(() => s().open(terminal));
    act(() => s().setTerminalBusy(true));
    act(() => s().close());
    expect(s().overlay.kind).toBe("none");
    act(() => s().open({ kind: "start" }));
    expect(s().overlay.kind).toBe("start");
  });

  it("a busy flag without a terminal overlay blocks nothing", () => {
    const s = harness();
    act(() => s().setTerminalBusy(true));
    act(() => s().open({ kind: "start" }));
    expect(s().overlay.kind).toBe("start");
  });
});

describe("store — reload ordering", () => {
  afterEach(cleanup);

  it("only the latest reload's result applies, and loading follows the latest", async () => {
    const calls: ReturnType<typeof deferred<ViewModel>>[] = [];
    const load = () => {
      const d = deferred<ViewModel>();
      calls.push(d);
      return d.promise;
    };
    const s = harness({ load });
    // Mount fired reload #1; start #2 after it.
    let second!: Promise<void>;
    act(() => {
      second = s().reload();
    });
    expect(calls).toHaveLength(2);
    expect(s().loading).toBe(true);

    // The newer one lands first …
    await act(async () => {
      calls[1].resolve({ ...emptyViewModel(2), error: "newer" });
      await second;
    });
    expect(s().error).toBe("newer");
    expect(s().loading).toBe(false);

    // … and the older one, landing later, must not overwrite it.
    await act(async () => {
      calls[0].resolve({ ...emptyViewModel(3), error: "older" });
      await flush();
    });
    expect(s().error).toBe("newer");
    expect(s().loading).toBe(false);
  });

  it("an older reload finishing first does not clear loading for the newer one", async () => {
    const calls: ReturnType<typeof deferred<ViewModel>>[] = [];
    const load = () => {
      const d = deferred<ViewModel>();
      calls.push(d);
      return d.promise;
    };
    const s = harness({ load });
    act(() => {
      void s().reload();
    });
    await act(async () => {
      calls[0].resolve({ ...emptyViewModel(2), error: "older" });
      await flush();
    });
    expect(s().loading).toBe(true);
    expect(s().error).toBeNull();
    await act(async () => {
      calls[1].resolve({ ...emptyViewModel(3), error: "newer" });
      await flush();
    });
    expect(s().loading).toBe(false);
    expect(s().error).toBe("newer");
  });
  it("is not loaded until the latest read settles — an older one landing first does not count", async () => {
    const calls: ReturnType<typeof deferred<ViewModel>>[] = [];
    const load = () => {
      const d = deferred<ViewModel>();
      calls.push(d);
      return d.promise;
    };
    const s = harness({ load });
    expect(s().loaded).toBe(false);
    act(() => {
      void s().reload();
    });
    await act(async () => {
      calls[0].resolve(emptyViewModel(2));
      await flush();
    });
    expect(s().loaded).toBe(false);
    await act(async () => {
      calls[1].reject(new Error("cli failed"));
      await flush();
    });
    // An error settles the first read too: screens may show their empty or error state now.
    expect(s().loaded).toBe(true);
  });
});

describe("store — opens with the last data read, swaps in fresh data when it is read", () => {
  beforeEach(() => installMemoryStorage());
  afterEach(cleanup);
  const vmWith = (now: number): ViewModel => emptyViewModel(now);

  it("a saved snapshot is shown at once, marked as such, and stays until the read lands", async () => {
    saveSnapshot("vm", vmWith(111));
    const d = deferred<ViewModel>();
    const s = harness({ load: () => d.promise, snapshotKey: "vm" });
    expect(s().now).toBe(111);
    expect(s().fromSnapshot).toBe(true);
    expect(s().loaded).toBe(false);
    await act(async () => (d.resolve(vmWith(222)), await flush()));
    expect(s().now).toBe(222);
    expect(s().fromSnapshot).toBe(false);
    expect(readSnapshot<ViewModel>("vm")?.now).toBe(222);
  });

  it("the saved snapshot leaves out a signed-out account's sessions; the window still shows them", async () => {
    const d = deferred<ViewModel>();
    const s = harness({ load: () => d.promise, snapshotKey: "vm" });
    const read = { ...vmWith(333), accounts: [{ id: "claude:out", state: "signed-out", auth: null }], sessions: [{ id: "claude:s1", accountId: "claude:out", title: "secret plan", summary: null }] } as unknown as ViewModel;
    await act(async () => (d.resolve(read), await flush()));
    expect(s().sessions).toHaveLength(1);
    expect(readSnapshot<ViewModel>("vm")?.now).toBe(333);
    expect(readSnapshot<ViewModel>("vm")?.sessions).toEqual([]);
  });

  it("without a snapshot it starts from `initial`; a failed read keeps what is shown and saves nothing", async () => {
    const d = deferred<ViewModel>();
    const s = harness({ load: () => d.promise, snapshotKey: "vm" });
    expect(s().fromSnapshot).toBe(false);
    await act(async () => (d.reject(new Error("down")), await flush()));
    expect(readSnapshot("vm")).toBeNull();
  });
});

describe("store — a toast's dismiss timer", () => {
  afterEach(cleanup);

  it("is cleared when the provider unmounts, so nothing fires after the window is gone", () => {
    vi.useFakeTimers();
    try {
      const s = harness();
      act(() => s().toast({ tone: "info", text: "saved" }));
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      cleanup();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
