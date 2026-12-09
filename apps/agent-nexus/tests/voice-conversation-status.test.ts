import { test } from "node:test";
import assert from "node:assert/strict";
import {
  initialConversation,
  step,
  type ConversationDeps,
  type ConversationEvent,
  type ConversationState,
  type Effect,
  type StatusSession,
} from "../src/voice/conversation.js";
import { parseCommand } from "../src/voice/grammar.js";
import { selectOption } from "../src/voice/options.js";

const T0 = 1_000_000;

const SESSIONS: StatusSession[] = [
  { key: "k-web", name: "Web login refactor", state: "working" },
  { key: "k-api", name: "Billing API", state: "working" },
  { key: "k-docs", name: "Docs cleanup", state: "waiting" },
  { key: "k-old", name: "Old spike", state: "idle" },
];

function depsWith(sessions: readonly StatusSession[] = SESSIONS): ConversationDeps & { read: number } {
  const d = {
    read: 0,
    parse: parseCommand,
    select: selectOption,
    resolveTarget: () => null,
    sessions: () => {
      d.read++;
      return sessions;
    },
  };
  return d;
}

interface Run {
  s: ConversationState;
  out: Effect[];
}

function run(deps: ConversationDeps, s: ConversationState, ...events: ConversationEvent[]): Run {
  const out: Effect[] = [];
  for (const e of events) {
    const r = step(s, e, deps);
    s = r.state;
    out.push(...r.effects);
  }
  return { s, out };
}

const final = (text: string, at: number, lang: "en" | "de" = "en"): ConversationEvent => ({
  t: "ear",
  at,
  ev: { v: 1, t: "voice.final", utt: "u" + at, text, lang, engine: "t", start: at, reason: "silence" },
});
const said = (id: string, at: number): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.said", id } });
const key = (at: number): ConversationEvent => ({ t: "key.open", at, session: "s1" });
const says = (out: Effect[]) => out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd] : []));
const spoken = (out: Effect[]) => says(out).map((c) => c.text).join(" ");
const notesOf = (out: Effect[]) => out.flatMap((e) => (e.kind === "note" ? [e] : []));
const ACTS = ["answer", "interrupt", "start", "dictation", "command"] as const;

function on(lang: "en" | "de", output: "speaker" | "headphones", deps: ConversationDeps): Run {
  return run(deps, initialConversation({ lang, output }), { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 });
}

/** Talk, then the words: only the effects of the words are returned (Talk itself opens the mic). */
function talk(deps: ConversationDeps, r: Run, text: string, lang: "en" | "de" = "en", at = T0 + 10): Run {
  const opened = run(deps, r.s, key(at));
  return run(deps, opened.s, final(text, at + 10, lang));
}

function noAction(out: Effect[]): void {
  for (const k of ACTS) assert.deepEqual(out.filter((e) => e.kind === k), [], k);
  assert.deepEqual(out.filter((e) => e.kind === "ear" && e.cmd.cmd === "listen"), [], "a status answer never opens the mic");
}

for (const [lang, ask, waitAsk] of [
  ["en", "what's running", "who is waiting for me"],
  ["de", "was läuft gerade", "wer wartet auf mich"],
] as const) {
  test(`${lang}: on a speaker, "${ask}" speaks only numbers and no session title`, () => {
    const d = depsWith();
    const r = talk(d, on(lang, "speaker", d), ask, lang);
    const text = spoken(r.out);
    assert.match(text, /2/, "two sessions are working");
    for (const s of SESSIONS) assert.equal(text.includes(s.name), false, `no title on a speaker: ${s.name}`);
    assert.ok(d.read >= 1, "answered from the window's session list");
    noAction(r.out);
    const note = notesOf(r.out).find((n) => n.code === "status.summary");
    assert.ok(note, "the names are shown in the window");
    assert.deepEqual(note.params, { running: "Web login refactor, Billing API", waiting: "Docs cleanup" });
  });

  test(`${lang}: with headphones the titles may be spoken`, () => {
    const d = depsWith();
    const r = talk(d, on(lang, "headphones", d), ask, lang);
    const text = spoken(r.out);
    assert.match(text, /Web login refactor/);
    assert.match(text, /Docs cleanup/);
    noAction(r.out);
  });

  test(`${lang}: "${waitAsk}" counts the sessions waiting for the person`, () => {
    const d = depsWith();
    const r = talk(d, on(lang, "speaker", d), waitAsk, lang);
    const text = spoken(r.out);
    assert.ok(text.length > 0);
    assert.equal(text.includes("Docs cleanup"), false);
    assert.deepEqual(notesOf(r.out).find((n) => n.code === "status.summary")?.params, { running: "Web login refactor, Billing API", waiting: "Docs cleanup" });
    noAction(r.out);
  });

  test(`${lang}: the status answer opens no follow-up window even after it was heard`, () => {
    const d = depsWith();
    let r = talk(d, on(lang, "speaker", d), ask, lang);
    for (const c of says(r.out)) r = run(d, r.s, said(c.id, T0 + 500));
    r = run(d, r.s, { t: "tick", at: T0 + 5000 });
    assert.equal(r.s.window, null);
    assert.equal(r.s.openAt, null);
    noAction(r.out);
  });
}

test("a named session is answered with its state; on a speaker without its title", () => {
  const d = depsWith();
  const r = talk(d, on("en", "speaker", d), "status of docs");
  assert.match(spoken(r.out), /waiting/i);
  assert.equal(spoken(r.out).includes("Docs cleanup"), false);
  assert.deepEqual(notesOf(r.out).find((n) => n.code === "status.session")?.params, { name: "Docs cleanup", state: "waiting" });
  noAction(r.out);
  const h = talk(d, on("en", "headphones", d), "status of docs");
  assert.match(spoken(h.out), /Docs cleanup/);
});

test("two similar names lead to a question, never a guess", () => {
  const d = depsWith([
    { key: "a", name: "Web login", state: "working" },
    { key: "b", name: "Web logout", state: "idle" },
  ]);
  const r = talk(d, on("en", "speaker", d), "status of web");
  const n = notesOf(r.out).find((x) => x.code === "status.ambiguous");
  assert.ok(n, "a question");
  assert.deepEqual(n.params, { names: "Web login, Web logout" });
  assert.match(spoken(r.out), /ask again/i);
  assert.equal(spoken(r.out).includes("Web login"), false, "no title on a speaker");
  assert.equal(notesOf(r.out).some((x) => x.code === "status.session"), false);
  noAction(r.out);
  const de = talk(d, on("de", "headphones", d), "status von web", "de");
  assert.match(spoken(de.out), /Welche:/);
  assert.match(spoken(de.out), /Web login/);
});

test("an unknown name is said to be unknown", () => {
  const d = depsWith();
  const r = talk(d, on("de", "speaker", d), "status von zebra", "de");
  assert.deepEqual(notesOf(r.out).find((x) => x.code === "status.unknown")?.params, { name: "zebra" });
  assert.ok(spoken(r.out).length > 0);
  noAction(r.out);
});

test("D8: outside conversation mode a status question says nothing and reads nothing", () => {
  const d = depsWith();
  const r = run(d, initialConversation({ lang: "en", output: "headphones" }), key(T0 + 10), final("what's running", T0 + 20));
  assert.deepEqual(r.out, []);
  assert.equal(d.read, 0);
});

// --- later --------------------------------------------------------------------------------------

const question = (id = "q1", at = T0 + 5): ConversationEvent => ({
  t: "line",
  session: "s1",
  at,
  line: { t: "question.requested", id, questions: [{ question: "Which database?", options: ["Postgres", "SQLite"] }] },
});

for (const [lang, later] of [
  ["en", "ask me later"],
  ["de", "später"],
] as const) {
  test(`${lang}: "${later}" with a question open keeps it on screen without answering it`, () => {
    const d = depsWith();
    let r = talk(d, run(d, on(lang, "headphones", d).s, question()), later, lang);
    noAction(r.out);
    assert.ok(notesOf(r.out).some((n) => n.code === "later.kept"));
    assert.ok(spoken(r.out).length > 0, "a short acknowledgement");
    assert.equal(r.s.window, null, "the follow-up window is closed");
    assert.equal(r.s.openAt, null);
    assert.deepEqual(r.s.sessions.s1!.open, []);
    // The same question arriving again is not read out again, nor when the mode comes back.
    r = run(d, r.s, question("q1", T0 + 30));
    assert.deepEqual(says(r.out), [], "a replayed announcement of it is not spoken again");
    const again = run(d, r.s, { t: "mode", session: "s1", on: false, at: T0 + 40 }, { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 + 50 });
    assert.equal(spoken(again.out).includes("Which database"), false);
  });

  test(`${lang}: "${later}" with nothing open says so and does nothing else`, () => {
    const d = depsWith();
    const r = talk(d, on(lang, "speaker", d), later, lang);
    noAction(r.out);
    assert.ok(notesOf(r.out).some((n) => n.code === "later.none"));
    assert.ok(spoken(r.out).length > 0);
  });
}

test("later hushes the announcement of the question still being spoken", () => {
  const d = depsWith();
  const r = talk(d, run(d, on("en", "headphones", d).s, question()), "later");
  assert.ok(r.out.some((e) => e.kind === "ear" && e.cmd.cmd === "hush"));
});

test("D8: outside conversation mode later says nothing", () => {
  const d = depsWith();
  const r = run(d, initialConversation({ lang: "en", output: "headphones" }), question(), key(T0 + 10), final("later", T0 + 20));
  assert.deepEqual(r.out, []);
});

// --- review round: ambiguity, settled binding, working and waiting at once ----------------------

test("an ambiguous named status never invites a bare name and leaves nothing a next word could act on", () => {
  const sessions: StatusSession[] = [
    { key: "a", name: "One", state: "working" },
    { key: "b", name: "One More", state: "idle" },
  ];
  const d = depsWith(sessions);
  const q: ConversationEvent = {
    t: "line",
    session: "s1",
    at: T0 + 5,
    line: { t: "question.requested", id: "q1", questions: [{ question: "Which one?", options: ["One", "Two"] }] },
  };
  for (const lang of ["en", "de"] as const) {
    const ask = lang === "en" ? "status of one" : "status von one";
    const r = talk(d, run(d, on(lang, "headphones", d).s, q), ask, lang);
    const text = spoken(r.out) + " " + notesOf(r.out).map((n) => n.text ?? "").join(" ");
    assert.ok(notesOf(r.out).some((n) => n.code === "status.ambiguous"));
    assert.doesNotMatch(text, /say (its|the|their) .*name|its name again|sag.*namen|namen noch einmal|Which session:|Welche Sitzung:/i, lang);
    assert.match(text, /full|ganzen|vollst/i, "asks to ask again with the whole question");
    noAction(r.out);
    assert.equal(r.s.window, null);
    assert.deepEqual(r.s.sessions.s1!.open.map((x) => x.id), ["q1"], "the open question is untouched by the status step");
  }
});

test("later with a bound question that is already settled touches nothing else", () => {
  const d = depsWith();
  const base = run(d, on("en", "headphones", d).s, question("qa", T0 + 5));
  const opened = run(d, base.s, key(T0 + 10));
  const settled = run(d, opened.s, { t: "line", session: "s1", at: T0 + 12, line: { t: "question.resolved", id: "qa" } });
  const withB = run(d, settled.s, question("qb", T0 + 14));
  const r = run(d, withB.s, final("later", T0 + 20));
  assert.deepEqual(r.s.sessions.s1!.open.map((x) => x.id), ["qb"], "the other open question is not deferred");
  assert.equal(notesOf(r.out).some((n) => n.code === "later.kept"), false);
});

test("a session working and needing the person counts as running and as waiting", () => {
  const sessions: StatusSession[] = [
    { key: "a", name: "Alpha", state: "working", needsYou: true },
    { key: "b", name: "Beta", state: "working" },
  ];
  const d = depsWith(sessions);
  const r = talk(d, on("en", "speaker", d), "what's running");
  assert.match(spoken(r.out), /2 sessions are running, one is waiting for you/);
  assert.deepEqual(notesOf(r.out).find((n) => n.code === "status.summary")?.params, { running: "Alpha, Beta", waiting: "Alpha" });
  const named = talk(d, on("en", "headphones", d), "status of alpha");
  assert.match(spoken(named.out), /working/);
  assert.match(spoken(named.out), /waiting for you/);
  const de = talk(d, on("de", "headphones", d), "status von alpha", "de");
  assert.match(spoken(de.out), /arbeitet/);
  assert.match(spoken(de.out), /wartet auf dich/);
});
