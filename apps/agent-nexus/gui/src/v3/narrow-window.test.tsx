/**
 * Roadmap 6.1 (road-to-the-workbench-second-pass): a narrow window keeps the
 * terminal usable. Below NARROW_WINDOW_PX the Sessions sidebar collapses and
 * opens over the workbench instead of beside it; the session bar's chips that
 * do not fit move into ⋯ (8.6). jsdom has no layout, so the window width is
 * `window.innerWidth` plus a resize event, and the bar's width a stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act as flush, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NARROW_WINDOW_PX, V3Window, type V3Data } from "./window.js";
import { data, slots } from "./window-fixture.js";

const jsdomWidth = window.innerWidth;
function setWidth(px: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: px });
}
function resize(px: number) {
  setWidth(px);
  flush(() => void window.dispatchEvent(new Event("resize")));
}

let barWidth = 2000;
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (!this.hasAttribute("data-bar-clip")) return 0;
      return 200 + [...this.querySelectorAll<HTMLElement>("[data-bar-chip]")].filter((c) => !c.hidden).length * 100;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-bar-clip") ? barWidth : 0;
    },
  });
});
afterEach(() => {
  cleanup();
  setWidth(jsdomWidth);
  barWidth = 2000;
  delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth;
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});

function mount() {
  render(
    <V3Window
      data={{ ...data(), health: { state: "ready" }, models: () => ({ models: [{ id: "opus", label: "Opus", hint: "" }], current: "opus", thinking: ["low", "high"], currentThinking: "high" }) }}
      slots={slots}
      act={vi.fn()}
      platform="mac"
      layout={{ load: () => ({ tabs: ["s1"], active: "s1" }), save: vi.fn() }}
    />,
  );
}
/** A stand-in for xterm: focusable, and it keeps the keys it gets (Esc included), as the real one does. */
function FakeTerminal() {
  return (
    <div data-terminal="">
      <textarea
        aria-label="Terminal input"
        ref={(el) => {
          el?.addEventListener("keydown", (e) => {
            if (e.metaKey || e.ctrlKey) return;
            e.stopPropagation();
          });
        }}
      />
    </div>
  );
}
function mountWithTerminal(over: Partial<V3Data> = {}) {
  const act = vi.fn();
  render(
    <V3Window
      data={{ ...data(), health: { state: "ready" }, ...over }}
      slots={{ ...slots, body: () => <FakeTerminal /> }}
      act={act}
      platform="mac"
      layout={{ load: () => ({ tabs: ["s1"], active: "s1" }), save: vi.fn() }}
    />,
  );
  return act;
}
const active = () => document.activeElement as HTMLElement | null;
/** A key goes where the browser sends it: to the focused element, bubbling to the window. */
const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(active() ?? document.body, { key: k, ...mods });
const layer = () => document.querySelector<HTMLElement>("[data-left-layer]");
/** jsdom has no layout: the z-index a layer paints at in the shell is the outermost `z-N` class between it and the shell. */
function stackZ(el: Element): number {
  let z = 0;
  for (let at: Element | null = el; at && !at.hasAttribute("data-v3-shell"); at = at.parentElement) {
    const m = [...at.classList].map((c) => /^z-(\d+)$/.exec(c)).find(Boolean);
    if (m) z = Number(m[1]);
  }
  return z;
}
const since = new Date().toISOString();
const approval = { id: "a", kind: "approval" as const, subject: "claude/work/s1", who: "Bash · npm test", what: "wants your approval", verb: "Allow", since, version: "toolu_1" };

const sessionsWindow = () => screen.queryByRole("complementary", { name: "Sessions window" });
const sessionsButton = () => screen.getByRole("button", { name: /^Sessions/ });

describe("a narrow window keeps the terminal usable (6.1)", () => {
  it("a wide window shows the Sessions sidebar beside the workbench", () => {
    setWidth(1400);
    mount();
    expect(sessionsWindow()).toBeTruthy();
    expect(sessionsWindow()!.closest("[data-left-layer]")).toBeNull();
  });

  it("a narrow window collapses the sidebar; its button opens it over the workbench, and Esc closes it", () => {
    setWidth(NARROW_WINDOW_PX - 200);
    mount();
    expect(sessionsWindow()).toBeNull();
    expect(screen.getByText("terminal body")).toBeTruthy();
    fireEvent.click(sessionsButton());
    expect(sessionsWindow()!.closest("[data-left-layer]")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(sessionsWindow()).toBeNull();
  });

  it("a click outside the opened sidebar closes it, and so does picking a session", () => {
    setWidth(NARROW_WINDOW_PX - 200);
    mount();
    fireEvent.click(sessionsButton());
    fireEvent.pointerDown(screen.getByText("terminal body"));
    expect(sessionsWindow()).toBeNull();
    fireEvent.click(sessionsButton());
    fireEvent.click(within(sessionsWindow()!).getByText("Event store"));
    expect(sessionsWindow()).toBeNull();
  });

  it("narrowing the window collapses the sidebar, widening it brings it back", () => {
    setWidth(1400);
    mount();
    expect(sessionsWindow()).toBeTruthy();
    resize(NARROW_WINDOW_PX - 1);
    expect(sessionsWindow()).toBeNull();
    resize(NARROW_WINDOW_PX);
    expect(sessionsWindow()).toBeTruthy();
    expect(sessionsWindow()!.closest("[data-left-layer]")).toBeNull();
  });

  it("at a narrow window the bar's chips that do not fit move into ⋯", () => {
    setWidth(NARROW_WINDOW_PX - 200);
    barWidth = 450;
    mount();
    expect(screen.getByTitle("Model and thinking for the next turn").hidden).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Session actions/ }));
    const labels = within(screen.getByRole("menu", { name: "Session actions" })).getAllByRole("menuitem").map((b) => b.textContent ?? "");
    expect(labels.some((l) => l.startsWith("Model and thinking…"))).toBe(true);
  });
});

describe("the narrow window's layer works with the keyboard and its own menus (6.1 review)", () => {
  it("the sidebar's own ⋯ menu opens above the layer and its items answer", () => {
    setWidth(NARROW_WINDOW_PX - 200);
    mount();
    fireEvent.click(sessionsButton());
    fireEvent.click(within(sessionsWindow()!).getByRole("button", { name: /^Select · density/ }));
    const menu = screen.getByRole("menu", { name: "Sessions view" });
    expect(stackZ(menu)).toBeGreaterThan(stackZ(layer()!));
    fireEvent.pointerDown(within(menu).getByRole("menuitem", { name: /Show pinned only/ }));
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Show pinned only/ }));
    expect(screen.queryByRole("menu", { name: "Sessions view" })).toBeNull();
    expect(sessionsWindow()).toBeTruthy();
  });

  it("⌘B from the terminal moves focus into the layer, so Esc closes it, and focus goes back to the terminal", () => {
    setWidth(NARROW_WINDOW_PX - 200);
    mountWithTerminal();
    const term = screen.getByLabelText("Terminal input");
    term.focus();
    key("b", { metaKey: true });
    expect(layer()).not.toBeNull();
    expect(layer()!.contains(active())).toBe(true);
    key("Escape");
    expect(sessionsWindow()).toBeNull();
    expect(active()).toBe(term);
  });

  it("Esc that the terminal keeps never reaches the app: the layer only closes once focus is in it", () => {
    setWidth(NARROW_WINDOW_PX - 200);
    mountWithTerminal();
    const term = screen.getByLabelText("Terminal input");
    term.focus();
    key("b", { metaKey: true });
    term.focus();
    fireEvent.keyDown(term, { key: "Escape" });
    expect(sessionsWindow()).toBeTruthy();
  });

  it("a click outside the layer that hides a focused Needs-you item leaves no key to answer it", () => {
    setWidth(NARROW_WINDOW_PX - 200);
    const act = mountWithTerminal({ needs: [approval] });
    screen.getByLabelText("Terminal input").focus();
    key("j", { metaKey: true });
    expect(layer()?.contains(active())).toBe(true);
    fireEvent.pointerDown(document.querySelector("[data-terminal]")!);
    expect(sessionsWindow()).toBeNull();
    key("y");
    expect(act.mock.calls.map(([a]) => a.type)).not.toContain("need-answer");
  });

  it("the row menu's Open closes the layer even when that session is already open", () => {
    setWidth(NARROW_WINDOW_PX - 200);
    mount();
    fireEvent.click(sessionsButton());
    fireEvent.contextMenu(within(sessionsWindow()!).getByText("Event store"), { clientX: 5, clientY: 5 });
    fireEvent.click(within(screen.getByRole("menu", { name: "Session" })).getByRole("menuitem", { name: /^Open$/ }));
    expect(sessionsWindow()).toBeNull();
  });

  it("narrowing the window with the sidebar's ⋯ menu open closes that menu with the sidebar", () => {
    setWidth(1400);
    mount();
    fireEvent.click(within(sessionsWindow()!).getByRole("button", { name: /^Select · density/ }));
    expect(screen.getByRole("menu", { name: "Sessions view" })).toBeTruthy();
    resize(NARROW_WINDOW_PX - 1);
    expect(sessionsWindow()).toBeNull();
    expect(screen.queryByRole("menu", { name: "Sessions view" })).toBeNull();
  });
});
