import { describe, expect, it } from "vitest";
import { fold } from "../timeline.js";
import { cannedReply, longChat } from "./long-chat.js";

describe("the long-chat fixture", () => {
  it("is 40 turns that end in the long last reply, the same on every load", () => {
    const rows = fold(longChat()).rows;
    expect(longChat()).toEqual(longChat());
    expect(rows.filter((r) => r.k === "user")).toHaveLength(40);
    const last = rows.at(-1)!;
    expect(last.k).toBe("assistant");
    expect((last as { text: string }).text).toMatch(/^Here is where things stand/);
  });

  it("a sent message gets a reply that streams in pieces and ends as one message", () => {
    const r = cannedReply(1, "hi");
    const rows = fold([...longChat(2), ...r.start, ...r.deltas.map((text) => ({ t: "message.delta" as const, id: "sent-1-reply", text })), ...r.end]).rows;
    expect(rows.at(-1)).toMatchObject({ k: "assistant", live: false });
  });
});

describe("the Theme system session's own long chat", () => {
  it("talks about themes and ends in its own summary", () => {
    const rows = fold(longChat(40, "themes")).rows;
    expect(rows.find((r) => r.k === "user")).toMatchObject({ text: expect.stringMatching(/Darcula/) });
    expect((rows.at(-1) as { text: string }).text).toMatch(/^Here is where the theme work stands/);
  });
});
