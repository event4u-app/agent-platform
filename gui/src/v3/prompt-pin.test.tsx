/** The last prompt above the view stays pinned at the top of the chat (owner, 2026-11-27):
 *  an IDE strip, two lines; its button unfolds the chat's first prompt and the last five. */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { PromptPin, promptAbove, promptContext } from "./chat.js";
import { topRow } from "./virtual.js";
import type { ChatRow } from "./timeline.js";

afterEach(cleanup);

const user = (id: string, text: string): ChatRow => ({ k: "user", id, text, images: 0 });
const said = (id: string): ChatRow => ({ k: "assistant", id, text: `answer ${id}`, live: false }) as ChatRow;

describe("topRow", () => {
  it("is the first row whose bottom lies below the scroll position; unmeasured rows count as the estimate", () => {
    expect(topRow([100, 50, 80], 64, 0)).toBe(0);
    expect(topRow([100, 50, 80], 64, 99)).toBe(0);
    expect(topRow([100, 50, 80], 64, 100)).toBe(1);
    expect(topRow([100, 50, 80], 64, 160)).toBe(2);
    expect(topRow([undefined, undefined], 64, 70)).toBe(1);
    expect(topRow([], 64, 0)).toBe(0);
  });
});

describe("promptAbove", () => {
  const rows = [user("u1", "first ask"), said("a1"), user("u2", "second ask"), said("a2"), said("a3")];
  it("is the latest prompt that has scrolled out above the top row", () => {
    expect(promptAbove(rows, 4)?.id).toBe("u2");
    expect(promptAbove(rows, 3)?.id).toBe("u2");
    expect(promptAbove(rows, 2)?.id).toBe("u1");
  });
  it("is nothing while that prompt is still in view, or no prompt lies above", () => {
    expect(promptAbove(rows, 0)).toBeNull();
    expect(promptAbove([said("a"), said("b")], 1)).toBeNull();
  });
});

describe("promptContext", () => {
  const rows = [user("u1", "the first ask"), said("a1"), user("u2", "two"), user("u3", "three"), said("a2"), user("u4", "four"), user("u5", "five"), user("u6", "six"), user("u7", "seven"), said("a3")];
  it("is the last five prompts up to the pinned one, and the chat's first prompt when it is not among them", () => {
    expect(promptContext(rows, rows[8] as Extract<ChatRow, { k: "user" }>)).toEqual({ recent: ["three", "four", "five", "six", "seven"], first: "the first ask" });
    expect(promptContext(rows, rows[3] as Extract<ChatRow, { k: "user" }>)).toEqual({ recent: ["the first ask", "two", "three"], first: null });
  });
});

describe("PromptPin", () => {
  it("an IDE strip: the pinned prompt in two lines, and a button at the end that unfolds the first and the last five prompts", () => {
    render(<PromptPin recent={["three", "four", "the long pinned one\nsecond line\nthird line"]} first="the first ask" />);
    const pin = screen.getByRole("note", { name: "Your last message" });
    const text = pin.querySelector("[data-prompt-text]") as HTMLElement;
    expect(text.textContent).toBe("the long pinned one\nsecond line\nthird line");
    expect(text.className).toContain("line-clamp-2");
    expect(screen.queryByText("the first ask")).toBeNull();
    const toggle = screen.getByRole("button", { name: "Show context" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.mouseEnter(pin);
    expect(screen.queryByText("the first ask"), "no hover: only the button unfolds it").toBeNull();
    fireEvent.click(toggle);
    const list = screen.getByRole("list", { name: "Context" });
    expect([...list.querySelectorAll("li")].map((li) => li.querySelector("[data-prompt-body]")?.textContent)).toEqual(["the first ask", "three", "four", "the long pinned one\nsecond line\nthird line"]);
    expect(list.textContent).toContain("First message");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("list", { name: "Context" })).toBeNull();
  });

  it("no button when there is nothing more to show: one short prompt and no first one", () => {
    render(<PromptPin recent={["short"]} first={null} />);
    expect(screen.queryByRole("button", { name: "Show context" })).toBeNull();
  });

  it("a long single prompt still unfolds, to show all of it", () => {
    render(<PromptPin recent={["a".repeat(400)]} first={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Show context" }));
    expect(screen.getByRole("list", { name: "Context" }).querySelectorAll("li")).toHaveLength(1);
  });
});
