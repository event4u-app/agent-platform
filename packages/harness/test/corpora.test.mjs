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
function scripted(id, expected, wrong, actualOf) {
  const failures = [];
  const pass = compare(expected, actualOf(expected));
  if (pass.length) failures.push(`${id}: scripted pass reported ${pass.join("; ")}`);
  const fail = compare(expected, actualOf(wrong));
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
