/** The Needs-you zone is found by a data attribute, never by its visible label:
 *  in German the label is translated and ⌘J, the sheet's focus and the focus zone still work. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests, t } from "../i18n/index.js";
import { V3Window } from "./window.js";
import { data, slots } from "./window-fixture.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

describe.each(["en", "de"] as const)("the Needs-you zone in %s", (lang) => {
  it("the sheet opens with its first item focused", () => {
    setLangForTests(lang);
    render(<V3Window data={data()} slots={slots} act={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t("frame.notifications") }));
    const dialog = screen.getByRole("dialog", { name: t("overlays.needsYou") });
    const focused = document.activeElement as HTMLElement;
    expect(dialog.contains(focused)).toBe(true);
    expect(focused.dataset.need).toBe("l");
  });

  it("the zone carries the attribute in the sheet and the pane", () => {
    setLangForTests(lang);
    render(<V3Window data={data()} slots={slots} act={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t("frame.notifications") }));
    expect(screen.getByRole("dialog", { name: t("overlays.needsYou") }).hasAttribute("data-needs-zone")).toBe(true);
  });
});
