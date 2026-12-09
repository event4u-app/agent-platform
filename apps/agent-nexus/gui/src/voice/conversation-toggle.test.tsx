import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { ConversationToggle, noteText } from "./conversation-toggle.js";

afterEach(() => setLangForTests("en"));

describe("status and later notes in the window", () => {
  it("en: the status summary names the sessions a speaker left out", () => {
    expect(noteText("status.summary", { running: "Alpha, Beta", waiting: "" })).toBe("Running: Alpha, Beta. Waiting for you: none.");
    expect(noteText("status.session", { name: "Gamma", state: "waiting" })).toBe("Gamma: waiting for you.");
    expect(noteText("status.ambiguous", { names: "Web login, Web logout" })).toBe("Which one did you mean: Web login, Web logout? Ask again with the whole question and its full name.");
    expect(noteText("status.unknown", { name: "zebra" })).toBe("No session here is called “zebra”.");
    expect(noteText("status.session", { name: "Gamma", state: "both" })).toBe("Gamma: working and waiting for you.");
    expect(noteText("later.kept")).toBe("The question stays on screen; answer it here when you are ready.");
    expect(noteText("later.none")).toBe("No question here waits for a spoken answer.");
  });

  it("de: the same notes in German", () => {
    setLangForTests("de");
    expect(noteText("status.summary", { running: "", waiting: "Gamma" })).toBe("Läuft: keine. Wartet auf dich: Gamma.");
    expect(noteText("status.session", { name: "Alpha", state: "working" })).toBe("Alpha: arbeitet.");
    expect(noteText("later.none")).toBe("Hier wartet keine Frage auf eine gesprochene Antwort.");
  });

  it("the composer's note line shows the names", () => {
    render(<ConversationToggle on note="status.summary" noteParams={{ running: "Alpha", waiting: "Gamma" }} onToggle={() => {}} onSpeak={() => {}} />);
    expect(screen.getByRole("status").textContent).toBe("Running: Alpha. Waiting for you: Gamma.");
  });
});
