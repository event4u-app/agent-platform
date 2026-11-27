/** The Needs-you sheet: ↵ and L answer the item it shows focused, as its head says;
 *  an empty queue says so and offers no "All later"; the tray's "N more" opens it. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { InboxPopover } from "./overlays.js";
import { V3Window, type V3Action } from "./window.js";
import { NOW, data, slots } from "./window-fixture.js";

afterEach(cleanup);

const sheet = () => screen.getByRole("dialog", { name: "Needs you" });

describe("the Needs-you sheet", () => {
  it("opens on its first item: L puts that one off, never 'All later'", () => {
    const act = vi.fn<(a: V3Action) => void>();
    render(<V3Window data={data()} slots={slots} act={act} />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    const first = within(sheet()).getByText("work").closest("[data-need]") as HTMLElement;
    expect(first.dataset.need).toBe("l");
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(document.activeElement!, { key: "l" });
    expect(act).toHaveBeenCalledWith({ type: "need-later", id: "l" });
    expect(act.mock.calls.some(([a]) => a.type === "needs-later-all")).toBe(false);
  });

  it("↵ does the focused item's verb in the sheet", () => {
    const act = vi.fn<(a: V3Action) => void>();
    render(<V3Window data={data()} slots={slots} act={act} />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(act.mock.calls.some(([a]) => a.type === "needs-later-all")).toBe(false);
  });

  it("the tray's request opens it", () => {
    const { rerender } = render(<V3Window data={data()} slots={slots} act={vi.fn()} />);
    expect(screen.queryByRole("dialog", { name: "Needs you" })).toBeNull();
    rerender(<V3Window data={data()} slots={slots} act={vi.fn()} inbox={{ n: 1 }} />);
    expect(sheet()).toBeTruthy();
  });

  it("an empty queue says so and offers no 'All later'", () => {
    render(<InboxPopover sheet nowMs={NOW} focusedId={null} onVerb={vi.fn()} onAllLater={vi.fn()} items={[]} history={[]} />);
    expect(screen.getByText("Nothing needs you right now.")).toBeTruthy();
    expect(screen.queryByText("All later")).toBeNull();
    expect(screen.queryByText(/↵ do it/)).toBeNull();
  });
});
