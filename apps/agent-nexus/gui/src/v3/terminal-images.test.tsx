/** Images in a hosted terminal (owner, 2026-11-30): a dropped image lands in a strip above the terminal; a click
 *  opens the image editor in place of the terminal, which stays attached; Send saves the edited PNG and types its
 *  path with the message into the terminal and presses Return; Use in message types the path only. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const typed = vi.hoisted(() => ({ pasted: [] as string[], input: [] as string[] }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options: Record<string, unknown> = {};
    parser = { registerOscHandler: () => ({ dispose() {} }) };
    registerLinkProvider() {
      return { dispose() {} };
    }
    onRender() {
      return { dispose() {} };
    }
    refresh() {}
    loadAddon() {}
    open() {}
    focus() {}
    write() {}
    onData() {}
    paste(t: string) {
      typed.pasted.push(t);
    }
    input(t: string) {
      typed.input.push(t);
    }
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

import type { TermBackend } from "../terminal.js";
import { HostedTerminal, type TerminalImageIo } from "./workbench.js";
import { addTerminalImages, forgetTerminalImages, isImagePath } from "./terminal-images.js";

let backend: TermBackend;
const KEY = "claude/work/s1";

beforeEach(() => {
  backend = { open: vi.fn(async () => 1), write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  typed.pasted.length = 0;
  typed.input.length = 0;
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  // jsdom loads no images and has no canvas: an image that loads, a canvas that exports a fixed PNG.
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 400;
      naturalHeight = 300;
      onload: (() => void) | null = null;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  const ctx = new Proxy({}, { get: (_t, k) => (k === "canvas" ? { width: 400, height: 300 } : k === "measureText" ? () => ({ width: 10 }) : () => undefined), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,EDITED");
});
afterEach(() => {
  cleanup();
  forgetTerminalImages();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function io(save: TerminalImageIo["save"] = vi.fn(async () => "/Users/me/Library/Caches/agent-switch/edited-images/edited-1.png")): TerminalImageIo {
  return { read: vi.fn(async () => "data:image/png;base64,iVBORw=="), save };
}
const term = (imageIo: TerminalImageIo) => render(<HostedTerminal sessionKey={KEY} vars={{}} followTheme backend={backend} onExit={() => {}} title="Fix the chart" imageIo={imageIo} />);
const open = async (name: string) => {
  const btn = await screen.findByRole("button", { name: `Open ${name} to look at or mark up` });
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(btn);
  await screen.findByRole("region", { name: `Edit image ${name}` });
};

describe("the terminal's images", () => {
  it("only images go to the strip; each path once, newest last", () => {
    expect(["/a/shot.PNG", "/a/b.jpeg", "/a/c.webp", "/a/notes.md", "/a/x.pdf"].map(isImagePath)).toEqual([true, true, true, false, false]);
    term(io());
    expect(screen.queryByRole("list", { name: "Images in this session" })).toBeNull();
    act(() => addTerminalImages(KEY, ["/tmp/one.png", "/tmp/notes.md", "/tmp/two.png", "/tmp/one.png"]));
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["two.png", "one.png"]);
  });

  it("opens in place of the terminal, which stays attached; the strip stays above with the open one marked; Back shows the terminal again", async () => {
    const { container } = term(io());
    act(() => addTerminalImages(KEY, ["/tmp/shot.png", "/tmp/other.png"]));
    await open("shot.png");
    const zone = container.querySelector("[data-terminal-drop]")!;
    expect(zone.className).toMatch(/\bhidden\b/);
    expect(container.querySelector("[data-terminal]")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Images in this session" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open shot.png to look at or mark up" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Open other.png to look at or mark up" }).hasAttribute("aria-current")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Back to Fix the chart" }));
    expect(zone.className).not.toMatch(/\bhidden\b/);
    expect(backend.close).not.toHaveBeenCalled();
  });

  it("Type into terminal saves the edited PNG and types its path and the text, without Return; the copy joins the strip", async () => {
    const save = vi.fn(async () => "/Users/me/Library/Caches/agent switch/edited-1.png");
    term(io(save));
    act(() => addTerminalImages(KEY, ["/tmp/shot.png"]));
    await open("shot.png");
    fireEvent.change(screen.getByLabelText("Text typed after the path"), { target: { value: "the 54% is wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Type into terminal" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("EDITED"));
    await waitFor(() => expect(typed.pasted).toEqual(["/Users/me/Library/Caches/agent\\ switch/edited-1.png the 54% is wrong"]));
    expect(typed.input).toEqual([]);
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["shot.png", "edited-1.png"]);
  });

  it("⌘↵ in the text also presses Return", async () => {
    term(io());
    act(() => addTerminalImages(KEY, ["/tmp/shot.png"]));
    await open("shot.png");
    const box = screen.getByLabelText("Text typed after the path");
    fireEvent.change(box, { target: { value: "look" } });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    await waitFor(() => expect(typed.pasted).toEqual(["/Users/me/Library/Caches/agent-switch/edited-images/edited-1.png look"]));
    expect(typed.input).toEqual(["\r"]);
  });

  it("Paste path only types the path, without Return, so the message is written in the terminal", async () => {
    term(io());
    act(() => addTerminalImages(KEY, ["/tmp/shot.png"]));
    await open("shot.png");
    fireEvent.click(screen.getByRole("button", { name: "Paste path only" }));
    await waitFor(() => expect(typed.pasted).toEqual(["/Users/me/Library/Caches/agent-switch/edited-images/edited-1.png "]));
    expect(typed.input).toEqual([]);
  });

  it("a save that fails says so above the terminal and types nothing", async () => {
    term(io(vi.fn(async () => Promise.reject(new Error("not a PNG image")))));
    act(() => addTerminalImages(KEY, ["/tmp/shot.png"]));
    await open("shot.png");
    fireEvent.click(screen.getByRole("button", { name: "Type into terminal" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be saved for the terminal: not a PNG image/);
    expect(typed.pasted).toEqual([]);
  });
});
