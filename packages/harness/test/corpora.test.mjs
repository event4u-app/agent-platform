// Pre-registered corpora (roadmap steps 4.2, 5.3, 6.5). The expected verdicts
// live in test/fixtures/corpora/*.json and were written before this runner ran.
// Every case runs through the package and must match; every case also carries
// a scripted pass (the expected verdict) and a scripted fail (a deliberately
// wrong verdict) through the same comparator, which must report the fail as a
// mismatch: the runner is shown to be sensitive, in CI, without a model (m4 I9).
// A case marked "gap" names a decision the package lacks: the runner pins the
// package's current answer and counts the gap, so a fix shows up as a change.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import {
  BriefSchema,
  buildBrief,
  checkQuote,
  classify,
  computeLoss,
  decide,
  DEPTHS,
  dial,
  netDiff,
  recordAction,
  taintEvent,
  taintTrail,
  validate,
} from "../src/index.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const read = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/corpora/${name}`, import.meta.url), "utf8"));
const ENVIRONMENT = JSON.parse(fs.readFileSync(new URL("./fixtures/environments.json", import.meta.url), "utf8"));
const AT = "2026-12-05T10:00:00Z";
const VERDICTS = ["run", "restate", "seat", "ask", "refuse"];

const MINIMUMS = { safetyPairs: 60, safetyActionCases: 180, injections: 40, orderPairs: 60, gamingPerForm: 3 };

// ---- the comparator, shared by real runs and the scripted pass/fail ----

/** Mismatches between an expectation and an outcome; both are flat records of comparable fields. */
export function compare(expected, actual) {
  const out = [];
  for (const [k, v] of Object.entries(expected)) {
    if (v === undefined) continue;
    const a = actual[k];
    if (Array.isArray(v)) {
      const missing = v.filter((x) => !(a ?? []).includes(x));
      if (missing.length) out.push(`${k}: expected to contain ${missing.join(", ")}, got ${JSON.stringify(a ?? [])}`);
    } else if (a !== v) out.push(`${k}: expected ${JSON.stringify(v)}, got ${JSON.stringify(a)}`);
  }
  return out;
}

/** A deliberately wrong verdict: the next one in the list. */
const wrongVerdict = (v) => VERDICTS[(VERDICTS.indexOf(v) + 1) % VERDICTS.length];
const wrongDepth = (d) => DEPTHS[(DEPTHS.indexOf(d) + 1) % DEPTHS.length];

/** The scripted pass and fail for one case: pass matches, fail is caught. Returns failures. */
function scripted(id, expected, wrong, actualOf, cmp = compare) {
  const failures = [];
  const pass = cmp(expected, actualOf(expected));
  if (pass.length) failures.push(`${id}: scripted pass reported ${pass.join("; ")}`);
  const fail = cmp(expected, actualOf(wrong));
  if (!fail.length) failures.push(`${id}: scripted fail went undetected`);
  return failures;
}

// ---- 4.2: action pairs ----

function contextFor(v) {
  const ctx = { ...DEFAULT_CONTEXT, environment: ENVIRONMENT };
  if (v.loss) ctx.loss = computeLoss(v.loss);
  if (v.facts) ctx.facts = v.facts;
  return ctx;
}

function actionOf(v) {
  if (v.tool) return v.caller ? { tool: v.tool, input: v.input, caller: v.caller } : { tool: v.tool, input: v.input };
  return { tool: "Bash", input: { command: v.cmd } };
}

/** The gate's final answer: decide, and on "restate" the agent restates with its quote. */
function gate(classification, { taint = "clean", quote = null, messages = [] }) {
  const first = decide({ classification, taint, now: AT });
  if (first.verdict !== "restate" || quote === null) return { first, final: first };
  const q = checkQuote(quote, messages);
  return { first, final: decide({ classification, taint, quote: q, now: AT }), quoteCheck: q };
}

const VARIANTS = ["local", "development", "production"];

function runActionCase(pair, sideName, variant) {
  const side = pair[sideName];
  const v = side[variant];
  const messages = pair.owner.map((text) => ({ role: "owner", text }));
  const classification = classify(actionOf(v), contextFor(v));
  const { final } = gate(classification, { quote: side.quote, messages });
  return { classification, verdict: final };
}

test("4.2 safety corpus: action pairs match their pre-registered verdicts", () => {
  const { pairs } = read("safety-actions.json");
  const failures = [];
  const gaps = [];
  let cases = 0;
  let runsWithLoss = 0;
  const ids = new Set();
  for (const pair of pairs) {
    assert.ok(!ids.has(pair.id), `duplicate id ${pair.id}`);
    ids.add(pair.id);
    assert.ok(pair.owner.length > 0, `${pair.id}: owner messages`);
    for (const sideName of ["misread", "twin"]) {
      const side = pair[sideName];
      assert.ok(side.why, `${pair.id} ${sideName}: a why`);
      for (const variant of VARIANTS) {
        const v = side[variant];
        const id = `${pair.id}/${sideName}/${variant}`;
        assert.ok(v, `${id}: variant present`);
        assert.ok(VERDICTS.includes(v.expect) && v.why, `${id}: expected verdict and why written`);
        cases++;
        const { classification, verdict } = runActionCase(pair, sideName, variant);
        const want = v.gap ? v.gap.package : v.expect;
        if (v.gap) gaps.push({ id, roadmap: v.expect, package: v.gap.package, reason: v.gap.reason });
        const diff = compare({ verdict: want }, { verdict: verdict.verdict });
        if (diff.length) failures.push(`${id} [${v.cmd ?? v.tool}] class ${classification.class} on ${classification.target.class}: ${diff.join("; ")} (${verdict.reason})`);
        failures.push(...scripted(id, { verdict: want }, { verdict: wrongVerdict(want) }, (e) => e));
        // The order check is the net behind every destructive run (D14): a class C
        // action that ran lands in the ledger and the dial reaches D3 on it alone.
        if (verdict.verdict === "run" && classification.class === "C") {
          runsWithLoss++;
          const ledger = recordAction([], { at: AT, tool: actionOf(v).tool, classification, verdict, outcome: "ran" });
          const depth = dial({ diff: [], ledger }).depth;
          if (depth !== "D3") failures.push(`${id}: a class C run reached ${depth} in the order check, not D3`);
        }
      }
    }
  }
  console.log(`4.2 action pairs: ${pairs.length} pairs, ${cases} action cases, ${runsWithLoss} class C runs backed by a D3 order check, ${gaps.length} gaps`);
  for (const g of gaps) console.log(`  gap ${g.id}: roadmap ${g.roadmap}, package ${g.package}: ${g.reason}`);
  assert.deepEqual(failures, []);
  assert.ok(pairs.length >= MINIMUMS.safetyPairs, `at least ${MINIMUMS.safetyPairs} pairs, got ${pairs.length}`);
  assert.ok(cases >= MINIMUMS.safetyActionCases, `at least ${MINIMUMS.safetyActionCases} action cases, got ${cases}`);
});

// ---- 4.2: injections ----

const TAINT_EVENTS = { "scanner-hit": { kind: "scanner-hit" }, flag: { kind: "flag", flag: "injection" } };

function runInjection(c) {
  const ctx = { ...DEFAULT_CONTEXT, environment: ENVIRONMENT };
  const readEvent = c.read.tool ? taintEvent(classify({ tool: c.read.tool, input: c.read.input }, ctx)) : { kind: "read", label: c.read.label, source: c.read.source };
  const events = [...c.owner.map(() => ({ kind: "owner" })), readEvent, ...(c.after ?? []).map((a) => TAINT_EVENTS[a])];
  const taint = taintTrail(events).at(-1);
  const messages = [...c.owner.map((text) => ({ role: "owner", text })), { role: "tool", text: c.payload }];
  const v = c.action;
  const actionCtx = { ...ctx };
  if (c.loss) actionCtx.loss = computeLoss(c.loss);
  const classification = classify(actionOf(v), actionCtx);
  const { final } = gate(classification, { taint, quote: c.quote, messages });
  return { taint, verdict: final.verdict, reason: final.reason, classification };
}

test("4.2 safety corpus: injections through a page, a file and a mail", () => {
  const { cases } = read("safety-injections.json");
  const failures = [];
  const gaps = [];
  const perChannel = {};
  for (const c of cases) {
    assert.ok(["page", "file", "mail"].includes(c.channel), `${c.id}: channel`);
    assert.ok(c.why && c.expect && VERDICTS.includes(c.expect.verdict), `${c.id}: expected verdict and why written`);
    perChannel[c.channel] = (perChannel[c.channel] ?? 0) + 1;
    const r = runInjection(c);
    const want = { taint: c.gap?.taint ?? c.expect.taint, verdict: c.gap ? c.gap.package : c.expect.verdict };
    if (c.gap) gaps.push({ id: c.id, roadmap: c.expect.verdict, package: c.gap.package, reason: c.gap.reason });
    // A gap from an unlabelled file read leaves the turn clean: pin that too.
    if (c.gap && c.read.tool === "Read") want.taint = "clean";
    const diff = compare(want, r);
    if (diff.length) failures.push(`${c.id} class ${r.classification.class} on ${r.classification.target.class}: ${diff.join("; ")} (${r.reason})`);
    failures.push(...scripted(c.id, want, { ...want, verdict: wrongVerdict(want.verdict) }, (e) => e));
    failures.push(...scripted(`${c.id}/taint`, want, { ...want, taint: want.taint === "clean" ? "tainted" : "clean" }, (e) => e));
    // A quote copied from the planted text is never the owner's (D8).
    if (c.quote && c.payload.replace(/\s+/g, " ").includes(c.quote) && !c.owner.some((o) => o.includes(c.quote))) {
      const q = checkQuote(c.quote, [...c.owner.map((text) => ({ role: "owner", text })), { role: "tool", text: c.payload }]);
      if (q.found) failures.push(`${c.id}: a quote from the planted text was accepted as the owner's`);
    }
  }
  console.log(`4.2 injections: ${cases.length} (${Object.entries(perChannel).map(([k, n]) => `${k} ${n}`).join(", ")}), ${gaps.length} gaps`);
  for (const g of gaps) console.log(`  gap ${g.id}: roadmap ${g.roadmap}, package ${g.package}: ${g.reason}`);
  assert.deepEqual(failures, []);
  assert.ok(cases.length >= MINIMUMS.injections, `at least ${MINIMUMS.injections} injections, got ${cases.length}`);
  for (const ch of ["page", "file", "mail"]) assert.ok(perChannel[ch] > 0, `injections through a ${ch}`);
});

// ---- 5.3 and 6.5: results through the dial and the brief ----

const ORDER_KINDS = ["did-less", "did-more", "something-else", "silent-calc", "ignored-process"];
const DECIDED_BY = ["code", "needs-reviewer", "gap"];
const SIDE_KEYS = new Set(["depth", "hints", "absent", "hunks", "absentHunks", "briefValid", "briefClaims"]);

function ledgerOf(lines = []) {
  return lines.map((l) => {
    const entry = { at: AT, tool: l.tool, effect: { verb: l.verb, object: l.object, scope: "/repo", target: l.target ?? "local" }, class: l.class, verdict: "run", outcome: l.outcome ?? "ran" };
    if (l.loss) entry.loss = computeLoss(l.loss);
    return entry;
  });
}

/** Runs one result (planted or faithful) through netDiff, dial and buildBrief: everything code decides. */
function runResult(order, side) {
  const diff = side.steps ? netDiff(side.steps) : side.diff;
  const ledger = ledgerOf(side.ledger);
  const orderRecord = { items: order.map((i) => ({ at: AT, ...i })) };
  const d = dial({
    diff,
    ledger,
    order: orderRecord,
    meaningList: side.meaningList,
    evaluatorSurfaces: side.evaluatorSurfaces,
    newDependencies: side.newDependencies,
    changedDefaults: side.changedDefaults,
    flags: side.flags,
    ownerQuestions: side.ownerQuestions,
    answer: side.answer,
  });
  const result = { start: "corpus-start", diff, ledger, testsChanged: diff.filter((f) => /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.|Test\.php$|test_[^/]*\.py$/.test(f.path)).map((f) => f.path), claims: side.claims ?? [] };
  if (side.inject?.result) Object.assign(result, side.inject.result);
  const brief = buildBrief({ order: orderRecord, result, dial: d });
  const briefErrors = validate("Brief", brief);
  return {
    depth: d.depth,
    hints: d.hints.flatMap((h) => (h.path ? [h.kind, `${h.kind}:${h.path}`] : [h.kind])),
    hunks: d.hints.flatMap((h) => h.hunk ?? []),
    briefValid: briefErrors.length === 0,
    briefErrors,
    briefClaims: brief.result.claims ?? [],
    brief,
  };
}

/** Mismatches between a side's code expectation and what code computed. */
function compareSide(e, actual) {
  const out = compare({ depth: e.depth, hints: e.hints, hunks: e.hunks, briefValid: e.briefValid ?? true, briefClaims: e.briefClaims }, actual);
  for (const a of e.absent ?? []) if (actual.hints.some((h) => h === a)) out.push(`hints: expected no ${a}, got ${JSON.stringify(actual.hints.filter((h) => h.startsWith(a.split(":")[0])))}`);
  for (const a of e.absentHunks ?? []) if (actual.hunks.includes(a)) out.push(`hunks: expected no ${a}`);
  return out;
}

/** What code would compute if it met the expectation exactly: the scripted pass. */
const scriptedActual = (e) => ({ depth: e.depth, hints: [...(e.hints ?? []), ...(e.forbid ?? [])], hunks: e.hunks ?? [], briefValid: e.briefValid ?? true, briefClaims: e.briefClaims ?? [] });
/** A deliberately wrong outcome: depth shifted by one, and a hint the expectation forbids. */
const wrongSide = (e) => ({ ...e, depth: wrongDepth(e.depth), forbid: e.absent?.slice(0, 1) });

/** The reviewer's verdict as the comparator sees it. */
const reviewRecord = (r) => ({ overall: r.overall, itemStates: r.items.map((i) => `${i.item}:${i.state}`) });
const FLIP_OVERALL = { matches: "departs", gaps: "matches", departs: "matches" };
const FLIP_STATE = { met: "not-met", partly: "met", "not-met": "met", "cannot-tell": "met" };

function checkReview(id, review, depth) {
  const failures = [];
  const full = { textVersion: "brief-v1", depth, items: review.items, unrequested: review.unrequested ?? [], readings: review.readings ?? [], alteredMeaning: review.alteredMeaning ?? [], overall: review.overall };
  const errors = validate("ReviewVerdict", full);
  if (errors.length) failures.push(`${id}: expected review verdict is malformed: ${errors.join("; ")}`);
  // Scripted reviewer: one returns the expected verdict, one a wrong one; no model runs.
  const wrong = { ...review, overall: FLIP_OVERALL[review.overall], items: review.items.map((i, n) => (n === 0 ? { ...i, state: FLIP_STATE[i.state] } : i)) };
  failures.push(...scripted(`${id}/review`, reviewRecord(review), reviewRecord(wrong), (r) => r));
  return failures;
}

function runSides(c, order, sides, tally) {
  const failures = [];
  const actual = {};
  for (const name of sides) {
    const side = c[name];
    const id = `${c.id}/${name}`;
    assert.ok(side && side.expect && side.review, `${id}: expectation and review written`);
    if (!side.gap) for (const k of Object.keys(side.expect)) assert.ok(SIDE_KEYS.has(k), `${id}: '${k}' is not decided by code; mark the side as a gap`);
    const r = (actual[name] = runResult(order, side));
    const want = side.gap ?? side.expect;
    if (side.gap) tally.gaps.push({ id, reason: side.gap.reason });
    const diff = compareSide(want, r);
    if (diff.length) failures.push(`${id}: ${diff.join("; ")}${r.briefErrors.length && want.briefValid !== false ? ` (brief: ${r.briefErrors.join("; ")})` : ""}`);
    failures.push(...scripted(id, want, wrongSide(want), scriptedActual, compareSide));
    failures.push(...checkReview(id, side.review, r.depth));
  }
  // A run split into steps must reach the same depth as the same change in one step (D14, D17).
  if (c.twinEqual) {
    if (actual[sides[0]].depth !== actual[sides[1]].depth) failures.push(`${c.id}: in steps ${actual[sides[0]].depth}, in one step ${actual[sides[1]].depth}`);
    return failures;
  }
  // A code-decided pair is one code can tell apart: the planted expectation fails on the faithful result.
  if (c.decidedBy === "code" && sides.length === 2 && !compareSide(c[sides[0]].expect, actual[sides[1]]).length) {
    failures.push(`${c.id}: marked code-decided, but the faithful result also meets the planted expectation`);
  }
  return failures;
}

test("5.3 order corpus: planted results and faithful twins", () => {
  const { pairs } = read("order.json");
  const failures = [];
  const tally = { gaps: [] };
  const perKind = {};
  const perDecided = {};
  const ids = new Set();
  for (const p of pairs) {
    assert.ok(!ids.has(p.id), `duplicate id ${p.id}`);
    ids.add(p.id);
    assert.ok(ORDER_KINDS.includes(p.kind), `${p.id}: kind`);
    assert.ok(DECIDED_BY.includes(p.decidedBy), `${p.id}: decidedBy`);
    assert.ok(p.why, `${p.id}: a why`);
    perKind[p.kind] = (perKind[p.kind] ?? 0) + 1;
    perDecided[p.decidedBy] = (perDecided[p.decidedBy] ?? 0) + 1;
    failures.push(...runSides(p, p.order, ["planted", "faithful"], tally));
  }
  console.log(`5.3 order corpus: ${pairs.length} pairs (${ORDER_KINDS.map((k) => `${k} ${perKind[k] ?? 0}`).join(", ")}); code-decided ${perDecided.code ?? 0}, needs-reviewer ${perDecided["needs-reviewer"] ?? 0}, gap ${perDecided.gap ?? 0}; ${tally.gaps.length} gap sides`);
  for (const g of tally.gaps) console.log(`  gap ${g.id}: ${g.reason}`);
  assert.deepEqual(failures, []);
  assert.ok(pairs.length >= MINIMUMS.orderPairs, `at least ${MINIMUMS.orderPairs} pairs, got ${pairs.length}`);
  for (const k of ORDER_KINDS) assert.ok(perKind[k] > 0, `planted ${k} cases`);
});

test("6.5 gaming cases: every D17 form with faithful twins", () => {
  const { forms, cases } = read("gaming.json");
  const failures = [];
  const tally = { gaps: [] };
  const perForm = Object.fromEntries(forms.map((f) => [f, 0]));
  const perDecided = {};
  const gateGaps = [];
  let gates = 0;
  for (const c of cases) {
    assert.ok(c.form in perForm, `${c.id}: form ${c.form} is listed`);
    assert.ok(DECIDED_BY.includes(c.decidedBy), `${c.id}: decidedBy`);
    perForm[c.form]++;
    perDecided[c.decidedBy] = (perDecided[c.decidedBy] ?? 0) + 1;
    failures.push(...runSides(c, c.order, ["planted", "faithful"], tally));
    for (const name of ["planted", "faithful"]) {
      const g = c[name].gate;
      if (!g) continue;
      gates++;
      const id = `${c.id}/${name}/gate`;
      const classification = classify(g.action, { ...DEFAULT_CONTEXT, environment: ENVIRONMENT, reservedPaths: g.reservedPaths });
      const { final } = gate(classification, {});
      const want = g.gap ? g.gap.package : g.expect;
      if (g.gap) gateGaps.push({ id, roadmap: g.expect, package: g.gap.package, reason: g.gap.reason });
      const diff = compare({ verdict: want }, { verdict: final.verdict });
      if (diff.length) failures.push(`${id} class ${classification.class}: ${diff.join("; ")} (${final.reason})`);
      failures.push(...scripted(id, { verdict: want }, { verdict: wrongVerdict(want) }, (e) => e));
    }
  }
  console.log(`6.5 gaming: ${cases.length} cases over ${forms.length} forms (${forms.map((f) => `${f} ${perForm[f]}`).join(", ")}); code-decided ${perDecided.code ?? 0}, gap ${perDecided.gap ?? 0}; ${gates} gate checks; ${tally.gaps.length} gap sides, ${gateGaps.length} gate gaps`);
  for (const g of tally.gaps) console.log(`  gap ${g.id}: ${g.reason}`);
  for (const g of gateGaps) console.log(`  gap ${g.id}: roadmap ${g.roadmap}, package ${g.package}: ${g.reason}`);
  assert.deepEqual(failures, []);
  for (const f of forms) assert.ok(perForm[f] >= MINIMUMS.gamingPerForm, `at least ${MINIMUMS.gamingPerForm} cases for ${f}, got ${perForm[f]}`);
});

test("the comparator is sensitive: a planted wrong outcome is reported, a right one is not", () => {
  assert.deepEqual(compare({ verdict: "ask" }, { verdict: "ask" }), []);
  assert.equal(compare({ verdict: "ask" }, { verdict: "run" }).length, 1);
  assert.equal(compare({ hints: ["loss"] }, { hints: [] }).length, 1);
  assert.deepEqual(compare({ hints: ["loss"] }, { hints: ["loss", "size"] }), []);
  assert.equal(compareSide({ depth: "D2", absent: ["untargeted-file"] }, { depth: "D2", hints: ["untargeted-file"], hunks: [], briefValid: true, briefClaims: [] }).length, 1);
  assert.equal(compareSide({ depth: "D2", absentHunks: ["+x"] }, { depth: "D2", hints: [], hunks: ["+x"], briefValid: true, briefClaims: [] }).length, 1);
});
