// proj4 G9: a confirmation whose guard says no stays open; one without a guard closes before it confirms, as always.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AcRoot } from "../ui/AcRoot.js";
import { emptyViewModel } from "../vm/load.js";
import { ASProvider, type Overlay } from "../vm/store.js";
import { OverlayHost } from "./Hosts.js";

afterEach(cleanup);

const mount = (overlay: Overlay) =>
  render(
    <AcRoot>
      <ASProvider initial={emptyViewModel()} startOverlay={overlay}>
        <OverlayHost />
      </ASProvider>
    </AcRoot>,
  );

describe("the shared confirm dialog", () => {
  it("stays open and does not confirm while its guard says no", () => {
    const onConfirm = vi.fn();
    let ok = false;
    mount({ kind: "confirm", title: "Sure?", body: "Body", confirm: "Go", onConfirm, check: () => ok });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText("Sure?")).toBeTruthy();
    ok = true;
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Sure?")).toBeNull();
  });

  it("without a guard closes and confirms as before", () => {
    const onConfirm = vi.fn();
    mount({ kind: "confirm", title: "Sure?", body: "Body", confirm: "Go", onConfirm });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Sure?")).toBeNull();
  });
});
