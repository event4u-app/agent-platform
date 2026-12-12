/** The window's one environment reading (road-to-environments-started-from-nexus 2.1, 2.4, 2.6). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { EnvironmentAnswer } from "../../ipc.js";
import { setLangForTests } from "../../i18n/index.js";
import { EnvironmentsProvider, POLL_MS, QUIET_POLL_MS, useEnvironments, type EnvironmentsIo } from "./environments.js";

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

async function mount(fake: EnvironmentsIo, toast = vi.fn(), visible = () => true) {
  render(
    <EnvironmentsProvider io={fake} toast={toast} openUrl={vi.fn()} visible={visible}>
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
