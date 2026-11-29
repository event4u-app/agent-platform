/** The canvas's Changes board (owner, 2026-11-27): a session pushed without a PR shows the
 *  dot on its Changes button, and the Changes window offers Create PR — no strip above the session. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BOARDS } from "./embed.js";
import { Scene } from "./scene.js";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options = {};
    loadAddon() {}
    open() {}
    focus() {}
    onData() {}
    onRender() {
      return { dispose() {} };
    }
    write() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(cleanup);

describe("the Changes board", () => {
  it("its steps reach the Changes window, which names the commits and offers Create PR", () => {
    render(<Scene />);
    for (const s of BOARDS["changes-pr"].steps ?? []) {
      if (!("click" in s)) continue;
      fireEvent.click(screen.getAllByRole("button", { name: new RegExp(s.click.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })[0]);
    }
    expect(screen.getByText("8 commits on dev/v3 without a PR")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create PR…" })).toBeTruthy();
    expect(screen.queryByRole("alert", { name: /without a PR/ })).toBeNull();
  });
});

describe("the last-message strip in the window (owner, 2026-11-27)", () => {
  it("sits under the session bar, as the compact hint does, with the open session's last message", () => {
    render(<Scene />);
    fireEvent.click(screen.getAllByRole("button", { name: /v3 engine: event store \+ ingest/ })[0]);
    const strip = screen.getByRole("status", { name: "Your last message" });
    expect(strip.textContent).toContain("Run the store tests and fix what fails");
    // Under the session bar: the strip follows the bar's View switch in the document.
    const bar = screen.getByRole("radiogroup", { name: "View" });
    expect(bar.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show context" }));
    expect(screen.getByRole("list", { name: "Context" }).textContent).toContain("Plan the v3 engine's event store");
  });
});

describe("the last-message boards", () => {
  it("their steps reach the strip, closed and with its context unfolded", () => {
    for (const [name, open] of [["last-message", false], ["last-message-open", true]] as const) {
      const { unmount } = render(<Scene />);
      for (const s of BOARDS[name].steps ?? []) {
        if (!("click" in s)) continue;
        fireEvent.click(screen.getAllByRole("button", { name: new RegExp(s.click.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })[0]);
      }
      expect(screen.getByRole("status", { name: "Your last message" })).toBeTruthy();
      expect(!!screen.queryByRole("list", { name: "Context" })).toBe(open);
      unmount();
    }
  });
});
