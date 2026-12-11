import { afterEach, describe, expect, it, vi } from "vitest";
import { createHub } from "./hub.js";
import { createConversation, lineOf, pageHidden, SLEEP_GAP_MS, provideWindowSessions, statusSession, windowSessions, type OpenChat } from "./conversation-store.js";
import type { StatusSession } from "../../../src/voice/conversation.js";
import type { VoiceEvent, VoiceLang } from "./protocol.js";
import { CliLacksCommand, type VoiceSendResult, type VoiceSettings, type VoiceStartResult } from "../ipc.js";

// Noon, local time: quiet hours are read in local time.
const NOON = new Date(2026, 0, 5, 12, 0, 0).getTime();

function fakeEar() {
  const ear = {
    sink: null as ((e: VoiceEvent) => void) | null,
    start: vi.fn(async (cb: (e: VoiceEvent) => void) => {
      ear.sink = cb;
      cb({ v: 1, t: "voice.state", state: "off" });
      return { pid: 1, already: false, dropped: 0 };
    }),
    command: vi.fn(async (_c: unknown) => {}),
    line: (e: VoiceEvent) => ear.sink?.(e),
  };
  return ear;
}

function setup(o: { sessions?: () => readonly StatusSession[]; lang?: VoiceLang; quiet?: string | null; quietHours?: () => Promise<string | null>; start?: (x: unknown) => Promise<VoiceStartResult>; lockSignals?: (onLock: () => void) => () => void; voiceSettings?: () => Promise<VoiceSettings>; tone?: () => Promise<void>; send?: (key: string, text: string) => Promise<VoiceSendResult> } = {}) {
  const ear = fakeEar();
  const hub = createHub(ear);
  let now = NOON;
  const voiceStart = vi.fn(o.start ?? (async () => ({ status: "failed", reason: "unset" }) as VoiceStartResult));
  const voiceSend = vi.fn(o.send ?? (async (): Promise<VoiceSendResult> => ({ status: "delivered", via: "chat", reason: "" })));
  const c = createConversation({
    hub,
    voiceStart: voiceStart as never,
    voiceSend,
    quietHours: o.quietHours ?? (async () => o.quiet ?? null),
    now: () => now,
    lang: () => o.lang ?? "en",
    ...(o.lockSignals ? { lockSignals: o.lockSignals } : {}),
    ...(o.sessions ? { sessions: o.sessions } : {}),
    ...(o.voiceSettings ? { voiceSettings: o.voiceSettings } : {}),
    ...(o.tone ? { tone: o.tone } : {}),
  });
  made.push(c);
  const chat: OpenChat & { answer: ReturnType<typeof vi.fn>; interrupt: ReturnType<typeof vi.fn>; insert: ReturnType<typeof vi.fn>; approve: ReturnType<typeof vi.fn> } = {
    key: "claude/w/s1",
    name: "Alpha",
    answer: vi.fn(),
    interrupt: vi.fn(),
    insert: vi.fn(() => true),
    approve: vi.fn(async () => true),
  };
  const detach = c.attach(chat);
  const sayIds = () => ear.command.mock.calls.map((x) => x[0] as { cmd: string; id?: string }).filter((x) => x.cmd === "say").map((x) => x.id!);
  const says = () => ear.command.mock.calls.map((x) => x[0] as { cmd: string; text?: string }).filter((x) => x.cmd === "say").map((x) => x.text!);
  const cmds = (name: string) => ear.command.mock.calls.filter((x) => (x[0] as { cmd: string }).cmd === name);
  const final = (text: string) => {
    now += 100;
    ear.line({ v: 1, t: "voice.final", utt: `u${now}`, text, lang: o.lang ?? "en", engine: "t", start: now, reason: "silence" });
  };
  const advance = (ms: number) => (now += ms);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { ear, hub, c, chat, detach, says, sayIds, cmds, final, advance, flush, voiceStart, voiceSend, at: () => now };
}

const question = { t: "question.requested" as const, id: "q1", questions: [{ question: "Which database?", options: ["Postgres", "SQLite"] }] };

const made: { reset: () => void }[] = [];
afterEach(() => {
  for (const c of made.splice(0)) c.reset();
  vi.useRealTimers();
});

describe("the conversation controller over the real reducer and grammar", () => {
  it("3.2: outside conversation mode a question opens no mic and says nothing", async () => {
    const s = setup();
    s.c.line("claude/w/s1", question);
    s.c.line("claude/w/s1", { t: "approval.requested", id: "a1", tool: "Bash" });
    s.c.line("claude/w/s1", { t: "turn.end", ok: true });
    s.c.speak("claude/w/s1");
    await s.flush();
    expect(s.ear.start).not.toHaveBeenCalled();
    expect(s.ear.command).not.toHaveBeenCalled();
  });

  it("a question still open when the mode turns on again is read out once quiet hours are known, outside them", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", question);
    s.c.setMode("claude/w/s1", "Alpha", false);
    await s.flush();
    const before = s.says().filter((x) => x.startsWith("Question in")).length;
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    await s.flush();
    expect(s.says().filter((x) => x.startsWith("Question in")).length).toBe(before + 1);
  });

  it("the mode does not speak before quiet hours are known, and a failed query keeps it silent with a note", async () => {
    let fail!: (e: unknown) => void;
    const s = setup({ quietHours: () => new Promise<string | null>((_, rej) => (fail = rej)) });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", question);
    expect(s.says()).toEqual([]);
    fail(new Error("x"));
    await s.flush();
    await s.flush();
    expect(s.says()).toEqual([]);
    expect(s.c.snapshot().note?.code).toBe("quiet.unknown");
  });

  it("a pending turn-on survives another chat turning off, and a chat forgotten meanwhile never turns on", async () => {
    let answer!: (w: string | null) => void;
    const s = setup({ quietHours: () => new Promise<string | null>((r) => (answer = r)) });
    s.c.setMode("claude/w/s1", "Alpha", true);
    s.c.setMode("claude/w/s2", "Beta", false);
    answer(null);
    await s.flush();
    expect(s.c.isOn("claude/w/s1")).toBe(true);
    s.c.setMode("claude/w/s3", "Gamma", true);
    s.c.forget("claude/w/s3");
    answer(null);
    await s.flush();
    expect(s.c.isOn("claude/w/s3")).toBe(false);
  });

  it("3.3: in conversation mode exactly one announcement with numbered options, none after it was answered on screen", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    expect(s.ear.start).toHaveBeenCalledTimes(1);
    // The ear speaks sentence by sentence: one announcement is one run of say lines, opened by "Question in".
    const announcements = () => s.says().filter((x) => x.startsWith("Question in"));
    s.c.line("claude/w/s1", question);
    const once = s.says().length;
    s.c.line("claude/w/s1", question);
    expect(s.says()).toHaveLength(once);
    expect(announcements()).toHaveLength(1);
    expect(s.says().join(" ")).toContain("1: Postgres");
    expect(s.says().join(" ")).toContain("2: SQLite");
    const q2 = { ...question, id: "q2" };
    s.c.line("claude/w/s1", { t: "question.resolved", id: "q2", answers: {} });
    s.c.line("claude/w/s1", q2);
    expect(s.says()).toHaveLength(once);
  });

  it("3.4: its own replayed announcement heard back yields no answer", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", question);
    s.c.speak("claude/w/s1");
    s.final(s.says().join(" "));
    expect(s.chat.answer).not.toHaveBeenCalled();
    expect(s.chat.insert).not.toHaveBeenCalled();
  });

  for (const spoken of ["die zweite", "zwei", "SQLite"]) {
    it(`3.5: "${spoken}" answers the same option through the open chat's bridge`, async () => {
      const s = setup({ lang: "de" });
      s.c.setMode("claude/w/s1", "Alpha", true);
      await s.flush();
      s.c.line("claude/w/s1", question);
      s.c.speak("claude/w/s1");
      expect(s.cmds("listen")).toEqual([[{ cmd: "listen", lang: "de" }]]);
      s.final(spoken);
      expect(s.chat.answer).toHaveBeenCalledTimes(1);
      expect(s.chat.answer).toHaveBeenCalledWith("q1", { "Which database?": "SQLite" });
    });
  }

  it("3.5: an answer to a question settled on screen meanwhile is refused", async () => {
    const s = setup({ lang: "de" });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", question);
    s.c.speak("claude/w/s1");
    s.c.line("claude/w/s1", { t: "question.resolved", id: "q1", answers: { "Which database?": "Postgres" } });
    s.final("zwei");
    expect(s.chat.answer).not.toHaveBeenCalled();
    expect(s.c.snapshot().note).toEqual({ session: "claude/w/s1", code: "answer.settled" });
  });

  it('3.6: "stopp" only hushes; "brich ab" asks, and only "ja" interrupts, once', async () => {
    const s = setup({ lang: "de" });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", question);
    s.c.speak("claude/w/s1");
    s.final("stopp");
    expect(s.cmds("hush")).toHaveLength(1);
    expect(s.chat.interrupt).not.toHaveBeenCalled();
    s.c.speak("claude/w/s1");
    const before = s.says().length;
    s.final("brich ab");
    expect(s.says().length).toBeGreaterThan(before);
    expect(s.says().slice(before).join(" ")).toContain("Alpha");
    expect(s.chat.interrupt).not.toHaveBeenCalled();
    // The ear reports the confirmation question as spoken; only then does a yes count.
    for (const id of s.sayIds().slice(before)) s.ear.line({ v: 1, t: "voice.said", id });
    s.advance(1000);
    s.c.speak("claude/w/s1");
    s.final("ja");
    expect(s.chat.interrupt).toHaveBeenCalledTimes(1);
  });

  it("3.9: a failed turn is announced as failed, a good one as done", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", { t: "turn.end", ok: false });
    s.c.line("claude/w/s1", { t: "turn.end", ok: true });
    expect(s.says()).toEqual(["Alpha failed.", "Alpha is done."]);
  });

  it("3.1: in quiet hours nothing is said", async () => {
    const s = setup({ quiet: "11:00-13:00" });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", question);
    s.c.line("claude/w/s1", { t: "turn.end", ok: false });
    expect(s.says()).toEqual([]);
  });

  it("3.1: nothing is said before the quiet-hours window is known; once known (none), speech follows", async () => {
    let answer: (w: string | null) => void = () => {};
    const s = setup({ quietHours: () => new Promise((r) => (answer = r)) });
    s.c.setMode("claude/w/s1", "Alpha", true);
    s.c.line("claude/w/s1", { t: "turn.end", ok: true });
    s.c.line("claude/w/s1", question);
    expect(s.says()).toEqual([]);
    answer(null);
    await s.flush();
    s.c.line("claude/w/s1", { t: "turn.end", ok: false });
    expect(s.says()).toEqual(["Alpha failed."]);
  });

  it("3.1: a quiet-hours query that fails means silent, with a visible note, never unrestricted", async () => {
    const s = setup({ quietHours: () => Promise.reject(new Error("settings unreadable")) });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    expect(s.c.snapshot().note).toEqual({ session: "claude/w/s1", code: "quiet.unknown" });
    s.c.line("claude/w/s1", question);
    s.c.line("claude/w/s1", { t: "turn.end", ok: false });
    expect(s.says()).toEqual([]);
  });

  it("3.1: a code block in a question is never in a spoken text on a speaker", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", { t: "question.requested", id: "q9", questions: [{ question: "Run this?\n```sh\nrm -rf build\n```", options: ["Yes", "No"] }] });
    expect(s.says().length).toBeGreaterThan(0);
    for (const text of s.says()) expect(text).not.toContain("rm -rf");
  });

  it("dictation goes to the open chat's composer, insert only; nothing is answered or interrupted", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    s.final("please also update the readme");
    // Where the words came from goes with them, so a send from the composer is labelled as voice.
    expect(s.chat.insert).toHaveBeenCalledWith("please also update the readme", { start: s.at(), engine: "t" });
    expect(s.chat.answer).not.toHaveBeenCalled();
    expect(s.chat.interrupt).not.toHaveBeenCalled();
  });

  it("an approval is never answered by voice", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", { t: "approval.requested", id: "a1", tool: "Bash" });
    s.c.speak("claude/w/s1");
    s.final("allow");
    expect(s.chat.answer).not.toHaveBeenCalled();
    expect(s.chat.insert).not.toHaveBeenCalled();
    expect(s.chat.approve).not.toHaveBeenCalled();
    // Off is the default (OQ-V3): the person learns why nothing changed.
    expect(s.c.snapshot().note?.code).toBe("approval.off");
  });

  it("an answer for a chat that is not the open one only leaves a note", async () => {
    const s = setup({ lang: "de" });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", question);
    s.c.speak("claude/w/s1");
    s.detach();
    s.final("zwei");
    expect(s.chat.answer).not.toHaveBeenCalled();
    expect(s.c.snapshot().note?.code).toBe("voice.not_open");
  });

  it("way out: turning the mode off stops the ticks and the subscription", async () => {
    vi.useFakeTimers();
    const s = setup();
    const ticks = vi.spyOn(s.c, "dispatch");
    s.c.setMode("claude/w/s1", "Alpha", true);
    await vi.advanceTimersByTimeAsync(1000);
    const during = ticks.mock.calls.filter((x) => (x[0] as { t: string }).t === "tick").length;
    expect(during).toBeGreaterThanOrEqual(3);
    s.c.setMode("claude/w/s1", "Alpha", false);
    ticks.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ticks.mock.calls.filter((x) => (x[0] as { t: string }).t === "tick")).toEqual([]);
    expect(s.c.isOn("claude/w/s1")).toBe(false);
  });

  it("2.7: a start by voice is announced, starts only on yes with the token after the announcement was heard, and the receipt is the success text", async () => {
    const results: VoiceStartResult[] = [
      { status: "announced", token: "tok-1", project: { id: "p1", name: "web" }, folder: "/w/web", agent: "claude", account: "work" },
      { status: "started", key: "claude/work/new1", project: { id: "p1", name: "web" } },
    ];
    const s = setup({ start: async () => results.shift()! });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    s.final("start a session in web: fix the tests");
    await s.flush();
    expect(s.voiceStart).toHaveBeenCalledTimes(1);
    expect(s.voiceStart.mock.calls[0]![0]).toMatchObject({ project: "web", prompt: "fix the tests" });
    // The window shows what would start, so "yes" is never given to something unseen (the folder is not spoken on a speaker).
    expect(s.c.snapshot().note).toEqual({
      session: "claude/w/s1",
      code: "start.announced",
      start: { agent: "claude", project: "web", folder: "/w/web", account: "work" },
    });
    const announced = s.sayIds();
    expect(announced.length).toBeGreaterThan(0);
    // The ear reports the announcement as spoken; only then is it confirmable.
    for (const id of announced) s.ear.line({ v: 1, t: "voice.said", id });
    s.advance(1000);
    s.c.speak("claude/w/s1");
    s.final("yes");
    await s.flush();
    expect(s.voiceStart).toHaveBeenCalledTimes(2);
    expect(s.voiceStart.mock.calls[1]![0]).toMatchObject({ confirm: "tok-1" });
    expect(s.says().at(-1)).toBe("Started web.");
    expect(s.c.snapshot().note?.code).toBe("start.started");
    expect(s.c.snapshot().note?.start).toBeUndefined();
  });

  it("a voice.error from the ear reaches the reducer, not only finals and saids", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    const seen = vi.spyOn(s.c, "dispatch");
    s.ear.line({ v: 1, t: "voice.error", code: "io", message: "speaker gone" });
    expect(seen).toHaveBeenCalledWith({ t: "ear", at: s.at(), ev: { v: 1, t: "voice.error", code: "io", message: "speaker gone" } });
  });

  it("a listen the hub refuses because dictation is recording leaves a visible note instead of nothing", async () => {
    const s = setup();
    s.ear.command.mockImplementation(async (c: unknown) => {
      if ((c as { cmd: string }).cmd === "listen") throw new Error("voice_in_use");
    });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    await s.flush();
    expect(s.c.snapshot().note).toEqual({ session: "claude/w/s1", code: "voice.busy" });
  });

  it("2.7: a start that fails is spoken as a failure", async () => {
    const s = setup({ start: async () => Promise.reject(new Error("cli gone")) });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    s.final("start a session in web: fix the tests");
    await s.flush();
    await s.flush();
    expect(s.c.snapshot().note?.code).toMatch(/^start\.(failed|refused)$/);
  });
});

describe("overlapping starts", () => {
  it("A then B: A's late announcement never becomes confirmable for B; each result carries its own effect's rid", async () => {
    const waiting: ((r: VoiceStartResult) => void)[] = [];
    const s = setup({ start: () => new Promise<VoiceStartResult>((r) => waiting.push(r)) });
    const seen = vi.spyOn(s.c, "dispatch");
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    s.final("start a session in web: fix the tests");
    s.c.speak("claude/w/s1");
    s.final("start a session in api: run the linter");
    expect(waiting).toHaveLength(2);
    // A answers after B was asked: it is shown, but never confirmable for B.
    waiting[0]!({ status: "announced", token: "tok-A", project: { id: "p1", name: "web" }, folder: "/w/web", agent: "claude", account: "work" });
    await s.flush();
    for (const id of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id });
    expect(s.c.snapshot().state.sessions["claude/w/s1"]?.pendingStart ?? null).toBeNull();
    // B's own answer is.
    waiting[1]!({ status: "announced", token: "tok-B", project: { id: "p2", name: "api" }, folder: "/w/api", agent: "claude", account: "work" });
    await s.flush();
    for (const id of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id });
    expect(s.c.snapshot().state.sessions["claude/w/s1"]?.pendingStart?.token).toBe("tok-B");
    s.advance(1000);
    s.c.speak("claude/w/s1");
    s.final("yes");
    await s.flush();
    const confirms = s.voiceStart.mock.calls.map((x) => (x[0] as { confirm?: string }).confirm).filter(Boolean);
    expect(confirms).toEqual(["tok-B"]);
    const rids = (seen.mock.calls.map((x) => x[0]).filter((e) => e.t === "start.result") as { rid: string }[]).map((e) => e.rid);
    expect(rids.slice(0, 2)).toHaveLength(2);
    expect(rids[0]).not.toBe(rids[1]);
  });
});

describe("a locked or hidden window ends conversation mode", () => {
  const announced: VoiceStartResult = { status: "announced", token: "tok-1", project: { id: "p1", name: "web" }, folder: "/w/web", agent: "claude", account: "work" };
  const hide = (hidden: boolean) => Object.defineProperty(document, "visibilityState", { value: hidden ? "hidden" : "visible", configurable: true });
  afterEach(() => hide(false));

  it("a hidden document drops a start waiting for yes, and a later yes starts nothing", async () => {
    const s = setup({ start: async () => announced, lockSignals: pageHidden(document, window) });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    s.final("start a session in web: fix the tests");
    await s.flush();
    await s.flush();
    for (const id of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id });
    expect(s.c.snapshot().state.sessions["claude/w/s1"]?.pendingStart?.heard).toBe(true);
    hide(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(s.c.isOn("claude/w/s1")).toBe(false);
    expect(s.c.snapshot().state.sessions["claude/w/s1"]?.pendingStart ?? null).toBeNull();
    hide(false);
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    s.final("yes");
    await s.flush();
    expect(s.voiceStart).toHaveBeenCalledTimes(1);
  });

  it("a visible document and a page that stays keep the mode; pagehide ends it", async () => {
    const s = setup({ lockSignals: pageHidden(document, window) });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(s.c.isOn("claude/w/s1")).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    expect(s.c.isOn("claude/w/s1")).toBe(false);
  });

  it("way out: the lock watch exists only while a session is in conversation mode, once", async () => {
    const offs: number[] = [];
    let ons = 0;
    const s = setup({ lockSignals: () => (ons++, () => void offs.push(ons)) });
    s.c.setMode("claude/w/s1", "Alpha", true);
    s.c.setMode("claude/w/s2", "Beta", true);
    await s.flush();
    expect(ons).toBe(1);
    s.c.setMode("claude/w/s1", "Alpha", false);
    expect(offs).toEqual([]);
    s.c.setMode("claude/w/s2", "Beta", false);
    expect(offs).toEqual([1]);
  });
});

describe("Talk with an ear that died", () => {
  it("starts the ear again and listens, after the ear exited and the next command found it not running", async () => {
    const s = setup();
    let dead = false;
    s.ear.start.mockImplementation(async (cb: (e: VoiceEvent) => void) => {
      dead = false;
      s.ear.sink = cb;
      return { pid: 2, already: false, dropped: 0 };
    });
    s.ear.command.mockImplementation(async () => {
      if (dead) throw new Error("voice_not_running");
    });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    expect(s.ear.start).toHaveBeenCalledTimes(1);
    // The ear exits without a line the hub would read as fatal.
    dead = true;
    s.c.speak("claude/w/s1");
    await s.flush();
    await s.flush();
    expect(s.ear.start).toHaveBeenCalledTimes(2);
    const listens = s.cmds("listen");
    expect(listens.length).toBeGreaterThanOrEqual(1);
    expect(s.c.snapshot().note?.code).not.toBe("ear.unavailable");
    expect(s.hub.listenOwner()).toBe("conversation");
    s.final("please also update the readme");
    expect(s.chat.insert).toHaveBeenCalledWith("please also update the readme", expect.anything());
  });

  it("starts the ear first when a fatal ear error dropped it", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.ear.line({ v: 1, t: "voice.error", code: "io", message: "ear gone" });
    s.c.speak("claude/w/s1");
    await s.flush();
    expect(s.ear.start).toHaveBeenCalledTimes(2);
  });

  it("an ear that cannot start again says so", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.ear.start.mockImplementation(async () => Promise.reject(new Error("voice_unavailable")));
    s.ear.command.mockImplementation(async () => Promise.reject(new Error("voice_not_running")));
    s.c.speak("claude/w/s1");
    await s.flush();
    await s.flush();
    expect(s.c.snapshot().note).toEqual({ session: "claude/w/s1", code: "ear.unavailable" });
  });
});

describe("status and later (D5, AC9): answered in the window, never by a model or the agent", () => {
  const LIST: StatusSession[] = [
    { key: "claude/w/s1", name: "Alpha refactor", state: "working" },
    { key: "claude/w/s2", name: "Beta billing", state: "working" },
    { key: "claude/w/s3", name: "Gamma docs", state: "waiting" },
  ];
  const untouched = (s: ReturnType<typeof setup>) => {
    expect(s.chat.answer).not.toHaveBeenCalled();
    expect(s.chat.interrupt).not.toHaveBeenCalled();
    expect(s.chat.insert).not.toHaveBeenCalled();
    expect(s.voiceStart).not.toHaveBeenCalled();
  };

  it("on a speaker a status question speaks numbers only; the names are a note in the window", async () => {
    const read = vi.fn(() => LIST);
    const s = setup({ sessions: read });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    const listens = s.cmds("listen").length;
    const before = s.says().length;
    s.final("what's running");
    const said = s.says().slice(before).join(" ");
    expect(said).toMatch(/2 sessions are running, one is waiting for you/);
    for (const x of LIST) expect(said).not.toContain(x.name);
    expect(read).toHaveBeenCalled();
    expect(s.cmds("listen")).toHaveLength(listens);
    expect(s.c.snapshot().note).toEqual({ session: "claude/w/s1", code: "status.summary", params: { running: "Alpha refactor, Beta billing", waiting: "Gamma docs" } });
    untouched(s);
  });

  it("de: a named status with two similar names asks which one, names on screen only", async () => {
    const s = setup({ lang: "de", sessions: () => [
      { key: "a", name: "Web login", state: "working" },
      { key: "b", name: "Web logout", state: "idle" },
    ] });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    const before = s.says().length;
    s.final("status von web");
    expect(s.says().slice(before).join(" ")).toMatch(/Frag noch einmal/);
    expect(s.says().slice(before).join(" ")).not.toContain("Web login");
    expect(s.c.snapshot().note).toEqual({ session: "claude/w/s1", code: "status.ambiguous", params: { names: "Web login, Web logout" } });
    untouched(s);
  });

  it("D8: outside conversation mode a status question reads nothing and says nothing", async () => {
    const read = vi.fn(() => LIST);
    const s = setup({ sessions: read });
    s.c.speak("claude/w/s1");
    s.final("what's running");
    await s.flush();
    expect(read).not.toHaveBeenCalled();
    expect(s.ear.command).not.toHaveBeenCalled();
    untouched(s);
  });

  it("later sets the open question aside without answering it, and it is not read out again", async () => {
    const s = setup({ lang: "de" });
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.line("claude/w/s1", question);
    s.c.speak("claude/w/s1");
    s.final("später");
    expect(s.c.snapshot().note).toEqual({ session: "claude/w/s1", code: "later.kept" });
    const before = s.says().length;
    s.c.line("claude/w/s1", question);
    s.c.setMode("claude/w/s1", "Alpha", false);
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    await s.flush();
    expect(s.says().slice(before).some((x) => x.startsWith("Frage in"))).toBe(false);
    untouched(s);
  });

  it("later with nothing open says that nothing is waiting", async () => {
    const s = setup();
    s.c.setMode("claude/w/s1", "Alpha", true);
    await s.flush();
    s.c.speak("claude/w/s1");
    const before = s.says().length;
    s.final("later");
    expect(s.says().slice(before).join(" ")).toMatch(/No question here waits for a spoken answer/);
    expect(s.c.snapshot().note).toEqual({ session: "claude/w/s1", code: "later.none" });
    untouched(s);
  });

  it("the window's session list: a row waiting for the person counts as waiting; the source has a way out", () => {
    expect(statusSession({ key: "a", title: "A", state: "needs-you", needsYou: false })).toEqual({ key: "a", name: "A", state: "waiting" });
    expect(statusSession({ key: "b", title: "B", state: "idle", needsYou: true })).toEqual({ key: "b", name: "B", state: "waiting" });
    expect(statusSession({ key: "c", title: "C", state: "working", needsYou: false })).toEqual({ key: "c", name: "C", state: "working" });
    expect(statusSession({ key: "d", title: "D", state: "done", needsYou: false })).toEqual({ key: "d", name: "D", state: "idle" });
    // Working and needing the person at once: it is running and it is waiting.
    expect(statusSession({ key: "e", title: "E", state: "working", needsYou: true })).toEqual({ key: "e", name: "E", state: "working", needsYou: true });
    const off = provideWindowSessions(() => LIST);
    expect(windowSessions()).toBe(LIST);
    off();
    expect(windowSessions()).toEqual([]);
  });
});

describe("lineOf", () => {
  it("maps the session events the reducer reads and nothing else", () => {
    expect(lineOf({ t: "turn.end", ok: false, durationMs: 3, costUsd: null })).toEqual({ t: "turn.end", ok: false, durationMs: 3, costUsd: null });
    expect(lineOf({ t: "approval.requested", id: "a", tool: "Bash", summary: "ls", input: {} })).toEqual({ t: "approval.requested", id: "a", tool: "Bash", summary: "ls" });
    expect(lineOf({ t: "approval.resolved", id: "a", decision: "allow" })).toEqual({ t: "approval.resolved", id: "a", decision: "allow" });
    expect(lineOf({ t: "error", message: "x" })).toEqual({ t: "error", message: "x" });
    expect(lineOf({ t: "turn", id: "t1", at: null })).toEqual({ t: "turn", id: "t1" });
    expect(lineOf({ t: "thinking", id: "x" })).toBeNull();
  });
});

describe("3.7 approvals by voice and OQ-V6 self-open, over the voice settings", () => {
  const K = "claude/w/s1";
  const S = (o: Partial<VoiceSettings>): VoiceSettings => ({ approvals: "off", hint: false, selfOpen: false, sendOthers: false, ...o });
  const approval = (id = "a1") => ({ t: "approval.requested" as const, id, tool: "Bash" });

  async function on(s: ReturnType<typeof setup>) {
    s.c.setMode(K, "Alpha", true);
    await s.flush();
    await s.flush();
  }
  /** The approval is read out and heard to its last sentence. */
  async function heard(s: ReturnType<typeof setup>, id = "a1") {
    const before = s.sayIds().length;
    s.c.line(K, approval(id));
    await s.flush();
    for (const x of s.sayIds().slice(before)) s.ear.line({ v: 1, t: "voice.said", id: x });
  }

  it("threat (e): a window with no settings reader, or one that fails, treats every setting as off", async () => {
    for (const voiceSettings of [undefined, () => Promise.reject(new Error("no cli"))]) {
      const s = setup(voiceSettings ? { voiceSettings } : {});
      await on(s);
      await heard(s);
      s.c.hold(true);
      s.c.speak(K);
      s.final("allow");
      expect(s.chat.approve).not.toHaveBeenCalled();
      expect(s.c.snapshot().note?.code).toBe("approval.off");
    }
  });

  it("allowed: allow once through the open chat's bridge, bound to the approval read out", async () => {
    const s = setup({ voiceSettings: async () => S({ approvals: "allowed" }) });
    await on(s);
    await heard(s, "a9");
    s.c.speak(K);
    s.final("allow");
    expect(s.chat.approve).toHaveBeenCalledTimes(1);
    expect(s.chat.approve).toHaveBeenCalledWith("a9");
    await s.flush();
    expect(s.c.snapshot().note?.code).not.toBe("approval.allowed");
    expect(s.says().join(" ")).not.toMatch(/Allowed once/);
    // The bridge applied it: only now is it confirmed.
    s.c.line(K, { t: "approval.resolved", id: "a9", decision: "allow" });
    expect(s.c.snapshot().note?.code).toBe("approval.allowed");
    expect(s.says().join(" ")).toMatch(/Allowed once/);
  });

  it("allowed: a command the bridge did not take is said as not applied, and the approval stays open", async () => {
    const s = setup({ voiceSettings: async () => S({ approvals: "allowed" }) });
    s.chat.approve.mockImplementation(async () => false);
    await on(s);
    await heard(s, "a9");
    s.c.speak(K);
    s.final("allow");
    await s.flush();
    expect(s.c.snapshot().note?.code).toBe("approval.not_applied");
    expect(s.says().join(" ")).not.toMatch(/Allowed once/);
    expect(s.c.snapshot().state.sessions[K]?.approvals).toEqual(["a9"]);
  });

  it("key-held: only while Talk is held when the words arrive", async () => {
    const s = setup({ voiceSettings: async () => S({ approvals: "key-held" }) });
    await on(s);
    await heard(s);
    s.c.speak(K);
    s.final("allow");
    expect(s.chat.approve).not.toHaveBeenCalled();
    expect(s.c.snapshot().note?.code).toBe("approval.not_held");
    s.c.hold(true);
    s.c.speak(K);
    s.final("allow");
    s.c.hold(false);
    expect(s.chat.approve).toHaveBeenCalledWith("a1");
  });

  it("the setting is read fresh: a change counts from the next approval on", async () => {
    let now: VoiceSettings = S({ approvals: "allowed" });
    const s = setup({ voiceSettings: async () => now });
    await on(s);
    now = S({ approvals: "off" });
    await heard(s);
    await s.flush();
    s.c.speak(K);
    s.final("allow");
    expect(s.chat.approve).not.toHaveBeenCalled();
    expect(s.c.snapshot().note?.code).toBe("approval.off");
  });

  it("a change made in Settings › Voice reaches the controller at once", async () => {
    const s = setup({ voiceSettings: async () => S({}) });
    await on(s);
    s.c.voiceSettings(S({ approvals: "allowed" }));
    await heard(s);
    s.c.voiceSettings(S({ approvals: "allowed" }));
    s.c.speak(K);
    s.final("allow");
    expect(s.chat.approve).toHaveBeenCalledWith("a1");
  });

  it("an approval for a chat that is not the open one is never carried out", async () => {
    const s = setup({ voiceSettings: async () => S({ approvals: "allowed" }) });
    await on(s);
    await heard(s);
    s.detach();
    s.c.speak(K);
    s.final("allow");
    expect(s.chat.approve).not.toHaveBeenCalled();
    expect(s.c.snapshot().note?.code).toBe("voice.not_open");
  });

  it("OQ-V6 off (default): a read-out question opens no mic and plays no tone", async () => {
    const tone = vi.fn(async () => {});
    const s = setup({ voiceSettings: async () => S({}), tone });
    await on(s);
    s.c.line(K, question);
    for (const x of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id: x });
    s.advance(2000);
    s.c.dispatch({ t: "tick", at: s.at() });
    expect(tone).not.toHaveBeenCalled();
    expect(s.cmds("listen")).toEqual([]);
  });

  it("OQ-V6 on: a tone, the mic opens by itself, and the first unanswered window ends the mode", async () => {
    const tone = vi.fn(async () => {});
    const s = setup({ voiceSettings: async () => S({ selfOpen: true }), tone });
    await on(s);
    s.c.line(K, question);
    for (const x of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id: x });
    s.advance(1000);
    s.c.dispatch({ t: "tick", at: s.at() });
    expect(tone).toHaveBeenCalledTimes(1);
    await s.flush();
    expect(s.cmds("listen").length).toBe(1);
    s.advance(8000);
    s.c.dispatch({ t: "tick", at: s.at() });
    s.final("");
    expect(s.c.isOn(K)).toBe(false);
    expect(s.c.snapshot().note?.code).toBe("mode.unanswered");
  });

  /** A question read out and heard with selfOpen on: the self-open is scheduled 1 s later. */
  async function scheduled(s: ReturnType<typeof setup>) {
    await on(s);
    s.c.line(K, question);
    for (const x of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id: x });
  }

  it("OQ-V6 on: the mic opens only once the tone played to its end; a tone that failed opens nothing, with one note", async () => {
    let played!: () => void;
    let failed!: (e: unknown) => void;
    const tones = [new Promise<void>((r) => (played = r)), new Promise<void>((_, rej) => (failed = rej))];
    const tone = vi.fn(() => tones.shift()!);
    const s = setup({ voiceSettings: async () => S({ selfOpen: true }), tone });
    await scheduled(s);
    s.advance(1000);
    s.c.dispatch({ t: "tick", at: s.at() });
    expect(tone).toHaveBeenCalledTimes(1);
    await s.flush();
    expect(s.cmds("listen")).toEqual([]);
    played();
    await s.flush();
    expect(s.cmds("listen").length).toBe(1);
    // The next question: its tone fails, so the mic stays closed and one note says why.
    s.final("two");
    s.c.line(K, { ...question, id: "q2" });
    for (const x of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id: x });
    s.advance(1000);
    s.c.dispatch({ t: "tick", at: s.at() });
    expect(tone).toHaveBeenCalledTimes(2);
    failed(new Error("no tone"));
    await s.flush();
    await s.flush();
    expect(s.cmds("listen").length).toBe(1);
    expect(s.c.snapshot().note?.code).toBe("selfopen.no_tone");
    expect(s.c.isOn(K)).toBe(true);
  });

  it("OQ-V6: turning selfOpen off in Settings › Voice cancels the scheduled self-open and stops a self-opened recording", async () => {
    const tone = vi.fn(async () => {});
    const s = setup({ voiceSettings: async () => S({ selfOpen: true }), tone });
    await scheduled(s);
    s.c.voiceSettings(S({ selfOpen: false }));
    s.advance(1000);
    s.c.dispatch({ t: "tick", at: s.at() });
    await s.flush();
    expect(tone).not.toHaveBeenCalled();
    expect(s.cmds("listen")).toEqual([]);
    // On again, and the next question opens the mic by itself; turning it off now cancels the recording.
    s.c.voiceSettings(S({ selfOpen: true }));
    s.c.line(K, { ...question, id: "q2" });
    for (const x of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id: x });
    s.advance(1000);
    s.c.dispatch({ t: "tick", at: s.at() });
    await s.flush();
    expect(s.cmds("listen").length).toBe(1);
    s.c.voiceSettings(S({ selfOpen: false }));
    await s.flush();
    expect(s.cmds("cancel").length).toBe(1);
    expect(s.c.snapshot().state.window).toBeNull();
  });

  it("a gap in the ticks longer than SLEEP_GAP_MS counts as sleep: the mode ends and a scheduled self-open never fires", async () => {
    vi.useFakeTimers();
    const tone = vi.fn(async () => {});
    const s = setup({ voiceSettings: async () => S({ selfOpen: true }), tone });
    s.c.setMode(K, "Alpha", true);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    s.c.line(K, question);
    for (const x of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id: x });
    // The computer slept: the wall clock moved on while no tick ran.
    s.advance(SLEEP_GAP_MS + 1000);
    await vi.advanceTimersByTimeAsync(250);
    expect(s.c.isOn(K)).toBe(false);
    expect(s.c.snapshot().note?.code).toBe("mode.locked");
    expect(tone).not.toHaveBeenCalled();
    expect(s.cmds("listen")).toEqual([]);
  });

  it("ticks that keep coming, however long the mode lasts, are no sleep", async () => {
    vi.useFakeTimers();
    const s = setup({ voiceSettings: async () => S({ selfOpen: true }) });
    s.c.setMode(K, "Alpha", true);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 200; i++) {
      s.advance(1000);
      await vi.advanceTimersByTimeAsync(250);
    }
    expect(s.c.isOn(K)).toBe(true);
  });
});

describe("2.6: voice to other running sessions, from the window", () => {
  const K = "claude/w/s1";
  const SET = (o: Partial<VoiceSettings>): VoiceSettings => ({ approvals: "off", hint: false, selfOpen: false, sendOthers: false, ...o });
  const rows: StatusSession[] = [
    { key: K, name: "Alpha", state: "idle" },
    { key: "claude/w/beta", name: "Beta", state: "working" },
    { key: "codex/w/gamma", name: "Gamma", state: "idle" },
    { key: "claude/w/web1", name: "Web App", state: "idle" },
    { key: "claude/w/web2", name: "Web Api", state: "idle" },
  ];

  async function on(s: ReturnType<typeof setup>) {
    s.c.setMode(K, "Alpha", true);
    await s.flush();
    await s.flush();
  }
  /** Every sentence queued so far was spoken to its end. */
  const heardAll = (s: ReturnType<typeof setup>) => {
    for (const id of s.sayIds()) s.ear.line({ v: 1, t: "voice.said", id });
  };

  it("off by default: nothing is sent and the note says where to turn it on", async () => {
    const s = setup({ sessions: () => rows });
    await on(s);
    s.c.speak(K);
    s.final("tell Beta: run the tests");
    await s.flush();
    expect(s.voiceSend).not.toHaveBeenCalled();
    expect(s.c.snapshot().note?.code).toBe("send.off");
  });

  it("on: the target is named first, the window shows target and text, and voice send runs once on a heard yes", async () => {
    const s = setup({ sessions: () => rows, voiceSettings: async () => SET({ sendOthers: true }) });
    await on(s);
    s.c.speak(K);
    s.final("tell Beta: run the tests again");
    await s.flush();
    expect(s.voiceSend).not.toHaveBeenCalled();
    expect(s.c.snapshot().note).toEqual({ session: K, code: "send.announced", params: { name: "Beta", text: "run the tests again", words: "4" } });
    expect(s.says().join(" ")).not.toMatch(/run the tests/);
    heardAll(s);
    s.advance(1000);
    s.c.speak(K);
    s.final("yes");
    await s.flush();
    expect(s.voiceSend).toHaveBeenCalledTimes(1);
    expect(s.voiceSend).toHaveBeenCalledWith("claude/w/beta", "run the tests again");
    expect(s.says().at(-1)).toBe("Sent to Beta.");
    expect(s.c.snapshot().note?.code).toBe("send.sent");
    // A replayed yes is no second send.
    s.c.speak(K);
    s.final("yes");
    await s.flush();
    expect(s.voiceSend).toHaveBeenCalledTimes(1);
  });

  it("a hosted session with a draft: the CLI's refusal is shown and spoken as could not send", async () => {
    const reason = "Gamma has a draft in its input line; send it or clear it there first.";
    const s = setup({ sessions: () => rows, voiceSettings: async () => SET({ sendOthers: true }), send: async () => ({ status: "refused", via: null, reason }) });
    await on(s);
    s.c.speak(K);
    s.final("tell Gamma: hello");
    await s.flush();
    heardAll(s);
    s.advance(1000);
    s.c.speak(K);
    s.final("yes");
    await s.flush();
    expect(s.says().slice(-2).join(" ")).toBe("Could not send to Gamma. The reason is on the screen.");
    expect(s.c.snapshot().note).toEqual({ session: K, code: "send.failed", params: { name: "Gamma", reason } });
  });

  it("a CLI without voice send, and a call that fails, are said as could not send", async () => {
    for (const [err, code] of [[new CliLacksCommand("voice send"), "send.unsupported"], [new Error("spawn failed"), "send.failed"]] as const) {
      const s = setup({ sessions: () => rows, voiceSettings: async () => SET({ sendOthers: true }), send: async () => Promise.reject(err) });
      await on(s);
      s.c.speak(K);
      s.final("tell Beta: hello");
      await s.flush();
      heardAll(s);
      s.advance(1000);
      s.c.speak(K);
      s.final("yes");
      await s.flush();
      expect(s.c.snapshot().note?.code).toBe(code);
      if (code === "send.failed") expect(s.c.snapshot().note?.params).toEqual({ name: "Beta", reason: "spawn failed" });
      expect(s.says().join(" ")).toMatch(/Could not send to Beta\. The reason is on the screen\./);
    }
  });

  it("names resolve against the window's listed sessions: two similar ones are a question, the open chat gets the composer", async () => {
    const s = setup({ sessions: () => rows, voiceSettings: async () => SET({ sendOthers: true }) });
    await on(s);
    s.c.speak(K);
    s.final("tell web: deploy");
    await s.flush();
    expect(s.c.snapshot().note?.code).toBe("send.ambiguous");
    expect(s.voiceSend).not.toHaveBeenCalled();
    s.c.speak(K);
    s.final("tell Alpha: fix the login");
    await s.flush();
    expect(s.chat.insert).toHaveBeenCalledWith("fix the login", expect.anything());
    expect(s.voiceSend).not.toHaveBeenCalled();
    s.c.speak(K);
    s.final("tell Kitchen: hi");
    await s.flush();
    expect(s.c.snapshot().note).toEqual({ session: K, code: "send.unknown", params: { name: "Kitchen" } });
  });

  it("the open chat resolves to itself even when the window lists no sessions", async () => {
    const s = setup({ voiceSettings: async () => SET({ sendOthers: true }) });
    await on(s);
    s.c.speak(K);
    s.final("tell Alpha: hi there");
    await s.flush();
    expect(s.chat.insert).toHaveBeenCalledWith("hi there", expect.anything());
  });

  it("review 5: sending turned off elsewhere, then Talk and yes before the fresh read returns: nothing is sent", async () => {
    let current = SET({ sendOthers: true });
    let release: (() => void) | null = null;
    const s = setup({
      sessions: () => rows,
      // Reads made after the change answer only when released: the yes arrives before that answer.
      voiceSettings: () => (current.sendOthers ? Promise.resolve(current) : new Promise<VoiceSettings>((r) => (release = () => r(current)))),
    });
    await on(s);
    s.c.speak(K);
    s.final("tell Beta: hello");
    await s.flush();
    heardAll(s);
    current = SET({ sendOthers: false });
    s.advance(1000);
    s.c.speak(K);
    s.final("yes");
    await s.flush();
    expect(s.voiceSend).not.toHaveBeenCalled();
    release!();
    await s.flush();
    await s.flush();
    expect(s.voiceSend).not.toHaveBeenCalled();
    expect(s.c.snapshot().note?.code).toBe("send.off");
  });

  it("review 5: a settings read that fails at the yes sends nothing", async () => {
    let fail = false;
    const s = setup({ sessions: () => rows, voiceSettings: () => (fail ? Promise.reject(new Error("no cli")) : Promise.resolve(SET({ sendOthers: true }))) });
    await on(s);
    s.c.speak(K);
    s.final("tell Beta: hello");
    await s.flush();
    heardAll(s);
    fail = true;
    s.advance(1000);
    s.c.speak(K);
    s.final("yes");
    await s.flush();
    await s.flush();
    expect(s.voiceSend).not.toHaveBeenCalled();
    expect(s.c.snapshot().note?.code).toBe("send.off");
  });

  it("Settings › Voice turning sending off drops a send that waits for its yes", async () => {
    const s = setup({ sessions: () => rows, voiceSettings: async () => SET({ sendOthers: true }) });
    await on(s);
    s.c.speak(K);
    s.final("tell Beta: hello");
    await s.flush();
    heardAll(s);
    s.c.voiceSettings(SET({ sendOthers: false }));
    expect(s.c.snapshot().note?.code).toBe("send.off");
    s.advance(1000);
    s.c.speak(K);
    s.final("yes");
    await s.flush();
    expect(s.voiceSend).not.toHaveBeenCalled();
  });
});
