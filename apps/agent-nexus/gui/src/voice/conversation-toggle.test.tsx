import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

describe("3.7 and OQ-V6 in the window", () => {
  const CODES = ["approval.off", "approval.not_held", "approval.not_heard", "approval.none", "approval.allowed", "mode.unanswered"];

  it("every new note has its own sentence in English and German", () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      const generic = noteText("no.such.code");
      for (const code of CODES) expect(noteText(code), `${lang} ${code}`).not.toBe(generic);
    }
    setLangForTests("en");
    expect(noteText("approval.off")).toMatch(/Settings › Voice/);
    expect(noteText("approval.not_held")).toMatch(/hold Talk/);
  });

  it("Talk tells the controller while it is held, by pointer and by key", () => {
    cleanup();
    const held: boolean[] = [];
    let spoke = 0;
    render(<ConversationToggle on note={null} onToggle={() => {}} onSpeak={() => spoke++} onHold={(h) => held.push(h)} />);
    const talk = screen.getByRole("button", { name: "Talk" });
    // Pressing opens the mic and holds; the click that follows a pointer press opens nothing twice.
    fireEvent.pointerDown(talk);
    expect([held, spoke]).toEqual([[true], 1]);
    fireEvent.pointerUp(talk);
    fireEvent.click(talk, { detail: 1 });
    expect([held, spoke]).toEqual([[true, false], 1]);
    fireEvent.keyDown(talk, { key: " " });
    fireEvent.keyDown(talk, { key: " ", repeat: true });
    fireEvent.keyUp(talk, { key: " " });
    expect([held, spoke]).toEqual([[true, false, true, false], 2]);
    // A click without a press (assistive technology) still opens the mic.
    fireEvent.click(talk);
    expect(spoke).toBe(3);
    fireEvent.pointerDown(talk);
    fireEvent.pointerLeave(talk);
    fireEvent.blur(talk);
    expect(held.at(-1)).toBe(false);
  });
});

describe("2.6 in the window: voice to other sessions", () => {
  const CODES = [
    "send.off", "send.no_text", "send.unknown", "send.ambiguous", "send.announced", "send.quiet", "send.cancelled",
    "send.target_gone", "send.sent", "send.typed", "send.queued", "send.failed", "send.unsupported", "send.unspoken",
  ];

  it("every send note has its own sentence in English and German", () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      const generic = noteText("no.such.code");
      for (const code of CODES) expect(noteText(code, { name: "Beta", text: "x", words: "1", names: "A, B", reason: "r" }), `${lang} ${code}`).not.toBe(generic);
    }
  });

  it("the note shows the target and the text that would be sent, and the CLI's reason", () => {
    setLangForTests("en");
    expect(noteText("send.announced", { name: "Beta", text: "run the tests", words: "3" })).toBe("Send to Beta: “run the tests”. Say yes to send it.");
    expect(noteText("send.off")).toMatch(/Settings › Voice/);
    expect(noteText("send.failed", { name: "Gamma", reason: "Gamma has a draft." })).toBe("Could not send to Gamma: Gamma has a draft.");
    expect(noteText("send.typed", { name: "Gamma" })).toMatch(/press Enter there/);
    setLangForTests("de");
    expect(noteText("send.announced", { name: "Beta", text: "mach weiter", words: "2" })).toBe("An Beta senden: „mach weiter“. Sag ja, um es zu senden.");
  });
});
