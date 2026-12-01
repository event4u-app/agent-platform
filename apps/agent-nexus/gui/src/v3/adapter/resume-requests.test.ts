import { describe, expect, it, vi } from "vitest";
import { deliverResume } from "./resume-requests.js";
import type { Chat } from "./chats.js";

const req = { id: "1", key: "claude/MathiasB/s", text: "The usage limit has reset. Continue where you left off." };
const chat = (over: Partial<Chat>) => ({ status: "ready", turnOpen: false, send: vi.fn(), ...over }) as unknown as Chat;

describe("carrying on after a limit, in the app's chats (owner, 2026-12-01)", () => {
  it("sends the message into the chat it holds for the session", () => {
    const c = chat({});
    expect(deliverResume(req, (k) => (k === req.key ? c : null))).toBe("sent");
    expect(c.send).toHaveBeenCalledWith(req.text, []);
  });
  it("leaves a chat alone that already runs a turn again, and does nothing without a chat", () => {
    const running = chat({ turnOpen: true });
    expect(deliverResume(req, () => running)).toBe("running");
    expect(running.send).not.toHaveBeenCalled();
    expect(deliverResume(req, () => null)).toBe("no-chat");
    const starting = chat({ status: "starting" as Chat["status"] });
    expect(deliverResume(req, () => starting)).toBe("no-chat");
  });
});
