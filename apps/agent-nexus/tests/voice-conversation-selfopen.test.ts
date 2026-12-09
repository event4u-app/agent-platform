// OQ-V6 (owner 2026-12-09): the self-opening mic in conversation mode is a setting,
// off by default. When on, a read-out question opens the mic by itself after a tone
// (the D8 window: 1 s after its own speech, at most 8 s); the first window that closes
// unanswered ends the mode, and so do lock and sleep. No 10-minute clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { initialConversation, step, type ConversationDeps, type ConversationEvent, type ConversationState, type Effect } from "../src/voice/conversation.js";
import { parseCommand } from "../src/voice/grammar.js";
import { selectOption } from "../src/voice/options.js";

const T0 = 1_000_000;
const deps: ConversationDeps = { parse: parseCommand, select: selectOption, resolveTarget: () => null };

function run(s: ConversationState, ...events: ConversationEvent[]): { s: ConversationState; out: Effect[] } {
  const out: Effect[] = [];
  for (const e of events) {
    const r = step(s, e, deps);
    s = r.state;
    out.push(...r.effects);
  }
  return { s, out };
}

const conv = (autoOpen?: boolean) => run(initialConversation({ lang: "en", output: "headphones", ...(autoOpen !== undefined ? { autoOpen } : {}) }), { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 });
const question = (id = "q1", at = T0 + 10): ConversationEvent => ({ t: "line", session: "s1", at, line: { t: "question.requested", id, questions: [{ question: "Which database?", options: ["Postgres", "SQLite"] }] } });
const final = (text: string, at: number): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.final", utt: `u${at}`, text, lang: "en", engine: "t", start: at, reason: "stop" } });
const sayIds = (out: Effect[]) => out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd.id] : []));
const said = (id: string, at: number): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.said", id } });
const ears = (out: Effect[], cmd: string) => out.filter((e) => e.kind === "ear" && e.cmd.cmd === cmd);
const tones = (out: Effect[]) => out.filter((e) => e.kind === "tone");
const noteCodes = (out: Effect[]) => out.flatMap((e) => (e.kind === "note" ? [e.code] : []));

/** A question read out and heard; with self-open the window opens 1 s later. */
function asked(autoOpen?: boolean) {
  const r = run(conv(autoOpen).s, question());
  const t = run(r.s, said(sayIds(r.out).at(-1)!, T0 + 3000), { t: "tick", at: T0 + 4000 });
  // The app played the tone to its end at once.
  const tone = t.out.find((e) => e.kind === "tone");
  if (!tone || tone.kind !== "tone") return t;
  const d = run(t.s, { t: "tone.done", at: T0 + 4000, rid: tone.rid, ok: true });
  return { s: d.s, out: [...t.out, ...d.out] };
}

test("OQ-V6 default: off, so a read-out question opens no mic and plays no tone", () => {
  assert.equal(initialConversation().config.autoOpen, false);
  const r = asked();
  assert.deepEqual(ears(r.out, "listen"), []);
  assert.deepEqual(tones(r.out), []);
  // Today's behaviour: Talk opens the mic.
  const k = run(r.s, { t: "key.open", at: T0 + 5000, session: "s1" });
  assert.equal(ears(k.out, "listen").length, 1);
  assert.deepEqual(tones(k.out), [], "Talk is the person's own key: no tone");
});

test("OQ-V6 on: a tone first, then the mic opens 1 s after the question was heard", () => {
  const r = asked(true);
  const kinds = r.out.filter((e) => e.kind === "tone" || (e.kind === "ear" && e.cmd.cmd === "listen")).map((e) => (e.kind === "tone" ? "tone" : "listen"));
  assert.deepEqual(kinds, ["tone", "listen"]);
  assert.equal(r.s.window?.closesAt, T0 + 4000 + 8000, "the D8 window: at most 8 s");
});

test("OQ-V6 on: the first window that closes unanswered ends conversation mode, with one note", () => {
  let r = asked(true);
  r = run(r.s, { t: "tick", at: T0 + 12_000 });
  assert.equal(ears(r.out, "stop").length, 1);
  // The stop yields an empty final: nobody answered.
  r = run(r.s, final("", T0 + 12_100));
  assert.equal(r.s.sessions.s1!.on, false);
  assert.deepEqual(noteCodes(r.out), ["mode.unanswered"]);
});

test("OQ-V6 on: a stop that produces no final at all also ends the mode once its grace is over", () => {
  let r = asked(true);
  r = run(r.s, { t: "tick", at: T0 + 12_000 }, { t: "tick", at: T0 + 19_999 });
  assert.equal(r.s.sessions.s1!.on, true);
  r = run(r.s, { t: "tick", at: T0 + 20_001 });
  assert.equal(r.s.sessions.s1!.on, false);
  assert.deepEqual(noteCodes(r.out), ["mode.unanswered"]);
});

test("OQ-V6 on: only its own echo heard counts as unanswered", () => {
  const r0 = run(conv(true).s, question());
  const text = r0.out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd.text] : [])).join(" ");
  const r1 = run(r0.s, said(sayIds(r0.out).at(-1)!, T0 + 3000), { t: "tick", at: T0 + 4000 });
  const r = run(r1.s, { t: "tone.done", at: T0 + 4100, rid: toneOf(r1.out).rid, ok: true }, final(text, T0 + 6000));
  assert.equal(r.s.sessions.s1!.on, false);
  assert.ok(noteCodes(r.out).includes("mode.unanswered"));
});

test("OQ-V6 on: an answered window keeps the mode on", () => {
  const r = run(asked(true).s, final("two", T0 + 6000));
  assert.equal(r.out.filter((e) => e.kind === "answer").length, 1);
  assert.equal(r.s.sessions.s1!.on, true);
});

test("OQ-V6 on: a window opened by Talk never ends the mode when it closes unanswered", () => {
  let r = run(conv(true).s, { t: "key.open", at: T0 + 100, session: "s1" }, { t: "tick", at: T0 + 8100 }, final("", T0 + 8200), { t: "tick", at: T0 + 30_000 });
  assert.equal(r.s.sessions.s1!.on, true);
  r = run(r.s, { t: "tick", at: T0 + 40_000 });
  assert.equal(r.s.sessions.s1!.on, true);
});

test("OQ-V6 on: no 10-minute clock; off keeps today's idle end", () => {
  const on = run(conv(true).s, { t: "tick", at: T0 + 700_000 });
  assert.equal(on.s.sessions.s1!.on, true);
  const off = run(conv(false).s, { t: "tick", at: T0 + 700_000 });
  assert.equal(off.s.sessions.s1!.on, false);
});

test("OQ-V6 on: lock and sleep still end the mode", () => {
  for (const kind of ["lock", "sleep"] as const) {
    const r = run(asked(true).s, { t: kind, at: T0 + 5000 });
    assert.equal(r.s.sessions.s1!.on, false, kind);
  }
});

test("OQ-V6 on: an approval never opens the mic by itself", () => {
  const s = initialConversation({ lang: "en", output: "headphones", autoOpen: true, approvals: "allowed" });
  let r = run(s, { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 }, { t: "line", session: "s1", at: T0 + 10, line: { t: "approval.requested", id: "a1", tool: "Bash" } });
  r = run(r.s, said(sayIds(r.out).at(-1)!, T0 + 3000), { t: "tick", at: T0 + 4000 }, { t: "tick", at: T0 + 20_000 });
  assert.deepEqual(ears(r.out, "listen"), []);
  assert.deepEqual(tones(r.out), []);
});

const toneOf = (out: Effect[]) => out.find((e): e is Extract<Effect, { kind: "tone" }> => e.kind === "tone")!;
const heardOnly = () => {
  const r = run(conv(true).s, question());
  return run(r.s, said(sayIds(r.out).at(-1)!, T0 + 3000));
};

test("OQ-V6 on: the mic opens only after the tone finished playing; a tone that failed opens nothing, with one note", () => {
  const r = run(heardOnly().s, { t: "tick", at: T0 + 4000 });
  assert.equal(tones(r.out).length, 1);
  assert.deepEqual(ears(r.out, "listen"), [], "no listen before the tone was played");
  const rid = toneOf(r.out).rid;
  const done = run(r.s, { t: "tone.done", at: T0 + 4300, rid, ok: true });
  assert.equal(ears(done.out, "listen").length, 1);
  assert.equal(done.s.window?.closesAt, T0 + 4300 + 8000);
  const failed = run(r.s, { t: "tone.done", at: T0 + 4300, rid, ok: false });
  assert.deepEqual(ears(failed.out, "listen"), []);
  assert.deepEqual(noteCodes(failed.out), ["selfopen.no_tone"]);
  assert.equal(failed.s.sessions.s1!.on, true);
  // A late result for another tone opens nothing.
  assert.deepEqual(ears(run(r.s, { t: "tone.done", at: T0 + 4300, rid: "other", ok: true }).out, "listen"), []);
});

test("OQ-V6: turning selfOpen off cancels a scheduled self-open and stops a self-opened capture; a Talk capture stays", () => {
  const off = { t: "settings", at: 0, approvals: "off", autoOpen: false } as const;
  // Scheduled, not yet open.
  const sched = run(heardOnly().s, { ...off, at: T0 + 3500 }, { t: "tick", at: T0 + 4000 });
  assert.deepEqual(tones(sched.out), []);
  assert.deepEqual(ears(sched.out, "listen"), []);
  // Tone playing: its result opens nothing.
  const playing = run(heardOnly().s, { t: "tick", at: T0 + 4000 });
  const after = run(playing.s, { ...off, at: T0 + 4100 }, { t: "tone.done", at: T0 + 4300, rid: toneOf(playing.out).rid, ok: true });
  assert.deepEqual(ears(after.out, "listen"), []);
  // Recording: it is cancelled (no final), and the mode does not end as unanswered.
  const rec = asked(true);
  assert.equal(rec.s.window?.auto, true);
  const stopped = run(rec.s, { ...off, at: T0 + 5000 });
  assert.equal(ears(stopped.out, "cancel").length, 1);
  assert.equal(stopped.s.window, null);
  const later = run(stopped.s, { t: "tick", at: T0 + 30_000 });
  assert.equal(later.s.sessions.s1!.on, true);
  // A capture opened by Talk is the person's own: it stays.
  const talk = run(conv(true).s, { t: "key.open", at: T0 + 100, session: "s1" }, { ...off, at: T0 + 200 });
  assert.deepEqual(ears(talk.out, "cancel"), []);
  assert.notEqual(talk.s.window, null);
});
