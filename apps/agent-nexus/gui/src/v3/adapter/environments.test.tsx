/** The window's one environment reading (road-to-environments-started-from-nexus 2.1, 2.4, 2.6). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { EnvironmentAnswer } from "../../ipc.js";
import { setLangForTests } from "../../i18n/index.js";
import { EnvironmentsProvider, POLL_MS, QUIET_POLL_MS, SURFACE_OPEN_MS, useEnvironments, type EnvironmentsIo } from "./environments.js";
import { createNoticesStore, type NoticesStore } from "./environment-notices.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLangForTests("en");
});

const record = (id: string, state = "ready") => ({
  schema: 1,
  id,
  project: "shop",
  tree: id,
  slot: 1,
  port: 47101,
  composeProject: `ae-${id}`,
  manifest: "/w/shop/environment.yml",
  url: `http://${id}.localhost:47101`,
  state,
  reason: null,
  trees: { shop: { dir: `/w/${id}`, source: "tree" } },
  clocks: { lifetime: { value: "8h", source: "built-in", deadline: "2026-12-12T18:00:00.000Z" }, retention: { value: "7d", source: "built-in", deadline: null }, share: { value: "2h", source: "built-in", deadline: null } },
  databases: [],
  secretKeys: [],
  links: [],
  switches: {},
  bind: { address: "127.0.0.1", shared: false },
  op: null,
  created: "2026-12-12T10:00:00.000Z",
  updated: "2026-12-12T10:00:00.000Z",
});

const ok = (envs: unknown[], warnings: unknown[] = []): EnvironmentAnswer => ({ ok: true, value: { contract: 1, environments: envs, warnings } });

function io(answers: EnvironmentAnswer[]): EnvironmentsIo & { calls: string[][] } {
  const calls: string[][] = [];
  let i = 0;
  const done: EnvironmentAnswer = { ok: true, value: { contract: 1 } };
  return {
    calls,
    status: vi.fn(async (o: { surface?: string }) => {
      calls.push(["status", o.surface ?? "-"]);
      return answers[Math.min(i++, answers.length - 1)];
    }),
    start: vi.fn(async (id: string) => (calls.push(["start", id]), done)),
    stop: vi.fn(async (id: string) => (calls.push(["stop", id]), done)),
    extend: vi.fn(async (id: string, by: string) => (calls.push(["extend", id, by]), done)),
    park: vi.fn(async (id: string) => (calls.push(["park", id]), done)),
  };
}

let seen: ReturnType<typeof useEnvironments> | null = null;
function Probe() {
  seen = useEnvironments();
  return <p data-testid="kind">{seen.view.kind}</p>;
}

/** A notices setting already read as on: what every window did before the setting existed. */
function noticesOn(): NoticesStore {
  const store = createNoticesStore(async () => true);
  store.set(true);
  return store;
}

async function mount(fake: EnvironmentsIo, toast = vi.fn(), visible = () => true, notices: NoticesStore = noticesOn()) {
  render(
    <EnvironmentsProvider io={fake} toast={toast} openUrl={vi.fn()} visible={visible} notices={notices}>
      <Probe />
    </EnvironmentsProvider>,
  );
  await act(async () => {});
  return toast;
}

describe("EnvironmentsProvider", () => {
  it("reads status once on mount and shares the answer", async () => {
    const fake = io([ok([record("a")])]);
    await mount(fake);
    expect(screen.getByTestId("kind").textContent).toBe("ok");
    expect(fake.calls).toEqual([["status", "nexus"]]);
  });

  it("outside a provider the reading is loading and every action does nothing", () => {
    render(<Probe />);
    expect(screen.getByTestId("kind").textContent).toBe("loading");
    expect(() => seen!.actions.stop("a")).not.toThrow();
  });

  it("names itself as a surface only while the window is shown", async () => {
    const fake = io([ok([])]);
    await mount(fake, vi.fn(), () => false);
    expect(fake.calls).toEqual([["status", "-"]]);
  });

  it("reads again every POLL_MS while the product answers, and every QUIET_POLL_MS while it is absent", async () => {
    vi.useFakeTimers();
    const fake = io([ok([]), ok([]), { ok: false, reason: "not-installed", message: "", code: 6 }, ok([])]);
    await mount(fake);
    await act(async () => void vi.advanceTimersByTime(POLL_MS));
    expect(fake.calls.length).toBe(2);
    await act(async () => void vi.advanceTimersByTime(POLL_MS));
    expect(fake.calls.length).toBe(3);
    expect(screen.getByTestId("kind").textContent).toBe("absent");
    await act(async () => void vi.advanceTimersByTime(POLL_MS));
    expect(fake.calls.length).toBe(3);
    await act(async () => void vi.advanceTimersByTime(QUIET_POLL_MS - POLL_MS));
    expect(fake.calls.length).toBe(4);
  });

  it("an action calls the bridge once, then reads status again", async () => {
    const fake = io([ok([record("a")])]);
    await mount(fake);
    await act(async () => seen!.actions.extend("a"));
    await act(async () => seen!.actions.stop("a"));
    await act(async () => seen!.actions.start("a"));
    await act(async () => seen!.actions.park("a"));
    expect(fake.calls.filter((c) => c[0] !== "status")).toEqual([["extend", "a", "1h"], ["stop", "a"], ["start", "a"], ["park", "a"]]);
    expect(fake.calls.filter((c) => c[0] === "status").length).toBe(5);
  });

  it("a refused action becomes an alert with the product's message", async () => {
    const fake = io([ok([record("a")])]);
    fake.stop = vi.fn(async () => ({ ok: false, reason: "failed", message: "engine down", code: 4 }) as EnvironmentAnswer);
    const toast = await mount(fake);
    await act(async () => seen!.actions.stop("a"));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "alert", text: expect.stringContaining("engine down") }));
  });

  it("a start refused for capacity says why in the window's words, not the product's sentence", async () => {
    const fake = io([ok([record("a")])]);
    const detail = { exit: 3, needs: "capacity", capacity: { wouldHold: ["the machine holds new starts (memory-low)"], machine: { verdict: "hold", reason: "memory-low" }, engine: { verdict: "go", reason: "ok" } } };
    fake.start = vi.fn(async () => ({ ok: false, reason: "failed", message: "a is not started: the machine holds new starts (memory-low)", code: 3, detail }) as EnvironmentAnswer);
    const toast = await mount(fake);
    await act(async () => seen!.actions.start("a"));
    expect(toast).toHaveBeenCalledWith({ tone: "alert", text: "Not started: The machine is short of memory." });
  });

  it("a start that went through but would have waited says so, translated, and a clear start says nothing", async () => {
    const fake = io([ok([record("a")])]);
    const capacity = { verdict: "hold", wouldHold: ["the machine holds new starts (load-high)"], machine: { verdict: "hold", reason: "load-high" }, engine: { verdict: "go", reason: "ok" } };
    fake.start = vi.fn(async () => ({ ok: true, value: { contract: 1, capacity } }) as EnvironmentAnswer);
    const toast = await mount(fake);
    await act(async () => seen!.actions.start("a"));
    expect(toast).toHaveBeenCalledWith({ tone: "ok", text: "Started. It would have waited: The machine is busy." });
    toast.mockClear();
    fake.start = vi.fn(async () => ({ ok: true, value: { contract: 1, capacity: { verdict: "go", wouldHold: [], machine: { verdict: "go" }, engine: { verdict: "go" } } } }) as EnvironmentAnswer);
    await act(async () => seen!.actions.start("a"));
    expect(toast).not.toHaveBeenCalled();
  });

  it("shows each warning once as a notice; a lifetime warning carries the one-step extend", async () => {
    const w = { env: "a", clock: "lifetime", deadline: "2026-12-12T18:00:00.000Z", minutes: 12, message: "" };
    const s = { env: "a", clock: "share", deadline: "2026-12-12T17:00:00.000Z", minutes: 5, message: "" };
    vi.useFakeTimers();
    const fake = io([ok([record("a")], [w, s]), ok([record("a")], [w, s])]);
    const toast = await mount(fake);
    await act(async () => void vi.advanceTimersByTime(POLL_MS));
    expect(toast).toHaveBeenCalledTimes(2);
    const life = toast.mock.calls.find((c) => c[0].action)![0];
    expect(life.tone).toBe("warn");
    expect(life.text).toContain("a");
    expect(life.text).toContain("12");
    life.action.run();
    await act(async () => {});
    expect(fake.calls).toContainEqual(["extend", "a", "1h"]);
    const share = toast.mock.calls.find((c) => !c[0].action)![0];
    expect(share.text).toContain("5");
  });

  it("the notices speak German in a German window", async () => {
    setLangForTests("de");
    const w = { env: "a", clock: "lifetime", deadline: "2026-12-12T18:00:00.000Z", minutes: 12, message: "" };
    const toast = await mount(io([ok([record("a")], [w])]));
    const n = toast.mock.calls[0][0];
    expect(n.action.label).toBe("Verlängern");
  });
});

describe("review findings (lane envui1)", () => {
  it("an older reading that answers last never overwrites a newer one", async () => {
    let release: (a: EnvironmentAnswer) => void = () => {};
    const fake = io([ok([record("a", "stopped")])]);
    let n = 0;
    fake.status = vi.fn(() => {
      n += 1;
      if (n === 1) return new Promise<EnvironmentAnswer>((r) => (release = r));
      return Promise.resolve(ok([record("a", "stopped")]));
    });
    await mount(fake);
    await act(async () => seen!.actions.stop("a"));
    expect(seen!.view.kind === "ok" && seen!.view.environments[0].state).toBe("stopped");
    await act(async () => release(ok([record("a", "ready")])));
    expect(seen!.view.kind === "ok" && seen!.view.environments[0].state).toBe("stopped");
  });

  it("a second action for the same environment while one is under way is not sent", async () => {
    const fake = io([ok([record("a")])]);
    let finish: () => void = () => {};
    fake.extend = vi.fn(() => new Promise<EnvironmentAnswer>((r) => (finish = () => r({ ok: true, value: { contract: 1 } }))));
    await mount(fake);
    let first: Promise<void> = Promise.resolve();
    await act(async () => {
      first = seen!.actions.extend("a");
      void seen!.actions.extend("a");
    });
    await act(async () => {
      finish();
      await first;
    });
    expect(fake.extend).toHaveBeenCalledTimes(1);
  });

  it("a warning read while the window is hidden waits until it is shown", async () => {
    vi.useFakeTimers();
    const w = { env: "a", clock: "lifetime", deadline: "2026-12-12T18:00:00.000Z", minutes: 12, message: "" };
    let shownNow = false;
    const toast = await mount(io([ok([record("a")], [w])]), vi.fn(), () => shownNow);
    expect(toast).not.toHaveBeenCalled();
    shownNow = true;
    await act(async () => void vi.advanceTimersByTime(POLL_MS));
    expect(toast).toHaveBeenCalledTimes(1);
  });
});

describe("the warning notices setting (roadmap 2.5)", () => {
  const w = { env: "a", clock: "lifetime", deadline: "2026-12-12T18:00:00.000Z", minutes: 12, message: "" };

  it("off: no notice, and the window does not name itself as a surface", async () => {
    const store = createNoticesStore(async () => false);
    store.set(false);
    const fake = io([ok([record("a")], [w])]);
    const toast = await mount(fake, vi.fn(), () => true, store);
    expect(fake.calls).toEqual([["status", "-"]]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("on: the notice and the surface, as before the setting", async () => {
    const fake = io([ok([record("a")], [w])]);
    const toast = await mount(fake);
    expect(fake.calls).toEqual([["status", "nexus"]]);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("while the setting is not yet known the first reading waits for it", async () => {
    let answer: (on: boolean) => void = () => {};
    const store = createNoticesStore(() => new Promise<boolean>((r) => (answer = r)));
    const fake = io([ok([record("a")], [w])]);
    const toast = await mount(fake, vi.fn(), () => true, store);
    expect(fake.calls).toEqual([]);
    await act(async () => answer(false));
    expect(fake.calls).toEqual([["status", "-"]]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("a setting that cannot be read (an older CLI) counts as on", async () => {
    const store = createNoticesStore(() => Promise.reject(new Error("unknown command")));
    const fake = io([ok([record("a")], [w])]);
    const toast = await mount(fake, vi.fn(), () => true, store);
    expect(fake.calls).toEqual([["status", "nexus"]]);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("turned on again, a warning still within its lead is shown at the next reading", async () => {
    vi.useFakeTimers();
    const store = createNoticesStore(async () => false);
    store.set(false);
    const fake = io([ok([record("a")], [w])]);
    const toast = await mount(fake, vi.fn(), () => true, store);
    expect(toast).not.toHaveBeenCalled();
    await act(async () => store.set(true));
    await act(async () => void vi.advanceTimersByTime(POLL_MS));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(fake.calls.at(-1)).toEqual(["status", "nexus"]);
  });
});

describe("switching the notices off (review findings)", () => {
  const warning = (env: string) => ({ env, clock: "lifetime", deadline: "2026-12-12T18:00:00.000Z", minutes: 12, message: "" });

  it("keeps showing warnings while Agent Environment still counts the window as open, without naming itself again", async () => {
    vi.useFakeTimers();
    const store = noticesOn();
    // A reading every POLL_MS; the window named itself at the first. Within SURFACE_OPEN_MS of it the product sends no
    // desktop notice of its own, so the window must still show b; c comes after that and is the product's to show.
    const polls = Math.ceil(SURFACE_OPEN_MS / POLL_MS) + 1;
    const answers = [ok([record("a")]), ok([record("a")], [warning("b")]), ...Array.from({ length: polls - 2 }, () => ok([record("a")])), ok([record("a")], [warning("c")])];
    const fake = io(answers);
    const toast = await mount(fake, vi.fn(), () => true, store);
    expect(fake.calls).toEqual([["status", "nexus"]]);
    await act(async () => store.set(false));
    await act(async () => void vi.advanceTimersByTime(POLL_MS));
    expect(fake.calls.at(-1)).toEqual(["status", "-"]);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0].text).toContain("b");
    for (let i = 1; i < polls; i++) await act(async () => void vi.advanceTimersByTime(POLL_MS));
    expect(fake.calls).toHaveLength(polls + 1);
    expect(fake.calls.slice(1).every((c) => c[1] === "-")).toBe(true);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("does not poll while the setting is still unknown", async () => {
    vi.useFakeTimers();
    const store = createNoticesStore(() => new Promise<boolean>(() => {}));
    const fake = io([ok([])]);
    await mount(fake, vi.fn(), () => true, store);
    await act(async () => void vi.advanceTimersByTime(QUIET_POLL_MS + POLL_MS));
    expect(fake.calls).toEqual([]);
  });

  it("a reading that never named the window shows nothing, even when the switch went on meanwhile", async () => {
    const store = createNoticesStore(async () => false);
    store.set(false);
    let release: (a: EnvironmentAnswer) => void = () => {};
    const fake = io([ok([])]);
    fake.status = vi.fn((o: { surface?: string }) => (fake.calls.push(["status", o.surface ?? "-"]), new Promise<EnvironmentAnswer>((r) => (release = r))));
    const toast = await mount(fake, vi.fn(), () => true, store);
    expect(fake.calls).toEqual([["status", "-"]]);
    await act(async () => store.set(true));
    await act(async () => release(ok([record("a")], [warning("b")])));
    // Agent Environment did not count the window for this reading, so its own desktop notice went out.
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("a setting changed outside the window (review finding)", () => {
  it("is read again when the window is shown again or gets the focus", async () => {
    const answers = [true, false, true];
    const read = vi.fn(async () => answers.shift() ?? true);
    const store = createNoticesStore(read);
    await mount(io([ok([])]), vi.fn(), () => true, store);
    expect(store.get()).toBe("on");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(store.get()).toBe("off");
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(store.get()).toBe("on");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("a hidden window does not read it", async () => {
    const read = vi.fn(async () => true);
    const store = createNoticesStore(read);
    await mount(io([ok([])]), vi.fn(), () => false, store);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("a re-read begun before the switch was flipped here does not undo the flip", async () => {
    let n = 0;
    let answer: (on: boolean) => void = () => {};
    const store = createNoticesStore(() => (++n === 1 ? Promise.resolve(true) : new Promise<boolean>((r) => (answer = r))));
    await mount(io([ok([])]), vi.fn(), () => true, store);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await act(async () => store.set(false));
    await act(async () => answer(true));
    expect(store.get()).toBe("off");
  });

  it("a CLI that cannot answer the re-read keeps the value it had", async () => {
    let n = 0;
    const store = createNoticesStore(() => (++n === 1 ? Promise.resolve(false) : Promise.reject(new Error("gone"))));
    await mount(io([ok([])]), vi.fn(), () => true, store);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(store.get()).toBe("off");
  });
});
