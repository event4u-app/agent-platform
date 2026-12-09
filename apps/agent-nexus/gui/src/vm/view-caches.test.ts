// road-to-stores-that-leave-with-their-owner 2.2: the view-model snapshots and
// the slow cache (session titles, summaries, doctor and tooling output) leave
// localStorage on sign-out and from Settings › Stored data; the app's own
// settings stay.
import { beforeEach, describe, expect, it } from "vitest";
import { installMemoryStorage } from "../redesign/engines/test-storage.js";
import { readSnapshot, saveSnapshot } from "./snapshot.js";
import { cachedDoctor, SHARED_KEY } from "./slow-cache.js";
import { clearViewCaches, keepOutOfSnapshots, snapshotOf } from "./view-caches.js";
import { emptyViewModel } from "./load.js";
import type { Account, Session, ViewModel } from "./types.js";

beforeEach(() => installMemoryStorage());

describe("clearViewCaches", () => {
  it("removes every snapshot and the slow cache, and leaves other keys alone", async () => {
    saveSnapshot("vm", { sessions: ["Release notes"] }, Date.now());
    saveSnapshot("v3-feeds", { a: 1 }, Date.now());
    await cachedDoctor(async () => ({ ok: true }));
    localStorage.setItem("agent-switch.theme", "dark");
    expect(localStorage.getItem(SHARED_KEY)).not.toBeNull();

    expect(clearViewCaches()).toBe(3);
    expect(readSnapshot("vm")).toBeNull();
    expect(readSnapshot("v3-feeds")).toBeNull();
    expect(localStorage.getItem(SHARED_KEY)).toBeNull();
    expect(localStorage.getItem("agent-switch.theme")).toBe("dark");
    expect(clearViewCaches()).toBe(0);
  });

  it("the slow cache's in-window copy goes too: the next read runs again", async () => {
    let runs = 0;
    const run = async () => ++runs;
    await cachedDoctor(run);
    await cachedDoctor(run);
    expect(runs).toBe(1);
    clearViewCaches();
    await cachedDoctor(run);
    expect(runs).toBe(2);
  });

  it("a missing or blocked storage never throws", () => {
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        get length(): number {
          throw new Error("blocked");
        },
      },
      configurable: true,
    });
    expect(() => clearViewCaches()).not.toThrow();
  });
});

describe("snapshotOf: a signed-out account's session text is not kept", () => {
  const acct = (id: string, extra: Partial<Account> = {}) => ({ id, state: "ready", auth: null, ...extra }) as Account;
  const sess = (accountId: string, title: string) => ({ id: `${accountId}:${title}`, accountId, title, summary: `${title} summary` }) as Session;
  const vm = (accounts: Account[]): ViewModel => ({
    ...emptyViewModel(1),
    accounts,
    sessions: [sess("claude:out", "secret plan"), sess("claude:in", "kept")],
    sessionRows: [{ provider: "claude", profile: "out", summary: "secret plan" }, { provider: "claude", profile: "in", summary: "kept" }] as ViewModel["sessionRows"],
  });

  it("drops the sessions and rows of an account whose state is signed-out", () => {
    const out = snapshotOf(vm([acct("claude:out", { state: "signed-out" }), acct("claude:in")]));
    expect(out.sessions.map((s) => s.accountId)).toEqual(["claude:in"]);
    expect(out.sessionRows!.map((r) => r.profile)).toEqual(["in"]);
  });

  it("after a sign-out in this run, before its auth reads signed-out; again kept once it reads connected", () => {
    keepOutOfSnapshots("claude:out");
    const unknown = snapshotOf(vm([acct("claude:out"), acct("claude:in")]));
    expect(unknown.sessions.map((s) => s.accountId)).toEqual(["claude:in"]);
    expect(JSON.stringify(unknown)).not.toContain("secret plan");
    const back = snapshotOf(vm([acct("claude:out", { auth: { state: "connected" } as Account["auth"] }), acct("claude:in")]));
    expect(back.sessions.map((s) => s.accountId)).toEqual(["claude:out", "claude:in"]);
  });

  it("nothing signed out: the same view model", () => {
    const v = vm([acct("claude:a"), acct("claude:b")]);
    expect(snapshotOf(v)).toBe(v);
  });
});

describe("snapshotOf: a session's last reply is never cached (6.3)", () => {
  const rows = [
    { provider: "claude", profile: "a", sessionId: "1", summary: "kept", lastReply: { text: "The plan is in notes.md", at: 5 } },
    { provider: "claude", profile: "a", sessionId: "2", summary: "also kept", lastReply: null },
  ] as unknown as ViewModel["sessionRows"];
  it("strips lastReply from every row, also with nothing signed out and with summaries shown", () => {
    const v: ViewModel = { ...emptyViewModel(1), accounts: [{ id: "claude:a", state: "ready", auth: null } as Account], sessionRows: rows, hideSummaries: false };
    const out = snapshotOf(v);
    expect(JSON.stringify(out)).not.toContain("notes.md");
    expect(out.sessionRows!.every((r) => !("lastReply" in r))).toBe(true);
    expect(out.sessionRows!.map((r) => r.summary)).toEqual(["kept", "also kept"]);
    // The live view model keeps it: only the cached copy loses it.
    expect(v.sessionRows![0]!.lastReply).toEqual({ text: "The plan is in notes.md", at: 5 });
  });
});

describe("feed snapshots after a sign-out", () => {
  it("pause while an account signed out in this run has not read connected again", async () => {
    const vc = await import("./view-caches.js");
    expect(vc.feedSnapshotsPaused()).toBe(false);
    vc.keepOutOfSnapshots("claude:paused-test");
    expect(vc.feedSnapshotsPaused()).toBe(true);
    vc.snapshotOf({ accounts: [{ id: "claude:paused-test", auth: { state: "connected" } }], sessions: [] } as never);
    expect(vc.feedSnapshotsPaused()).toBe(false);
  });
});
