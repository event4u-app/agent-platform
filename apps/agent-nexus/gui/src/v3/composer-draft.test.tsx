// A clip pasted from outside the window (`clip paste --into`, clips C7, step 4.1) arrives as a bridge
// `draft` line: it is appended to what the person typed and is never sent; an image clip becomes an
// image chip read from its blob path, so no path ever goes to the agent.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("./image-editor/image-source.js", async (orig) => ({
  ...(await orig<typeof import("./image-editor/image-source.js")>()),
  readImagePath: vi.fn(async (p: string) => {
    if (p.endsWith("b".repeat(64))) throw new Error("not a PNG");
    return "data:image/png;base64,iVBORw==";
  }),
}));

import { Composer, type Draft } from "./composer.js";
import { bridgeLine } from "./adapter/useBridge.js";

afterEach(cleanup);

const BLOB = "/h/.agent-switch/clips/blobs/" + "a".repeat(64);

/** A composer fed the way the chat feeds it: the bridge's queue of drafts, emptied as the composer takes them. */
function setup(drafts: Draft[] = [], over: { onSlash?: (n: "clear" | "compact") => string | null } = {}) {
  const onSend = vi.fn();
  let queue = drafts;
  const taken = vi.fn((upTo: number) => (queue = queue.filter((d) => d.seq > upTo)));
  const props = { running: false, queued: 0, mode: "default" as const, onMode: vi.fn(), onSend, onStop: vi.fn(), onDraftsTaken: taken, ...over };
  const view = render(<Composer {...props} drafts={queue} />);
  const box = screen.getByLabelText("Message") as HTMLTextAreaElement;
  return {
    onSend,
    taken,
    box,
    queue: () => queue,
    again: (...more: Draft[]) => view.rerender(<Composer {...props} drafts={(queue = [...queue, ...more])} />),
    remount: () => (view.unmount(), render(<Composer {...props} drafts={queue} />), (screen.getByLabelText("Message") as HTMLTextAreaElement)),
  };
}
const d = (seq: number, text: string, attachments: Draft["attachments"] = []): Draft => ({ seq, text, attachments });

describe("a clip put into the composer from outside", () => {
  it("the bridge line is read with its attachments; anything malformed is dropped", () => {
    expect(bridgeLine(JSON.stringify({ bridge: "draft", text: "hi", attachments: [{ path: BLOB, name: "shot.png" }, { path: 3 }] })).bridge).toMatchObject({ kind: "draft", text: "hi", attachments: [{ path: BLOB, name: "shot.png" }] });
  });

  it("appends to what is typed, never replaces it and never sends", () => {
    const c = setup();
    fireEvent.change(c.box, { target: { value: "my words", selectionStart: 8 } });
    c.again(d(1, "from the clip"));
    expect(c.box.value).toBe("my words\nfrom the clip");
    c.again(d(2, "second"));
    expect(c.box.value).toBe("my words\nfrom the clip\nsecond");
    c.again();
    expect(c.box.value).toBe("my words\nfrom the clip\nsecond"); // each draft is put in once
    expect(c.onSend).not.toHaveBeenCalled();
    expect(c.queue()).toEqual([]);
  });

  it("two drafts that arrive together both go in, in order", () => {
    const c = setup();
    c.again(d(1, "first"), d(2, "second"));
    expect(c.box.value).toBe("first\nsecond");
    expect(c.taken).toHaveBeenLastCalledWith(2);
  });

  it("a draft not yet taken when the composer mounts goes in; one taken by the composer before it does not come back", () => {
    const c = setup([d(4, "waiting")]);
    expect(c.box.value).toBe("waiting");
    expect(c.queue()).toEqual([]);
    expect(c.remount().value).toBe("");
  });

  it("a draft that reads as /clear is not run as the local action; it is sent as text unless the person types it", () => {
    const onSlash = vi.fn(() => null);
    const c = setup([], { onSlash });
    c.again(d(1, "/clear"));
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(onSlash).not.toHaveBeenCalled();
    expect(c.onSend).toHaveBeenCalledWith("/clear", [], []);
    c.again(d(2, "/compact"));
    expect(c.box.value).toBe("/compact");
    // The person edits it (here: retypes its last letter): now it is theirs, and runs as the action.
    fireEvent.change(c.box, { target: { value: "/compac", selectionStart: 7 } });
    fireEvent.change(c.box, { target: { value: "/compact", selectionStart: 8 } });
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(onSlash).toHaveBeenCalledWith("compact");
  });

  it("an indented code block keeps its first line's indent; only blank lines around it go", () => {
    const c = setup();
    c.again(d(1, "\n    def f():\n        return 1\n\n"));
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(c.onSend).toHaveBeenCalledWith("    def f():\n        return 1", [], []);
  });

  it("an image clip becomes an image chip sent inline, never as a path", async () => {
    const c = setup();
    await act(async () => c.again(d(1, "", [{ path: BLOB, name: "shot.png" }])));
    await waitFor(() => expect(screen.getByText("shot.png")).toBeTruthy());
    expect(c.onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Send"));
    expect(c.onSend).toHaveBeenCalledWith("", [{ image: { mediaType: "image/png", data: "iVBORw==" } }], ["data:image/png;base64,iVBORw=="]);
  });

  it("an image that cannot be read is said, not dropped silently", async () => {
    const c = setup();
    await act(async () => c.again(d(1, "", [{ path: "/h/.agent-switch/clips/blobs/" + "b".repeat(64), name: "gone.png" }])));
    await waitFor(() => expect(document.querySelector("[data-composer-refused]")?.textContent).toBe("The clip image gone.png could not be read; it was not added."));
    expect(screen.queryByText("gone.png")).toBeNull();
  });
});
