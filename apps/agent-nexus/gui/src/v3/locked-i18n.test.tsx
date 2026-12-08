/** The lock reasons on the session bar and the vault cell are read in the chosen language (AGENTS.md § Languages). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { SessionBar, terminalLockedWhy, type BarSession } from "./workbench.js";
import { LibraryPage, VaultCell } from "./pages.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});
const bar = (over: Partial<BarSession> = {}): BarSession => ({ key: "k", hosted: false, chatAvailable: false, view: "terminal", account: { name: "work", color: "teal", fiveH: 39, protect: 98 }, model: "Opus 5.5", thinking: "high", contextPct: 58, ...over });
const on = () => ({ view: vi.fn(), account: vi.fn(), model: vi.fn(), thinking: vi.fn(), menu: vi.fn() });

describe("lock reasons and the vault cell are translated", () => {
  it("the model chip's title is German when locked and when open", () => {
    setLangForTests("de");
    const { unmount } = render(<SessionBar s={bar({ hosted: false })} openIn={null} on={on()} />);
    const locked = screen.getByText("Opus 5.5").closest("button")!.getAttribute("title")!;
    expect(locked).not.toMatch(/Locked|terminal \(/);
    unmount();
    render(<SessionBar s={bar({ hosted: true })} openIn={null} on={on()} />);
    expect(screen.getByText("Opus 5.5").closest("button")!.getAttribute("title")).not.toMatch(/Model and thinking/);
  });

  it("the menu's lock reason is German", () => {
    setLangForTests("de");
    expect(terminalLockedWhy()).not.toMatch(/Locked/);
    setLangForTests("en");
    expect(terminalLockedWhy()).toBe("Locked: change it in your terminal");
  });

  it("the vault cell says it in German, with a plural", () => {
    setLangForTests("de");
    const text = (v: Parameters<typeof VaultCell>[0]["v"]) => {
      const { container, unmount } = render(<VaultCell v={v} />);
      const s = container.textContent!.trim();
      unmount();
      return s;
    };
    expect(text({ state: "none", cleanupInDays: null })).not.toMatch(/not kept/);
    expect(text({ state: "none", cleanupInDays: 3 })).not.toMatch(/Claude deletes/);
    expect(text({ state: "none", cleanupInDays: 3 })).toContain("3 Tagen");
    expect(text({ state: "none", cleanupInDays: 1 })).toContain("1 Tag");
    expect(text({ state: "none", cleanupInDays: 1 })).not.toContain("Tagen");
    expect(text({ state: "unavailable" })).not.toMatch(/transcript gone/);
    expect(text({ state: "saved", bytes: 1048576 })).not.toMatch(/kept/);
    setLangForTests("en");
    expect(text({ state: "none", cleanupInDays: 3 })).toBe("Claude deletes it in 3 d");
  });

  it("the deadline banner and its action are German", () => {
    setLangForTests("de");
    const row = { key: "claude/w/1", name: "Notes", color: "teal" as const, summary: "", tags: [], project: "p", branch: "main", pr: null, lastMs: 0, pinned: false, archived: false, vault: { state: "none" as const, cleanupInDays: 3 }, transcript: true };
    render(<LibraryPage rows={[row]} vaultBytes={0} autoKeep={false} nowMs={0} on={{ autoKeep: vi.fn(), pin: vi.fn(), resume: vi.fn(), archive: vi.fn() }} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("3 Tagen");
    expect(alert.textContent).not.toMatch(/Keep it|will be deleted/);
  });
});
