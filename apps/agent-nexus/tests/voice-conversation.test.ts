import { test } from "node:test";
import assert from "node:assert/strict";
import {
  initialConversation,
  proseQuestion,
  step,
  type StartResult,
  type ConversationDeps,
  type ConversationEvent,
  type ConversationState,
  type Effect,
} from "../src/voice/conversation.js";

const T0 = 1_000_000;
const deps: ConversationDeps = {
  parse: (text) => {
    const t = text.trim().toLowerCase();
    if (t === "stopp" || t === "stop") return { kind: "hush" };
    if (t.startsWith("brich ") && t.endsWith(" ab")) return { kind: "interrupt", session: t.slice(6, -3), needsConfirm: true };
    if (t === "gespräch beenden") return { kind: "conversation", on: false };
    if (t === "status") return { kind: "status", scope: "running", session: null, callsModel: false };
    const st = /^start (\w+)(?: with (\w+))?(?::\s*(.*))?$/.exec(text.trim());
    if (st) return { kind: "start", project: st[1]!, agent: st[2] ?? null, prompt: st[3] ?? null };
    return { kind: "dictation", text };
  },
  select: (spoken, _lang, options) => {
    const t = spoken.trim().toLowerCase();
    const n = ({ eins: 1, zwei: 2, "die zweite": 2, one: 1, two: 2 } as Record<string, number>)[t];
    if (n && n <= options.length) return n - 1;
    const i = options.findIndex((o) => o.toLowerCase() === t);
    return i >= 0 ? i : null;
  },
  resolveTarget: (spoken) => (spoken === "alpha" ? { key: "s-alpha", name: "Alpha" } : null),
};

interface Run {
  s: ConversationState;
  out: Effect[];
}

function run(s: ConversationState, ...events: ConversationEvent[]): Run {
  const out: Effect[] = [];
  for (const e of events) {
    const r = step(s, e, deps);
    s = r.state;
    out.push(...r.effects);
    // The app plays a self-open's tone to its end at once (OQ-V6; the tone itself: voice-conversation-selfopen.test.ts).
    for (const fx of r.effects) {
      if (fx.kind !== "tone") continue;
      const d = step(s, { t: "tone.done", at: e.at, rid: fx.rid, ok: true }, deps);
      s = d.state;
      out.push(...d.effects);
    }
  }
  return { s, out };
}

const ear = (cmd: string, out: Effect[]) => out.filter((e) => e.kind === "ear" && e.cmd.cmd === cmd);
const says = (out: Effect[]) => out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd] : []));
const notes = (out: Effect[]) => out.filter((e) => e.kind === "note");
const lastSayId = (out: Effect[]) => says(out).at(-1)!.id;

const on = (s: ConversationState, session = "s1", at = T0): Run => run(s, { t: "mode", session, name: "Alpha", on: true, at });
const question = (id = "q1", at = T0 + 10): ConversationEvent => ({
  t: "line",
  session: "s1",
  at,
  line: { t: "question.requested", id, questions: [{ question: "Which database?", options: ["Postgres", "SQLite"] }] },
});
const final = (text: string, at: number): ConversationEvent => ({
  t: "ear",
  at,
  ev: { v: 1, t: "voice.final", utt: "u" + at, text, lang: "en", engine: "t", start: at, reason: "silence" },
});
const said = (id: string, at: number): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.said", id } });

function conv(extra: Partial<ReturnType<typeof initialConversation>["config"]> = {}) {
  return initialConversation({ lang: "en", output: "headphones", ...extra });
}

test("mode is visible state per session and switches on and off", () => {
  let r = on(conv());
  assert.equal(r.s.sessions.s1!.on, true);
  assert.equal(r.s.sessions.s2, undefined);
  r = run(r.s, { t: "mode", session: "s1", on: false, at: T0 + 5 });
  assert.equal(r.s.sessions.s1!.on, false);
  assert.ok(notes(r.out).length >= 1);
});

test("AC4: outside conversation mode no event of any kind produces a listen", () => {
  const lines: ConversationEvent[] = [
    question(),
    { t: "line", session: "s1", at: T0, line: { t: "approval.requested", id: "a1", tool: "Bash", summary: "ls", input: {} } as never },
    { t: "line", session: "s1", at: T0, line: { t: "turn.end", ok: true, durationMs: 1, costUsd: null } },
    { t: "line", session: "s1", at: T0, line: { t: "question.resolved", id: "q1", answers: null } },
    { t: "prose", session: "s1", at: T0, id: "p1", text: "Shall I go on?" },
    { t: "screen.answered", session: "s1", at: T0, id: "q1" },
    { t: "key.open", at: T0 },
    final("one", T0),
    final("stopp", T0),
    said("anything", T0),
    { t: "tick", at: T0 + 60_000 },
    { t: "lock", at: T0 },
    { t: "sleep", at: T0 },
    { t: "mode", session: "s1", on: false, at: T0 },
  ];
  const starts: ConversationState[] = [
    conv({ autoOpen: true }),
    conv({ autoOpen: false }),
    on(conv({ autoOpen: true })).s, // on for s1, then off
    run(on(conv({ autoOpen: true })).s, { t: "mode", session: "s1", on: false, at: T0 + 1 }).s,
  ];
  for (const [i, start] of starts.entries()) {
    const off = i === 2 ? run(start, { t: "mode", session: "s1", on: false, at: T0 + 1 }).s : start;
    for (const e of lines) {
      for (const order of [[e], [e, { t: "tick", at: T0 + 5000 } as ConversationEvent], [{ t: "tick", at: T0 + 50 } as ConversationEvent, e]]) {
        const r = run(off, ...order);
        assert.deepEqual(ear("listen", r.out), [], `start ${i}, event ${JSON.stringify(e).slice(0, 60)}`);
        assert.equal(r.s.window, null);
        assert.equal(r.s.openAt, null);
      }
    }
  }
});

test("a question is announced exactly once with numbered options, never twice for one id", () => {
  const s0 = on(conv()).s;
  const r = run(s0, question(), question());
  const text = says(r.out).map((c) => c.text).join(" ");
  assert.match(text, /Which database/);
  assert.match(text, /1: Postgres/);
  assert.match(text, /2: SQLite/);
  const first = says(run(s0, question()).out).length;
  assert.equal(says(r.out).length, first);
  const again = run(r.s, question());
  assert.deepEqual(says(again.out), []);
  assert.equal(says(run(r.s, question("q2", T0 + 20)).out).length > 0, true);
});

test("a question already answered on screen is not announced; resolving while spoken hushes", () => {
  const s0 = on(conv()).s;
  let r = run(s0, { t: "screen.answered", session: "s1", at: T0 + 1, id: "q1" }, question());
  assert.deepEqual(says(r.out), []);
  r = run(s0, { t: "line", session: "s1", at: T0 + 1, line: { t: "question.resolved", id: "q1", answers: null } }, question());
  assert.deepEqual(says(r.out), []);
  r = run(s0, question());
  r = run(r.s, { t: "line", session: "s1", at: T0 + 100, line: { t: "question.resolved", id: "q1", answers: null } });
  assert.equal(ear("hush", r.out).length, 1);
  assert.equal(r.s.openAt, null);
});

test("prose questions are announced once and keep their numbered options", () => {
  const s0 = on(conv()).s;
  const text = "Which way?\n\n1. Fast\n2. Safe\n\nRecommendation: 2";
  let r = run(s0, { t: "prose", session: "s1", at: T0 + 1, id: "p1", text }, { t: "prose", session: "s1", at: T0 + 2, id: "p1", text });
  const spokenText = says(r.out).map((c) => c.text).join(" ");
  assert.match(spokenText, /Which way/);
  assert.match(spokenText, /1: Fast/);
  assert.equal(r.out.filter((e) => e.kind === "ear" && e.cmd.cmd === "say").length, says(run(s0, { t: "prose", session: "s1", at: T0 + 1, id: "p1", text }).out).length);
  r = run(r.s, said(lastSayId(r.out), T0 + 3000), { t: "key.open", at: T0 + 3100 }, final("two", T0 + 3500));
  // No question id waits on the agent side for prose: the pick is dictated into the composer, never answered.
  assert.deepEqual(r.out.filter((e) => e.kind === "answer"), []);
  assert.deepEqual(r.out.filter((e) => e.kind === "dictation"), [{ kind: "dictation", session: "s1", text: "Safe" }]);
});

test("3.4: autoOpen defaults to false, so a said announcement opens nothing", () => {
  assert.equal(conv().config.autoOpen, false);
  let r = run(on(conv()).s, question());
  r = run(r.s, said(lastSayId(r.out), T0 + 3000), { t: "tick", at: T0 + 10_000 });
  assert.deepEqual(ear("listen", r.out), []);
});

test("3.4: with autoOpen the mic opens 1 s after the matching said and closes after 8 s of silence", () => {
  let r = run(on(conv({ autoOpen: true })).s, question());
  const id = lastSayId(r.out);
  r = run(r.s, said("other", T0 + 100), { t: "tick", at: T0 + 5000 });
  assert.deepEqual(ear("listen", r.out), []);
  r = run(r.s, said(id, T0 + 3000));
  assert.deepEqual(ear("listen", r.out), []);
  r = run(r.s, { t: "tick", at: T0 + 3999 });
  assert.deepEqual(ear("listen", r.out), []);
  r = run(r.s, { t: "tick", at: T0 + 4000 });
  assert.equal(ear("listen", r.out).length, 1);
  r = run(r.s, { t: "tick", at: T0 + 11_999 });
  assert.deepEqual(ear("stop", r.out), []);
  r = run(r.s, { t: "tick", at: T0 + 12_000 });
  assert.equal(ear("stop", r.out).length, 1);
  assert.equal(r.s.window, null);
});

test("3.4: the owner can open the window by key when autoOpen is off, and it closes the same way", () => {
  let r = run(on(conv()).s, question());
  r = run(r.s, said(lastSayId(r.out), T0 + 3000), { t: "key.open", at: T0 + 4000 });
  assert.equal(ear("listen", r.out).length, 1);
  r = run(r.s, { t: "tick", at: T0 + 12_000 });
  assert.equal(ear("stop", r.out).length, 1);
});

test("self-echo: a final that repeats the announcement is dropped, never an answer", () => {
  // Talk's window: a self-opened one that hears only itself ends the mode (OQ-V6, voice-conversation-selfopen.test.ts).
  let r = run(on(conv()).s, question());
  const spokenText = says(r.out).map((c) => c.text).join(" ");
  const id = lastSayId(r.out);
  r = run(r.s, said(id, T0 + 3000), { t: "key.open", at: T0 + 4000 }, final(spokenText, T0 + 5000));
  assert.deepEqual(r.out.filter((e) => e.kind === "answer" || e.kind === "dictation"), []);
  r = run(r.s, final("which database 1 postgres 2 sqlite", T0 + 6000));
  assert.deepEqual(r.out.filter((e) => e.kind === "answer" || e.kind === "dictation"), []);
  r = run(r.s, { t: "key.open", at: T0 + 7000 }, final("two", T0 + 7500));
  assert.equal(r.out.filter((e) => e.kind === "answer").length, 1);
});

test("3.5: an answer binds to its question id and selects an option through the injected selector", () => {
  for (const [say, index, option] of [["zwei", 1, "SQLite"], ["die zweite", 1, "SQLite"], ["sqlite", 1, "SQLite"], ["eins", 0, "Postgres"]] as const) {
    let r = run(on(conv({ autoOpen: true })).s, question());
    r = run(r.s, said(lastSayId(r.out), T0 + 3000), { t: "tick", at: T0 + 4000 }, final(say, T0 + 5000));
    const a = r.out.find((e) => e.kind === "answer");
    assert.ok(a && a.kind === "answer", say);
    assert.deepEqual([a.session, a.questionId, a.index, a.option], ["s1", "q1", index, option]);
    assert.equal(r.s.window, null);
  }
});

test("3.5: an unclear answer is dictation, not an answer", () => {
  let r = run(on(conv()).s, question());
  r = run(r.s, { t: "key.open", at: T0 + 100 }, final("hmm let me think", T0 + 200));
  assert.equal(r.out.filter((e) => e.kind === "answer").length, 0);
  assert.equal(r.out.filter((e) => e.kind === "dictation").length, 1);
});

test("3.5: an answer for a settled question is refused", () => {
  let r = run(on(conv()).s, question());
  r = run(r.s, { t: "key.open", at: T0 + 100 }, { t: "screen.answered", session: "s1", at: T0 + 200, id: "q1" }, final("zwei", T0 + 300));
  assert.equal(r.out.filter((e) => e.kind === "answer").length, 0);
  assert.ok(notes(r.out).some((n) => n.kind === "note" && n.level === "refused"));
  r = run(on(conv()).s, question());
  r = run(r.s, { t: "key.open", at: T0 + 100 }, final("zwei", T0 + 200), { t: "key.open", at: T0 + 300 }, final("zwei", T0 + 400));
  assert.equal(r.out.filter((e) => e.kind === "answer").length, 1);
});

test("AC5: an approval is announced at most, and no spoken word answers it", () => {
  const approval: ConversationEvent = { t: "line", session: "s1", at: T0 + 10, line: { t: "approval.requested", id: "a1", tool: "Bash", summary: "rm build", input: {} } as never };
  for (const autoOpen of [false, true]) {
    let r: Run = run(on(conv({ autoOpen })).s, approval, approval);
    assert.ok(says(r.out).length >= 1);
    const first: number = says(run(on(conv({ autoOpen })).s, approval).out).length;
    assert.equal(says(r.out).length, first, "announced once");
    r = run(r.s, said(lastSayId(r.out), T0 + 3000), { t: "tick", at: T0 + 20_000 });
    assert.deepEqual(ear("listen", r.out), [], "an approval never opens the mic");
    for (const word of ["erlauben", "allow", "ja", "yes", "immer erlauben", "always allow", "nein", "deny"]) {
      const x = run(r.s, { t: "key.open", at: T0 + 30_000 }, final(word, T0 + 30_100));
      assert.deepEqual(x.out.filter((e) => e.kind === "answer" || e.kind === "dictation" || e.kind === "interrupt"), [], word);
      const refusal = notes(x.out).find((n) => n.kind === "note" && n.level === "refused");
      assert.ok(refusal && refusal.kind === "note" && /screen|key/i.test(refusal.text), word);
      assert.match(says(x.out).map((c) => c.text).join(" "), /screen|key/i);
    }
  }
});

test("AC5: no effect carries an approval decision, whatever is said", () => {
  let r = run(on(conv()).s, { t: "line", session: "s1", at: T0, line: { t: "approval.requested", id: "a1", tool: "Bash", summary: "x", input: {} } as never });
  for (const word of ["erlauben", "allow", "ja", "ok"]) {
    r = run(r.s, { t: "key.open", at: T0 + 1000 }, final(word, T0 + 1100));
    assert.ok(r.out.every((e) => e.kind !== "answer"));
  }
});

test("3.6: hush ends speech only; the agent is not interrupted", () => {
  let r = run(on(conv()).s, question());
  r = run(r.s, { t: "key.open", at: T0 + 100 }, final("stopp", T0 + 200));
  assert.equal(ear("hush", r.out).length, 1);
  assert.deepEqual(r.out.filter((e) => e.kind === "interrupt"), []);
});

test("3.6: interrupt names the target first and only an explicit confirmation interrupts", () => {
  let r = run(on(conv()).s, { t: "key.open", at: T0 + 100 }, final("brich alpha ab", T0 + 200));
  assert.deepEqual(r.out.filter((e) => e.kind === "interrupt"), []);
  assert.match(says(r.out).map((c) => c.text).join(" "), /Alpha/);
  const yes = run(r.s, said(lastSayId(r.out), T0 + 2000), { t: "tick", at: T0 + 3100 }, final("ja", T0 + 3500));
  const i = yes.out.filter((e) => e.kind === "interrupt");
  assert.equal(i.length, 1);
  assert.ok(i[0]!.kind === "interrupt" && i[0]!.session === "s-alpha");

  const no = run(r.s, { t: "key.open", at: T0 + 400 }, final("lieber nicht", T0 + 500));
  assert.deepEqual(no.out.filter((e) => e.kind === "interrupt"), []);
  assert.equal(no.s.sessions.s1!.pendingInterrupt, null);
  const late = run(no.s, { t: "key.open", at: T0 + 600 }, final("ja", T0 + 700));
  assert.deepEqual(late.out.filter((e) => e.kind === "interrupt"), []);

  const expired = run(r.s, { t: "tick", at: T0 + 200 + 30_000 }, { t: "key.open", at: T0 + 31_000 }, final("ja", T0 + 31_100));
  assert.deepEqual(expired.out.filter((e) => e.kind === "interrupt"), []);

  const unknown = run(on(conv()).s, { t: "key.open", at: T0 + 100 }, final("brich nirgends ab", T0 + 200));
  assert.deepEqual(unknown.out.filter((e) => e.kind === "interrupt"), []);
  assert.equal(unknown.s.sessions.s1!.pendingInterrupt, null);
});

test("3.9: a turn end is announced; a failed turn is announced as failed, never as done", () => {
  const end = (ok: boolean): ConversationEvent => ({ t: "line", session: "s1", at: T0 + 10, line: { t: "turn.end", ok, durationMs: 5, costUsd: null } });
  const okSay = says(run(on(conv()).s, end(true)).out).map((c) => c.text).join(" ");
  const badSay = says(run(on(conv()).s, end(false)).out).map((c) => c.text).join(" ");
  assert.match(okSay, /Alpha/);
  assert.match(okSay, /done|finished/i);
  assert.match(badSay, /fail/i);
  assert.doesNotMatch(badSay, /done|finished/i);
  const none = run(on(conv()).s, { t: "line", session: "s1", at: T0 + 10, line: { t: "error", message: "boom" } as never }, { t: "tick", at: T0 + 20 });
  assert.deepEqual(says(none.out), []);
});

test("nothing is spoken in quiet hours, and no mic opens for it", () => {
  const night = new Date(2026, 11, 8, 23, 30).getTime();
  const s0 = initialConversation({ lang: "en", output: "headphones", autoOpen: true, quiet: { start: 22 * 60, end: 7 * 60 } });
  const r = run(s0, { t: "mode", session: "s1", name: "Alpha", on: true, at: night }, { ...question("q1", night + 1) }, { t: "tick", at: night + 5000 });
  assert.deepEqual(says(r.out), []);
  assert.deepEqual(ear("listen", r.out), []);
});

test("the mode ends on lock and on sleep", () => {
  for (const kind of ["lock", "sleep"] as const) {
    let r = run(on(conv({ autoOpen: true })).s, on(conv()).s ? { t: "mode", session: "s2", name: "B", on: true, at: T0 } : question());
    r = run(r.s, { t: "key.open", at: T0 + 10 }, { t: kind, at: T0 + 20 });
    assert.equal(Object.values(r.s.sessions).some((x) => x.on), false, kind);
    assert.equal(ear("stop", r.out).length, 1, kind);
    assert.equal(r.s.window, null);
    const after = run(r.s, final("stopp", T0 + 30), { t: "key.open", at: T0 + 40 });
    assert.deepEqual(ear("listen", after.out), []);
  }
});

test("the mode ends after the idle time without an exchange", () => {
  let r = run(on(conv({ idleMs: 600_000 })).s, { t: "tick", at: T0 + 599_999 });
  assert.equal(r.s.sessions.s1!.on, true);
  r = run(r.s, { t: "tick", at: T0 + 600_000 });
  assert.equal(r.s.sessions.s1!.on, false);
  assert.ok(notes(r.out).length >= 1);
  let k = run(on(conv({ idleMs: 600_000 })).s, { t: "key.open", at: T0 + 500_000 }, final("stopp", T0 + 550_000), { t: "tick", at: T0 + 1_100_000 });
  assert.equal(k.s.sessions.s1!.on, true, "an exchange resets the clock");
  k = run(k.s, { t: "tick", at: T0 + 1_150_000 });
  assert.equal(k.s.sessions.s1!.on, false);
});

test("a grammar 'conversation off' ends the mode; a status question is answered here, not passed on", () => {
  let r = run(on(conv()).s, { t: "key.open", at: T0 + 10 }, final("status", T0 + 20));
  assert.deepEqual(r.out.filter((e) => e.kind === "command"), []);
  assert.ok(notes(r.out).some((n) => n.kind === "note" && n.code === "status.summary"));
  r = run(r.s, { t: "key.open", at: T0 + 30 }, final("gespräch beenden", T0 + 40));
  assert.equal(r.s.sessions.s1!.on, false);
});

test("the state is plain data: a step does not change its input", () => {
  const s0 = on(conv()).s;
  const frozen = JSON.stringify(s0);
  step(s0, question(), deps);
  assert.equal(JSON.stringify(s0), frozen);
  JSON.parse(JSON.stringify(step(s0, question(), deps).state));
});

test("a final outside an answer window is never an answer, even with a question open and focused", () => {
  let r = run(on(conv()).s, question());
  assert.equal(r.s.focus, "s1");
  r = run(r.s, final("two", T0 + 100));
  assert.deepEqual(r.out.filter((e) => e.kind === "answer"), [], "an ordinary dictation final binds to no question");
  assert.equal(r.out.filter((e) => e.kind === "dictation").length, 1);
  r = run(r.s, { t: "key.open", at: T0 + 200 }, final("two", T0 + 300));
  assert.equal(r.out.filter((e) => e.kind === "answer").length, 1, "inside the owner's window the same words answer");
});

test("a window that closes on time still binds the final its stop produces, and only that one", () => {
  let r = run(on(conv({ autoOpen: true })).s, question());
  r = run(r.s, said(lastSayId(r.out), T0 + 3000), { t: "tick", at: T0 + 4000 }, { t: "tick", at: T0 + 12_000 });
  assert.equal(r.s.window, null);
  r = run(r.s, final("two", T0 + 12_100));
  assert.equal(r.out.filter((e) => e.kind === "answer").length, 1, "the utterance the window heard");
  r = run(on(conv({ autoOpen: true })).s, question("q2"));
  r = run(r.s, said(lastSayId(r.out), T0 + 3000), { t: "tick", at: T0 + 4000 }, { t: "tick", at: T0 + 12_000 }, final("hmm", T0 + 12_100), final("two", T0 + 13_000));
  assert.deepEqual(r.out.filter((e) => e.kind === "answer"), [], "a later final is outside every window");
});

// --- 2.7 Start a session by voice -------------------------------------------------------------

/** A start result; `rid` is the request it answers (none asked: any id, which matches nothing). */
const startResult = (result: StartResult, at: number, session = "s1", rid = "unasked"): ConversationEvent => ({ t: "start.result", session, at, rid, result });
/** A start effect without its request id, which is unique per request and checked on its own. */
const withoutRid = (e: Effect) => {
  if (e.kind !== "start") return e;
  const { rid, ...rest } = e;
  assert.equal(typeof rid, "string");
  return rest;
};
const ANNOUNCED: StartResult = { status: "announced", project: { id: "p-web", name: "Web" }, folder: "/work/web", agent: "claude", account: "work", token: "vs1.tok.aaaa" };
const starts = (out: Effect[]) => out.flatMap((e) => (e.kind === "start" ? [e] : []));
const noteCodes = (out: Effect[]) => out.flatMap((e) => (e.kind === "note" ? [e.code] : []));
const spokenText = (out: Effect[]) => says(out).map((c) => c.text).join(" ");

function announced(lang: "en" | "de" = "en") {
  let r = run(on(conv({ lang })).s, { t: "key.open", at: T0 + 10 }, final("start web with claude: fix the login", T0 + 20));
  const asked = starts(r.out)[0]!;
  r = run(r.s, startResult(ANNOUNCED, T0 + 100, "s1", asked.rid));
  return r;
}

test("2.7: a spoken start asks the CLI to announce and never starts by itself", () => {
  const r = run(on(conv()).s, { t: "key.open", at: T0 + 10 }, final("start web with claude: fix the login", T0 + 20));
  assert.deepEqual(starts(r.out).map(withoutRid), [{ kind: "start", session: "s1", project: "web", agent: "claude", prompt: "fix the login", confirm: null }]);
  assert.deepEqual(r.out.filter((e) => e.kind === "command"), []);
});

test("2.7: a start without a prompt produces no effect and says what is missing", () => {
  for (const text of ["start web", "start web:   "]) {
    const r = run(on(conv()).s, { t: "key.open", at: T0 + 10 }, final(text, T0 + 20));
    assert.deepEqual(starts(r.out), [], text);
    assert.deepEqual(r.out.filter((e) => e.kind === "command"), [], text);
    assert.ok(notes(r.out).some((n) => n.kind === "note" && n.level === "refused" && n.code === "start.no_prompt"), text);
    assert.match(spokenText(r.out), /what/i, text);
  }
});

test("2.7: announced is spoken with project, folder, account and agent, and a pending start waits", () => {
  const r = announced();
  const text = spokenText(r.out);
  for (const part of ["Web", "/work/web", "work", "claude", "yes"]) assert.ok(text.includes(part), part);
  assert.deepEqual(r.s.sessions.s1!.pendingStart, { project: "web", agent: "claude", prompt: "fix the login", token: "vs1.tok.aaaa", until: T0 + 100 + 15_000, heard: false, sayId: lastSayId(r.out) });
  assert.deepEqual(starts(r.out), []);
  // Spoken as a confirmation: once said, the follow-up window opens even with autoOpen off.
  const w = run(r.s, said(lastSayId(r.out), T0 + 2000), { t: "tick", at: T0 + 3000 });
  assert.equal(ear("listen", w.out).length, 1);
});

test("2.7: a yes after the announcement starts with the announced token", () => {
  for (const yes of ["yes", "ja", "yes please"]) {
    const a = announced();
    const r = run(a.s, said(lastSayId(a.out), T0 + 2000), { t: "tick", at: T0 + 3000 }, final(yes, T0 + 4000));
    assert.deepEqual(starts(r.out).map(withoutRid), [{ kind: "start", session: "s1", project: "web", agent: "claude", prompt: "fix the login", confirm: "vs1.tok.aaaa" }], yes);
    assert.equal(r.s.sessions.s1!.pendingStart, null);
    const again = run(r.s, { t: "key.open", at: T0 + 5000 }, final(yes, T0 + 5100));
    assert.deepEqual(starts(again.out).filter((e) => e.confirm), [], "one announcement, one start");
  }
});

test("2.7: no, a non-yes, a negated yes or expiry cancel the start", () => {
  for (const words of ["nein", "no", "yes not now", "ja nicht", "start something else entirely now"]) {
    const a = announced();
    const r = run(a.s, { t: "key.open", at: T0 + 200 }, final(words, T0 + 300));
    assert.deepEqual(starts(r.out).filter((e) => e.confirm), [], words);
    assert.ok(noteCodes(r.out).includes("start.cancelled"), words);
    assert.match(spokenText(r.out), /cancel/i, words);
    assert.equal(r.s.sessions.s1!.pendingStart, null);
  }
  const a = announced();
  const late = run(a.s, { t: "key.open", at: T0 + 100 + 15_001 }, final("yes", T0 + 100 + 15_002));
  assert.deepEqual(starts(late.out).filter((e) => e.confirm), [], "a late yes");
  const expired = run(a.s, { t: "tick", at: T0 + 100 + 15_001 });
  assert.ok(noteCodes(expired.out).includes("start.cancelled"));
  assert.equal(expired.s.sessions.s1!.pendingStart, null);
  const after = run(expired.s, { t: "key.open", at: T0 + 20_000 }, final("yes", T0 + 20_100));
  assert.deepEqual(starts(after.out).filter((e) => e.confirm), []);
});

test("2.7: no confirm-carrying start without a preceding announcement for that session, in any event order", () => {
  let seed = 7;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const results: StartResult[] = [
    ANNOUNCED,
    { status: "question", ask: "project", candidates: [{ id: "a", name: "Web" }, { id: "b", name: "Webshop" }], reason: "which" },
    { status: "started", key: "k", replay: false, project: { id: "p-web", name: "Web" } },
    { status: "failed", key: null, reason: "boom" },
    { status: "refused", reason: "no" },
    { status: "pending", key: "k", reason: "busy" },
  ];
  let confirmed = 0;
  let lastSaid = "c1";
  const lastRid: Record<string, string> = {};
  // A yes confirms only in a recording opened for or after its announcement, so fewer walks reach one: more rounds.
  for (let round = 0; round < 15000; round++) {
    let s = initialConversation({ lang: "en", output: "headphones", autoOpen: rnd(2) === 0 });
    s = step(s, { t: "mode", session: "s1", name: "s1", on: true, at: T0 }, deps).state;
    const seen: Record<string, Set<string>> = {};
    let at = T0;
    for (let i = 0; i < 30; i++) {
      at += 1 + rnd(4000);
      const sess = rnd(3) === 0 ? "s2" : "s1";
      const pool: ConversationEvent[] = [
        { t: "mode", session: sess, name: sess, on: rnd(6) !== 0, at },
        { t: "key.open", at, session: sess },
        { t: "key.open", at, session: sess },
        final(["yes", "ja", "yes", "no", "start web: go", "start web: go", "start web", "status"][rnd(8)]!, at),
        final(["yes", "ja", "start web: go"][rnd(3)]!, at),
        startResult({ ...results[rnd(results.length)]!, token: `vs1.t${round}.${i}` }, at, sess, lastRid[sess] ?? "unasked"),
        startResult({ ...results[rnd(results.length)]!, token: `vs1.t${round}.${i}` }, at, sess, rnd(3) === 0 ? "stale" : (lastRid[sess] ?? "unasked")),
        { t: "tick", at },
        { t: "lock", at },
        said(lastSaid, at),
        said(lastSaid, at),
        said(lastSaid, at),
        final("yes", at),
      ];
      const ev = pool[rnd(pool.length)]!;
      const r = step(s, ev, deps);
      s = r.state;
      for (const e of r.effects) {
        if (e.kind === "ear" && e.cmd.cmd === "say") lastSaid = e.cmd.id;
        if (e.kind === "start") lastRid[e.session] = e.rid;
        if (e.kind === "start" && e.confirm !== null) {
          assert.ok(seen[e.session]?.has(e.confirm), `round ${round}: ${e.confirm} was never announced to ${e.session}`);
          seen[e.session]!.delete(e.confirm);
          confirmed++;
        }
      }
      if (ev.t === "start.result" && ev.result.status === "announced" && s.sessions[ev.session]?.pendingStart?.token === ev.result.token) {
        (seen[ev.session] ??= new Set()).add(ev.result.token!);
      }
    }
  }
  assert.ok(confirmed > 20, `the loop reaches confirmed starts (${confirmed})`);
});

test("2.7: question, started, failed, refused and pending are each spoken and noted", () => {
  const base = on(conv()).s;
  const q = run(base, startResult({ status: "question", ask: "project", candidates: [{ id: "a", name: "Web" }, { id: "b", name: "Webshop" }], reason: "two fit" }, T0 + 10));
  assert.match(spokenText(q.out), /Which project: Web or Webshop\?/);
  assert.ok(noteCodes(q.out).includes("start.question"));
  assert.equal(q.s.sessions.s1!.pendingStart, null);

  const st = run(base, startResult({ status: "started", key: "k1", replay: false, project: { id: "p", name: "Web" } }, T0 + 10));
  assert.match(spokenText(st.out), /Started Web/);
  assert.ok(noteCodes(st.out).includes("start.started"));
  const rep = run(base, startResult({ status: "started", key: "k1", replay: true }, T0 + 10));
  assert.match(spokenText(rep.out), /Already started/);

  const f = run(base, startResult({ status: "failed", key: null, reason: "the start could not be run: ENOENT" }, T0 + 10));
  assert.match(spokenText(f.out), /could not start|failed/i);
  assert.doesNotMatch(spokenText(f.out), /ENOENT|Started/);
  assert.ok(notes(f.out).some((n) => n.kind === "note" && n.code === "start.failed" && n.text.includes("ENOENT")));

  const rf = run(base, startResult({ status: "refused", reason: "no known project" }, T0 + 10));
  assert.match(spokenText(rf.out), /could not start/i);
  assert.ok(notes(rf.out).some((n) => n.kind === "note" && n.code === "start.refused" && n.text === "no known project"));

  const p = run(base, startResult({ status: "pending", key: "k", reason: "busy" }, T0 + 10));
  assert.match(spokenText(p.out), /Still starting/);
  assert.ok(noteCodes(p.out).includes("start.pending"));
});

test("2.7: the receipt comes only from a started result, never from the yes", () => {
  const a = announced();
  const r = run(a.s, { t: "key.open", at: T0 + 200 }, final("yes", T0 + 300));
  assert.doesNotMatch(spokenText(r.out), /Started/);
});

test("2.7: with the mode off, only started and failed receipts are noted, nothing is spoken or pending", () => {
  for (const s0 of [conv(), run(on(conv()).s, { t: "mode", session: "s1", on: false, at: T0 + 1 }).s]) {
    for (const res of [ANNOUNCED, { status: "question", ask: "agent", candidates: [{ id: "a", name: "A" }, { id: "b", name: "B" }], reason: "x" }, { status: "refused", reason: "x" }, { status: "pending", key: null, reason: "x" }] as StartResult[]) {
      const r = run(s0, startResult(res, T0 + 10));
      assert.deepEqual(r.out, [], res.status);
      assert.equal(r.s.sessions.s1?.pendingStart ?? null, null);
    }
    const st = run(s0, startResult({ status: "started", key: "k", replay: false, project: { id: "p", name: "Web" } }, T0 + 10));
    assert.deepEqual(says(st.out), []);
    assert.deepEqual(noteCodes(st.out), ["start.started"]);
    const f = run(s0, startResult({ status: "failed", key: null, reason: "boom" }, T0 + 10));
    assert.deepEqual(says(f.out), []);
    assert.deepEqual(noteCodes(f.out), ["start.failed"]);
  }
});

test("2.7: leaving the mode drops a pending start", () => {
  const a = announced();
  const r = run(a.s, { t: "mode", session: "s1", on: false, at: T0 + 200 }, { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 + 300 }, { t: "key.open", at: T0 + 400 }, final("yes", T0 + 500));
  assert.deepEqual(starts(r.out).filter((e) => e.confirm), []);
});

test("2.7: an announcement that could not be spoken (quiet hours) leaves nothing to confirm", () => {
  const night = new Date(2026, 11, 8, 23, 30).getTime();
  const s0 = initialConversation({ lang: "en", output: "headphones", quiet: { start: 22 * 60, end: 7 * 60 } });
  let r = run(s0, { t: "mode", session: "s1", name: "Alpha", on: true, at: night }, startResult(ANNOUNCED, night + 10));
  assert.deepEqual(says(r.out), []);
  assert.equal(r.s.sessions.s1!.pendingStart, null);
  assert.ok(noteCodes(r.out).includes("start.announced"));
  r = run(r.s, { t: "key.open", at: night + 20 }, final("yes", night + 30));
  assert.deepEqual(starts(r.out).filter((e) => e.confirm), []);
});

test("2.7: the start texts exist in German, informal", () => {
  const a = announced("de");
  const text = spokenText(a.out);
  assert.match(text, /starten/);
  assert.match(text, /Ordner \/work\/web/);
  assert.match(text, /Konto work/);
  assert.match(text, /Sag ja/);
  const s0 = on(conv({ lang: "de" })).s;
  assert.match(spokenText(run(s0, startResult({ status: "question", ask: "project", candidates: [{ id: "a", name: "Web" }, { id: "b", name: "Webshop" }], reason: "x" }, T0 + 10)).out), /Welches Projekt: Web oder Webshop\?/);
  assert.match(spokenText(run(s0, startResult({ status: "started", key: "k", replay: false, project: { id: "p", name: "Web" } }, T0 + 10)).out), /Web gestartet/);
  assert.match(spokenText(run(s0, startResult({ status: "pending", key: "k", reason: "x" }, T0 + 10)).out), /startet noch/i);
  const np = run(s0, { t: "key.open", at: T0 + 10 }, final("start web", T0 + 20));
  assert.match(spokenText(np.out), /Sitzung/);
  const c = run(a.s, { t: "key.open", at: T0 + 200 }, final("nein", T0 + 300));
  assert.match(spokenText(c.out), /abgebrochen/);
});

test("proseQuestion: a question only with at least two numbered options", () => {
  assert.deepEqual(proseQuestion("Which way?\n\n1. Fast\n2. Safe\n\nRecommendation: 2"), { question: "Which way?", options: ["Fast", "Safe"] });
  assert.deepEqual(proseQuestion("Which way?\r\n\r\n1) Fast\r\n2) Safe"), { question: "Which way?", options: ["Fast", "Safe"] });
  assert.equal(proseQuestion("Done.\n\n1. Changed the file"), null);
  assert.equal(proseQuestion("All done, nothing to ask."), null);
  assert.equal(proseQuestion(""), null);
});
