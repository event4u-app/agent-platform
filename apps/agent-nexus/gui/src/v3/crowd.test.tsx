import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const shell = vi.hoisted(() => ({ calls: [] as string[][], answers: new Map<string, unknown>() }));
vi.mock("../cli-command.js", () => ({
  Command: {
    create: (_prog: string, args: string[]) => ({
      execute: async () => {
        shell.calls.push(args);
        const key = args.slice(0, 2).join(" ");
        return { code: 0, signal: null, stdout: JSON.stringify(shell.answers.get(key) ?? {}), stderr: "" };
      },
    }),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null, Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: async () => {}, emit: async () => {}, listen: async () => () => {} }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: async () => {}, disable: async () => {}, isEnabled: async () => false }));

import { CrowdPage, crowdSize } from "./crowd.js";
import { CrowdsSlot, CROWD_POLL_MS, CROWD_IDLE_POLL_MS, crowdAskOffered, useCrowdKnown, useCrowdProbe, type CrowdProbe } from "./adapter/crowds.js";
import { crowdSupported } from "../../../src/crowd-supervise.js";
import * as ipcMod from "../ipc.js";
import { setLangForTests, t, tp } from "../i18n/index.js";
import { shapeFor } from "../cli-allowlist-match.js";
import { leftItems } from "./frame.js";
import { V3Window } from "./window.js";
import { data, slots } from "./window-fixture.js";
import type { CrowdCardJson, CrowdRunJson, RampCardJson } from "../ipc.js";

const isAllowed = (window: string, args: string[]) => shapeFor({ window, args }) !== undefined;

beforeEach(() => {
  shell.calls = [];
  shell.answers = new Map();
  setLangForTests("en");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLangForTests("en");
});

const SHA = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const card = (over: Partial<CrowdCardJson> = {}): CrowdCardJson => ({
  id: "cr-20261207-a1b2c3",
  target: "http://127.0.0.1:4173/shop",
  host: "127.0.0.1:4173",
  targetClass: "local",
  shares: [],
  visitors: 20,
  seconds: 300,
  estimatedRequests: 6000,
  writes: false,
  stops: ["error-share", "slow", "too-many", "planned-end", "stop-button", "crowd-off"],
  visit: { file: "visits/shop.spec.ts", sha: SHA },
  hosts: ["127.0.0.1:4173", "cdn.example.test"],
  answerableBy: "person",
  canAnswer: true,
  verdict: { verdict: "ask", reason: "every run asks" },
  ...over,
});
const run = (over: Partial<CrowdRunJson> = {}): CrowdRunJson => ({
  id: "cr-20261207-a1b2c3",
  host: "127.0.0.1:4173",
  origin: "http://127.0.0.1:4173",
  path: "/shop",
  targetClass: "local",
  shares: [],
  hosts: ["127.0.0.1:4173"],
  visit: { file: "visits/shop.spec.ts", sha: SHA },
  project: "/repo",
  commit: null,
  runner: { name: "playwright", version: null },
  load: { planned: { visitors: 20, seconds: 300 } as never },
  state: "asked",
  verdict: { verdict: "ask", reason: "every run asks" },
  askedAt: "2026-12-07T10:00:00.000Z",
  ...over,
});

const page = (over: Partial<Parameters<typeof CrowdPage>[0]> = {}) => {
  const props = { runs: [run()], cards: [card()], off: false, nowMs: Date.parse("2026-12-07T10:00:30.000Z"), onAnswer: vi.fn(), onStop: vi.fn(), onOff: vi.fn(), onOn: vi.fn(), ...over };
  render(<CrowdPage {...props} />);
  return props;
};

describe("the declared environment line", () => {
  const env = { file: ".agent-nexus/environment.yml", confirmedAt: "2026-12-01T09:30:00.000Z" };
  const line = () => screen.getByRole("group", { name: t("crowd.card.label") }).textContent ?? "";

  it("shows file and date in English", () => {
    page({ cards: [card({ targetClass: "staging", environment: env })] });
    expect(line()).toContain(t("crowd.environment.confirmed", { file: env.file, date: "2026-12-01" }));
    expect(line()).toContain("Declared in .agent-nexus/environment.yml, confirmed 2026-12-01");
  });

  it("shows it in German", () => {
    setLangForTests("de");
    page({ cards: [card({ targetClass: "staging", environment: env })] });
    expect(line()).toContain("Deklariert in .agent-nexus/environment.yml, bestätigt 2026-12-01");
  });

  it("says not confirmed when confirmedAt is null, in both languages", () => {
    page({ cards: [card({ environment: { file: "env.yml", confirmedAt: null } })] });
    expect(line()).toContain("Declared in env.yml, not confirmed");
    cleanup();
    setLangForTests("de");
    page({ cards: [card({ environment: { file: "env.yml", confirmedAt: null } })] });
    expect(line()).toContain("Deklariert in env.yml, nicht bestätigt");
  });

  it("is absent for a loopback card", () => {
    page();
    expect(line()).not.toContain("Declared in");
  });
});

describe("the question card", () => {
  it("shows every field in English", () => {
    page({ cards: [card({ targetClass: "development", entry: "dev-app" })], runs: [run({ targetClass: "development", entry: "dev-app" })] });
    const c = screen.getByRole("group", { name: t("crowd.card.label") });
    const text = c.textContent ?? "";
    expect(text).toContain("http://127.0.0.1:4173/shop");
    expect(text).toContain("Development · dev-app");
    expect(text).toContain("Nothing");
    expect(text).toContain("20 visitors at once for 5 minutes, about 6,000 requests");
    expect(text).toContain("Read-only — writes are not offered");
    for (const s of ["too many requests fail", "the site gets too slow", "the site answers HTTP 429 or 503 (too many requests)", "the planned time is up", "you press Stop", "crowd runs are turned off"]) expect(text).toContain(s);
    expect(text).toContain("visits/shop.spec.ts · 01234567");
    expect(text).not.toContain(SHA);
    expect(text).toContain("127.0.0.1:4173");
    expect(text).toContain("cdn.example.test");
    expect(text).toContain("The visit is code: the browser's requests go through a gate that keeps them to these hosts and below the rate ceiling; code inside the visit is not gated.");
  });

  it("shows every field in German", () => {
    setLangForTests("de");
    page();
    const c = screen.getByRole("group", { name: t("crowd.card.label") });
    const text = c.textContent ?? "";
    expect(text).toContain("Diesen Crowd-Lauf starten?");
    expect(text).toContain("Dieser Computer");
    expect(text).toContain("20 Besucher gleichzeitig für 5 Minuten, etwa 6.000 Anfragen");
    expect(text).toContain("Nur lesend");
    expect(text).toContain("Der Besuch ist Code");
    expect(within(c).getByRole("button", { name: "Starten" })).toBeTruthy();
    expect(within(c).getByRole("button", { name: "Ablehnen" })).toBeTruthy();
  });

  it("keeps null (not recorded) and [] (nothing) apart", () => {
    page({ cards: [card({ shares: null })] });
    expect(screen.getByRole("group").textContent).toContain("Not recorded — asked every run");
    expect(screen.getByRole("group").textContent).not.toContain("Nothing");
    cleanup();
    page({ cards: [card({ shares: [] })] });
    expect(screen.getByRole("group").textContent).toContain("Nothing");
    cleanup();
    page({ cards: [card({ shares: ["cookies", "analytics id"] })] });
    expect(screen.getByRole("group").textContent).toContain("cookies, analytics id");
  });

  it("puts the size in plain words, singular and in seconds too", () => {
    expect(crowdSize({ visitors: 1, seconds: 90, estimatedRequests: 1 })).toBe("1 visitor at once for 90 seconds, about 1 request");
    expect(crowdSize({ visitors: 20, seconds: 300, estimatedRequests: 6000 })).toBe("20 visitors at once for 5 minutes, about 6,000 requests");
    expect(crowdSize({ visitors: 2, seconds: 60, estimatedRequests: 10 })).toBe("2 visitors at once for 1 minute, about 10 requests");
  });

  it("Start and Decline answer through the window, only the person's click", () => {
    const p = page();
    fireEvent.click(screen.getByRole("button", { name: t("crowd.action.start") }));
    expect(p.onAnswer).toHaveBeenCalledWith("cr-20261207-a1b2c3", "start");
    fireEvent.click(screen.getByRole("button", { name: t("crowd.action.decline") }));
    expect(p.onAnswer).toHaveBeenCalledWith("cr-20261207-a1b2c3", "decline");
  });

  it("a production or unknown card has no answer button and shows the refusal reason, and no seat control", () => {
    const refused = card({ targetClass: "production", canAnswer: false, verdict: { verdict: "refuse", reason: "production targets wait for CQ8 (Phase 5)" } });
    page({ cards: [refused], runs: [run({ targetClass: "production", verdict: refused.verdict })] });
    expect(screen.queryByRole("button", { name: t("crowd.action.start") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("crowd.action.decline") })).toBeNull();
    expect(screen.getByText(t("crowd.refused", { reason: "production targets wait for CQ8 (Phase 5)" }))).toBeTruthy();
    expect(screen.queryByText(/seat|agent decide|let a/i)).toBeNull();
    cleanup();
    const unknown = card({ targetClass: "unknown", canAnswer: false, verdict: { verdict: "refuse", reason: "the target is not known" } });
    page({ cards: [unknown], runs: [run({ targetClass: "unknown", verdict: unknown.verdict })] });
    expect(screen.queryAllByRole("button").map((b) => b.textContent)).not.toContain(t("crowd.action.start"));
    expect(screen.getByText(t("crowd.refused", { reason: "the target is not known" }))).toBeTruthy();
  });

  it("no card for a run that is not asked", () => {
    page({ runs: [run({ state: "ended", stopReason: "planned-end" })], cards: [] });
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getByText(t("crowd.stopReason.planned-end"), { exact: false })).toBeTruthy();
  });
});

describe("the runs list and live view", () => {
  it("lists target, class, size, state and the stop reason", () => {
    page({
      runs: [run({ id: "cr-20261207-000001", state: "ended", stopReason: "slow", startedAt: "2026-12-07T09:00:00.000Z", endedAt: "2026-12-07T09:05:00.000Z" })],
      cards: [],
    });
    const row = document.querySelector('[data-crowd="cr-20261207-000001"]') as HTMLElement;
    expect(row.textContent).toContain("http://127.0.0.1:4173/shop");
    expect(row.textContent).toContain("This computer");
    expect(row.textContent).toContain("20 visitors · 5 minutes");
    expect(row.textContent).toContain("Ended");
    expect(row.textContent).toContain("the site got too slow");
  });

  it("a running run shows elapsed against planned and a Stop button that stops it", () => {
    const p = page({ runs: [run({ state: "running", startedAt: "2026-12-07T10:00:00.000Z" })], cards: [], nowMs: Date.parse("2026-12-07T10:01:30.000Z") });
    const row = document.querySelector('[data-crowd="cr-20261207-a1b2c3"]') as HTMLElement;
    expect(row.textContent).toContain("Running");
    expect(row.textContent).toContain("1m 30s of 5m 0s");
    fireEvent.click(within(row).getByRole("button", { name: t("crowd.action.stop") }));
    expect(p.onStop).toHaveBeenCalledWith("cr-20261207-a1b2c3");
  });

  it("an ended run has no Stop button", () => {
    page({ runs: [run({ state: "ended", stopReason: "stopped" })], cards: [] });
    expect(screen.queryByRole("button", { name: t("crowd.action.stop") })).toBeNull();
  });
});

describe("the kill switch", () => {
  it("off: a banner and Turn on; the page offers no answer", () => {
    const p = page({ off: true, cards: [card({ canAnswer: false })] });
    expect(screen.getByText(t("crowd.off.banner"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("crowd.action.start") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("crowd.off.turnOn") }));
    expect(p.onOn).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: t("crowd.on.turnOff") })).toBeNull();
  });

  it("on: Turn off is on the page and no banner", () => {
    const p = page();
    expect(screen.queryByText(t("crowd.off.banner"))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("crowd.on.turnOff") }));
    expect(p.onOff).toHaveBeenCalled();
  });
});

describe("the slot", () => {
  const list = (runs: CrowdRunJson[], cards: CrowdCardJson[] = [], off = false) => ({ off, runs, cards });

  it("polls every 2 s while a run is starting, running or stopping, and stops once none is", async () => {
    vi.useFakeTimers();
    const states: CrowdRunJson["state"][] = ["running", "running", "stopping", "ended", "ended", "ended"];
    let n = 0;
    const read = vi.fn(async () => list([run({ state: states[Math.min(n++, states.length - 1)]! })]));
    render(<CrowdsSlot toast={() => {}} read={read} nowMs={() => 0} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(CROWD_POLL_MS)));
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => void (await vi.advanceTimersByTimeAsync(CROWD_POLL_MS)));
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => void (await vi.advanceTimersByTimeAsync(CROWD_POLL_MS)));
    expect(read).toHaveBeenCalledTimes(4); // read "ended": the last one
    const after = read.mock.calls.length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(CROWD_POLL_MS * 4)));
    expect(read).toHaveBeenCalledTimes(after); // idle: slower than 2 s
    expect(CROWD_POLL_MS).toBe(2000);
    expect(CROWD_IDLE_POLL_MS).toBe(10000);
  });

  it("polls slowly while mounted and nothing is active, and an asked run appearing shows its card", async () => {
    vi.useFakeTimers();
    let n = 0;
    const read = vi.fn(async () => (n++ === 0 ? list([]) : list([run({ state: "asked" })], [card()])));
    render(<CrowdsSlot toast={() => {}} read={read} nowMs={() => 0} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: t("crowd.action.start") })).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(CROWD_IDLE_POLL_MS - 1)));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: t("crowd.action.start") })).toBeTruthy();
  });

  it("stops polling once unmounted", async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => list([]));
    const view = render(<CrowdsSlot toast={() => {}} read={read} nowMs={() => 0} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    view.unmount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(CROWD_IDLE_POLL_MS * 3)));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("a slow earlier read resolving after a later one does not overwrite it", async () => {
    vi.useFakeTimers();
    const resolvers: Array<() => void> = [];
    let n = 0;
    const read = vi.fn(() => {
      const i = n++;
      if (i === 0) return Promise.resolve(list([], [], false));
      if (i === 1) return new Promise<ReturnType<typeof list>>((res) => resolvers.push(() => res(list([], [], false)))); // slow, pre-Off
      return Promise.resolve(list([], [], true)); // later, post-Off
    });
    render(<CrowdsSlot toast={() => {}} read={read} nowMs={() => 0} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    await act(async () => void (await vi.advanceTimersByTimeAsync(CROWD_IDLE_POLL_MS)));
    await act(async () => void (await vi.advanceTimersByTimeAsync(CROWD_IDLE_POLL_MS)));
    expect(screen.getByText(t("crowd.off.banner"))).toBeTruthy();
    await act(async () => void resolvers[0]!());
    expect(screen.getByText(t("crowd.off.banner"))).toBeTruthy();
  });

  it("Start goes through the native path (never the CLI), Decline runs `crowd answer <id> --decline --from-window`", async () => {
    shell.answers.set("crowd list", list([run()], [card()]));
    const start = vi.fn(async (_id: string) => ({ kind: "ran" as const, code: 0, stdout: "", stderr: "" }));
    render(<CrowdsSlot toast={() => {}} answer={(id, a) => (a === "start" ? start(id).then(() => undefined) : ipcMod.answerCrowd(id, a))} nowMs={() => 0} />);
    fireEvent.click(await screen.findByRole("button", { name: t("crowd.action.start") }));
    await waitFor(() => expect(start).toHaveBeenCalledWith("cr-20261207-a1b2c3"));
    expect(shell.calls.some((c) => c.includes("--start"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: t("crowd.action.decline") }));
    await waitFor(() => expect(shell.calls).toContainEqual(["crowd", "answer", "cr-20261207-a1b2c3", "--decline", "--from-window"]));
  });

  it("a cancelled native dialog leaves the card asked and shows a note, no toast", async () => {
    const toast = vi.fn();
    const answer = vi.fn(async () => "cancelled" as const);
    render(<CrowdsSlot toast={toast} read={async () => list([run()], [card()])} answer={answer} nowMs={() => 0} />);
    fireEvent.click(await screen.findByRole("button", { name: t("crowd.action.start") }));
    expect(await screen.findByText(t("crowd.note.notStarted"))).toBeTruthy();
    expect(toast).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: t("crowd.action.start") })).toBeTruthy();
  });

  it("Stop runs `crowd stop <id>`; Turn off `crowd off`; Turn on `crowd on --from-window`", async () => {
    shell.answers.set("crowd list", list([run({ state: "running", startedAt: "2026-12-07T10:00:00.000Z" })]));
    render(<CrowdsSlot toast={() => {}} nowMs={() => 0} />);
    fireEvent.click(await screen.findByRole("button", { name: t("crowd.action.stop") }));
    await waitFor(() => expect(shell.calls).toContainEqual(["crowd", "stop", "cr-20261207-a1b2c3"]));
    fireEvent.click(screen.getByRole("button", { name: t("crowd.on.turnOff") }));
    await waitFor(() => expect(shell.calls).toContainEqual(["crowd", "off"]));
    cleanup();
    shell.answers.set("crowd list", list([], [], true));
    render(<CrowdsSlot toast={() => {}} nowMs={() => 0} />);
    fireEvent.click(await screen.findByRole("button", { name: t("crowd.off.turnOn") }));
    await waitFor(() => expect(shell.calls).toContainEqual(["crowd", "on", "--from-window"]));
  });

  it("a failed answer is a toast, not a start", async () => {
    const toast = vi.fn();
    const read = vi.fn(async () => list([run()], [card()]));
    const answer = vi.fn(async () => {
      throw new Error("refused: not asked\nmore");
    });
    render(<CrowdsSlot toast={toast} read={read} answer={answer} nowMs={() => 0} />);
    fireEvent.click(await screen.findByRole("button", { name: t("crowd.action.start") }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ tone: "alert", text: `${t("crowd.toast.answer")}: refused: not asked` }));
  });
});

describe("the allowlist and the stripe", () => {
  const id = "cr-20261207-a1b2c3";
  it("lets the window read, answer with --from-window, stop, and switch", () => {
    expect(isAllowed("main", ["crowd", "list", "--json"])).toBe(true);
    expect(isAllowed("main", ["crowd", "show", id, "--json"])).toBe(true);
    expect(isAllowed("main", ["crowd", "answer", id, "--decline", "--from-window"])).toBe(true);
    expect(isAllowed("main", ["crowd", "stop", id])).toBe(true);
    expect(isAllowed("main", ["crowd", "off"])).toBe(true);
    expect(isAllowed("main", ["crowd", "on", "--from-window"])).toBe(true);
  });
  it("lets the window ask, with every value of its class and an optional run of extra hosts; never with --start", () => {
    const ask = ["crowd", "ask", "--url", "http://127.0.0.1:5173/shop", "--visitors", "20", "--seconds", "60", "--visit", "/Users/me/code/app/visits/home.js"];
    const tail = ["--project", "/Users/me/code/app", "--json"];
    expect(isAllowed("main", [...ask, ...tail])).toBe(true);
    expect(isAllowed("main", [...ask, "--allow-host", "127.0.0.1:8080", "--allow-host", "[::1]:9000", ...tail])).toBe(true);
    expect(isAllowed("main", ["crowd", "ask", "--url", "https://staging.example.test/", "--visitors", "1", "--seconds", "999999", "--visit", "C:\\code\\app\\visit.js", "--project", "C:\\code\\app", "--json"])).toBe(true);
    for (const [what, args] of [
      ["no --json", [...ask, "--project", "/Users/me/code/app"]],
      ["no --project", [...ask, "--json"]],
      ["--start", [...ask, ...tail, "--start"]],
      ["zero visitors", ["crowd", "ask", "--url", "http://127.0.0.1:5173/", "--visitors", "0", "--seconds", "60", "--visit", "/v.js", ...tail]],
      ["a fraction", ["crowd", "ask", "--url", "http://127.0.0.1:5173/", "--visitors", "20", "--seconds", "1.5", "--visit", "/v.js", ...tail]],
      ["seven digits", ["crowd", "ask", "--url", "http://127.0.0.1:5173/", "--visitors", "1000000", "--seconds", "60", "--visit", "/v.js", ...tail]],
      ["not a web address", ["crowd", "ask", "--url", "file:///etc/passwd", "--visitors", "20", "--seconds", "60", "--visit", "/v.js", ...tail]],
      ["a visit that reads as a flag", ["crowd", "ask", "--url", "http://127.0.0.1:5173/", "--visitors", "20", "--seconds", "60", "--visit", "--start", ...tail]],
      ["a host without a port", [...ask, "--allow-host", "localhost", ...tail]],
      ["a host with a space", [...ask, "--allow-host", "a b:80", ...tail]],
      ["the tray", null],
    ] as const) {
      if (args) expect(isAllowed("main", [...args]), what).toBe(false);
      else expect(isAllowed("tray", [...ask, ...tail]), what).toBe(false);
    }
  });
  it("refuses an incomplete ask from the window, answering without --from-window, and a bad id", () => {
    expect(isAllowed("main", ["crowd", "ask", "--url", "http://localhost:3000"])).toBe(false);
    for (const w of ["main", "tray", "pet"]) expect(isAllowed(w, ["crowd", "answer", id, "--start", "--from-window"])).toBe(false);
    expect(isAllowed("main", ["crowd", "answer", id, "--start"])).toBe(false);
    expect(isAllowed("main", ["crowd", "answer", id, "--start", "--decline", "--from-window"])).toBe(false);
    expect(isAllowed("main", ["crowd", "answer", "cr-1", "--start", "--from-window"])).toBe(false);
    expect(isAllowed("main", ["crowd", "on"])).toBe(false);
    expect(isAllowed("tray", ["crowd", "list", "--json"])).toBe(false);
    expect(isAllowed("main", ["crowd", "stop", "--all"])).toBe(false);
  });
  it("the stripe has a Crowd runs entry only when the page exists", () => {
    expect(leftItems(false, undefined, 0, false, false, false, false).some((i) => i.id === "crowds")).toBe(false);
    expect(leftItems(false, undefined, 0, false, false, false, false, true).find((i) => i.id === "crowds")?.label).toBe(t("crowd.stripe"));
  });
});

describe("retrying a stop that did not finish", () => {
  const stopping = () => run({ state: "stopping", startedAt: "2026-12-07T10:00:00.000Z" });

  it("a stopping run keeps an enabled Stop again button that stops it", () => {
    const p = page({ runs: [stopping()], cards: [] });
    const b = screen.getByRole("button", { name: t("crowd.action.stopAgain") });
    expect((b as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(b);
    expect(p.onStop).toHaveBeenCalledWith("cr-20261207-a1b2c3");
  });

  it("a running run still says Stop", () => {
    page({ runs: [run({ state: "running", startedAt: "2026-12-07T10:00:00.000Z" })], cards: [] });
    expect(screen.queryByRole("button", { name: t("crowd.action.stopAgain") })).toBeNull();
    expect(screen.getByRole("button", { name: t("crowd.action.stop") })).toBeTruthy();
  });

  it("with crowd off, the banner offers Stop again for every unfinished run", () => {
    const onStop = vi.fn();
    page({
      onStop,
      off: true,
      cards: [],
      runs: [stopping(), run({ id: "cr-2", state: "running", startedAt: "2026-12-07T10:00:00.000Z" }), run({ id: "cr-3", state: "ended" })],
    });
    const banner = screen.getByText(t("crowd.off.banner")).parentElement as HTMLElement;
    const buttons = within(banner).getAllByRole("button", { name: t("crowd.action.stopAgain") });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    fireEvent.click(buttons[1]!);
    expect(onStop.mock.calls.map((c) => c[0])).toEqual(["cr-20261207-a1b2c3", "cr-2"]);
  });

  it("with crowd off and nothing unfinished, the banner has only Turn on", () => {
    page({ off: true, cards: [], runs: [run({ state: "ended" })] });
    const banner = screen.getByText(t("crowd.off.banner")).parentElement as HTMLElement;
    expect(within(banner).getAllByRole("button")).toHaveLength(1);
  });

  it("the German label exists", () => {
    setLangForTests("de");
    expect(t("crowd.action.stopAgain")).toBe("Nochmal stoppen");
  });
});

describe("card honesty lines", () => {
  it("says writes and the rate cannot be checked inside https when writesChecked is false", () => {
    page({ cards: [card({ writesChecked: false })] });
    expect(screen.getByRole("group", { name: t("crowd.card.label") }).textContent).toContain("Writes and the per-request rate cannot be checked inside https");
    cleanup();
    setLangForTests("de");
    page({ cards: [card({ writesChecked: false })] });
    expect(screen.getByRole("group", { name: t("crowd.card.label") }).textContent).toContain(t("crowd.writes.unchecked"));
    expect(t("crowd.writes.unchecked")).not.toContain("cannot be checked");
  });

  it("omits the line when writesChecked is true or absent", () => {
    page({ cards: [card({ writesChecked: true })] });
    expect(screen.getByRole("group", { name: t("crowd.card.label") }).textContent).not.toContain("cannot be checked");
  });

  it("shows the verdict reason instead of buttons when the card cannot be answered", () => {
    page({ cards: [card({ canAnswer: false, verdict: { verdict: "ask", reason: "crowd runs are not available on Windows" } })] });
    const c = screen.getByRole("group", { name: t("crowd.card.label") });
    expect(c.textContent).toContain("crowd runs are not available on Windows");
    expect(within(c).queryByRole("button")).toBeNull();
  });

  it("says that extra hosts are plain http only, in the window's own words, when the CLI flags it", () => {
    page({ cards: [card({ hosts: ["127.0.0.1:4173", "127.0.0.1:5000"], extraHostsHonesty: "Extra hosts (--allow-host) are reached over plain http only" })] });
    const c = screen.getByRole("group", { name: t("crowd.card.label") });
    expect(c.textContent).toContain(t("crowd.hosts.extraHttpOnly"));
    expect(c.textContent).not.toContain("--allow-host");
  });

  it("has no extra-host line when the CLI does not flag it", () => {
    page({ cards: [card({})] });
    expect(screen.getByRole("group", { name: t("crowd.card.label") }).textContent).not.toContain(t("crowd.hosts.extraHttpOnly"));
  });

  describe("generator and timings lines", () => {
    const group = () => document.querySelector("[data-crowd]")?.textContent ?? "";
    const ended = { runs: [run({ state: "ended", stopReason: "planned-end" })] };
    const gen = (over: Partial<NonNullable<CrowdCardJson["generator"]>>): NonNullable<CrowdCardJson["generator"]> => ({ machine: "this", room: "pending", holds: 0, samples: 0, ...over });

    it("says the room is read before, during and after the run while it is pending", () => {
      page({ cards: [card({ generator: gen({}) })] });
      expect(group()).toContain(t("crowd.generator.pending"));
    });

    it("says the room was seen with its readings and the hold count", () => {
      page({ cards: [card({ generator: gen({ room: "seen", samples: 3, holds: 1 }) })] });
      expect(group()).toContain(t("crowd.generator.seen", { readings: tp("crowd.generator.readings", 3) }));
      expect(group()).toContain(t("crowd.generator.holds", { holds: 1, samples: 3 }));
      expect(group()).toContain("3 readings");
    });

    it("says the room was not fully seen, and has no hold text without holds", () => {
      page({ cards: [card({ generator: gen({ room: "not-fully-seen", samples: 2 }) })] });
      expect(group()).toContain(t("crowd.generator.notFullySeen", { readings: tp("crowd.generator.readings", 2) }));
      expect(group()).not.toContain("(hold)");
    });

    it("says the room was not recorded", () => {
      page({ cards: [card({ generator: gen({ room: "not-recorded" }) })] });
      expect(group()).toContain(t("crowd.generator.notRecorded"));
    });

    it("shows no generator line for a card from an older CLI", () => {
      page({ cards: [card({})] });
      expect(group()).not.toContain(t("crowd.generator.label"));
    });

    it("shows timings", () => {
      page({ ...ended, cards: [card({ generator: gen({ room: "seen", samples: 3 }), timings: { visits: 40, held: false, shown: true, p50Ms: 120, p95Ms: 480 } })] });
      expect(group()).toContain("40 visits");
      expect(group()).toContain("p50 120 ms, p95 480 ms");
      expect(group()).not.toContain(t("crowd.timings.heldNote"));
    });

    it("marks timings measured while the generator was short of room", () => {
      page({ ...ended, cards: [card({ generator: gen({ room: "seen", samples: 3, holds: 1 }), timings: { visits: 1, held: true, shown: true, p50Ms: 9, p95Ms: 10 } })] });
      expect(group()).toContain("1 visit;");
      expect(group()).toContain(t("crowd.timings.heldNote"));
    });

    it("says why timings are not shown and prints no milliseconds", () => {
      page({ ...ended, cards: [card({ generator: gen({ room: "seen", samples: 3, holds: 2 }), timings: { visits: 40, held: true, shown: false } })] });
      expect(group()).toContain(t("crowd.timings.notShown"));
      expect(group()).not.toContain(" ms");
    });

    it("shows both lines on an ended run, with no Start or Decline", () => {
      page({ ...ended, cards: [card({ generator: gen({ room: "seen", samples: 3 }), timings: { visits: 40, held: false, shown: true, p50Ms: 120, p95Ms: 480 } })] });
      expect(group()).toContain(t("crowd.generator.seen", { readings: tp("crowd.generator.readings", 3) }));
      expect(group()).toContain("p50 120 ms");
      expect(screen.queryByRole("button", { name: t("crowd.action.start") })).toBeNull();
      expect(screen.queryByRole("button", { name: t("crowd.action.decline") })).toBeNull();
    });

    it("shows the generator line on a running run", () => {
      page({ runs: [run({ state: "running", startedAt: "2026-12-07T10:00:00.000Z" })], cards: [card({ generator: gen({}) })] });
      expect(group()).toContain(t("crowd.generator.pending"));
    });

    it("says how many readings were missed", () => {
      page({ ...ended, cards: [card({ generator: gen({ room: "not-fully-seen", samples: 2, missed: 3 }) })] });
      expect(group()).toContain(tp("crowd.generator.missed", 3));
      expect(group()).toContain("3 readings missed");
    });

    it("has no missed text when none were missed", () => {
      page({ ...ended, cards: [card({ generator: gen({ room: "seen", samples: 2, missed: 0 }) })] });
      expect(group()).not.toContain("missed");
    });

    it("has no timings line when the run recorded no visits", () => {
      page({ cards: [card({ generator: gen({}) })] });
      expect(group()).not.toContain(t("crowd.timings.label"));
    });
  });

  describe("target machine line", () => {
    const group = () => document.querySelector("[data-crowd]")?.textContent ?? "";
    const ended = { runs: [run({ state: "ended", stopReason: "planned-end" })] };
    const tm = (over: Partial<NonNullable<CrowdCardJson["targetMachine"]>>): NonNullable<CrowdCardJson["targetMachine"]> => ({ room: "seen", holds: 0, samples: 2, ...over });

    it("shows no target-machine line for a card from an older CLI", () => {
      page({ cards: [card({})] });
      expect(group()).not.toContain(t("crowd.target.label"));
    });

    it("says nothing is read over SSH for a loopback target", () => {
      page({ cards: [card({ targetMachine: tm({ room: "local", samples: 0 }) })] });
      expect(group()).toContain(t("crowd.target.label"));
      expect(group()).toContain("this machine (loopback); nothing is read over SSH");
    });

    it("says not seen with the reason words", () => {
      page({ cards: [card({ targetMachine: tm({ room: "not-seen", samples: 0, notSeen: "ssh-failed" }) })] });
      expect(group()).toContain("not seen \u2014 the SSH login failed");
    });

    it("says the room was seen over the SSH login", () => {
      page({ ...ended, cards: [card({ targetMachine: tm({ room: "seen", samples: 3 }) })] });
      expect(group()).toContain("over your SSH login; room seen (3 readings)");
    });

    it("says not fully seen, the missed readings with the last reason, and the holds, warning", () => {
      page({ ...ended, cards: [card({ targetMachine: tm({ room: "not-fully-seen", samples: 4, missed: 1, notSeen: "timeout", holds: 2 }) })] });
      expect(group()).toContain(
        "over your SSH login; room not fully seen (4 readings); 1 reading missed (last: the SSH login did not answer in time); short of room in 2 of 4 (hold)",
      );
      const row = [...document.querySelectorAll("span")].find((e) => e.textContent?.includes("over your SSH login"));
      expect(row?.className).toContain("text-ac-warn-text");
    });

    it("has no warning colour without holds", () => {
      page({ ...ended, cards: [card({ targetMachine: tm({ room: "seen", samples: 3 }) })] });
      const row = [...document.querySelectorAll("span")].find((e) => e.textContent?.startsWith("over your SSH login"));
      expect(row?.className ?? "").not.toContain("text-ac-warn-text");
    });

    it("renders in German with the same pieces", () => {
      setLangForTests("de");
      page({ ...ended, cards: [card({ targetMachine: tm({ room: "not-seen", samples: 0, notSeen: "no-ssh" }) })] });
      expect(group()).toContain(t("crowd.target.label"));
      expect(group()).toContain(t("crowd.target.reason.no-ssh"));
      expect(t("crowd.target.label")).not.toBe("Target machine");
    });
  });

  it("shows its own words, not the CLI's text, when the system cannot start the run", () => {
    page({ cards: [card({ canAnswer: false, answerBlocked: "crowd runs are not supported on Windows yet", verdict: { verdict: "run", reason: "load within the local ceiling" } })] });
    const c = screen.getByRole("group", { name: t("crowd.card.label") });
    expect(c.textContent).toContain(t("crowd.answerBlocked"));
    expect(c.textContent).not.toContain("load within the local ceiling");
    expect(within(c).queryByRole("button")).toBeNull();
  });
});

describe("New crowd run in the window (crowd 2.4)", () => {
  const fill = () => {
    for (const [name, value] of [["Address", "http://127.0.0.1:5173/"], ["Visitors", "5"], ["Seconds", "30"], ["Visit file", "visits/home.js"]] as const)
      fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
  };
  const openNew = () => fireEvent.click(screen.getAllByRole("button", { name: /New session/ })[0]!);

  it("asks through the window's ask and then shows the Crowd runs page, where the card is answered", async () => {
    setLangForTests("en");
    const crowdAsk = vi.fn(async (_a: unknown) => undefined);
    const act0 = vi.fn();
    render(<V3Window data={data()} slots={{ ...slots, crowds: () => <p>crowd runs page</p>, crowdAsk }} act={act0} />);
    openNew();
    fireEvent.click(screen.getByRole("radio", { name: "New crowd run" }));
    fill();
    fireEvent.click(screen.getByRole("button", { name: /Ask for this run/ }));
    await waitFor(() => expect(screen.getByText("crowd runs page")).toBeTruthy());
    expect(crowdAsk).toHaveBeenCalledTimes(1);
    expect(crowdAsk.mock.calls[0]![0]).toMatchObject({ url: "http://127.0.0.1:5173/", visitors: 5, seconds: 30, visit: "visits/home.js", allowHosts: [] });
    expect(screen.queryByRole("dialog")).toBeNull();
    // Nothing was started: no session start, no swarm start, no answer.
    expect(act0.mock.calls.some(([a]) => a.type === "start" || a.type === "swarm-start")).toBe(false);
  });

  it("an ask that resolves after its dialog was cancelled does nothing: the next dialog stays open, no page opens", async () => {
    setLangForTests("en");
    let resolve!: () => void;
    const crowdAsk = vi.fn(() => new Promise<void>((r) => (resolve = r)));
    render(<V3Window data={data()} slots={{ ...slots, crowds: () => <p>crowd runs page</p>, crowdAsk }} act={vi.fn()} />);
    openNew();
    fireEvent.click(screen.getByRole("radio", { name: "New crowd run" }));
    fill();
    fireEvent.click(screen.getByRole("button", { name: /Ask for this run/ }));
    expect(crowdAsk).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // A new draft in a new dialog.
    openNew();
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => resolve());
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByText("crowd runs page")).toBeNull();
  });

  it("is not offered without the Crowd runs page", () => {
    setLangForTests("en");
    render(<V3Window data={data()} slots={{ ...slots, crowdAsk: vi.fn() }} act={vi.fn()} />);
    openNew();
    expect(screen.queryByRole("radio", { name: "New crowd run" })).toBeNull();
  });
});

describe("when New crowd run is offered (crowd 2.4)", () => {
  it("once the `crowd list` probe answered: not while it runs, not on an older CLI; a passing failure does not hide it for good", async () => {
    // One pending answer per round, shared by every read of that round.
    let settle!: { ok: () => void; fail: (e: unknown) => void };
    let pending!: Promise<never>;
    const read = () => pending;
    const seen: { probe: CrowdProbe; page: boolean }[] = [];
    function Probe({ r }: { r: typeof read }) {
      seen.push({ probe: useCrowdProbe(r), page: useCrowdKnown(r) });
      return null;
    }
    const last = () => seen[seen.length - 1]!;
    for (const [end, probe, page] of [
      [(s: typeof settle) => s.ok(), "known", true],
      [(s: typeof settle) => s.fail(new Error("boom")), "failed", true],
      [(s: typeof settle) => s.fail(new ipcMod.CliLacksCommand("crowd list")), "lacking", false],
    ] as const) {
      seen.length = 0;
      pending = new Promise<never>((ok, fail) => (settle = { ok: () => ok({ off: false, runs: [], cards: [] } as never), fail }));
      pending.catch(() => {});
      render(<Probe r={read} />);
      expect(last().probe).toBe("probing");
      expect(crowdAskOffered(last().probe, "mac")).toBe(false);
      await act(async () => end(settle));
      expect(last()).toEqual({ probe, page });
      expect(crowdAskOffered(last().probe, "mac")).toBe(probe !== "lacking");
      cleanup();
    }
  });

  it("not on a platform where the CLI cannot start a crowd run: Windows out, macOS and Linux in", () => {
    const node = { mac: "darwin", linux: "linux", windows: "win32" } as const;
    for (const platform of ["mac", "linux", "windows"] as const) {
      expect(crowdAskOffered("known", platform), platform).toBe(crowdSupported(node[platform]) === null);
    }
    expect(crowdAskOffered("known", "windows")).toBe(false);
    expect(crowdAskOffered("known", "mac")).toBe(true);
    expect(crowdAskOffered("known", "linux")).toBe(true);
  });
});

describe("ramps on the Crowd runs page (capacity ramps 3.1)", () => {
  const rampCard = (over: Partial<RampCardJson> = {}): RampCardJson => ({
    id: "rp-20261212-a1b2c3",
    target: "http://127.0.0.1:4173/shop",
    host: "127.0.0.1:4173",
    targetClass: "local",
    visit: { file: "visits/shop.spec.ts", sha: SHA },
    seconds: 60,
    steps: [1, 5, 10],
    repetitions: 2,
    runs: 6,
    totalSeconds: 360,
    ceiling: { maxVisitors: 20, maxSeconds: 300 },
    hash: "f".repeat(64),
    state: "open",
    on: true,
    confirmedBy: "each-run",
    current: { run: "cr-20261212-000001", step: 5, rep: 1, state: "asked" },
    stepResults: [
      { step: 1, result: "held", runs: [] },
      { step: 5, result: "waiting", runs: [] },
      { step: 10, result: "not-run", runs: [] },
    ],
    separation: "same-machine",
    canDecline: true,
    honesty: "the CLI's own English",
    ...over,
  });
  const rampPage = (over: Partial<Parameters<typeof CrowdPage>[0]> = {}) => page({ runs: [], cards: [], rampCards: [rampCard()], rampsOn: true, onRampDecline: vi.fn(), onRampOff: vi.fn(), ...over });
  const box = () => screen.getByRole("group", { name: t("crowd.ramp.label") });

  it("shows what the ramp is, in English, with the honesty line in the window's own words", () => {
    rampPage();
    const text = box().textContent ?? "";
    expect(text).toContain("http://127.0.0.1:4173/shop");
    expect(text).toContain("This computer");
    expect(text).toContain("1, 5, 10");
    expect(text).toContain("each run twice");
    expect(text).toContain("6 minutes of traffic");
    expect(text).toContain("20 visitors");
    expect(text).toContain("f".repeat(12));
    expect(text).not.toContain("f".repeat(20));
    expect(text).toContain("visits/shop.spec.ts · 01234567");
    expect(text).toContain("no capacity statement comes from this ramp");
    expect(text).toContain("Each step is its own crowd run; you confirm every one on its own card; this card starts nothing.");
    expect(text).not.toContain("the CLI's own English");
    expect(text).toContain("waits for your answer below");
  });

  it("lists each step with its result", () => {
    rampPage();
    const items = within(box()).getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(items).toEqual(["1 visitor: held", "5 visitors: waiting for your answer", "10 visitors: not run"]);
  });

  it("never offers Start on a ramp card; Decline only when the CLI says it can be", () => {
    const p = rampPage();
    expect(within(box()).queryByRole("button", { name: t("crowd.action.start") })).toBeNull();
    fireEvent.click(within(box()).getByRole("button", { name: t("crowd.action.decline") }));
    expect(p.onRampDecline).toHaveBeenCalledWith("rp-20261212-a1b2c3");
    cleanup();
    rampPage({ rampCards: [rampCard({ canDecline: false })] });
    expect(within(box()).queryByRole("button")).toBeNull();
  });

  it("says what each separation means", () => {
    for (const [separation, words] of [["same-machine", "no capacity statement"], ["not-proven", "no capacity statement"], ["apart", "two machines"]] as const) {
      rampPage({ rampCards: [rampCard({ separation })] });
      expect(box().textContent).toContain(words);
      cleanup();
    }
  });

  it("states the end result with its step and reason", () => {
    rampPage({ rampCards: [rampCard({ state: "ended", canDecline: false, current: undefined, result: { kind: "failed", step: 10, reason: "error-share" } })] });
    expect(box().textContent).toContain("failed at 10 visitors (too many requests failed)");
    cleanup();
    rampPage({ rampCards: [rampCard({ state: "ended", canDecline: false, current: undefined, result: { kind: "held", step: 10 } })] });
    expect(box().textContent).toContain("every step held up to 10 visitors");
    cleanup();
    rampPage({ rampCards: [rampCard({ state: "ended", canDecline: false, current: undefined, result: { kind: "void", step: 5, reason: "something-new" as never } })] });
    expect(box().textContent).toContain("void at 5 visitors");
  });

  it("is the same in German", () => {
    setLangForTests("de");
    rampPage();
    const text = box().textContent ?? "";
    expect(text).toContain("jeder Lauf zweimal");
    expect(text).toContain("keine Aussage über die Kapazität");
    expect(text).toContain("wartet unten auf deine Antwort");
    expect(text).not.toMatch(/each run|waits for/);
  });

  it("asked child that cannot start on this system: says so, never to answer below", () => {
    rampPage({ rampCards: [rampCard({ answerBlocked: "crowd runs are not supported on Windows yet" })] });
    const text = box().textContent ?? "";
    expect(text).toContain(t("crowd.ramp.cur.blocked", { step: 5, rep: 1 }));
    expect(text).not.toContain(t("crowd.ramp.cur.waiting", { step: 5, rep: 1 }));
  });

  it("running child: says where the ramp is", () => {
    rampPage({ rampCards: [rampCard({ current: { run: "cr-1", step: 5, rep: 2, state: "running" } })] });
    expect(box().textContent).toContain("step 5, run 2 of 2: running");
  });

  it("has a Turn ramps off button when ramps are on, and a note about the terminal when off", () => {
    const p = rampPage();
    fireEvent.click(screen.getByRole("button", { name: t("crowd.ramp.turnOff") }));
    expect(p.onRampOff).toHaveBeenCalledTimes(1);
    cleanup();
    rampPage({ rampsOn: false, rampCards: [] });
    expect(screen.queryByRole("button", { name: t("crowd.ramp.turnOff") })).toBeNull();
    expect(screen.getByText(/agent-nexus crowd ramp on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /turn ramps on/i })).toBeNull();
  });

  it("on a CLI without ramps, one note; the runs still show", () => {
    page({ rampsLacking: true });
    expect(screen.getByText(t("crowd.ramp.lacking"))).toBeTruthy();
    expect(screen.getByRole("group", { name: t("crowd.card.label") })).toBeTruthy();
  });

  it("a child's card carries its ramp in one row", () => {
    page({ cards: [card({ ramp: { id: "rp-20261212-a1b2c3", step: 5, rep: 1, steps: [1, 5, 10] } })] });
    expect(screen.getByRole("group", { name: t("crowd.card.label") }).textContent).toContain("Ramp rp-20261212-a1b2c3 · step 5, run 1 of 2");
  });
});

describe("the ramp's CLI calls (capacity ramps 3.1)", () => {
  const rampList = { on: true, ramps: [], cards: [] };
  it("reads ramps with the crowd list, and a ramp list the CLI lacks is a note, not an error", async () => {
    shell.answers.set("crowd list", { off: false, runs: [], cards: [] });
    shell.answers.set("crowd ramp", rampList);
    render(<CrowdsSlot toast={vi.fn()} />);
    await waitFor(() => expect(shell.calls.some((c) => c.join(" ") === "crowd ramp list --json")).toBe(true));
  });

  it("Decline and Turn ramps off run the allowed commands; nothing turns ramps on", async () => {
    shell.answers.set("crowd list", { off: false, runs: [], cards: [] });
    shell.answers.set("crowd ramp", { on: true, ramps: [], cards: [{ ...(JSON.parse(JSON.stringify({ id: "rp-20261212-a1b2c3", target: "http://127.0.0.1:1/", host: "127.0.0.1:1", targetClass: "local", visit: { file: "v.ts", sha: SHA }, seconds: 30, steps: [1], repetitions: 2, runs: 2, totalSeconds: 60, ceiling: { maxVisitors: 20, maxSeconds: 300 }, hash: "a".repeat(64), state: "open", on: true, confirmedBy: "each-run", stepResults: [], separation: "not-proven", canDecline: true, honesty: "" })) as object) }] });
    render(<CrowdsSlot toast={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: t("crowd.action.decline") }));
    await waitFor(() => expect(shell.calls.some((c) => c.join(" ") === "crowd ramp decline rp-20261212-a1b2c3 --from-window")).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: t("crowd.ramp.turnOff") }));
    await waitFor(() => expect(shell.calls.some((c) => c.join(" ") === "crowd ramp off")).toBe(true));
    expect(shell.calls.some((c) => c.join(" ").startsWith("crowd ramp on"))).toBe(false);
    for (const c of shell.calls) expect(isAllowed("main", c), c.join(" ")).toBe(true);
  });

  it("a slow earlier ramp list resolving after a later one is ignored", async () => {
    vi.useFakeTimers();
    const resolvers: Array<() => void> = [];
    let n = 0;
    const readRamps = vi.fn(() => {
      const i = n++;
      if (i === 0) return new Promise<typeof rampList>((res) => resolvers.push(() => res(rampList))); // slow, captured with ramps on
      return Promise.resolve({ ...rampList, on: false }); // later, after Turn ramps off
    });
    render(<CrowdsSlot toast={() => {}} read={async () => ({ off: false, runs: [], cards: [] })} readRamps={readRamps} nowMs={() => 0} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    await act(async () => void (await vi.advanceTimersByTimeAsync(CROWD_IDLE_POLL_MS)));
    expect(readRamps).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: t("crowd.ramp.turnOff") })).toBeNull();
    await act(async () => void resolvers[0]!());
    expect(screen.queryByRole("button", { name: t("crowd.ramp.turnOff") })).toBeNull();
  });

  it("the allowlist: ramp list, ask, decline and off from the main window; never `ramp on`, never from the tray", () => {
    const ask = ["crowd", "ramp", "ask", "--url", "http://127.0.0.1:4173/", "--seconds", "60", "--visit", "/repo/v.ts", "--steps", "1,5,10", "--allow-host", "cdn.example.test:443", "--project", "/repo", "--json"];
    expect(isAllowed("main", ["crowd", "ramp", "list", "--json"])).toBe(true);
    expect(isAllowed("main", ask)).toBe(true);
    expect(isAllowed("main", ask.filter((a, i) => a !== "--steps" && ask[i - 1] !== "--steps"))).toBe(true);
    expect(isAllowed("main", ["crowd", "ramp", "decline", "rp-20261212-a1b2c3", "--from-window"])).toBe(true);
    expect(isAllowed("main", ["crowd", "ramp", "off"])).toBe(true);
    expect(isAllowed("main", ["crowd", "ramp", "on"])).toBe(false);
    expect(isAllowed("main", ["crowd", "ramp", "on", "--from-window"])).toBe(false);
    expect(isAllowed("tray", ask)).toBe(false);
    expect(isAllowed("main", ["crowd", "ramp", "decline", "rp-2026-xx", "--from-window"])).toBe(false);
    expect(isAllowed("main", ask.map((a) => (a === "1,5,10" ? "1,5,100x" : a)))).toBe(false);
    expect(isAllowed("main", ask.map((a) => (a === "1,5,10" ? "1,5,100" : a)))).toBe(false);
  });
});

describe("New ramp in the New crowd run dialog (capacity ramps 3.1)", () => {
  const openNew = () => fireEvent.click(screen.getAllByRole("button", { name: /New session/ })[0]!);
  const type = (name: string, value: string) => fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });

  it("a ramp mode swaps Visitors for Steps and asks through the ramp ask, then shows the Crowd runs page", async () => {
    const crowdAsk = vi.fn(async (_a: unknown) => undefined);
    const crowdRampAsk = vi.fn(async (_a: unknown) => undefined);
    render(<V3Window data={data()} slots={{ ...slots, crowds: () => <p>crowd runs page</p>, crowdAsk, crowdRampAsk }} act={vi.fn()} />);
    openNew();
    fireEvent.click(screen.getByRole("radio", { name: "New crowd run" }));
    expect(screen.getByRole("textbox", { name: "Visitors" })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: t("crowd.ask.ramp") }));
    expect(screen.queryByRole("textbox", { name: "Visitors" })).toBeNull();
    type("Address", "http://127.0.0.1:5173/");
    type("Seconds", "30");
    type("Visit file", "visits/home.js");
    type("Steps", "1,5,100x");
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toContain(t("crowd.ask.bad.steps", { max: 20 }));
    expect((screen.getByRole("button", { name: /Ask for this run/ }) as HTMLButtonElement).disabled).toBe(true);
    type("Steps", "1,5,10");
    fireEvent.click(screen.getByRole("button", { name: /Ask for this run/ }));
    await waitFor(() => expect(screen.getByText("crowd runs page")).toBeTruthy());
    expect(crowdAsk).not.toHaveBeenCalled();
    expect(crowdRampAsk.mock.calls[0]![0]).toMatchObject({ url: "http://127.0.0.1:5173/", steps: "1,5,10", seconds: 30, visit: "visits/home.js", allowHosts: [] });
  });

  it("steps: spaces after commas are fine and removed before sending; anything the CLI would refuse keeps Submit disabled", async () => {
    const crowdRampAsk = vi.fn(async (_a: unknown) => undefined);
    render(<V3Window data={data()} slots={{ ...slots, crowds: () => <p>crowd runs page</p>, crowdAsk: vi.fn(), crowdRampAsk }} act={vi.fn()} />);
    openNew();
    fireEvent.click(screen.getByRole("radio", { name: "New crowd run" }));
    fireEvent.click(screen.getByRole("checkbox", { name: t("crowd.ask.ramp") }));
    type("Address", "http://127.0.0.1:5173/");
    type("Seconds", "30");
    type("Visit file", "visits/home.js");
    const submit = () => screen.getByRole("button", { name: /Ask for this run/ }) as HTMLButtonElement;
    for (const bad of ["5,1", "1,25", "1,,5", "1,1", "1,2,3,4,5,6,7,8,9,10,11", "0,5", "1,", " ,1"]) {
      type("Steps", bad);
      expect(submit().disabled, bad).toBe(true);
      expect(screen.getAllByRole("alert").map((a) => a.textContent), bad).toContain(t("crowd.ask.bad.steps", { max: 20 }));
    }
    type("Steps", "1, 5");
    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    await waitFor(() => expect(crowdRampAsk).toHaveBeenCalled());
    expect(crowdRampAsk.mock.calls[0]![0]).toMatchObject({ steps: "1,5" });
  });

  it("empty steps are fine (the CLI uses the person's setting); no ramp mode without the ramp slot", () => {
    render(<V3Window data={data()} slots={{ ...slots, crowds: () => <p>x</p>, crowdAsk: vi.fn() }} act={vi.fn()} />);
    openNew();
    fireEvent.click(screen.getByRole("radio", { name: "New crowd run" }));
    expect(screen.queryByRole("checkbox", { name: t("crowd.ask.ramp") })).toBeNull();
  });
});
