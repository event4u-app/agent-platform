// How the Space page and "File in Space" reach the window (road-to-a-memory-that-travels-with-its-owner 3.1–3.3):
// the left stripe's Space page, the message control in a chat, and the slot that follows the setting.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { setLangForTests, t } from "../i18n/index.js";
import type { AsEvent } from "./timeline.js";
import { setSpaceGiveSessionFlag } from "../settings-store.js";
import { ChatTimeline } from "./chat.js";
import { leftItems } from "./frame.js";
import { fileFromMessage, useSpaceGiveSession } from "./adapter/space.js";

// jsdom's localStorage is an unreliable stub here (settings-store.test.ts): an in-memory one, per test.
beforeEach(() => {
  const map = new Map<string, string>();
  const mem: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear"> = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, String(v)), removeItem: (k) => void map.delete(k), clear: () => map.clear() };
  Object.defineProperty(globalThis, "localStorage", { value: mem, configurable: true });
});

afterEach(() => {
  cleanup();
  setLangForTests("en");
  setSpaceGiveSessionFlag(false);
});

describe("Space in the window", () => {
  it("the left stripe has a Space page only where the window offers it", () => {
    expect(leftItems(false).some((i) => i.id === "space")).toBe(false);
    const item = leftItems(false, undefined, 0, false, false, false, false, false, true).find((i) => i.id === "space");
    expect(item?.label).toBe(t("space.stripe"));
  });

  it("each message has File in Space, which hands over that message's text; tools and notices have none", () => {
    const file = vi.fn();
    const events = [
      { t: "turn", id: "t1", at: null },
      { t: "message", id: "u1", role: "user", text: "Please plan the cache", images: 0 },
      { t: "message", id: "a1", role: "assistant", text: "## Plan\nUse write-through." },
      { t: "notice", id: "n1", kind: "task", text: "task done" },
    ] as AsEvent[];
    render(<ChatTimeline events={events} on={{ file }} />);
    const buttons = screen.getAllByRole("button", { name: t("space.file.action") });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]!);
    expect(file).toHaveBeenCalledWith("## Plan\nUse write-through.");
  });

  it("without a handler there is no File in Space", () => {
    render(<ChatTimeline events={[{ t: "turn", id: "t1", at: null }, { t: "message", id: "u1", role: "user", text: "x", images: 0 }] as AsEvent[]} />);
    expect(screen.queryByRole("button", { name: t("space.file.action") })).toBeNull();
  });

  it("a filed message is a note titled by its first line, its text the body, marked as from a session", () => {
    expect(fileFromMessage("## Plan\nUse write-through.")).toEqual({ kind: "note", title: "Plan", body: "## Plan\nUse write-through.", taint: "session" });
  });

  it("the slot follows the setting while open", () => {
    function Probe() {
      return <p>{useSpaceGiveSession() ? "on" : "off"}</p>;
    }
    render(<Probe />);
    expect(screen.getByText("off")).toBeTruthy();
    act(() => setSpaceGiveSessionFlag(true));
    expect(screen.getByText("on")).toBeTruthy();
  });
});
