/** The canvas's Changes board (owner, 2026-11-27): a session pushed without a PR shows the
 *  dot on its Changes button, and the Changes window offers Create PR — no strip above the session. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BOARDS } from "./embed.js";
import { Scene } from "./scene.js";
import { fold } from "../timeline.js";
import { promptContext } from "../chat.js";
import { longChat } from "./long-chat.js";
import { promptAboveRow, transcriptScreen } from "./terminal.js";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options = {};
    loadAddon() {}
    open() {}
    focus() {}
    onData() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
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
  // jsdom draws no terminal rows, so the strip's scroll rule is checked on the screen the terminal prints;
  // the boards themselves are checked rendered (scratchpad playwright) before each publish.
  it("names the prompt above the view's top row, and none while the top is above every prompt", () => {
    const rows = fold(longChat()).rows;
    const s = transcriptScreen(rows, { model: "Opus 5.5", acct: "work", cwd: "~/x" }, 100);
    const last = s.prompts.at(-1)!;
    expect(promptAboveRow(s.prompts, 0)).toBeNull();
    expect(promptAboveRow(s.prompts, last.line)).toBe(s.prompts.at(-2)!.id);
    expect(promptAboveRow(s.prompts, last.line + 1)).toBe(last.id);
    const named = rows.find((r) => r.id === last.id) as Extract<(typeof rows)[number], { k: "user" }>;
    expect(promptContext(rows, named)).toMatchObject({ latest: true, recent: expect.arrayContaining(["Sum up what we did and what is left."]) });
  });
});

describe("the last-message boards", () => {
  it("open the event store's terminal, the second one with the context unfolded", () => {
    for (const name of ["last-message", "last-message-open"]) {
      expect(BOARDS[name].steps?.[0]).toEqual({ click: "v3 engine: event store + ingest" });
    }
    expect(BOARDS["last-message-open"].steps?.at(-1)).toEqual({ click: "Show context" });
  });
});
