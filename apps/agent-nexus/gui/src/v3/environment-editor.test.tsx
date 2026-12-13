/** Editing a running environment from the window (road-to-environments-started-from-nexus 2.3): every act goes through the
 *  provider's one-action-per-environment guard, a refusal is said in the window's language, a reading follows each act. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { EnvironmentAnswer } from "../ipc.js";
import { setLangForTests } from "../i18n/index.js";
import { EnvironmentsProvider, useEnvironments, type EnvironmentNotice, type EnvironmentsIo } from "./adapter/environments.js";
import { EnvironmentCards } from "./environment-cards.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const record = (id: string, over: Record<string, unknown> = {}) => ({
  schema: 1,
  id,
  project: "shop",
  tree: id,
  slot: 1,
  port: 47101,
  composeProject: `ae-${id}`,
  manifest: "/w/shop/environment.yml",
  url: `http://${id}.localhost:47101`,
  state: "ready",
  reason: null,
  trees: { shop: { dir: "/w/shop", source: "tree" } },
  clocks: { lifetime: { value: "8h", source: "built-in", deadline: "2099-12-12T18:00:00.000Z" }, retention: { value: "7d", source: "built-in", deadline: null }, share: { value: "2h", source: "built-in", deadline: null } },
  databases: [],
  secretKeys: [],
  links: [],
  switches: {},
  bind: { address: "127.0.0.1", shared: false },
  op: null,
  created: "2026-12-12T10:00:00.000Z",
  updated: "2026-12-12T10:00:00.000Z",
  ...over,
});
const A = record("shop-a");
const SHARED = record("shop-s", { bind: { address: "192.168.1.20", shared: true } });
const ok = (envs: unknown[]): EnvironmentAnswer => ({ ok: true, value: { contract: 1, environments: envs, warnings: [] } });
const done: EnvironmentAnswer = { ok: true, value: { contract: 1 } };

function fakeIo(answer: EnvironmentAnswer, over: Partial<EnvironmentsIo> = {}) {
  const calls: unknown[][] = [];
  const rec = (name: string, a: EnvironmentAnswer = done) => vi.fn(async (...args: unknown[]) => (calls.push([name, ...args]), a));
  const io: EnvironmentsIo = {
    status: vi.fn(async () => answer),
    start: rec("start") as never,
    stop: rec("stop") as never,
    extend: rec("extend") as never,
    park: rec("park") as never,
    setLifetime: rec("setLifetime") as never,
    keepForever: rec("keepForever") as never,
    share: rec("share") as never,
    unshare: rec("unshare") as never,
    ...over,
  };
  return { io, calls };
}

async function mount(io: EnvironmentsIo, envs: unknown[], toast: (n: EnvironmentNotice) => void = vi.fn()) {
  render(
    <EnvironmentsProvider io={io} toast={toast} openUrl={vi.fn()} visible={() => true}>
      <EnvironmentCards envs={envs as never} />
    </EnvironmentsProvider>,
  );
  await act(async () => {});
}
const click = async (name: string) => {
  await act(async () => void fireEvent.click(screen.getByRole("button", { name })));
};
const reads = (io: EnvironmentsIo) => (io.status as ReturnType<typeof vi.fn>).mock.calls.length;

describe("the editor under a running environment's card", () => {
  it("is drawn for a running environment and not for a stopped one", async () => {
    const { io } = fakeIo(ok([A]));
    await mount(io, [A, record("shop-b", { state: "stopped" })]);
    expect(screen.getAllByRole("group", { name: /^Change / })).toHaveLength(1);
    expect(screen.getByRole("group", { name: "Change shop-a while it runs" })).toBeTruthy();
  });

  it("extend, stop now, keep forever, retention and the end time each reach their call, and a reading follows", async () => {
    const { io, calls } = fakeIo(ok([A]));
    await mount(io, [A]);
    let n = reads(io);
    await click("Extend by one step");
    await click("Stop now");
    await click("Keep running until I stop it");
    fireEvent.change(screen.getByLabelText("Keep after stop"), { target: { value: "1d" } });
    await click("Set retention");
    const at = new Date(Date.now() + 3 * 86_400_000);
    const p = (x: number) => String(x).padStart(2, "0");
    fireEvent.change(screen.getByLabelText("End time"), { target: { value: `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}T${p(at.getHours())}:${p(at.getMinutes())}` } });
    await click("Set end time");
    expect(calls.map((c) => c.slice(0, 4))).toEqual([
      ["extend", "shop-a", "1h"],
      ["stop", "shop-a"],
      ["keepForever", "shop-a"],
      ["setLifetime", "shop-a", "keep", "1d"],
      ["setLifetime", "shop-a", "for", expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)],
    ]);
    expect(reads(io)).toBe((n += 5));
  });

  it("share and the longer share go through environmentShare with the operation and the minutes; stop sharing is unshare", async () => {
    const one = fakeIo(ok([A]));
    await mount(one.io, [A]);
    await click("Share for 15 min");
    expect(one.calls).toEqual([["share", "shop-a", "share", 15]]);
    cleanup();
    const two = fakeIo(ok([SHARED]));
    await mount(two.io, [SHARED]);
    await click("30 more minutes from now");
    await click("Stop sharing");
    expect(two.calls).toEqual([["share", "shop-s", "share-for", 30], ["unshare", "shop-s"]]);
  });

  it("a second act on one environment while the first is under way sends no second call", async () => {
    let release: (a: EnvironmentAnswer) => void = () => {};
    const { io, calls } = fakeIo(ok([A]), { share: vi.fn(() => new Promise<EnvironmentAnswer>((r) => (release = r))) as never });
    await mount(io, [A]);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Share for 15 min" })));
    expect((screen.getByRole("button", { name: "Share for 30 min" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Share for 30 min" })));
    expect(io.share).toHaveBeenCalledTimes(1);
    await act(async () => release(done));
    expect(calls).toEqual([]);
  });

  it("a dialog the person declined says nothing; a native refusal is shown as it came, in the window's language", async () => {
    const toast = vi.fn();
    const answers: EnvironmentAnswer[] = [
      { ok: false, reason: "cancelled", message: "", code: null },
      { ok: false, reason: "refused", message: "Teilen aus dem Fenster geht hier nicht: tippe `agent-environment share shop-a`.", code: null },
    ];
    const { io } = fakeIo(ok([A]), { share: vi.fn(async () => answers.shift()!) as never });
    setLangForTests("de");
    await mount(io, [A], toast);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "15 Min. teilen" })));
    expect(toast).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "15 Min. teilen" })));
    expect(toast).toHaveBeenCalledWith({ tone: "alert", text: "Teilen aus dem Fenster geht hier nicht: tippe `agent-environment share shop-a`." });
  });

  it("a refusal by the product is said with the window's own words around it", async () => {
    const toast = vi.fn();
    const { io } = fakeIo(ok([A]), { share: vi.fn(async () => ({ ok: false as const, reason: "needs", message: "needs a confirmation", code: 2 })) as never });
    setLangForTests("de");
    await mount(io, [A], toast);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "15 Min. teilen" })));
    expect(toast).toHaveBeenCalledWith({ tone: "alert", text: "Agent Environment hat abgelehnt: needs a confirmation" });
  });
});

describe("the credential of a share made from the window", () => {
  const credential = { url: "http://192.168.1.20:47101", user: "me", password: "tr0ub4dor-xyz", until: "2099-12-12T12:30:00.000Z" };
  const shareAnswer: EnvironmentAnswer = { ok: true, value: { contract: 1, id: "shop-a", ...credential } };
  const setItem = () => vi.spyOn(Storage.prototype, "setItem");

  /** The cards drawn from the window's own reading, as in the app: a share shows once the reading says shared. */
  function Live() {
    const { view } = useEnvironments();
    return <EnvironmentCards envs={(view.kind === "ok" ? view.environments : []) as never} />;
  }
  async function mountLive(io: EnvironmentsIo) {
    render(
      <EnvironmentsProvider io={io} toast={vi.fn()} openUrl={vi.fn()} visible={() => true}>
        <Live />
      </EnvironmentsProvider>,
    );
    await act(async () => {});
  }

  /** A reading that follows what the act did: shared once `share` answered ok. */
  function sharingIo(answer: EnvironmentAnswer) {
    let shared = false;
    const status = vi.fn(async () => ok([record("shop-a", { bind: { address: "192.168.1.20", shared } })]));
    const share = vi.fn(async (_id: string, op: string) => {
      if (answer.ok) shared = true;
      return op === "share" ? answer : answer;
    });
    const unshare = vi.fn(async () => ((shared = false), done));
    return { ...fakeIo(ok([A]), { status, share: share as never, unshare: unshare as never }), share, setShared: (v: boolean) => (shared = v) };
  }

  it("is shown after a share with url, user and password, kept out of storage, and gone after dismiss", async () => {
    const spy = setItem();
    const f = sharingIo(shareAnswer);
    await mountLive(f.io);
    await click("Share for 30 min");
    expect(screen.getByText(credential.password)).toBeTruthy();
    expect(screen.getByText(credential.url)).toBeTruthy();
    expect(screen.getByText(credential.user)).toBeTruthy();
    expect(screen.getByText(/Shown only once/)).toBeTruthy();
    await click("Dismiss");
    expect(screen.queryByText(credential.password)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("is not shown after share-for: a lengthening keeps the credential and returns none", async () => {
    const f = sharingIo({ ok: true, value: { contract: 1, id: "shop-s", until: credential.until } });
    f.setShared(true);
    await mountLive(f.io);
    await click("30 more minutes from now");
    expect(screen.queryByRole("group", { name: "Sign-in for this share" })).toBeNull();
  });

  it("is gone once the reading says the environment is no longer shared", async () => {
    const f = sharingIo(shareAnswer);
    await mountLive(f.io);
    await click("Share for 30 min");
    expect(screen.getByText(credential.password)).toBeTruthy();
    f.setShared(false);
    await click("Extend by one step");
    expect(screen.queryByText(credential.password)).toBeNull();
  });

  it("is gone after stop sharing", async () => {
    const f = sharingIo(shareAnswer);
    await mountLive(f.io);
    await click("Share for 30 min");
    await click("Stop sharing");
    expect(screen.queryByText(credential.password)).toBeNull();
  });
});
