import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { bridgeRestarted, ChatView } from "./chatview.js";
import type { Chat } from "./adapter/chats.js";
import type { AsEvent } from "./timeline.js";
import { createHub } from "../voice/hub.js";
import { createConversation } from "../voice/conversation-store.js";
import type { VoiceEvent } from "../voice/protocol.js";
import { setLangForTests } from "../i18n/index.js";

HTMLCanvasElement.prototype.getContext = () => null;

const KEY = "claude/w/s1";
const question = (id: string, q = "Which database?"): AsEvent => ({ t: "question.requested", id, questions: [{ question: q, options: ["Postgres", "SQLite"] }] }) as AsEvent;

function fakeEar() {
  const ear = {
    sinks: [] as ((e: VoiceEvent) => void)[],
    start: vi.fn(async (cb: (e: VoiceEvent) => void) => {
      ear.sinks = [cb];
      return { pid: 1, already: false, dropped: 0 };
    }),
    command: vi.fn(async (_c: unknown) => {}),
    line: (e: VoiceEvent) => act(() => ear.sinks.forEach((s) => s(e))),
  };
  return ear;
}

const made: { reset: () => void }[] = [];
function setup(o: { voiceStart?: (x: unknown) => Promise<unknown>; quietHours?: () => Promise<string | null> } = {}) {
  const ear = fakeEar();
  const c = createConversation({
    hub: createHub(ear),
    voiceStart: (o.voiceStart ?? vi.fn()) as never,
    quietHours: o.quietHours ?? (async () => null),
    now: () => Date.now(),
    lang: () => "en",
  });
  made.push(c);
  const said = () => ear.command.mock.calls.map((x) => x[0] as { cmd: string; text?: string }).filter((x) => x.cmd === "say").map((x) => x.text!);
  const cmds = (name: string) => ear.command.mock.calls.filter((x) => (x[0] as { cmd: string }).cmd === name);
  return { ear, c, said, cmds };
}

function chat(over: Partial<Chat> = {}): Chat {
  return {
    events: [],
    live: 0,
    status: "ready",
    error: null,
    queued: 0,
    mode: "default",
    session: { key: KEY, model: null, commands: [] },
    earlier: null,
    stale: new Set(),
    turnOpen: false,
    loadEarlier: vi.fn(async () => {}),
    allEvents: vi.fn(async () => []),
    send: vi.fn(),
    steer: vi.fn(),
    approve: vi.fn(),
    deny: vi.fn(),
    answer: vi.fn(),
    interrupt: vi.fn(),
    review: vi.fn(),
    setModel: vi.fn(),
    setMode: vi.fn(),
    close: vi.fn(),
    ...over,
  };
}

const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});
const toggle = () => screen.getByRole("button", { name: /^(Conversation mode for this session|Gesprächsmodus für diese Sitzung)$/ });

afterEach(() => {
  cleanup();
  for (const c of made.splice(0)) c.reset();
  setLangForTests("en");
});

describe("ChatView drives the conversation controller with its live lines", () => {
  it("a question from history (prepended) is never announced; one that arrives live is", async () => {
    const s = setup();
    const b = chat({ events: [question("h1", "Old one?")] });
    const r = render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    expect(s.said()).toEqual([]);
    // An earlier page goes in front: the live count does not move.
    const withEarlier = { ...b, events: [question("h0", "Older one?"), ...b.events] };
    r.rerender(<ChatView b={withEarlier} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    expect(s.said()).toEqual([]);
    const live = { ...withEarlier, events: [...withEarlier.events, question("l1")], live: 1 };
    r.rerender(<ChatView b={live} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    const text = s.said().join(" ");
    expect(text).toContain("Question in Alpha");
    expect(text).toContain("1: Postgres");
    expect(text).not.toContain("Old");
  });

  it("outside conversation mode a live question says nothing and opens no listen", async () => {
    const s = setup();
    const b = chat();
    const r = render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    r.rerender(<ChatView b={{ ...b, events: [question("l1")], live: 1 }} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    expect(s.ear.start).not.toHaveBeenCalled();
    expect(s.ear.command).not.toHaveBeenCalled();
  });

  it("a spoken answer reaches this chat's bridge bound to the live question", async () => {
    const s = setup();
    const b = chat();
    const r = render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    r.rerender(<ChatView b={{ ...b, events: [question("l1")], live: 1 }} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(screen.getByRole("button", { name: "Talk" }));
    s.ear.line({ v: 1, t: "voice.final", utt: "u1", text: "the second", lang: "en", engine: "t", start: 1, reason: "silence" });
    expect(b.answer).toHaveBeenCalledWith("l1", { "Which database?": "SQLite" });
    expect(b.send).not.toHaveBeenCalled();
  });

  it("dictation in conversation mode lands in the composer at the caret and nothing is sent", async () => {
    const s = setup();
    const b = chat();
    render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Talk" }));
    expect(s.cmds("listen")).toHaveLength(1);
    s.ear.line({ v: 1, t: "voice.final", utt: "u1", text: "please also update the readme", lang: "en", engine: "t", start: 1, reason: "silence" });
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("please also update the readme");
    expect(b.send).not.toHaveBeenCalled();
    expect(b.answer).not.toHaveBeenCalled();
  });

  it("the toggle shows its state and the latest note, in English and in German", async () => {
    const s = setup();
    const b = chat();
    const r = render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(toggle().textContent).toContain("Conversation off");
    expect(screen.queryByRole("button", { name: "Talk" })).toBeNull();
    fireEvent.click(toggle());
    await flush();
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(toggle().textContent).toContain("Conversation on");
    // The window runs without a self-opening mic (OQ-V6 undecided): the texts say the owner presses Talk.
    expect(screen.getByText("Conversation mode is on: questions are read aloud; press Talk to answer.")).toBeTruthy();
    expect(toggle().getAttribute("title")).toBe("Questions in this session are read aloud; press Talk to answer. Spoken words are never sent on their own");
    setLangForTests("de");
    r.rerender(<ChatView b={{ ...b }} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(toggle().textContent).toContain("Gespräch an");
    expect(screen.getByRole("button", { name: "Sprechen" })).toBeTruthy();
    expect(screen.getByText("Der Gesprächsmodus ist an: Fragen werden vorgelesen; drück Sprechen, um zu antworten.")).toBeTruthy();
    expect(toggle().getAttribute("title")).toBe("Fragen in dieser Sitzung werden vorgelesen; drück Sprechen, um zu antworten. Gesprochenes wird nie von selbst gesendet");
  });

  it("an announced start shows agent, project, folder and account in the window while it waits for yes, in English and German", async () => {
    const s = setup({ voiceStart: async () => ({ status: "announced", token: "t1", project: { id: "p1", name: "web" }, folder: "/w/web", agent: "claude", account: "work" }) });
    const r = render(<ChatView b={chat()} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Talk" }));
    s.ear.line({ v: 1, t: "voice.final", utt: "u1", text: "start a session in web: fix the tests", lang: "en", engine: "t", start: 1, reason: "silence" });
    await flush();
    const card = screen.getByRole("group", { name: "Session to start" });
    expect(card.textContent).toContain("Agent");
    expect(card.textContent).toContain("claude");
    expect(card.textContent).toContain("Project");
    expect(card.textContent).toContain("web");
    expect(card.textContent).toContain("Folder");
    expect(card.textContent).toContain("/w/web");
    expect(card.textContent).toContain("Account");
    expect(card.textContent).toContain("work");
    setLangForTests("de");
    r.rerender(<ChatView b={chat()} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    const de = screen.getByRole("group", { name: "Zu startende Sitzung" });
    expect(de.textContent).toContain("Ordner");
    expect(de.textContent).toContain("/w/web");
    expect(de.textContent).toContain("Konto");
  });

  it("a quiet-hours window that cannot be read leaves conversation mode silent and says so", async () => {
    const s = setup({ quietHours: () => Promise.reject(new Error("unreadable")) });
    render(<ChatView b={chat()} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    expect(screen.getByText("Quiet hours could not be read, so nothing is read aloud.")).toBeTruthy();
  });

  it("a Talk refused because dictation is recording says so", async () => {
    const s = setup();
    s.ear.command.mockImplementation(async (c: unknown) => {
      if ((c as { cmd: string }).cmd === "listen") throw new Error("voice_in_use");
    });
    render(<ChatView b={chat()} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Talk" }));
    await flush();
    expect(screen.getByText("The mic is busy with a dictation; finish it, then press Talk again.")).toBeTruthy();
  });

  it("the composer around the toggle speaks German in the German window, never inline English", () => {
    const s = setup();
    setLangForTests("de");
    render(<ChatView b={chat()} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    const box = screen.getByLabelText("Nachricht") as HTMLTextAreaElement;
    expect(box.placeholder).toBe("Nachricht — @ Dateien · / Befehle · Bilder ablegen");
    expect(screen.getByRole("button", { name: /Senden/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Stopp/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Anhängen/ })).toBeTruthy();
    expect(screen.getByText("Vor Änderungen fragen")).toBeTruthy();
    expect(screen.queryByText(/^(Send|Stop|Attach|Mode)$/)).toBeNull();
  });

  it("way out: closing the chat turns its mode off; no tick and no ear subscription remain", async () => {
    const s = setup();
    const ticks = vi.spyOn(s.c, "dispatch");
    const r = render(<ChatView b={chat()} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    await act(() => new Promise((res) => setTimeout(res, 300)));
    expect(ticks.mock.calls.some((x) => (x[0] as { t: string }).t === "tick")).toBe(true);
    r.unmount();
    expect(s.c.isOn(KEY)).toBe(false);
    ticks.mockClear();
    await act(() => new Promise((res) => setTimeout(res, 300)));
    expect(ticks.mock.calls.filter((x) => (x[0] as { t: string }).t === "tick")).toEqual([]);
    // Nobody hears the ear any more: a line reaching it moves nothing.
    s.ear.line({ v: 1, t: "voice.said", id: "c1" });
    expect(ticks).not.toHaveBeenCalled();
  });

  it("dictation from conversation mode, sent from the composer, goes out as a spoken turn", async () => {
    const s = setup();
    const b = chat();
    render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Talk" }));
    s.ear.line({ v: 1, t: "voice.final", utt: "u1", text: "please also update the readme", lang: "en", engine: "t", start: 1, reason: "silence" });
    expect(b.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Send/ }));
    expect(b.send).toHaveBeenCalledWith("please also update the readme", [], { mode: "voice", seen: false, start: 1, engine: "t" });
  });
});

describe("a question from a bridge that is gone is never announced again", () => {
  const OTHER = "claude/w/s2";
  const announcements = (s: ReturnType<typeof setup>) => s.said().filter((x) => x.startsWith("Question in"));
  // What turning the mode on would announce again (it is said once the quiet-hours window allows speech).
  const cached = (s: ReturnType<typeof setup>) => (s.c.snapshot().state.sessions[KEY]?.open ?? []).map((q) => q.id);

  it("the bridge restarts while the chat is shown: the mode ends, and turning it on again announces nothing", async () => {
    const s = setup();
    const b = chat();
    const r = render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    r.rerender(<ChatView b={{ ...b, events: [question("l1")], live: 1 }} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    expect(announcements(s)).toHaveLength(1);
    // The restarted bridge reads the question back as history: shown, never live.
    r.rerender(<ChatView b={{ ...b, events: [question("l1")], live: 0, stale: new Set(["l1"]) }} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    expect(s.c.isOn(KEY)).toBe(false);
    fireEvent.click(toggle());
    await flush();
    expect(s.c.isOn(KEY)).toBe(true);
    expect(cached(s)).toEqual([]);
    expect(announcements(s)).toHaveLength(1);
  });

  it("the chat's bridge closes while shown: its questions are forgotten", async () => {
    const s = setup();
    const b = chat();
    const r = render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    r.rerender(<ChatView b={{ ...b, events: [question("l1")], live: 1 }} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    r.rerender(<ChatView b={{ ...b, events: [question("l1")], live: 1, status: "closed" }} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    expect(s.c.isOn(KEY)).toBe(false);
    expect(s.c.snapshot().state.sessions[KEY]).toBeUndefined();
  });

  it("question, tab switched away, bridge restarts meanwhile, return and mode on: nothing is announced again", async () => {
    const s = setup();
    const b = chat();
    const r = render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    r.rerender(<ChatView b={{ ...b, events: [question("l1")], live: 1 }} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    expect(announcements(s)).toHaveLength(1);
    r.rerender(<ChatView b={chat({ session: { key: OTHER, model: null, commands: [] } })} sessionKey={OTHER} title="Beta" conversation={s.c} />);
    await flush();
    // Back on the first chat, whose bridge started again while it was not shown.
    r.rerender(<ChatView b={{ ...b, events: [question("l1")], live: 0, stale: new Set(["l1"]) }} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    fireEvent.click(toggle());
    await flush();
    expect(s.c.isOn(KEY)).toBe(true);
    expect(cached(s)).toEqual([]);
    expect(announcements(s)).toHaveLength(1);
  });

  it("question, tab switched away and back with the same bridge: the still-open question is announced again once", async () => {
    const s = setup();
    const b = chat();
    const live = { ...b, events: [question("l1")], live: 1 };
    const r = render(<ChatView b={b} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    fireEvent.click(toggle());
    await flush();
    r.rerender(<ChatView b={live} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    r.rerender(<ChatView b={chat({ session: { key: OTHER, model: null, commands: [] } })} sessionKey={OTHER} title="Beta" conversation={s.c} />);
    await flush();
    r.rerender(<ChatView b={live} sessionKey={KEY} title="Alpha" conversation={s.c} />);
    await flush();
    expect(announcements(s)).toHaveLength(1);
    fireEvent.click(toggle());
    await flush();
    expect(cached(s)).toEqual(["l1"]);
  });
});

describe("bridgeRestarted", () => {
  const a = question("a");
  const b2 = question("b");
  it("the same bridge: more live events after the last one seen, or an earlier page in front, is not a restart", () => {
    expect(bridgeRestarted({ live: 1, last: a }, [a], 1)).toBe(false);
    expect(bridgeRestarted({ live: 1, last: a }, [a, b2], 2)).toBe(false);
    expect(bridgeRestarted({ live: 1, last: a }, [question("h0"), a], 1)).toBe(false);
    expect(bridgeRestarted({ live: 0, last: null }, [question("h0")], 0)).toBe(false);
  });
  it("fewer live events, or the last one seen replaced by a new object, is a restart", () => {
    expect(bridgeRestarted({ live: 2, last: b2 }, [a], 1)).toBe(true);
    expect(bridgeRestarted({ live: 1, last: a }, [question("a")], 1)).toBe(true);
    expect(bridgeRestarted({ live: 1, last: a }, [question("a"), question("x"), question("y")], 3)).toBe(true);
  });
});
