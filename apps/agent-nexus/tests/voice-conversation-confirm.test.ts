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
    if (t.startsWith("brich ") && t.endsWith(" ab")) return { kind: "interrupt", session: t.slice(6, -3), needsConfirm: true };
    const st = /^start (\w+)(?: with (\w+))?(?::\s*(.*))?$/.exec(text.trim());
    if (st) return { kind: "start", project: st[1]!, agent: st[2] ?? null, prompt: st[3] ?? null };
    return { kind: "dictation", text };
  },
  select: (spoken, _lang, options) => {
    const t = spoken.trim().toLowerCase();
    const n = ({ one: 1, two: 2, zwei: 2 } as Record<string, number>)[t];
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

const says = (out: Effect[]) => out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd] : []));
const listens = (out: Effect[]) => out.filter((e) => e.kind === "ear" && e.cmd.cmd === "listen");
const lastSayId = (out: Effect[]) => says(out).at(-1)!.id;
const sayIds = (out: Effect[]) => says(out).map((c) => c.id);
const noteCodes = (out: Effect[]) => out.flatMap((e) => (e.kind === "note" ? [e.code] : []));
const starts = (out: Effect[]) => out.flatMap((e) => (e.kind === "start" && e.confirm !== null ? [e] : []));
const interrupts = (out: Effect[]) => out.filter((e) => e.kind === "interrupt");
const spokenText = (out: Effect[]) => says(out).map((c) => c.text).join(" ");

const conv = (extra: Partial<ConversationState["config"]> = {}) => initialConversation({ lang: "en", output: "headphones", ...extra });
const on = (s: ConversationState, at = T0): Run => run(s, { t: "mode", session: "s1", name: "Alpha", on: true, at });
const final = (text: string, at: number): ConversationEvent => ({
  t: "ear",
  at,
  ev: { v: 1, t: "voice.final", utt: "u" + at, text, lang: "en", engine: "t", start: at, reason: "silence" },
});
const said = (id: string, at: number): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.said", id } });
const osVoiceFailed = (at: number): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.error", code: "no_device", message: "OS voice: speech synthesis unavailable" } });
const key = (at: number): ConversationEvent => ({ t: "key.open", at });
const ANNOUNCED: StartResult = { status: "announced", project: { id: "p-web", name: "Web" }, folder: "/work/web", agent: "claude", account: "work", token: "vs1.tok.aaaa" };
const question = (id = "q1", at = T0 + 10): ConversationEvent => ({
  t: "line",
  session: "s1",
  at,
  line: { t: "question.requested", id, questions: [{ question: "Which database?", options: ["Postgres", "SQLite"] }] },
});

function announced(): Run {
  let r = run(on(conv()).s, key(T0 + 10), final("start web with claude: fix the login", T0 + 20));
  const asked = r.out.find((e) => e.kind === "start");
  assert.ok(asked?.kind === "start");
  r = run(r.s, { t: "start.result", session: "s1", at: T0 + 100, rid: asked.rid, result: ANNOUNCED });
  return r;
}

function interruptAsked(): Run {
  return run(on(conv()).s, key(T0 + 100), final("brich alpha ab", T0 + 200));
}

// --- 1. A confirmation is armed only once its announcement was heard -------------------------

test("confirm: a yes before the start announcement was heard starts nothing and cancels", () => {
  const a = announced();
  assert.ok(says(a.out).length >= 1, "the announcement is queued");
  const r = run(a.s, key(T0 + 150), final("yes", T0 + 200));
  assert.deepEqual(starts(r.out), [], "a yes the owner said over the announcement is no confirmation");
  assert.ok(noteCodes(r.out).includes("start.cancelled"));
  assert.match(spokenText(r.out), /cancel/i);
  // The announcement finishing afterwards arms nothing and opens no follow-up window.
  const later = run(r.s, said(lastSayId(a.out), T0 + 2000), { t: "tick", at: T0 + 3100 }, key(T0 + 3200), final("yes", T0 + 3300));
  assert.deepEqual(starts(later.out), []);
});

test("confirm: a yes before the interrupt confirmation was heard interrupts nothing and cancels", () => {
  const a = interruptAsked();
  const r = run(a.s, key(T0 + 300), final("ja", T0 + 400));
  assert.deepEqual(interrupts(r.out), []);
  assert.ok(noteCodes(r.out).includes("interrupt.cancelled"));
  const later = run(r.s, said(lastSayId(a.out), T0 + 2000), { t: "tick", at: T0 + 3100 }, key(T0 + 3200), final("ja", T0 + 3300));
  assert.deepEqual(interrupts(later.out), []);
  assert.deepEqual(listens(run(r.s, said(lastSayId(a.out), T0 + 2000), { t: "tick", at: T0 + 3100 }).out), []);
});

test("confirm: a pending start is not armed before its said, and is armed after it", () => {
  const a = announced();
  assert.equal(a.s.sessions.s1!.pendingStart?.heard, false);
  const h = run(a.s, said(lastSayId(a.out), T0 + 2000));
  assert.equal(h.s.sessions.s1!.pendingStart?.heard, true);
  assert.equal(h.s.sessions.s1!.pendingStart?.until, T0 + 2000 + 15_000, "the confirm time runs from when it was heard");
});

test("confirm: an OS voice failure on the start announcement never arms it and opens no window", () => {
  const a = announced();
  const ids = sayIds(a.out);
  assert.ok(ids.length >= 2, "the announcement has more than one line");
  // The ear reports the failure and then `said` for the failed line.
  for (const failAt of [0, ids.length - 1]) {
    const events: ConversationEvent[] = [];
    ids.forEach((id, i) => {
      if (i === failAt) events.push(osVoiceFailed(T0 + 500 + i));
      events.push(said(id, T0 + 1000 + i));
    });
    const r = run(a.s, ...events, { t: "tick", at: T0 + 3000 });
    assert.deepEqual(listens(r.out), [], `line ${failAt}: no follow-up window`);
    assert.equal(r.s.sessions.s1!.pendingStart, null, `line ${failAt}`);
    assert.ok(noteCodes(r.out).includes("start.cancelled"), `line ${failAt}`);
    const y = run(r.s, key(T0 + 3100), final("yes", T0 + 3200));
    assert.deepEqual(starts(y.out), [], `line ${failAt}: a yes after a failed announcement starts nothing`);
  }
});

test("confirm: an OS voice failure on the interrupt confirmation never arms it", () => {
  const a = interruptAsked();
  const r = run(a.s, osVoiceFailed(T0 + 900), said(lastSayId(a.out), T0 + 1000), { t: "tick", at: T0 + 2100 });
  assert.deepEqual(listens(r.out), []);
  assert.equal(r.s.sessions.s1!.pendingInterrupt, null);
  assert.ok(noteCodes(r.out).includes("interrupt.cancelled"));
  const y = run(r.s, key(T0 + 2200), final("ja", T0 + 2300));
  assert.deepEqual(interrupts(y.out), []);
});

test("confirm: an OS voice failure on a question opens no window even with autoOpen", () => {
  let r = run(on(conv({ autoOpen: true })).s, question());
  r = run(r.s, osVoiceFailed(T0 + 900), said(lastSayId(r.out), T0 + 1000), { t: "tick", at: T0 + 5000 });
  assert.deepEqual(listens(r.out), []);
  // The failure belongs to that line only: the next announcement still opens.
  let n = run(r.s, question("q2", T0 + 6000));
  n = run(n.s, said(lastSayId(n.out), T0 + 7000), { t: "tick", at: T0 + 8000 });
  assert.equal(listens(n.out).length, 1);
});

// --- 2. A negation or cancel word is never a yes -----------------------------------------------

test("isYes: any negation or cancel word makes it no confirmation, in en and de", () => {
  for (const words of ["no, yes", "nein ja", "yes no", "ja nicht", "don't yes", "nö ja", "nee ja", "stop yes", "stopp ja", "abbrechen ja", "cancel yes", "kein ja", "keine ja", "yes not"]) {
    const a = announced();
    const r = run(a.s, said(lastSayId(a.out), T0 + 2000), key(T0 + 2100), final(words, T0 + 2200));
    assert.deepEqual(starts(r.out), [], words);
    assert.ok(noteCodes(r.out).includes("start.cancelled"), words);
    const i = interruptAsked();
    const ri = run(i.s, said(lastSayId(i.out), T0 + 2000), key(T0 + 2100), final(words, T0 + 2200));
    assert.deepEqual(interrupts(ri.out), [], words);
  }
  for (const words of ["yes", "ja", "yes please", "ja bitte", "Yes."]) {
    const a = announced();
    const r = run(a.s, said(lastSayId(a.out), T0 + 2000), key(T0 + 2100), final(words, T0 + 2200));
    assert.equal(starts(r.out).length, 1, words);
  }
});

// --- 3. A prose question is never answered, only dictated --------------------------------------

test("prose: a spoken option for a prose question is dictation with the option's text, never an answer", () => {
  const text = "Which way?\n\n1. Fast\n2. Safe\n\nRecommendation: 2";
  for (const pick of ["two", "safe"]) {
    let r = run(on(conv()).s, { t: "prose", session: "s1", at: T0 + 1, id: "p1", text });
    r = run(r.s, said(lastSayId(r.out), T0 + 3000), key(T0 + 3100), final(pick, T0 + 3500));
    assert.deepEqual(r.out.filter((e) => e.kind === "answer"), [], pick);
    const d = r.out.filter((e) => e.kind === "dictation");
    assert.deepEqual(d, [{ kind: "dictation", session: "s1", text: "Safe" }], pick);
  }
  // A real question.requested still answers.
  let q = run(on(conv()).s, question());
  q = run(q.s, key(T0 + 100), final("two", T0 + 200));
  assert.equal(q.out.filter((e) => e.kind === "answer").length, 1);
});

// --- 4. An interrupt confirmation is bound to the turn it named --------------------------------

test("interrupt: the named turn ending or a new turn starting drops the confirmation", () => {
  const lines: ConversationEvent[] = [
    { t: "line", session: "s-alpha", at: T0 + 2500, line: { t: "turn.end", ok: true, durationMs: 1, costUsd: null } },
    { t: "line", session: "s-alpha", at: T0 + 2500, line: { t: "turn", id: "t2" } },
  ];
  for (const ev of lines) {
    const a = interruptAsked();
    const r = run(a.s, said(lastSayId(a.out), T0 + 2000), ev);
    assert.equal(r.s.sessions.s1!.pendingInterrupt, null, JSON.stringify(ev));
    assert.ok(noteCodes(r.out).includes("interrupt.cancelled"), JSON.stringify(ev));
    const y = run(r.s, key(T0 + 2600), final("ja", T0 + 2700));
    assert.deepEqual(interrupts(y.out), [], JSON.stringify(ev));
  }
  // A turn ending elsewhere leaves it standing.
  const a = interruptAsked();
  const r = run(a.s, said(lastSayId(a.out), T0 + 2000), { t: "line", session: "s-other", at: T0 + 2500, line: { t: "turn.end", ok: true, durationMs: 1, costUsd: null } });
  const y = run(r.s, key(T0 + 2600), final("ja", T0 + 2700));
  assert.equal(interrupts(y.out).length, 1);
});

// --- 5. Fenced code never becomes a question -----------------------------------------------------

test("prose: numbered lines inside fenced code are neither options nor question text", () => {
  const text = "Run this first:\n```sh\n1. rm -rf build\n2. make clean\n```\n\nWhich way?\n\n1. Fast\n2. Safe";
  const q = proseQuestion(text);
  assert.ok(q);
  assert.deepEqual(q.options, ["Fast", "Safe"]);
  assert.doesNotMatch(q.question, /rm -rf|make clean/);
  assert.equal(proseQuestion("Steps:\n```\n1. one\n2. two\n```"), null);
  assert.equal(proseQuestion("Steps:\n~~~\n1. one\n2. two\n~~~"), null);
  let r = run(on(conv()).s, { t: "prose", session: "s1", at: T0 + 1, id: "p1", text });
  assert.doesNotMatch(spokenText(r.out), /rm -rf|make clean/);
  r = run(r.s, key(T0 + 100), final("one", T0 + 200));
  assert.deepEqual(r.out.filter((e) => e.kind === "dictation"), [{ kind: "dictation", session: "s1", text: "Fast" }]);
});

// --- 7. An open question survives the mode being turned off ------------------------------------

test("mode: a still-open question is re-announced once when the mode turns on again, and stays answerable", () => {
  let r = run(on(conv()).s, question());
  r = run(r.s, { t: "mode", session: "s1", on: false, at: T0 + 100 });
  // Not announced while off.
  const off = run(r.s, question("q1", T0 + 150));
  assert.deepEqual(says(off.out), []);
  r = run(r.s, { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 + 200 });
  assert.match(spokenText(r.out), /Which database/);
  assert.match(spokenText(r.out), /2: SQLite/);
  const again = run(r.s, { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 + 250 }, question("q1", T0 + 260));
  assert.deepEqual(says(again.out), [], "once");
  r = run(r.s, key(T0 + 300), final("two", T0 + 400));
  const a = r.out.filter((e) => e.kind === "answer");
  assert.equal(a.length, 1);
  assert.ok(a[0]!.kind === "answer" && a[0]!.questionId === "q1" && a[0]!.option === "SQLite");
});

test("mode: a question settled while the mode was off is not re-announced", () => {
  let r = run(on(conv()).s, question());
  r = run(
    r.s,
    { t: "mode", session: "s1", on: false, at: T0 + 100 },
    { t: "line", session: "s1", at: T0 + 150, line: { t: "question.resolved", id: "q1", answers: null } },
    { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 + 200 },
  );
  assert.deepEqual(says(r.out), []);
  r = run(r.s, key(T0 + 300), final("two", T0 + 400));
  assert.deepEqual(r.out.filter((e) => e.kind === "answer"), []);
});

test("mode: a prose question is not kept across mode off", () => {
  let r = run(on(conv()).s, { t: "prose", session: "s1", at: T0 + 1, id: "p1", text: "Which way?\n\n1. Fast\n2. Safe" });
  r = run(r.s, { t: "mode", session: "s1", on: false, at: T0 + 100 }, { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 + 200 });
  assert.deepEqual(says(r.out), []);
});
