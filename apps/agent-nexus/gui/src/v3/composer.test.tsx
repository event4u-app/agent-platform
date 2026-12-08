import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Composer, chipOf, tokenAt } from "./composer.js";

afterEach(cleanup);

function setup(over: Partial<Parameters<typeof Composer>[0]> = {}) {
  const props = { running: false, queued: 0, mode: "default" as const, onMode: vi.fn(), onSend: vi.fn(), onStop: vi.fn(), commands: ["compact", "review", "clear"], findFiles: vi.fn(async (q: string) => [`src/${q || "a"}.ts`, "README.md"]), ...over };
  render(<Composer {...props} />);
  return { ...props, box: screen.getByLabelText("Message") as HTMLTextAreaElement };
}
const type = (box: HTMLTextAreaElement, v: string) => {
  fireEvent.change(box, { target: { value: v, selectionStart: v.length } });
};

describe("tokenAt", () => {
  it("finds @ anywhere and / only at the start", () => {
    expect(tokenAt("look at @src/st", 15)).toEqual({ kind: "@", query: "src/st", start: 8 });
    expect(tokenAt("/rev", 4)).toEqual({ kind: "/", query: "rev", start: 0 });
    expect(tokenAt("a/b", 3)).toBeNull();
    expect(tokenAt("mail me@x", 9)).toBeNull();
  });
});

describe("Composer", () => {
  it("Enter sends text and chips, Shift+Enter does not; ⌘. is the window's stopTurn key, the Stop button stops", () => {
    const c = setup({ running: true });
    expect(c.box.placeholder).toBe("Queue a message — sent when this turn ends · @ files · / commands · drop images");
    type(c.box, "hello");
    fireEvent.keyDown(c.box, { key: "Enter", shiftKey: true });
    expect(c.onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(c.onSend).toHaveBeenCalledWith("hello", [], []);
    expect(c.box.value).toBe("");
    // The window owns ⌘. (keys.stopTurn), so a rebind holds in the composer too; the composer leaves the key alone.
    expect(fireEvent.keyDown(c.box, { key: ".", metaKey: true })).toBe(true);
    expect(c.onStop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
    expect(c.onStop).toHaveBeenCalled();
  });

  it("the Stop button names the stop key as the window binds it", () => {
    setup({ running: true, stopKbd: "Ctrl+." });
    expect(screen.getByRole("button", { name: /Stop/ }).textContent).toContain("Ctrl+.");
  });

  it("@ suggests repository files; picking one becomes an @file chip sent as a path", async () => {
    const c = setup();
    type(c.box, "fix @sto");
    await waitFor(() => expect(screen.getByRole("listbox", { name: "Files" })).toBeTruthy());
    expect(c.findFiles).toHaveBeenLastCalledWith("sto");
    fireEvent.mouseDown(screen.getByText("src/sto.ts"));
    expect(screen.getByText("@src/sto.ts")).toBeTruthy();
    expect(c.box.value).toBe("fix ");
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(c.onSend).toHaveBeenCalledWith("fix", [{ path: "src/sto.ts" }], []);
  });

  it("/ at the start suggests the agent's commands; Tab picks the first", async () => {
    const c = setup();
    type(c.box, "/re");
    await waitFor(() => expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy());
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["/review"]);
    fireEvent.keyDown(c.box, { key: "Tab" });
    expect(c.box.value).toBe("/review ");
  });

  it("a pasted image becomes an image chip; Stop is off while idle; Send needs content", async () => {
    const c = setup();
    expect((screen.getByText("Stop").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText("Send").closest("button") as HTMLButtonElement).disabled).toBe(true);
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" });
    await act(async () => {
      fireEvent.paste(c.box, { clipboardData: { files: [png] } });
    });
    await waitFor(() => expect(screen.getByText("shot.png")).toBeTruthy());
    fireEvent.click(screen.getByText("Send"));
    expect(c.onSend).toHaveBeenCalledWith("", [{ image: { mediaType: "image/png", data: "iVBORw==" } }], ["data:image/png;base64,iVBORw=="]);
  });

  it("the mode menu offers the CLI's modes including auto, never a bypass", () => {
    const c = setup();
    fireEvent.click(screen.getByText("Ask before edits"));
    const items = screen.getAllByRole("menuitemradio").map((m) => m.textContent);
    expect(items).toEqual(["Ask before edits", "Edit without asking", "Plan only", "Auto mode"]);
    expect(items.join(" ")).not.toMatch(/bypass|don't ask/i);
    fireEvent.click(screen.getByText("Auto mode"));
    expect(c.onMode).toHaveBeenCalledWith("auto");
  });

  it("chipOf: a non-image file is sent by name and bytes; the bridge stages it", async () => {
    const chip = await chipOf(new File(["hi"], "notes.txt", { type: "text/plain" }));
    expect(chip.attachment).toEqual({ file: { name: "notes.txt", data: "aGk=" } });
    expect(chip.kind).toBe("file");
  });
});

describe("the next-prompt suggestion, as in the terminal", () => {
  it("shows greyed in the empty input; Tab takes it, nothing is sent yet", () => {
    const { box, onSend } = setup({ nextPrompt: "run the tests" });
    expect(box.placeholder).toMatch(/^run the tests/);
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box.value).toBe("run the tests");
    expect(onSend).not.toHaveBeenCalled();
  });
  it("→ takes it too; typing hides it and Tab then does nothing to the text", () => {
    const first = setup({ nextPrompt: "commit it" });
    fireEvent.keyDown(first.box, { key: "ArrowRight" });
    expect(first.box.value).toBe("commit it");
    cleanup();
    const { box } = setup({ nextPrompt: "commit it" });
    type(box, "no");
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box.value).toBe("no");
  });
  it("without a suggestion the input reads as before", () => {
    const { box } = setup();
    expect(box.placeholder).toMatch(/^Message/);
  });
});

describe("Composer: /clear and /compact typed alone (3.2)", () => {
  it("run the action and are never sent as text, the box is emptied", () => {
    const onSlash = vi.fn(() => null);
    const c = setup({ onSlash });
    type(c.box, "/clear");
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(onSlash).toHaveBeenLastCalledWith("clear");
    type(c.box, "/compact ");
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(onSlash).toHaveBeenLastCalledWith("compact");
    expect(c.onSend).not.toHaveBeenCalled();
    expect(c.box.value).toBe("");
  });

  it("a refusal says its one sentence, keeps the text, sends nothing; typing again takes the sentence away", () => {
    const onSlash = vi.fn(() => "A turn is running. Wait for it to end or stop it, then try again.");
    const c = setup({ onSlash, running: true });
    type(c.box, "/clear");
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(document.querySelector("[data-composer-refused]")!.textContent).toMatch(/A turn is running/);
    expect(c.box.value).toBe("/clear");
    expect(c.onSend).not.toHaveBeenCalled();
    type(c.box, "/clea");
    expect(document.querySelector("[data-composer-refused]")).toBeNull();
  });

  it("with text around them, or without the hook, they go as ordinary text", () => {
    const onSlash = vi.fn(() => null);
    const c = setup({ onSlash });
    type(c.box, "/clear the table cache");
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(c.onSend).toHaveBeenCalledWith("/clear the table cache", [], []);
    expect(onSlash).not.toHaveBeenCalled();
    cleanup();
    const d = setup();
    type(d.box, "/clear");
    // Enter on a bare `/clear` completes the suggestion, as it always did; with its space it sends.
    type(d.box, "/clear ");
    fireEvent.keyDown(d.box, { key: "Enter" });
    expect(d.onSend).toHaveBeenCalledWith("/clear", [], []);
  });
});

