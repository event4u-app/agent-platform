import { test } from "node:test";
import assert from "node:assert/strict";
import { initialConversation, step, type ConversationDeps, type ConversationEvent, type ConversationState, type Effect } from "../src/voice/conversation.js";
import { parseCommand } from "../src/voice/grammar.js";
import { selectOption } from "../src/voice/options.js";
import { pickTarget, type TargetSession } from "../src/voice/target.js";
import type { VoiceLang } from "../src/protocol/voice.js";

const T0 = 1_000_000;
const SESSIONS: TargetSession[] = [
  { key: "s1", name: "Alpha", project: "web", waiting: false },
  { key: "s2", name: "Bravo", project: "api", waiting: false },
];

// The reducer asks for one resolved session; pickTarget answers with a pick, so only a single target counts.
const deps: ConversationDeps = {
  parse: parseCommand,
  select: selectOption,
  resolveTarget: (spoken, session) => {
    const pick = pickTarget(spoken, { sessions: SESSIONS, openKey: session });
    if (!("target" in pick)) return null;
    const hit = SESSIONS.find((s) => s.key === pick.target);
    return hit ? { key: hit.key, name: hit.name } : null;
  },
};

function run(s: ConversationState, ...events: ConversationEvent[]): { s: ConversationState; out: Effect[] } {
  const out: Effect[] = [];
  for (const e of events) {
    const r = step(s, e, deps);
    s = r.state;
    out.push(...r.effects);
  }
  return { s, out };
}

const start = (lang: VoiceLang) => run(initialConversation({ lang, output: "headphones" }), { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 });
const question: ConversationEvent = {
  t: "line",
  session: "s1",
  at: T0 + 10,
  line: { t: "question.requested", id: "q1", questions: [{ question: "Which database?", options: ["Postgres", "SQLite"] }] },
};
const approval: ConversationEvent = { t: "line", session: "s1", at: T0 + 10, line: { t: "approval.requested", id: "a1", tool: "Bash" } };
const key = (at: number): ConversationEvent => ({ t: "key.open", at });
const final = (text: string, at: number, lang: VoiceLang): ConversationEvent => ({
  t: "ear",
  at,
  ev: { v: 1, t: "voice.final", utt: `u${at}`, text, lang, engine: "t", start: at, reason: "silence" },
});
const said = (out: Effect[], at: number): ConversationEvent => {
  const ids = out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd.id] : []));
  return { t: "ear", at, ev: { v: 1, t: "voice.said", id: ids.at(-1)! } };
};
const kinds = (out: Effect[], k: Effect["kind"]) => out.filter((e) => e.kind === k);
const ears = (out: Effect[], cmd: string) => out.filter((e) => e.kind === "ear" && e.cmd.cmd === cmd);

for (const [lang, second, stop, cancel, yes, allow] of [
  ["de", "die zweite", "stopp", "brich alpha ab", "ja", "erlauben"],
  ["en", "the second", "stop", "cancel alpha", "yes", "allow"],
] as const) {
  test(`${lang}: "${second}" answers option 2 of the announced question, bound to its id`, () => {
    const r = run(start(lang).s, question, key(T0 + 20), final(second, T0 + 30, lang));
    assert.equal(kinds(r.out, "ear").some((e) => e.kind === "ear" && e.cmd.cmd === "say"), true, "the question was announced");
    const answers = kinds(r.out, "answer");
    assert.deepEqual(answers, [{ kind: "answer", session: "s1", questionId: "q1", question: "Which database?", index: 1, option: "SQLite" }]);
  });

  test(`${lang}: "${stop}" only hushes the voice`, () => {
    const r = run(start(lang).s, question, key(T0 + 20), final(stop, T0 + 30, lang));
    assert.equal(ears(r.out, "hush").length, 1);
    for (const k of ["answer", "interrupt", "dictation", "command"] as const) assert.deepEqual(kinds(r.out, k), [], k);
  });

  test(`${lang}: "${cancel}" asks first, and only "${yes}" interrupts`, () => {
    const asked = run(start(lang).s, key(T0 + 20), final(cancel, T0 + 30, lang));
    assert.deepEqual(kinds(asked.out, "interrupt"), [], "no interrupt before the confirmation");
    assert.ok(ears(asked.out, "say").length >= 1, "the confirmation is spoken");
    const early = run(asked.s, key(T0 + 40), final(yes, T0 + 50, lang));
    assert.deepEqual(kinds(early.out, "interrupt"), [], "a yes before the confirmation was heard stops nothing");
    const done = run(asked.s, said(asked.out, T0 + 35), key(T0 + 40), final(yes, T0 + 50, lang));
    assert.deepEqual(kinds(done.out, "interrupt"), [{ kind: "interrupt", session: "s1" }]);
  });

  test(`${lang}: anything but a yes after the confirmation question withdraws the stop`, () => {
    const asked = run(start(lang).s, key(T0 + 20), final(cancel, T0 + 30, lang));
    const r = run(asked.s, key(T0 + 40), final(second, T0 + 50, lang));
    assert.deepEqual(kinds(r.out, "interrupt"), []);
  });

  test(`${lang}: "${allow}" during an open approval is refused and gives no answer`, () => {
    const r = run(start(lang).s, approval, key(T0 + 20), final(allow, T0 + 30, lang));
    assert.deepEqual(kinds(r.out, "answer"), []);
    assert.deepEqual(kinds(r.out, "interrupt"), []);
    const refused = kinds(r.out, "note").filter((e) => e.kind === "note" && e.level === "refused");
    assert.equal(refused.length, 1);
  });

  test(`${lang}: outside conversation mode nothing listens`, () => {
    const off = initialConversation({ lang, output: "headphones", autoOpen: true });
    const r = run(off, question, approval, key(T0 + 20), final(second, T0 + 30, lang), { t: "tick", at: T0 + 5000 });
    assert.deepEqual(ears(r.out, "listen"), []);
    assert.deepEqual(kinds(r.out, "answer"), []);
  });
}

for (const [lang, sentence, yes, no] of [
  ["de", "starte eine Sitzung in web mit claude: behebe den Login", "ja", "nein"],
  ["en", "start a session in web with claude: fix the login", "yes", "no"],
] as const) {
  const announcement = (rid: string): ConversationEvent => ({
    t: "start.result",
    session: "s1",
    at: T0 + 100,
    rid,
    result: { status: "announced", project: { id: "p-web", name: "web" }, folder: "/work/web", agent: "claude", account: "work", token: "vs1.t.x" },
  });

  test(`${lang}: "${sentence}" asks for an announcement, and only "${yes}" after it starts`, () => {
    const asked = run(start(lang).s, key(T0 + 10), final(sentence, T0 + 20, lang));
    const first = kinds(asked.out, "start");
    assert.equal(first.length, 1);
    const e = first[0]!;
    assert.ok(e.kind === "start");
    assert.equal(e.project.toLowerCase(), "web");
    assert.equal(e.agent?.toLowerCase(), "claude");
    assert.ok(e.prompt.trim().length > 0);
    assert.equal(e.confirm, null);
    const before = run(asked.s, key(T0 + 30), final(yes, T0 + 40, lang));
    assert.ok(kinds(before.out, "start").every((x) => x.kind === "start" && x.confirm === null), "a yes before the announcement starts nothing");
    const a = run(asked.s, announcement(e.rid));
    assert.ok(ears(a.out, "say").length >= 1, "the announcement is spoken");
    const early = run(a.s, key(T0 + 200), final(yes, T0 + 300, lang));
    assert.deepEqual(kinds(early.out, "start").filter((x) => x.kind === "start" && x.confirm), [], "a yes before the announcement was heard starts nothing");
    const go = run(a.s, said(a.out, T0 + 150), key(T0 + 200), final(yes, T0 + 300, lang));
    assert.deepEqual(kinds(go.out, "start").map((x) => x.kind === "start" && x.confirm), ["vs1.t.x"]);
    const stop = run(a.s, key(T0 + 200), final(no, T0 + 300, lang));
    assert.deepEqual(kinds(stop.out, "start"), []);
  });
}
