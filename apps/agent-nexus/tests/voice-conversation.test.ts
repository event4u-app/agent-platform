import { test } from "node:test";
import assert from "node:assert/strict";
import {
  initialConversation,
  step,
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
  const a = r.out.find((e) => e.kind === "answer");
  assert.ok(a && a.kind === "answer");
  assert.equal(a.questionId, "p1");
  assert.equal(a.option, "Safe");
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
  let r = run(on(conv({ autoOpen: true })).s, question());
  const spokenText = says(r.out).map((c) => c.text).join(" ");
  const id = lastSayId(r.out);
  r = run(r.s, said(id, T0 + 3000), { t: "tick", at: T0 + 4000 }, final(spokenText, T0 + 5000));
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

test("a grammar 'conversation off' ends the mode; other commands pass through", () => {
  let r = run(on(conv()).s, { t: "key.open", at: T0 + 10 }, final("status", T0 + 20));
  assert.equal(r.out.filter((e) => e.kind === "command").length, 1);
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
