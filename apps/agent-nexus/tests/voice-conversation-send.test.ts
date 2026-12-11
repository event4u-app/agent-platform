import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommand } from "../src/voice/grammar.js";
import {
  initialConversation,
  step,
  type ConversationDeps,
  type ConversationEvent,
  type ConversationState,
  type Effect,
  type SendResult,
  type StatusSession,
} from "../src/voice/conversation.js";

// 2.6 in the window: "tell <session>: <text>" in conversation mode, behind voice.sendOthers (off by default).

const T0 = 1_000_000;
let listed: StatusSession[] = [];
const resetListed = () => {
  listed = [
    { key: "s1", name: "Alpha", state: "idle" },
    { key: "s-back", name: "Backend", state: "working" },
    { key: "s-term", name: "Terminal", state: "idle" },
  ];
};
resetListed();

const deps: ConversationDeps = {
  parse: parseCommand,
  select: () => null,
  resolveTarget: () => null,
  sessions: () => listed,
  resolveSendTarget: (spoken) => {
    const s = spoken.trim().toLowerCase();
    if (s === "backend") return { key: "s-back", name: "Backend" };
    if (s === "terminal") return { key: "s-term", name: "Terminal" };
    if (s === "alpha") return { key: "s1", name: "Alpha" };
    if (s === "web") return { ask: ["Web App", "Web Site"] };
    return null;
  },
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

const says = (out: Effect[]) => out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd] : []));
const spokenText = (out: Effect[]) => says(out).map((c) => c.text).join(" ");
const lastSayId = (out: Effect[]) => says(out).at(-1)!.id;
const notes = (out: Effect[]) => out.flatMap((e) => (e.kind === "note" ? [e] : []));
const noteCodes = (out: Effect[]) => notes(out).map((n) => n.code);
const sends = (out: Effect[]) => out.flatMap((e) => (e.kind === "send" ? [e] : []));
const dictations = (out: Effect[]) => out.flatMap((e) => (e.kind === "dictation" ? [e] : []));

const conv = (extra: Partial<ConversationState["config"]> = {}) => initialConversation({ lang: "en", output: "speaker", sendOthers: true, ...extra });
const on = (s: ConversationState, at = T0): Run => run(s, { t: "mode", session: "s1", name: "Alpha", on: true, at });
const key = (at: number): ConversationEvent => ({ t: "key.open", at });
const final = (text: string, at: number): ConversationEvent => ({
  t: "ear",
  at,
  ev: { v: 1, t: "voice.final", utt: "u" + at, text, lang: "en", engine: "t", start: at, reason: "silence" },
});
const said = (id: string, at: number): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.said", id } });
const result = (rid: string, r: SendResult, at = T0 + 900): ConversationEvent => ({ t: "send.result", session: "s1", at, rid, result: r });

/** "tell backend: …" was announced; nothing heard yet. */
function asked(text = "tell backend: run the tests again", extra: Partial<ConversationState["config"]> = {}): Run {
  return run(on(conv(extra)).s, key(T0 + 10), final(text, T0 + 20));
}

/** The announcement was heard to its end: a yes now counts. */
function armed(text?: string, extra?: Partial<ConversationState["config"]>): Run {
  const a = asked(text, extra);
  const r = run(a.s, said(lastSayId(a.out), T0 + 100));
  return { s: r.s, out: [...a.out, ...r.out] };
}

function confirmed(): Run & { rid: string } {
  const a = armed();
  const r = run(a.s, key(T0 + 150), final("yes", T0 + 200));
  const [fx] = sends(r.out);
  assert.ok(fx, "a heard yes sends");
  return { ...r, rid: fx.rid };
}

test("2.6: the setting is off by default: nothing is sent, and the note says where to turn it on", () => {
  assert.equal(initialConversation().config.sendOthers, false);
  const r = run(on(initialConversation({ lang: "en", output: "speaker" })).s, key(T0 + 10), final("tell backend: run the tests", T0 + 20));
  assert.deepEqual(sends(r.out), []);
  assert.deepEqual(dictations(r.out), []);
  assert.ok(noteCodes(r.out).includes("send.off"));
  assert.match(spokenText(r.out), /Settings, Voice/);
});

test("2.6: the settings event turns sending on, and anything but true keeps it off", () => {
  const s = on(conv({ sendOthers: false })).s;
  const onNow = run(s, { t: "settings", at: T0 + 5, approvals: "off", autoOpen: false, sendOthers: true });
  assert.equal(onNow.s.config.sendOthers, true);
  const unknown = run(onNow.s, { t: "settings", at: T0 + 6, approvals: "off", autoOpen: false });
  assert.equal(unknown.s.config.sendOthers, false);
});

test("2.6: the open chat itself gets the text in its composer like dictation, never sent (D4), whatever the setting", () => {
  for (const sendOthers of [true, false]) {
    const r = run(on(conv({ sendOthers })).s, key(T0 + 10), final("tell alpha: fix the login", T0 + 20));
    assert.deepEqual(sends(r.out), []);
    assert.deepEqual(dictations(r.out), [{ kind: "dictation", session: "s1", text: "fix the login" }]);
  }
});

test("2.6: two similar names lead to a question, the names on the screen, and nothing is sent", () => {
  const r = asked("tell web: deploy it");
  assert.deepEqual(sends(r.out), []);
  assert.match(spokenText(r.out), /2 sessions match/);
  const n = notes(r.out).find((x) => x.code === "send.ambiguous");
  assert.deepEqual(n?.params, { names: "Web App, Web Site" });
  assert.equal(r.s.sessions.s1!.pendingSend, null);
});

test("2.6: an unknown name is said as no such session, nothing is sent, and never to all", () => {
  const r = asked("tell everyone: stop");
  assert.deepEqual(sends(r.out), []);
  assert.deepEqual(notes(r.out).find((x) => x.code === "send.unknown")?.params, { name: "everyone" });
  assert.match(spokenText(r.out), /don't know a session/);
});

test("2.6: an empty text asks for the text and sends nothing", () => {
  const r = asked("tell backend:");
  assert.deepEqual(sends(r.out), []);
  assert.ok(noteCodes(r.out).includes("send.no_text"));
});

test("2.6, 4.2, D11: on a speaker the announcement names only the target and the word count; the window shows the text", () => {
  const r = asked("tell backend: rotate the secret token now");
  assert.deepEqual(sends(r.out), [], "named before sending");
  const text = spokenText(r.out);
  assert.match(text, /Backend/);
  assert.match(text, /5 words/);
  assert.doesNotMatch(text, /rotate|secret|token/);
  const n = notes(r.out).find((x) => x.code === "send.announced");
  assert.deepEqual(n?.params, { name: "Backend", text: "rotate the secret token now", words: "5" });
});

test("2.6, D11: with headphones the announcement may read the text", () => {
  const r = asked("tell backend: run the tests", { output: "headphones" });
  assert.match(spokenText(r.out), /run the tests/);
});

test("2.6: a yes before the announcement was heard sends nothing and cancels", () => {
  const a = asked();
  const r = run(a.s, key(T0 + 50), final("yes", T0 + 60));
  assert.deepEqual(sends(r.out), []);
  assert.ok(noteCodes(r.out).includes("send.cancelled"));
  // The announcement ending afterwards arms nothing.
  const later = run(r.s, said(lastSayId(a.out), T0 + 100), key(T0 + 150), final("yes", T0 + 200));
  assert.deepEqual(sends(later.out), []);
});

test("2.6: a heard yes sends once, bound to its request; a replayed yes sends nothing more", () => {
  const c = confirmed();
  assert.deepEqual(sends(c.out), [{ kind: "send", session: "s1", rid: c.rid, target: "s-back", text: "run the tests again" }]);
  const again = run(c.s, key(T0 + 300), final("yes", T0 + 310));
  assert.deepEqual(sends(again.out), [], "a second yes is not a second send");
});

test("2.6: a yes after the confirmation expired sends nothing", () => {
  const a = armed();
  const r = run(a.s, { t: "tick", at: T0 + 100 + 15_001 }, key(T0 + 16_000), final("yes", T0 + 16_100));
  assert.deepEqual(sends(r.out), []);
  assert.ok(noteCodes(r.out).includes("send.cancelled"));
});

test("2.6: a no cancels, and says so", () => {
  const a = armed();
  const r = run(a.s, key(T0 + 150), final("no", T0 + 200));
  assert.deepEqual(sends(r.out), []);
  assert.ok(noteCodes(r.out).includes("send.cancelled"));
  assert.match(spokenText(r.out), /Nothing was sent/);
});

test("2.6: quiet hours: the announcement cannot be heard, so no confirmation is possible and the note says so", () => {
  const r = asked("tell backend: run the tests", { quiet: { start: 0, end: 24 * 60 } });
  assert.deepEqual(says(r.out), []);
  assert.equal(r.s.sessions.s1!.pendingSend, null);
  const n = notes(r.out).find((x) => x.code === "send.quiet");
  assert.deepEqual(n?.params, { name: "Backend", text: "run the tests" });
  const later = run(r.s, key(T0 + 300), final("yes", T0 + 310));
  assert.deepEqual(sends(later.out), []);
});

test("2.6: an announcement the OS voice failed to speak is not confirmable", () => {
  const a = asked();
  const r = run(
    a.s,
    { t: "ear", at: T0 + 90, ev: { v: 1, t: "voice.error", code: "no_device", message: "OS voice: speech synthesis unavailable" } },
    said(lastSayId(a.out), T0 + 100),
    key(T0 + 150),
    final("yes", T0 + 200),
  );
  assert.deepEqual(sends(r.out), []);
  assert.ok(noteCodes(r.out).includes("send.cancelled"));
});

for (const [why, ev] of [
  ["lock", { t: "lock", at: T0 + 120 }],
  ["sleep", { t: "sleep", at: T0 + 120 }],
  ["mode off", { t: "mode", session: "s1", on: false, at: T0 + 120 }],
  ["the setting turned off", { t: "settings", at: T0 + 120, approvals: "off", autoOpen: false, sendOthers: false }],
  ["the target session gone", { t: "session.gone", session: "s-back", at: T0 + 120 }],
] as [string, ConversationEvent][]) {
  test(`2.6: ${why} drops the pending send with a note`, () => {
    const a = armed();
    const r = run(a.s, ev);
    assert.equal(r.s.sessions.s1?.pendingSend ?? null, null);
    assert.ok(noteCodes(r.out).some((c) => c.startsWith("send.")), noteCodes(r.out).join(","));
    const later = run(r.s, { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 + 130 }, key(T0 + 140), final("yes", T0 + 150));
    assert.deepEqual(sends(later.out), []);
  });
}

test("2.6: the target missing from the window's list when yes is heard sends nothing", () => {
  const a = armed();
  listed = listed.filter((x) => x.key !== "s-back");
  try {
    const r = run(a.s, key(T0 + 150), final("yes", T0 + 200));
    assert.deepEqual(sends(r.out), []);
    assert.ok(noteCodes(r.out).includes("send.target_gone"));
  } finally {
    resetListed();
  }
});

test("2.6: the own session gone drops the pending send", () => {
  const a = armed();
  const r = run(a.s, { t: "session.gone", session: "s1", at: T0 + 120 });
  assert.equal(r.s.sessions.s1, undefined);
});

test("2.6: hush while the announcement is spoken drops the pending send", () => {
  let s = on(conv()).s;
  s = run(s, { t: "line", session: "s1", at: T0 + 5, line: { t: "question.requested", id: "q1", questions: [{ question: "Which one?", options: ["A", "B"] }] } }).s;
  const a = run(s, key(T0 + 10), final("tell backend: run the tests", T0 + 20));
  assert.ok(a.s.sessions.s1!.pendingSend);
  // The question being read out is settled elsewhere: all speech stops, and the cut announcement is no confirmation.
  const r = run(a.s, { t: "line", session: "s1", at: T0 + 30, line: { t: "question.resolved", id: "q1" } });
  assert.equal(r.s.sessions.s1!.pendingSend, null);
  assert.ok(noteCodes(r.out).includes("send.cancelled"));
  const later = run(r.s, said(lastSayId(a.out), T0 + 100), key(T0 + 150), final("yes", T0 + 200));
  assert.deepEqual(sends(later.out), []);
});

test("2.6: the spoken outcome comes from the CLI's answer only, never 'sent' before it", () => {
  const c = confirmed();
  assert.doesNotMatch(spokenText(c.out), /Sent to/);
  const chat = run(c.s, result(c.rid, { status: "delivered", via: "chat", reason: "" }));
  assert.match(spokenText(chat.out), /Sent to Backend/);
  assert.deepEqual(notes(chat.out).find((x) => x.code === "send.sent")?.params, { name: "Backend" });
});

test("2.6: a hosted session: put into its input line, press Enter there", () => {
  const c = confirmed();
  const r = run(c.s, result(c.rid, { status: "delivered", via: "host", reason: "" }));
  assert.match(spokenText(r.out), /input line/);
  assert.match(spokenText(r.out), /Enter/);
  assert.ok(noteCodes(r.out).includes("send.typed"));
});

test("2.6: queued is said as queued", () => {
  const c = confirmed();
  const r = run(c.s, result(c.rid, { status: "queued", via: "chat", reason: "" }));
  assert.match(spokenText(r.out), /Queued for Backend/);
});

test("2.6 verify: a hosted session with a draft: the CLI's refusal sentence is shown and spoken as could-not-send", () => {
  const c = confirmed();
  const sentence = "Session s-term has a draft in its input line; send it or clear it first.";
  const r = run(c.s, result(c.rid, { status: "refused", via: null, reason: sentence }));
  assert.match(spokenText(r.out), /Could not send to Backend/);
  assert.doesNotMatch(spokenText(r.out), /draft/, "the reason is on the screen, not on the speaker");
  const n = notes(r.out).find((x) => x.code === "send.failed");
  assert.equal(n?.level, "refused");
  assert.deepEqual(n?.params, { name: "Backend", reason: sentence });
});

for (const status of ["expired", "failed"] as const) {
  test(`2.6: ${status} is said as could not send`, () => {
    const c = confirmed();
    const r = run(c.s, result(c.rid, { status, via: null, reason: "gone" }));
    assert.match(spokenText(r.out), /Could not send/);
    assert.ok(noteCodes(r.out).includes("send.failed"));
  });
}

test("2.6: a CLI that has no voice send is said as could not send, with its own note", () => {
  const c = confirmed();
  const r = run(c.s, result(c.rid, { status: "unsupported", via: null, reason: "" }));
  assert.match(spokenText(r.out), /Could not send/);
  assert.ok(noteCodes(r.out).includes("send.unsupported"));
});

test("2.6: only the pending request's result counts; another rid and a replayed result say nothing", () => {
  const c = confirmed();
  const other = run(c.s, result("r999", { status: "delivered", via: "chat", reason: "" }));
  assert.deepEqual(says(other.out), []);
  assert.deepEqual(notes(other.out), []);
  const first = run(other.s, result(c.rid, { status: "delivered", via: "chat", reason: "" }));
  const replay = run(first.s, result(c.rid, { status: "delivered", via: "chat", reason: "" }));
  assert.deepEqual(says(replay.out), []);
  assert.deepEqual(notes(replay.out), []);
});

test("2.6: a result after the mode ended is noted, not spoken", () => {
  const c = confirmed();
  const off = run(c.s, { t: "mode", session: "s1", on: false, at: T0 + 400 });
  const r = run(off.s, result(c.rid, { status: "delivered", via: "chat", reason: "" }));
  assert.deepEqual(says(r.out), []);
  assert.ok(noteCodes(r.out).includes("send.sent"));
});

test("2.6 verify: a chat and a hosted session both receive the text, once per confirmed request, never for a partial", () => {
  let s = on(conv()).s;
  const effects: Effect[] = [];
  for (const [i, name] of [["1", "backend"], ["2", "terminal"]] as const) {
    const base = T0 + Number(i) * 1000;
    const a = run(
      s,
      key(base),
      { t: "ear", at: base + 5, ev: { v: 1, t: "voice.partial", utt: "p" + i, text: `tell ${name}: hello` } },
      final(`tell ${name}: hello there`, base + 10),
    );
    effects.push(...a.out);
    const r = run(a.s, said(lastSayId(a.out), base + 100), key(base + 150), final("yes", base + 200), key(base + 250), final("yes", base + 260));
    effects.push(...r.out);
    s = r.s;
  }
  assert.deepEqual(
    sends(effects).map((e) => [e.target, e.text]),
    [
      ["s-back", "hello there"],
      ["s-term", "hello there"],
    ],
  );
  assert.equal(new Set(sends(effects).map((e) => e.rid)).size, 2);
});

test("2.6: outside conversation mode a send is never parsed or sent", () => {
  const r = run(conv(), key(T0 + 10), final("tell backend: run the tests", T0 + 20));
  assert.deepEqual(r.out, []);
});

test("2.6, D14: 'tell backend: allow' is a message for backend, never an approval", () => {
  let s = on(conv({ approvals: "allowed" })).s;
  s = run(s, { t: "line", session: "s1", at: T0 + 5, line: { t: "approval.requested", id: "a1", tool: "Bash" } }).s;
  const a = run(s, key(T0 + 10), final("tell backend: allow", T0 + 20));
  assert.equal(a.out.some((e) => e.kind === "approve"), false);
  const r = run(a.s, said(lastSayId(a.out), T0 + 100), key(T0 + 150), final("yes", T0 + 200));
  assert.equal(r.out.some((e) => e.kind === "approve"), false);
  assert.deepEqual(sends(r.out).map((e) => e.text), ["allow"]);
});

test("2.6: German speech", () => {
  const s = on(initialConversation({ lang: "de", output: "speaker", sendOthers: true })).s;
  const a = run(s, key(T0 + 10), { t: "ear", at: T0 + 20, ev: { v: 1, t: "voice.final", utt: "u", text: "sag backend: mach weiter", lang: "de", engine: "t", start: T0, reason: "silence" } });
  assert.match(spokenText(a.out), /2 Wörter an Backend/);
});

// --- Review findings (2.6) ------------------------------------------------------------------------

const yesNoQuestion = (at: number, id = "q1"): ConversationEvent => ({
  t: "line",
  session: "s1",
  at,
  line: { t: "question.requested", id, questions: [{ question: "Deploy now?", options: ["Yes", "No"] }] },
});
const answers = (out: Effect[]) => out.flatMap((e) => (e.kind === "answer" ? [e] : []));
const pickDeps: ConversationDeps = { ...deps, select: (text, _lang, options) => { const i = options.findIndex((o) => o.toLowerCase() === text.trim().toLowerCase()); return i < 0 ? null : i; } };
function runWith(d: ConversationDeps, s: ConversationState, ...events: ConversationEvent[]): Run {
  const out: Effect[] = [];
  for (const e of events) {
    const r = step(s, e, d);
    s = r.state;
    out.push(...r.effects);
  }
  return { s, out };
}

test("review 1: a yes said into a recording opened for the open chat's question answers it and never confirms the send", () => {
  const a = armed();
  // The chat asks "Deploy now? Yes / No" while the send waits; Talk now binds to that question.
  const r = runWith(pickDeps, a.s, yesNoQuestion(T0 + 120), key(T0 + 150), final("yes", T0 + 200));
  assert.deepEqual(sends(r.out), [], "the question's yes is no send confirmation");
  assert.deepEqual(answers(r.out).map((x) => [x.questionId, x.index]), [["q1", 0]]);
});

test("review 1: a yes in the mic that opened by itself for a question never confirms the send", () => {
  const a = armed(undefined, { autoOpen: true });
  let r = runWith(pickDeps, a.s, yesNoQuestion(T0 + 120));
  r = runWith(pickDeps, r.s, said(lastSayId(r.out), T0 + 130), { t: "tick", at: T0 + 1200 });
  const tone = r.out.find((e) => e.kind === "tone");
  assert.ok(tone && tone.kind === "tone");
  r = runWith(pickDeps, r.s, { t: "tone.done", at: T0 + 1300, rid: tone.rid, ok: true }, final("yes", T0 + 1400));
  assert.deepEqual(sends(r.out), []);
  assert.deepEqual(answers(r.out).map((x) => x.questionId), ["q1"]);
});

test("review 1: an interrupt confirmation shares the binding: a yes to the chat's question interrupts nothing", () => {
  const d: ConversationDeps = { ...pickDeps, resolveTarget: (spoken) => ((spoken ?? "").trim().toLowerCase() === "backend" ? { key: "s-back", name: "Backend" } : null) };
  let r = runWith(d, on(conv()).s, key(T0 + 10), final("interrupt backend", T0 + 20));
  assert.ok(r.s.sessions.s1!.pendingInterrupt);
  r = runWith(d, r.s, said(lastSayId(r.out), T0 + 100), yesNoQuestion(T0 + 120), key(T0 + 150), final("yes", T0 + 200));
  assert.equal(r.out.some((e) => e.kind === "interrupt"), false);
  assert.deepEqual(answers(r.out).map((x) => x.questionId), ["q1"]);
});

for (const text of ["yes, don't", "yes, don’t", "yes don t", "yes, didn’t", "ja, nicht"]) {
  test(`review 2: "${text}" confirms nothing`, () => {
    const a = armed();
    const r = run(a.s, key(T0 + 150), final(text, T0 + 200));
    assert.deepEqual(sends(r.out), []);
    assert.ok(noteCodes(r.out).includes("send.cancelled"));
  });
}

test("review 3: a target whose name the speech filter would not say is never armed; the note says to send from the session", () => {
  const pathy = { key: "s-path", name: "~/work/api/backend" } as const;
  const d: ConversationDeps = { ...deps, resolveSendTarget: () => ({ ...pathy }) };
  const r = runWith(d, on(conv()).s, key(T0 + 10), final("tell api: run the tests", T0 + 20));
  assert.equal(r.s.sessions.s1!.pendingSend, null);
  assert.doesNotMatch(spokenText(r.out), /words|Say yes|~/);
  const n = notes(r.out).find((x) => x.code === "send.unspoken");
  assert.equal(n?.level, "refused");
  assert.deepEqual(n?.params, { name: pathy.name });
  assert.match(spokenText(r.out), /from the session itself/);
  const later = runWith(d, r.s, key(T0 + 300), final("yes", T0 + 310));
  assert.deepEqual(sends(later.out), []);
  // With headphones the path is read, so the name was spoken and the send is armed.
  const ears = runWith(d, on(conv({ output: "headphones" })).s, key(T0 + 10), final("tell api: run the tests", T0 + 20));
  assert.ok(ears.s.sessions.s1!.pendingSend);
});

test("review 4: on a speaker an ambiguous name is answered with a count, the names only on the screen", () => {
  const r = asked("tell web: deploy it");
  const text = spokenText(r.out);
  assert.doesNotMatch(text, /Web App|Web Site/);
  assert.match(text, /2 sessions match/);
  assert.match(text, /on the screen/);
  assert.deepEqual(notes(r.out).find((x) => x.code === "send.ambiguous")?.params, { names: "Web App, Web Site" });
  const de = run(on(initialConversation({ lang: "de", output: "speaker", sendOthers: true })).s, key(T0 + 10), final("sag web: deploy", T0 + 20));
  assert.doesNotMatch(spokenText(de.out), /Web App|Web Site/);
  assert.match(spokenText(de.out), /2 Sitzungen/);
  // Headphones may read them.
  const ears = asked("tell web: deploy it", { output: "headphones" });
  assert.match(spokenText(ears.out), /Web App or Web Site/);
});

test("review 6: a yes heard inside quiet hours confirms nothing, and the note says why", () => {
  const a = armed();
  const night = { ...a.s, config: { ...a.s.config, quiet: { start: 0, end: 24 * 60 } } };
  const r = run(night, key(T0 + 150), final("yes", T0 + 200));
  assert.deepEqual(sends(r.out), []);
  assert.deepEqual(notes(r.out).find((x) => x.code === "send.quiet")?.params, { name: "Backend", text: "run the tests again" });
});

test("review 8: a second confirmed send keeps the first one's receipt", () => {
  const c = confirmed();
  const a = run(c.s, key(T0 + 300), final("tell terminal: hello there", T0 + 310));
  const b = run(a.s, said(lastSayId(a.out), T0 + 400), key(T0 + 450), final("yes", T0 + 500));
  const [second] = sends(b.out);
  assert.ok(second);
  const first = run(b.s, result(c.rid, { status: "delivered", via: "chat", reason: "" }));
  assert.match(spokenText(first.out), /Sent to Backend/);
  const then = run(first.s, result(second.rid, { status: "delivered", via: "host", reason: "" }));
  assert.match(spokenText(then.out), /input line of Terminal/);
});

test("review 12: like a start confirmation, a heard send announcement opens the mic once with selfOpen off, without a tone", () => {
  const a = armed(undefined, { autoOpen: false });
  const r = run(a.s, { t: "tick", at: T0 + 1200 });
  assert.equal(r.out.some((e) => e.kind === "tone"), false);
  assert.equal(r.out.filter((e) => e.kind === "ear" && e.cmd.cmd === "listen").length, 1);
  const y = run(r.s, final("yes", T0 + 1300));
  assert.equal(sends(y.out).length, 1);
});

test("review 10: a mode, model or account phrase inside a send's text stays text", () => {
  for (const [lang, said, text] of [
    ["en", "Tell Backend: switch to Opus", "switch to Opus"],
    ["en", "tell backend: switch to plan mode", "switch to plan mode"],
    ["en", "message backend: change the account", "change the account"],
    ["de", "Sag Backend: wechsel in den Plan Modus", "wechsel in den Plan Modus"],
  ] as const) {
    assert.deepEqual(parseCommand(said, lang), { kind: "send", session: lang === "de" || said.startsWith("Tell") ? "Backend" : "backend", text }, said);
  }
  // Without a send around it, the refusal stands.
  assert.equal(parseCommand("switch to Opus", "en").kind, "refused");
  assert.equal(parseCommand("wechsel in den Plan Modus", "de").kind, "refused");
  // A refusal in the session's name is not hidden by the colon.
  assert.equal(parseCommand("tell switch to opus: hi", "en").kind, "refused");
});

test("review 1: Talk answers what was asked last: a send announced after the open question is confirmed by its yes", () => {
  let s = on(conv()).s;
  s = runWith(pickDeps, s, yesNoQuestion(T0 + 5)).s;
  const a = runWith(pickDeps, s, key(T0 + 10), final("tell backend: run the tests", T0 + 20));
  const r = runWith(pickDeps, a.s, said(lastSayId(a.out), T0 + 100), key(T0 + 150), final("yes", T0 + 200));
  assert.equal(sends(r.out).length, 1);
  assert.deepEqual(answers(r.out), []);
});
