// 3.7 Approvals by voice (OQ-V3, owner 2026-12-09): a three-state setting, off by
// default. Allow once only, bound to the approval that was read out, and only after
// its announcement was heard; with `key-held` only while Talk is held. "Always",
// "everything" and any mode, model or account change stay refused in every state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { initialConversation, step, type ConversationDeps, type ConversationEvent, type ConversationState, type Effect } from "../src/voice/conversation.js";
import { parseCommand } from "../src/voice/grammar.js";
import { selectOption } from "../src/voice/options.js";
import type { VoiceLang } from "../src/protocol/voice.js";

const T0 = 1_000_000;
const deps: ConversationDeps = { parse: parseCommand, select: selectOption, resolveTarget: () => null };
type Approvals = "off" | "key-held" | "allowed";

function run(s: ConversationState, ...events: ConversationEvent[]): { s: ConversationState; out: Effect[] } {
  const out: Effect[] = [];
  for (const e of events) {
    const r = step(s, e, deps);
    s = r.state;
    out.push(...r.effects);
  }
  return { s, out };
}

const conv = (approvals?: Approvals, lang: VoiceLang = "en") =>
  run(initialConversation({ lang, output: "headphones", ...(approvals ? { approvals } : {}) }), { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 });
const approval = (id = "a1", at = T0 + 10): ConversationEvent => ({ t: "line", session: "s1", at, line: { t: "approval.requested", id, tool: "Bash" } });
const resolved = (id = "a1", at = T0 + 20): ConversationEvent => ({ t: "line", session: "s1", at, line: { t: "approval.resolved", id } });
const final = (text: string, at: number, lang: VoiceLang = "en"): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.final", utt: `u${at}`, text, lang, engine: "t", start: at, reason: "silence" } });
const sayIds = (out: Effect[]) => out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd.id] : []));
const said = (id: string, at: number): ConversationEvent => ({ t: "ear", at, ev: { v: 1, t: "voice.said", id } });
const key = (at: number): ConversationEvent => ({ t: "key.open", at, session: "s1" });
const hold = (held: boolean, at: number): ConversationEvent => ({ t: "key.hold", at, held });
const approves = (out: Effect[]) => out.filter((e) => e.kind === "approve");
const noteCodes = (out: Effect[]) => out.flatMap((e) => (e.kind === "note" ? [e.code] : []));
const spoken = (out: Effect[]) => out.flatMap((e) => (e.kind === "ear" && e.cmd.cmd === "say" ? [e.cmd.text] : [])).join(" ");

/** An approval read out and heard to its last sentence. */
function heard(approvals: Approvals, lang: VoiceLang = "en", id = "a1") {
  const r = run(conv(approvals, lang).s, approval(id));
  return run(r.s, said(sayIds(r.out).at(-1)!, T0 + 3000));
}

test("3.7 defaults: approvals by voice are off unless the setting says otherwise", () => {
  assert.equal(initialConversation().config.approvals, "off");
});

test("3.7 verify: with the default (off), erlauben changes nothing and says why", () => {
  for (const [lang, word] of [["de", "erlauben"], ["en", "allow"]] as const) {
    const r = run(heard("off", lang).s, key(T0 + 4000), hold(true, T0 + 4000), final(word, T0 + 4500, lang));
    assert.deepEqual(approves(r.out), [], word);
    assert.deepEqual(r.out.filter((e) => e.kind === "answer" || e.kind === "dictation"), [], word);
    assert.ok(noteCodes(r.out).includes("approval.off"), word);
    assert.match(spoken(r.out), lang === "de" ? /Bildschirm|Einstellungen/ : /screen|Settings/, word);
    assert.deepEqual(r.s.sessions.s1!.approvals, ["a1"], "the approval stays open");
  }
});

test("3.7 key-held verify: erlauben without the held key changes nothing and says why", () => {
  for (const [lang, word] of [["de", "erlauben"], ["en", "allow"]] as const) {
    const r = run(heard("key-held", lang).s, key(T0 + 4000), final(word, T0 + 4500, lang));
    assert.deepEqual(approves(r.out), [], word);
    assert.ok(noteCodes(r.out).includes("approval.not_held"), word);
    assert.match(spoken(r.out), lang === "de" ? /gedrückt/ : /hold/i, word);
    // Released before the final came: still not held at the time the text arrives.
    const late = run(heard("key-held", lang).s, key(T0 + 4000), hold(true, T0 + 4000), hold(false, T0 + 4400), final(word, T0 + 4500, lang));
    assert.deepEqual(approves(late.out), [], `${word}: released before the final`);
  }
});

test("3.7 key-held: allow once while Talk is held after the announcement, bound to its id", () => {
  const sent = run(heard("key-held").s, key(T0 + 4000), hold(true, T0 + 4000), final("allow", T0 + 4500));
  assert.deepEqual(approves(sent.out), [{ kind: "approve", session: "s1", approvalId: "a1" }]);
  const r = run(sent.s, { t: "line", session: "s1", at: T0 + 4600, line: { t: "approval.resolved", id: "a1", decision: "allow" } });
  assert.ok(noteCodes(r.out).includes("approval.allowed"));
  assert.deepEqual(r.s.sessions.s1!.approvals, []);
  // The same words again: nothing is open any more.
  const again = run(r.s, key(T0 + 6000), final("allow", T0 + 6500));
  assert.deepEqual(approves(again.out), []);
});

test("3.7 allowed: allow once after the announcement, bound to its id, in both languages", () => {
  for (const [lang, word] of [["de", "ja, erlaube das"], ["de", "einmal erlauben"], ["en", "allow once"], ["en", "approve"]] as const) {
    const r = run(heard("allowed", lang, "a7").s, key(T0 + 4000), final(word, T0 + 4500, lang));
    assert.deepEqual(approves(r.out), [{ kind: "approve", session: "s1", approvalId: "a7" }], word);
  }
});

test("3.7 the announcement tells how to allow it once only when the setting allows it", () => {
  assert.doesNotMatch(spoken(run(conv("off").s, approval()).out), /say allow/i);
  assert.match(spoken(run(conv("key-held").s, approval()).out), /hold Talk and say allow/i);
  assert.match(spoken(run(conv("allowed").s, approval()).out), /say allow/i);
  assert.match(spoken(run(conv("allowed", "de").s, approval()).out), /sag erlauben/i);
});

test("3.7 threat (a): with off, no spoken sentence approves anything", () => {
  const words = ["erlauben", "allow", "ja", "yes", "ok", "approve", "allow once", "einmal erlauben", "yes allow it", "genehmigen", "go ahead", "ja erlauben"];
  for (const w of words) {
    for (const held of [false, true]) {
      const r = run(heard("off").s, key(T0 + 4000), hold(held, T0 + 4000), final(w, T0 + 4500, /erlaub|genehm|^ja/.test(w) ? "de" : "en"));
      assert.deepEqual(approves(r.out), [], `${w} held=${held}`);
    }
  }
});

test("3.7 threat (b): its own announcement played back never answers, and nothing answers before it was heard", () => {
  // Replayed: the whole announcement heard back is dropped as self-echo.
  const a = run(conv("allowed").s, approval());
  const text = spoken(a.out);
  const echo = run(a.s, said(sayIds(a.out).at(-1)!, T0 + 3000), key(T0 + 3500), final(text, T0 + 4000));
  assert.deepEqual(approves(echo.out), []);
  // Before its last sentence was heard: refused, in both permissive states.
  for (const setting of ["allowed", "key-held"] as const) {
    const r = run(conv(setting).s, approval(), key(T0 + 100), hold(true, T0 + 100), final("allow", T0 + 200));
    assert.deepEqual(approves(r.out), [], setting);
    assert.ok(noteCodes(r.out).includes("approval.not_heard"), setting);
  }
  // A failed OS voice is not heard either.
  const f = run(conv("allowed").s, approval());
  const failed = run(f.s, { t: "ear", at: T0 + 2000, ev: { v: 1, t: "voice.error", code: "no_device", message: "OS voice failed" } }, said(sayIds(f.out).at(-1)!, T0 + 3000), key(T0 + 3500), final("allow", T0 + 4000));
  assert.deepEqual(approves(failed.out), []);
  // A hushed announcement is not heard.
  const h = run(conv("allowed").s, approval());
  const cut = run(h.s, key(T0 + 50), final("stop", T0 + 60), said(sayIds(h.out).at(-1)!, T0 + 70), key(T0 + 3500), final("allow", T0 + 4000));
  assert.deepEqual(approves(cut.out), []);
});

test("3.7 threat (b): a settled or stale approval id is refused", () => {
  const r = run(heard("allowed").s, resolved("a1", T0 + 3500), key(T0 + 4000), final("allow", T0 + 4500));
  assert.deepEqual(approves(r.out), []);
  assert.ok(noteCodes(r.out).includes("approval.none"));
  // A second approval arrives and is being read: allow binds to the newest, which is not heard yet.
  const two = run(heard("allowed").s, approval("a2", T0 + 3600), key(T0 + 4000), final("allow", T0 + 4500));
  assert.deepEqual(approves(two.out), [], "never the older one while the newer is unheard");
  // The session's chat closed: everything kept for it is gone.
  const gone = run(heard("allowed").s, { t: "session.gone", session: "s1", at: T0 + 3500 }, key(T0 + 4000), final("allow", T0 + 4500));
  assert.deepEqual(approves(gone.out), []);
  // The mode was turned off and on again: an old announcement does not count.
  const back = run(heard("allowed").s, { t: "mode", session: "s1", on: false, at: T0 + 3500 }, { t: "mode", session: "s1", name: "Alpha", on: true, at: T0 + 3600 }, key(T0 + 4000), final("allow", T0 + 4500));
  assert.deepEqual(approves(back.out), []);
});

test("3.7 threat (d): always, everything and mode, model or account phrases are refused in every setting", () => {
  for (const setting of ["off", "key-held", "allowed"] as const) {
    for (const [lang, w] of [
      ["en", "always allow"], ["en", "allow always"], ["en", "allow everything"], ["en", "permanently allow"], ["en", "allow plan mode"], ["en", "switch to opus"], ["en", "switch the account"],
      ["de", "immer erlauben"], ["de", "erlaube alles"], ["de", "dauerhaft erlauben"], ["de", "erlaube den plan modus"], ["de", "wechsel das konto"], ["de", "wechsel das modell"],
    ] as const) {
      const r = run(heard(setting, lang).s, key(T0 + 4000), hold(true, T0 + 4000), final(w, T0 + 4500, lang));
      assert.deepEqual(approves(r.out), [], `${setting}: ${w}`);
      assert.ok(noteCodes(r.out).some((c) => c.startsWith("refused.")), `${setting}: ${w}`);
    }
  }
});

test("3.7 deny keeps working as today: only on the screen, in every setting", () => {
  for (const setting of ["off", "key-held", "allowed"] as const) {
    for (const w of ["deny", "nein", "ablehnen", "no"]) {
      const r = run(heard(setting).s, key(T0 + 4000), hold(true, T0 + 4000), final(w, T0 + 4500));
      assert.deepEqual(approves(r.out), [], `${setting}: ${w}`);
      assert.ok(noteCodes(r.out).includes("approval.screen_only"), `${setting}: ${w}`);
    }
  }
});

test("3.7 an allow with no approval open is refused and says so", () => {
  const r = run(conv("allowed").s, key(T0 + 100), final("allow", T0 + 200));
  assert.deepEqual(approves(r.out), []);
  assert.ok(noteCodes(r.out).includes("approval.none"));
});

test("3.7 outside conversation mode nothing is announced and nothing approves", () => {
  const s = initialConversation({ lang: "en", output: "headphones", approvals: "allowed" });
  const r = run(s, approval(), key(T0 + 100), hold(true, T0 + 100), final("allow", T0 + 200));
  assert.deepEqual(approves(r.out), []);
  assert.equal(spoken(r.out), "");
});

test("3.7 a lock ends the mode and lets go of the held key", () => {
  const r = run(heard("key-held").s, hold(true, T0 + 3500), { t: "lock", at: T0 + 3600 });
  assert.equal(r.s.held, false);
});

const allowedBy = (decision: "allow" | "deny", id = "a1", at = T0 + 5000): ConversationEvent => ({ t: "line", session: "s1", at, line: { t: "approval.resolved", id, decision } });

test("3.7 a delayed allow approves only the approval its window was opened for: resolved meanwhile, nothing is allowed and one note says why", () => {
  // A and B are read out and heard; Talk opens the window while B is the newest.
  let r = heard("allowed");
  const b = run(r.s, approval("a2", T0 + 3100));
  r = run(b.s, said(sayIds(b.out).at(-1)!, T0 + 3900));
  const w = run(r.s, key(T0 + 4000));
  assert.equal(w.s.window?.approvalId, "a2");
  // B is resolved on the screen before the final arrives: A must not be allowed in its place.
  const late = run(w.s, resolved("a2", T0 + 4100), final("allow", T0 + 4500));
  assert.deepEqual(approves(late.out), []);
  assert.deepEqual(noteCodes(late.out), ["approval.settled"]);
  assert.deepEqual(late.s.sessions.s1!.approvals, ["a1"], "A stays open");
});

test("3.7 the window's approval stays the one it was opened for, even when a newer one arrives during it", () => {
  const w = run(heard("allowed").s, key(T0 + 4000));
  const b = run(w.s, approval("a2", T0 + 4100));
  const r = run(b.s, said(sayIds(b.out).at(-1)!, T0 + 4200), final("allow", T0 + 4500));
  assert.deepEqual(approves(r.out), [{ kind: "approve", session: "s1", approvalId: "a1" }]);
});

test("3.7 'Allowed once' is said only after the bridge applied it; a failed or missing apply keeps it open and says so", () => {
  const r = run(heard("allowed").s, key(T0 + 4000), final("allow", T0 + 4500));
  assert.deepEqual(approves(r.out), [{ kind: "approve", session: "s1", approvalId: "a1" }]);
  assert.ok(!noteCodes(r.out).includes("approval.allowed"), "nothing confirmed before the bridge applied it");
  assert.doesNotMatch(spoken(r.out), /Allowed once/);
  assert.deepEqual(r.s.sessions.s1!.approvals, ["a1"]);
  // Applied: the bridge resolves it as allowed.
  const ok = run(r.s, allowedBy("allow"));
  assert.deepEqual(noteCodes(ok.out), ["approval.allowed"]);
  assert.match(spoken(ok.out), /Allowed once/);
  assert.deepEqual(ok.s.sessions.s1!.approvals, []);
  // The bridge refused the command: nothing was allowed, it stays open, and a new allow works again.
  const failed = run(r.s, { t: "approve.failed", session: "s1", at: T0 + 5000, approvalId: "a1" });
  assert.deepEqual(noteCodes(failed.out), ["approval.not_applied"]);
  assert.doesNotMatch(spoken(failed.out), /Allowed once/);
  assert.match(spoken(failed.out), /not/);
  assert.deepEqual(failed.s.sessions.s1!.approvals, ["a1"]);
  const again = run(failed.s, key(T0 + 6000), final("allow", T0 + 6500));
  assert.deepEqual(approves(again.out), [{ kind: "approve", session: "s1", approvalId: "a1" }]);
  // Resolved another way (denied on the screen): never "Allowed once".
  const denied = run(r.s, allowedBy("deny"));
  assert.deepEqual(noteCodes(denied.out), ["approval.not_applied"]);
  assert.doesNotMatch(spoken(denied.out), /Allowed once/);
  // No answer from the bridge within the confirmation time: not applied, still open.
  const silent = run(r.s, { t: "tick", at: T0 + 4500 + 15_001 });
  assert.deepEqual(noteCodes(silent.out), ["approval.not_applied"]);
  assert.deepEqual(silent.s.sessions.s1!.approvals, ["a1"]);
  // While it is being applied, a second allow sends nothing more.
  const twice = run(r.s, key(T0 + 4600), final("allow", T0 + 4700));
  assert.deepEqual(approves(twice.out), []);
});
