import { describe, expect, it } from "vitest";
import { fold } from "../timeline.js";
import { cannedReply, longChat } from "./long-chat.js";
import { transcriptScreen } from "./terminal.js";
import { THEME_SHOTS } from "./theme-shots.js";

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

  it("a failed test run is only where the reply says so", () => {
    for (const topic of ["store", "themes"] as const) {
      const rows = fold(longChat(40, topic)).rows;
      rows.forEach((r, i) => {
        if (r.k !== "tool" || r.state !== "failed") return;
        const reply = rows.slice(i).find((x) => x.k === "assistant") as { text: string };
        expect(reply.text).not.toMatch(/^All \d+ .*tests pass/);
      });
    }
  });

  it("the Terminal view prints every turn at the terminal's width, each prompt on its own row", () => {
    const rows = fold(longChat()).rows;
    const s = transcriptScreen(rows, { model: "Opus 5.5", acct: "work", cwd: "~/x" }, 80);
    const lines = s.text.split("\r\n").map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""));
    expect(s.prompts).toHaveLength(40);
    for (const p of s.prompts) expect(lines[p.line]).toMatch(/^> /);
    expect(Math.max(...lines.map((l) => [...l].length))).toBeLessThanOrEqual(80);
    expect(lines.join("\n")).toContain("Here is where things stand after this session.");
  });

  it("the Theme system chat has one message sent with four screenshots, which the terminal shows as [Image #n]", () => {
    const rows = fold(longChat(40, "themes")).rows;
    const shots = rows.filter((r) => r.k === "user" && r.images > 0);
    expect(shots.map((r) => (r.k === "user" ? r.images : 0))).toEqual([4]);
    const lines = transcriptScreen(rows, { model: "Opus 5.5", acct: "personal", cwd: "~/x" }, 120).text.replace(/\x1b\[[0-9;]*m/g, "");
    expect(lines).toContain("[Image #1] [Image #2] [Image #3] [Image #4]");
    expect(THEME_SHOTS).toHaveLength(4);
  });
});

