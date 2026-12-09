import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { setLangForTests, tables } from "../i18n/index.js";
import { V3Window, type V3Data } from "./window.js";
import { data, slots } from "./window-fixture.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

function mount(over: Partial<V3Data> = {}) {
  render(
    <V3Window
      data={{ ...data(), ...over }}
      slots={slots}
      act={vi.fn()}
      platform="mac"
      layout={{ load: () => ({ tabs: ["s1"], active: "s1" }), save: vi.fn() }}
    />,
  );
}

describe("the v3 window in German", () => {
  it("the Sessions window, the stale-engine line and the Changes note speak German", () => {
    setLangForTests("de");
    mount({ withoutPr: () => ({ ahead: 8, branch: "feat/store" }) });
    const win = screen.getByRole("complementary", { name: "Sitzungsfenster" });
    expect(within(win).getByText("Sitzungen")).toBeTruthy();
    expect(within(win).getByText(/^Wartet auf dich/)).toBeTruthy();
    expect(within(win).getByText(/^Aktuell/)).toBeTruthy();
    expect(screen.getByText("Engine angehalten – du siehst den letzten bekannten Stand")).toBeTruthy();
    expect(screen.getByLabelText("Änderungen · 8 Commits ohne PR")).toBeTruthy();
  });

  it("the session's ⋯ menu speaks German", () => {
    setLangForTests("de");
    mount();
    fireEvent.click(screen.getByRole("button", { name: /Sitzungsaktionen|Session actions/ }));
    const menu = screen.getByRole("menu", { name: "Sitzungsaktionen" });
    expect(within(menu).getByText("Sitzungsschlüssel kopieren")).toBeTruthy();
  });

  it("the Sessions view menu names what it filters", () => {
    setLangForTests("de");
    mount();
    const win = screen.getByRole("complementary", { name: "Sitzungsfenster" });
    const more = within(win).getByRole("button", { name: /^Auswählen · Dichte/ });
    expect(more.getAttribute("aria-label")).toBe("Auswählen · Dichte · nur angeheftete Sitzungen");
    fireEvent.click(more);
    expect(within(screen.getByRole("menu")).getByRole("menuitem", { name: /Nur angeheftete Sitzungen zeigen/ })).toBeTruthy();
  });

  it("the empty window speaks German and keeps the command as it is", () => {
    setLangForTests("de");
    mount({ sessions: [] });
    expect(screen.getByText("Noch keine Sitzungen")).toBeTruthy();
    expect(screen.getByText("claude").closest("p")?.textContent).toBe("Starte hier eine oder führe claude in deinem Terminal aus – sie erscheint von selbst.");
    expect(screen.getByText("Bibliothek öffnen")).toBeTruthy();
  });

  it("English keeps today's wording", () => {
    mount({ sessions: [] });
    expect(screen.getByText("No sessions yet")).toBeTruthy();
    expect(screen.getByText("claude").closest("p")?.textContent).toBe("Start one here, or run claude in your terminal — it shows up on its own.");
  });

  it("every v3window key exists in both languages with the same placeholders", () => {
    const { en, de } = tables();
    const keys = Object.keys(en).filter((k) => k.startsWith("v3window."));
    expect(keys.length).toBeGreaterThan(80);
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    for (const k of keys) {
      const d = (de as Record<string, string>)[k];
      expect(d, k).toBeTruthy();
      expect(ph(d!), k).toBe(ph((en as Record<string, string>)[k]!));
    }
  });
});
