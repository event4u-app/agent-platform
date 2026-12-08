import { test } from "node:test";
import assert from "node:assert/strict";
import {
  initialConversation,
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
    if (t === "stop") return { kind: "hush" };
    if (t.startsWith("brich ") && t.endsWith(" ab")) return { kind: "interrupt", session: t.slice(6, -3), needsConfirm: true };
    const st = /^start (\w+)(?: with (\w+))?(?::\s*(.*))?$/.exec(text.trim());
    if (st) return { kind: "start", project: st[1]!, agent: st[2] ?? null, prompt: st[3] ?? null };
    return { kind: "dictation", text };
  },
  select: (spoken, _lang, options) => {
    const i = options.findIndex((o) => o.toLowerCase() === spoken.trim().toLowerCase());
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

const says = (out: Effect[]) => out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd] : []));
const ear = (cmd: string, out: Effect[]) => out.filter((e) => e.kind === "ear" && e.cmd.cmd === cmd);
const lastSayId = (out: Effect[]) => says(out).at(-1)!.id;
const noteCodes = (out: Effect[]) => out.flatMap((e) => (e.kind === "note" ? [e.code] : []));
const interrupts = (out: Effect[]) => out.filter((e) => e.kind === "interrupt");
const startEffects = (out: Effect[]) => out.flatMap((e) => (e.kind === "start" ? [e] : []));
const confirmedStarts = (out: Effect[]) => startEffects(out).filter((e) => e.confirm !== null);

const conv = () => initialConversation({ lang: "en", output: "headphones" });
const on = (s: ConversationState, session = "s1", at = T0): ConversationState => run(s, { t: "mode", session, name: session, on: true, at }).s;
const final = (text: string, at: number): ConversationEvent => ({
  t: "ear",
  at,
  ev: { v: 1, t: "voice.final", utt: "u" + at, text, lang: "en", engine: "t", start: at, reason: "silence" },
});
const said = (id: string, at: number): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.said", id } });
const key = (at: number, session?: string): ConversationEvent => ({ t: "key.open", at, ...(session ? { session } : {}) });
const question = (id: string, at: number, session = "s1"): ConversationEvent => ({
  t: "line",
  session,
  at,
  line: { t: "question.requested", id, questions: [{ question: "Which database?", options: ["Postgres", "SQLite"] }] },
});
const ANNOUNCED: StartResult = { status: "announced", project: { id: "p-web", name: "Web" }, folder: "/work/web", agent: "claude", account: "work", token: "vs1.tok.aaaa" };

/** s1 asked to stop alpha; the confirmation is queued, not yet heard. */
function interruptAsked(): Run {
  return run(on(conv()), key(T0 + 100), final("brich alpha ab", T0 + 200));
}

/** s1 asked for a start, the CLI announced it; the announcement is queued, not yet heard. */
function startAnnounced(): Run {
  const asked = run(on(conv()), key(T0 + 10), final("start web with claude: fix the login", T0 + 20));
  const rid = startEffects(asked.out)[0]!.rid;
  const r = run(asked.s, { t: "start.result", session: "s1", at: T0 + 100, rid, result: ANNOUNCED });
  return { s: r.s, out: [...asked.out, ...r.out] };
}

// --- 1. A hush the reducer sends cancels every queued sentence: none of them was heard -----------

test("hush: a question answered on screen hushes, and the interrupt confirmation queued with it is never armed", () => {
  const a = interruptAsked();
  const confirmId = lastSayId(a.out);
  const q = run(a.s, question("q1", T0 + 300));
  const settled = run(q.s, { t: "screen.answered", session: "s1", at: T0 + 400, id: "q1" });
  assert.equal(ear("hush", settled.out).length, 1);
  assert.equal(settled.s.sessions.s1!.pendingInterrupt, null);
  assert.ok(noteCodes(settled.out).includes("interrupt.cancelled"));
  // The ear reports the cancelled confirmation as said; that arms nothing and opens nothing.
  const after = run(settled.s, said(confirmId, T0 + 500), { t: "tick", at: T0 + 2000 });
  assert.deepEqual(ear("listen", after.out), []);
  const y = run(after.s, key(T0 + 2100), final("ja", T0 + 2200));
  assert.deepEqual(interrupts(y.out), []);
});

test("hush: a question answered on screen hushes, and the start announcement queued with it is never armed", () => {
  const a = startAnnounced();
  const sayId = lastSayId(a.out);
  const q = run(a.s, question("q1", T0 + 300));
  const settled = run(q.s, { t: "screen.answered", session: "s1", at: T0 + 400, id: "q1" });
  assert.equal(ear("hush", settled.out).length, 1);
  assert.equal(settled.s.sessions.s1!.pendingStart, null);
  assert.ok(noteCodes(settled.out).includes("start.cancelled"));
  const after = run(settled.s, said(sayId, T0 + 500), { t: "tick", at: T0 + 2000 });
  assert.deepEqual(ear("listen", after.out), []);
  const y = run(after.s, key(T0 + 2100), final("yes", T0 + 2200));
  assert.deepEqual(confirmedStarts(y.out), []);
});

test("hush: another session leaving the mode hushes, and this session's queued confirmation is never armed", () => {
  const a = interruptAsked();
  const confirmId = lastSayId(a.out);
  let r = run(on(a.s, "s2", T0 + 250), question("q2", T0 + 300, "s2"));
  r = run(r.s, { t: "mode", session: "s2", on: false, at: T0 + 400 });
  assert.equal(ear("hush", r.out).length, 1);
  assert.equal(r.s.sessions.s1!.pendingInterrupt, null);
  assert.ok(noteCodes(r.out).includes("interrupt.cancelled"));
  const after = run(r.s, said(confirmId, T0 + 500), { t: "tick", at: T0 + 2000 });
  assert.deepEqual(ear("listen", after.out), []);
  assert.deepEqual(interrupts(run(after.s, key(T0 + 2100, "s1"), final("ja", T0 + 2200)).out), []);
});

test("hush: a spoken stop in one session cancels a confirmation another session had queued", () => {
  let r = run(on(on(conv()), "s2", T0 + 1), key(T0 + 100, "s2"), final("brich alpha ab", T0 + 200));
  const confirmId = lastSayId(r.out);
  r = run(r.s, key(T0 + 300, "s1"), final("stop", T0 + 400));
  assert.equal(ear("hush", r.out).length, 1);
  assert.equal(r.s.sessions.s2!.pendingInterrupt, null);
  const after = run(r.s, said(confirmId, T0 + 500), { t: "tick", at: T0 + 2000 });
  assert.deepEqual(ear("listen", after.out), []);
  assert.deepEqual(interrupts(run(after.s, key(T0 + 2100, "s2"), final("ja", T0 + 2200)).out), []);
});

test("hush: a confirmation already heard stays armed through a later hush", () => {
  const a = interruptAsked();
  let r = run(a.s, said(lastSayId(a.out), T0 + 250), question("q1", T0 + 300));
  r = run(r.s, { t: "screen.answered", session: "s1", at: T0 + 400, id: "q1" });
  assert.equal(r.s.sessions.s1!.pendingInterrupt?.heard, true);
  assert.equal(interrupts(run(r.s, { t: "tick", at: T0 + 1300 }, final("ja", T0 + 1400)).out).length, 1);
});

// --- 3. A start result belongs to the request it answers ---------------------------------------

test("start: each start effect carries its own request id", () => {
  const r = run(on(conv()), key(T0 + 10), final("start web: a", T0 + 20), key(T0 + 30), final("start api: b", T0 + 40));
  const [a, b] = startEffects(r.out);
  assert.ok(a && b);
  assert.equal(typeof a.rid, "string");
  assert.ok(a.rid.length > 0);
  assert.notEqual(a.rid, b.rid);
});

test("start: with two starts asked, the first one's announcement is not confirmable; the second's is", () => {
  const r = run(on(conv()), key(T0 + 10), final("start web: a", T0 + 20), key(T0 + 30), final("start api: b", T0 + 40));
  const [a, b] = startEffects(r.out);
  const stale = run(r.s, { t: "start.result", session: "s1", at: T0 + 100, rid: a!.rid, result: ANNOUNCED });
  assert.equal(stale.s.sessions.s1!.pendingStart, null, "A's result is never paired with B's request");
  assert.deepEqual(says(stale.out), [], "nothing is spoken as confirmable");
  assert.deepEqual(noteCodes(stale.out), ["start.announced"]);
  const fresh = run(stale.s, { t: "start.result", session: "s1", at: T0 + 200, rid: b!.rid, result: { ...ANNOUNCED, token: "vs1.tok.bbbb" } });
  assert.equal(fresh.s.sessions.s1!.pendingStart?.project, "api");
  assert.equal(fresh.s.sessions.s1!.pendingStart?.token, "vs1.tok.bbbb");
  const yes = run(fresh.s, said(lastSayId(fresh.out), T0 + 300), { t: "tick", at: T0 + 1400 }, final("yes", T0 + 1500));
  assert.deepEqual(confirmedStarts(yes.out).map((e) => [e.project, e.confirm]), [["api", "vs1.tok.bbbb"]]);
});

test("start: a stale result leaves a waiting confirmation alone", () => {
  const a = startAnnounced();
  const r = run(a.s, { t: "start.result", session: "s1", at: T0 + 150, rid: "someone-else", result: { status: "refused", reason: "x" } });
  assert.equal(r.s.sessions.s1!.pendingStart?.token, "vs1.tok.aaaa");
});

// --- 4. A gone session leaves nothing behind ------------------------------------------------------

test("session.gone: an open question of a closed chat is never announced again", () => {
  let r = run(on(conv()), question("q1", T0 + 10));
  r = run(r.s, { t: "mode", session: "s1", on: false, at: T0 + 20 }, { t: "session.gone", session: "s1", at: T0 + 30 });
  assert.equal(r.s.sessions.s1, undefined);
  r = run(r.s, { t: "mode", session: "s1", name: "s1", on: true, at: T0 + 40 });
  assert.deepEqual(says(r.out), []);
});

test("session.gone: its speech is hushed, its window cancelled, its focus and confirmation dropped", () => {
  const a = interruptAsked();
  const confirmId = lastSayId(a.out);
  const opened = run(a.s, question("q1", T0 + 300), key(T0 + 350));
  assert.ok(opened.s.window);
  const r = run(opened.s, { t: "session.gone", session: "s1", at: T0 + 400 });
  assert.equal(ear("hush", r.out).length, 1);
  assert.equal(ear("cancel", r.out).length, 1);
  assert.equal(ear("stop", r.out).length, 0, "a stop would produce a final for a gone session");
  assert.equal(r.s.sessions.s1, undefined);
  assert.equal(r.s.window, null);
  assert.equal(r.s.openAt, null);
  assert.equal(r.s.focus, null);
  assert.deepEqual(r.s.speaking, {});
  const after = run(r.s, said(confirmId, T0 + 500), { t: "tick", at: T0 + 2000 }, final("ja", T0 + 2100));
  assert.deepEqual(ear("listen", after.out), []);
  assert.deepEqual(interrupts(after.out), []);
});

test("session.gone: a confirmation in another session that names the gone session is dropped", () => {
  const a = interruptAsked();
  let r = run(a.s, said(lastSayId(a.out), T0 + 250));
  r = run(r.s, { t: "session.gone", session: "s-alpha", at: T0 + 300 });
  assert.equal(r.s.sessions.s1!.pendingInterrupt, null);
  assert.ok(noteCodes(r.out).includes("interrupt.cancelled"));
  assert.deepEqual(interrupts(run(r.s, key(T0 + 400), final("ja", T0 + 500)).out), []);
});

test("session.gone: an unknown session changes nothing", () => {
  const s = on(conv());
  const r = run(s, { t: "session.gone", session: "nope", at: T0 + 10 });
  assert.deepEqual(r.out, []);
  assert.deepEqual(r.s, s);
});

test("memory: announced and settled stay bounded in a long session, and recent ids still dedup", () => {
  let s = on(conv());
  for (let i = 0; i < 600; i++) {
    s = run(s, question(`q${i}`, T0 + 10 + i * 2), { t: "screen.answered", session: "s1", at: T0 + 11 + i * 2, id: `q${i}` }).s;
  }
  const v = s.sessions.s1!;
  assert.ok(v.announced.length >= 200 && v.announced.length <= 512, `announced ${v.announced.length}`);
  assert.ok(v.settled.length >= 200 && v.settled.length <= 512, `settled ${v.settled.length}`);
  assert.deepEqual(says(run(s, question("q599", T0 + 5000)).out), [], "a recent id is not announced twice");
  assert.deepEqual(says(run(s, question("q450", T0 + 5000)).out), [], "nor one 150 ids back");
});
