/** Beside the terminal's copy button, one button opens the Needs-you sheet with only what is about that
 *  session: its open items and what it had resolved today (owner, 2026-11-29). Show all lifts the filter. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SessionNewsButton } from "./session-news.js";
import { V3Window, type V3Data } from "./window.js";
import { NOW, data, slots } from "./window-fixture.js";

afterEach(cleanup);

function withNews(): V3Data {
  const d = data();
  const at = new Date(NOW).toISOString();
  return {
    ...d,
    needs: [
      ...d.needs,
      { id: "a1", kind: "approval", subject: "s1", who: "Event store", what: "wants to run npm test", verb: "Allow", since: at, version: "1" },
      { id: "q2", kind: "question", subject: "s2", who: "Checkout flow", what: "asks you", verb: "Reply", since: at, version: "1" },
    ],
    history: [
      { id: "h1", who: "Event store", what: "edit allowed", doneAt: new Date(NOW - 60_000).toISOString(), session: "s1" },
      { id: "h2", who: "Checkout flow", what: "asked you", doneAt: new Date(NOW - 120_000).toISOString(), session: "s2" },
      { id: "h3", who: "work", what: "near its limit", doneAt: new Date(NOW - 180_000).toISOString() },
    ],
  };
}

const sheet = () => screen.getByRole("dialog", { name: "Needs you" });

describe("session news", () => {
  it("opens the sheet with only this session's open items and its history today; Show all lifts the filter", () => {
    render(<V3Window data={withNews()} slots={{ ...slots, body: (key) => <SessionNewsButton sessionKey={key} /> }} act={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Needs you and history of this session" }));
    const s = within(sheet());
    expect(s.getByText("wants to run npm test")).toBeTruthy();
    expect(s.getByText(/edit allowed/)).toBeTruthy();
    expect(s.queryByText("asks you")).toBeNull();
    expect(s.queryByText(/94% of 5h/)).toBeNull();
    expect(s.queryByText(/near its limit/)).toBeNull();
    fireEvent.click(s.getByRole("button", { name: "Show all" }));
    expect(within(sheet()).getByText("asks you")).toBeTruthy();
    expect(within(sheet()).getByText(/near its limit/)).toBeTruthy();
  });

  it("outside a window it offers nothing", () => {
    render(<SessionNewsButton sessionKey="s1" />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
