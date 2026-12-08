import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ClearWaitingNote } from "./clear-waiting.js";
import { setLangForTests } from "../i18n/index.js";

afterEach(() => (cleanup(), setLangForTests("en")));

describe("the pending-clear note (3.6)", () => {
  it("shows while a clear waits for the next message, and nothing otherwise", () => {
    const { rerender, container } = render(<ClearWaitingNote waiting={false} />);
    expect(container.textContent).toBe("");
    rerender(<ClearWaitingNote waiting />);
    expect(screen.getByRole("status").textContent).toBe("Clear waits for your next message");
    rerender(<ClearWaitingNote waiting={false} />);
    expect(container.textContent).toBe("");
  });

  it("speaks German to a person who chose German", () => {
    setLangForTests("de");
    render(<ClearWaitingNote waiting />);
    expect(screen.getByRole("status").textContent).toBe("Das Leeren wartet auf deine nächste Nachricht");
  });
});
