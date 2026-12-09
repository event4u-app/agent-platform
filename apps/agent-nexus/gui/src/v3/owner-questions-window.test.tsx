import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { setLangForTests, t } from "../i18n/index.js";
import { V3Window } from "./window.js";
import { data, slots } from "./window-fixture.js";
import { installMemoryStorage } from "../redesign/engines/test-storage.js";
import type { OwnerQuestions } from "../ipc.js";

beforeEach(() => {
  installMemoryStorage();
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", { value: { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, String(v)), removeItem: (k: string) => void map.delete(k), clear: () => map.clear(), key: (i: number) => [...map.keys()][i] ?? null, get length() { return map.size; } }, configurable: true });
});
afterEach(() => {
  cleanup();
  setLangForTests("en");
});

/** Everything a Storage holds, as one string. */
const dump = (s: Storage) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i)!)}`).join("\n");

const CANARY = "CANARY-e4-7f3a";
const report: OwnerQuestions = {
  count: 1,
  repos: [{ repo: "/r/app", name: "app", questions: [{ id: "OQ-54", title: CANARY, trees: [{ path: "/r/app", branch: "main" }] }], unreadable: [] }],
};

const approval = { id: "appr-1", kind: "approval" as const, subject: "claude/work/s1", who: "Bash · npm test", what: "wants your approval", verb: "Allow", since: new Date(0).toISOString(), version: "toolu_1" };

function mount(ownerQuestions: OwnerQuestions | null | undefined, needs = data().needs) {
  const act = vi.fn();
  const { container } = render(<V3Window data={{ ...data(), needs, health: { state: "ready" }, ownerQuestions }} slots={slots} act={act} platform="mac" />);
  const pane = container.querySelector("[data-pane-tabs]") as HTMLElement;
  fireEvent.click(within(pane).getByText(t("v3window.sessions.needsYou")));
  return { act, container };
}

describe("Owner questions in the window's Needs-you tab", () => {
  it("shows after the approvals zone, and not in the other tabs", () => {
    const { container } = mount(report);
    const zone = container.querySelector("[data-needs-zone]")!;
    const section = container.querySelector("[data-owner-questions]")!;
    expect(zone).toBeTruthy();
    expect(section).toBeTruthy();
    expect(zone.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const pane = container.querySelector("[data-pane-tabs]") as HTMLElement;
    fireEvent.click(within(pane).getByText(t("v3window.sessions.current")));
    expect(container.querySelector("[data-owner-questions]")).toBeNull();
  });

  it("a real approval is listed before the section, and renders while the owner questions are still unread", () => {
    const pending = mount(undefined, [approval]);
    expect(pending.container.querySelector('[data-need="appr-1"]')).toBeTruthy();
    expect(pending.container.querySelector("[data-owner-questions]")).toBeNull();
    cleanup();
    const { container } = mount(report, [approval]);
    const row = container.querySelector('[data-need="appr-1"]')!;
    const section = container.querySelector("[data-owner-questions]")!;
    expect(row).toBeTruthy();
    expect(row.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("adds nothing to the needs count", () => {
    const withQ = mount(report).container.querySelector("[data-pane-tabs]")!.textContent;
    cleanup();
    const without = mount(null).container.querySelector("[data-pane-tabs]")!.textContent;
    expect(withQ).toBe(without);
  });

  it("nothing in the tab when there are no questions", () => {
    expect(mount(null).container.querySelector("[data-owner-questions]")).toBeNull();
    cleanup();
    expect(mount({ count: 0, repos: [] }).container.querySelector("[data-owner-questions]")).toBeNull();
  });

  it("opens a question with the path and the id only; the title never leaves as data or into storage", () => {
    const { act } = mount(report);
    fireEvent.click(screen.getByRole("button", { name: t("ownerQuestions.openIn", { id: "OQ-54", branch: "main" }) }));
    expect(act).toHaveBeenCalledWith({ type: "owner-question-open", tree: "/r/app", id: "OQ-54" });
    expect(JSON.stringify(act.mock.calls)).not.toContain(CANARY);
    expect(dump(localStorage)).not.toContain(CANARY);
    expect(dump(sessionStorage)).not.toContain(CANARY);
  });

  it("a tree entry with nth carries it in the action; one without does not", () => {
    const withNth: OwnerQuestions = { count: 1, repos: [{ repo: "/r/app", name: "app", questions: [{ id: "OQ-54", title: "x", trees: [{ path: "/r/app", branch: "main", nth: 2 }] }], unreadable: [] }] };
    const { act } = mount(withNth);
    fireEvent.click(screen.getByRole("button", { name: t("ownerQuestions.openIn", { id: "OQ-54", branch: "main" }) }));
    expect(act).toHaveBeenCalledWith({ type: "owner-question-open", tree: "/r/app", id: "OQ-54", nth: 2 });
  });

  it("in German the section and its buttons are German", () => {
    setLangForTests("de");
    const { container } = mount(report);
    const pane = container.querySelector("[data-pane-tabs]") as HTMLElement;
    fireEvent.click(within(pane).getByText(t("v3window.sessions.needsYou")));
    expect(screen.getByText("Fragen an dich")).toBeTruthy();
    expect(screen.getByRole("button", { name: "OQ-54 in main öffnen" })).toBeTruthy();
  });
});
