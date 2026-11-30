/** The prompt the view is answering, in the compact hint's strip (owner, 2026-11-27), shown only while
 *  that prompt is out of view (owner, 2026-11-29): in the chat from the scroll position, in a hosted
 *  terminal from Claude Code's own sticky line, which the strip replaces. */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { ChatTimeline, PromptStrip, promptAbove, promptContext, promptNamed } from "./chat.js";
import { topRow } from "./virtual.js";
import { stickyPromptOf } from "../redesign/screens/terminal-sheet.js";
import fx from "./fixtures/timeline-claude-2.1.316.json";
import type { AsEvent, ChatRow } from "./timeline.js";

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

describe("stickyPromptOf — Claude Code's sticky line at the top of a hosted terminal", () => {
  it("is the prompt on a shaded row that starts with ❯", () => {
    expect(stickyPromptOf("❯ copy-button.png", true)).toBe("copy-button.png");
    expect(stickyPromptOf("  ❯  Ja, das nervt mich auch. Running sollte …   ", true)).toBe("Ja, das nervt mich auch. Running sollte …");
  });
  it("is nothing for the input line (plain background), an empty prompt, or any other row", () => {
    expect(stickyPromptOf("❯ copy-button.png", false)).toBeNull();
    expect(stickyPromptOf("❯ ", true)).toBeNull();
    expect(stickyPromptOf("⎿ 1 shell command", true)).toBeNull();
    expect(stickyPromptOf("", true)).toBeNull();
  });
});

describe("promptNamed", () => {
  const rows = [user("u1", "copy-button.png"), said("a1"), user("u2", "Ja, das nervt mich auch.\nRunning sollte Current werden"), said("a2"), user("u3", "copy-button.png"), said("a3")];
  it("is the latest prompt the sticky line starts, a cut line (…) and line breaks included", () => {
    expect(promptNamed(rows, "copy-button.png")?.id).toBe("u3");
    expect(promptNamed(rows, "Ja, das nervt mich auch. Running sollte …")?.id).toBe("u2");
  });
  it("is nothing when no prompt starts with it", () => {
    expect(promptNamed(rows, "something else")).toBeNull();
    expect(promptNamed(rows, "…")).toBeNull();
  });
});

describe("the strip says which message it is (owner, 2026-11-29)", () => {
  it("labels the last message you sent, and an earlier one as earlier", () => {
    render(<PromptStrip recent={["a", "b"]} first={null} />);
    expect(screen.getByRole("status", { name: "Your last message" }).textContent).toContain("Your last message");
    cleanup();
    render(<PromptStrip recent={["a"]} first={null} latest={false} />);
    expect(screen.getByRole("status", { name: "Your earlier message" }).textContent).toContain("Your earlier message");
  });
});

describe("promptContext", () => {
  const rows = [user("u1", "the first ask"), said("a1"), user("u2", "two"), user("u3", "three"), said("a2"), user("u4", "four"), user("u5", "five"), user("u6", "six"), user("u7", "seven"), said("a3")];
  it("is the last five prompts up to the pinned one, and the chat's first prompt when it is not among them", () => {
    expect(promptContext(rows, rows[8] as Extract<ChatRow, { k: "user" }>)).toEqual({ recent: ["three", "four", "five", "six", "seven"], first: "the first ask", latest: true, numbers: [3, 4, 5, 6, 7] });
    expect(promptContext(rows, rows[3] as Extract<ChatRow, { k: "user" }>)).toEqual({ recent: ["the first ask", "two", "three"], first: null, latest: false, numbers: [1, 2, 3] });
  });
  it("numbers count the prompts not loaded yet (only the end was read)", () => {
    expect(promptContext(rows, rows[8] as Extract<ChatRow, { k: "user" }>, 171).numbers).toEqual([174, 175, 176, 177, 178]);
  });
});

describe("the messages' numbers (owner, 2026-11-30)", () => {
  it("the strip says which number it names; the context lists each with its number, the first message as #1", () => {
    render(<PromptStrip recent={["four", "five", "six"]} numbers={[176, 177, 178]} first="the first ask" />);
    expect(screen.getByText("Your last message (#178)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show context" }));
    const list = screen.getByRole("list", { name: "Context" });
    const items = [...list.querySelectorAll("li:not([role=separator])")];
    expect(items.map((li) => li.querySelector("[data-prompt-no]")?.textContent)).toEqual(["#1", "#176", "#177", "#178"]);
    // Between #1 and #176: a … over the line, saying how many are left out (owner, 2026-11-30).
    const gap = within(list).getByRole("separator");
    expect(gap.getAttribute("aria-label")).toBe("174 messages left out");
    expect(gap.textContent).toBe("⋯ 174 more");
    expect(list.children[1]).toBe(gap);
  });
  it("no … when nothing is left out: the first message is right before the five", () => {
    render(<PromptStrip recent={["two", "three", "four", "five", "six"]} numbers={[2, 3, 4, 5, 6]} first="one" />);
    fireEvent.click(screen.getByRole("button", { name: "Show context" }));
    expect(screen.queryByRole("separator")).toBeNull();
  });
  it("an earlier message says its own number; without numbers there is none", () => {
    const { unmount } = render(<PromptStrip recent={["four"]} numbers={[40]} latest={false} first={null} />);
    expect(screen.getByText("Your earlier message (#40)")).toBeTruthy();
    unmount();
    render(<PromptStrip recent={["a line no prompt matches"]} first={null} />);
    expect(screen.getByText("Your last message")).toBeTruthy();
  });
});

describe("PromptStrip — the compact hint's strip, for the last message (owner, 2026-11-27)", () => {
  it("icon · the last message in two lines · Show context (accent), no ×, like the compact hint", () => {
    render(<PromptStrip recent={["three", "four", "the long pinned one\nsecond line\nthird line"]} first="the first ask" />);
    const strip = screen.getByRole("status", { name: "Your last message" });
    expect(strip.className).toContain("border-b");
    const text = strip.querySelector("[data-prompt-text]") as HTMLElement;
    expect(text.textContent).toBe("the long pinned one\nsecond line\nthird line");
    expect(text.className).toContain("line-clamp-2");
    expect(screen.queryByRole("button", { name: "Dismiss" }), "no close button (owner, 2026-11-29)").toBeNull();
    const toggle = screen.getByRole("button", { name: "Show context" });
    expect(toggle.className).toContain("border-ac-brand-line");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.mouseEnter(strip);
    expect(screen.queryByText("the first ask"), "no hover: only the button unfolds it").toBeNull();
    fireEvent.click(toggle);
    const list = screen.getByRole("list", { name: "Context" });
    expect([...list.querySelectorAll("li:not([role=separator])")].map((li) => li.querySelector("[data-prompt-body]")?.textContent)).toEqual(["the first ask", "three", "four", "the long pinned one\nsecond line\nthird line"]);
    expect(list.textContent).toContain("First message");
    // Labelled as small and faint as "Your last message" above it.
    const labels = screen.getAllByText(/^(First message|Your last message)$/);
    expect(new Set(labels.map((l) => l.className.replace(/\bmb-\S+\s*/, "").trim())).size).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("list", { name: "Context" })).toBeNull();
  });

  it("no Show context when there is nothing more to show; a long single message still unfolds", () => {
    const { unmount } = render(<PromptStrip recent={["short"]} first={null} />);
    expect(screen.queryByRole("button", { name: "Show context" })).toBeNull();
    unmount();
    render(<PromptStrip recent={["a".repeat(400)]} first={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Show context" }));
    expect(screen.getByRole("list", { name: "Context" }).querySelectorAll("li")).toHaveLength(1);
  });

  it("nothing when the session has no message yet", () => {
    const { container } = render(<PromptStrip recent={[]} first={null} />);
    expect(container.textContent).toBe("");
  });
});

describe("the chat's strip", () => {
  it("sits above the earlier-turns strip (owner, 2026-11-30)", async () => {
    const events = fx.transcript as AsEvent[];
    render(<ChatTimeline events={events} earlier={{ prompts: 3, load: async () => {}, all: async () => events }} />);
    const log = screen.getByLabelText("Conversation");
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 5000 });
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
    fireEvent.scroll(log, { target: { scrollTop: 64 * 12 } });
    // The list reads the scroll position on the next frame.
    const strip = await screen.findByRole("status", { name: "Your last message" });
    const earlier = screen.getByText("The conversation starts earlier.");
    const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(strip, earlier)).toBe(true);
    expect(follows(earlier, log)).toBe(true);
  });

  it("is not shown while the view starts at the top, where the first prompt is in view", () => {
    render(<ChatTimeline events={fx.transcript as AsEvent[]} />);
    expect(screen.getByLabelText("Conversation")).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Your last message" })).toBeNull();
  });
});
