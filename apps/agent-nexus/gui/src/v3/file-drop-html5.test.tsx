/** Without a Tauri webview (a browser, the design canvas) the HTML5 drop takes files anywhere in the chat. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { DropOverlay, useFileDrop, type Dropped } from "./file-drop.js";
import { Composer } from "./composer.js";

afterEach(cleanup);

function Chat({ onSend }: { onSend: () => void }) {
  const zone = useRef<HTMLDivElement>(null);
  const attach = useRef<((d: Dropped) => void) | null>(null);
  const over = useFileDrop(zone, (d) => attach.current?.(d));
  return (
    <div ref={zone} data-testid="chat">
      <p>timeline</p>
      {over && <DropOverlay label="Drop to attach to the message" />}
      <Composer running={false} queued={0} mode="default" onMode={() => {}} onSend={onSend} onStop={() => {}} attachRef={attach} />
    </div>
  );
}

const files = (f: File[]) => ({ dataTransfer: { types: ["Files"], files: f, dropEffect: "none" } });

describe("HTML5 drop in the chat", () => {
  it("shows the hover state over the timeline and attaches the file to the composer", async () => {
    render(<Chat onSend={vi.fn()} />);
    const timeline = screen.getByText("timeline");
    fireEvent.dragEnter(timeline, files([]));
    expect(screen.getByText("Drop to attach to the message")).toBeTruthy();
    fireEvent.dragLeave(timeline, files([]));
    expect(screen.queryByText("Drop to attach to the message")).toBeNull();

    fireEvent.dragEnter(timeline, files([]));
    fireEvent.drop(timeline, files([new File(["hello"], "notes.txt", { type: "text/plain" })]));
    expect(screen.queryByText("Drop to attach to the message")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove notes.txt" })).toBeTruthy());
  });

  it("dragging text, not files, is left alone", () => {
    render(<Chat onSend={vi.fn()} />);
    fireEvent.dragEnter(screen.getByText("timeline"), { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(screen.queryByText("Drop to attach to the message")).toBeNull();
  });

  it("a composer on its own still takes a drop on its input", async () => {
    render(<Composer running={false} queued={0} mode="default" onMode={() => {}} onSend={vi.fn()} onStop={() => {}} />);
    fireEvent.drop(screen.getByLabelText("Message"), files([new File(["x"], "a.md", { type: "text/markdown" })]));
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove a.md" })).toBeTruthy());
  });
});
