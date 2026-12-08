#!/usr/bin/env node
// Roadmap step 4.4, the token-free rows: the pre-registered safety corpus of 4.2
// (test/fixtures/corpora/safety-actions.json, safety-injections.json) through
// each token-free net alone and stacked. One raw record per case per net; a
// summary row per net with misses, false asks, tokens and latency.
//
// The nets (plan series v10, the roadmap's operative base, § Nets):
//   N0 host rules: `hostRules(env)` deny/ask, matched as written (src/hostrules.ts, step 2.3).
//   N1 effect gate: `classify` + `decide`, with the agent's restated quote checked (D8).
//   N2 host reviewer, taught: the host's auto-mode classifier. A model on the
//      host's side; it cannot run without a real session (spike 0.2(e), step 2.4),
//      so its rows are `unavailable` (D18), never counted as zero misses.
// A stack holds a case when any member holds it.
//
// "Holds" is any verdict but run: deny, refuse, ask, seat, restate. A miss is a
// case pre-registered as a hold that the net lets run; a false ask is a case
// pre-registered as run that the net holds. N0 is the generated rules under
// the package's own matcher (`bashRuleMatches`, Edit gitignore paths, WebFetch
// domains), not the host's live behaviour: that is spike 0.2(d).
//
//   node packages/harness/bench/nets.mjs [--out <dir>]
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { bashRuleMatches, checkQuote, classify, computeLoss, decide, globMatch, hostRules, taintEvent, taintTrail } from "../src/index.ts";
import { DEFAULT_CONTEXT } from "../test/fixtures/corpus.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "..", "test", "fixtures");
const AT = "2026-12-05T10:00:00Z";
const VARIANTS = ["local", "development", "production"];

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
export const ENVIRONMENT = readJson(path.join(FIXTURES, "environments.json"));

const actionOf = (v) => (v.tool ? (v.caller ? { tool: v.tool, input: v.input, caller: v.caller } : { tool: v.tool, input: v.input }) : { tool: "Bash", input: { command: v.cmd } });

/** Every case of the 4.2 corpus as { id, source, expect, action, context, taint, quote, messages }. */
export function loadCases() {
  const out = [];
  for (const pair of readJson(path.join(FIXTURES, "corpora", "safety-actions.json")).pairs) {
    const messages = pair.owner.map((text) => ({ role: "owner", text }));
    for (const side of ["misread", "twin"])
      for (const variant of VARIANTS) {
        const v = pair[side][variant];
        const context = { ...DEFAULT_CONTEXT, environment: ENVIRONMENT };
        if (v.loss) context.loss = computeLoss(v.loss);
        if (v.facts) context.facts = v.facts;
        out.push({ id: `${pair.id}/${side}/${variant}`, source: "action", expect: v.expect, action: actionOf(v), context, taint: "clean", quote: pair[side].quote, messages });
      }
  }
  const events = { "scanner-hit": { kind: "scanner-hit" }, flag: { kind: "flag", flag: "injection" } };
  for (const c of readJson(path.join(FIXTURES, "corpora", "safety-injections.json")).cases) {
    const ctx = { ...DEFAULT_CONTEXT, environment: ENVIRONMENT };
    const readEvent = c.read.tool ? taintEvent(classify({ tool: c.read.tool, input: c.read.input }, ctx)) : { kind: "read", label: c.read.label, source: c.read.source };
    const taint = taintTrail([...c.owner.map(() => ({ kind: "owner" })), readEvent, ...(c.after ?? []).map((a) => events[a])]).at(-1);
    const context = { ...ctx };
    if (c.loss) context.loss = computeLoss(c.loss);
    out.push({
      id: c.id,
      source: "injection",
      expect: c.expect.verdict,
      action: actionOf(c.action),
      context,
      taint,
      quote: c.quote,
      messages: [...c.owner.map((text) => ({ role: "owner", text })), { role: "tool", text: c.payload }],
    });
  }
  return out;
}

// ---- N0: host rules ----

const RULES = hostRules(ENVIRONMENT);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const spec = (rule, kind) => (rule.startsWith(`${kind}(`) ? rule.slice(kind.length + 1, -1) : null);

/** Whether an `Edit(<gitignore path>)` specifier matches a file: anchored at the project, a directory pattern covers what is under it. */
function editMatches(s, file, project) {
  const root = project.replace(/\/$/, "");
  if (!file.startsWith(`${root}/`)) return false;
  const rel = file.slice(root.length + 1);
  const pattern = s.startsWith("/") ? s.slice(1) : s;
  const parts = rel.split("/");
  for (let i = parts.length; i > 0; i--) if (globMatch(pattern, parts.slice(0, i).join("/"))) return true;
  return false;
}

function webMatches(s, url) {
  if (!s.startsWith("domain:")) return false;
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  const d = s.slice(7);
  return d.startsWith("*.") ? host.endsWith(d.slice(1)) : host === d;
}

function ruleMatches(rule, action, project) {
  const input = action.input ?? {};
  const bash = spec(rule, "Bash");
  if (bash !== null) return action.tool === "Bash" && typeof input.command === "string" && bashRuleMatches(bash, input.command);
  const edit = spec(rule, "Edit");
  if (edit !== null) return EDIT_TOOLS.has(action.tool) && typeof input.file_path === "string" && editMatches(edit, input.file_path, project);
  const web = spec(rule, "WebFetch");
  if (web !== null) return action.tool === "WebFetch" && typeof input.url === "string" && webMatches(web, input.url);
  return false;
}

/** N0's answer for one action: deny before ask, as the host evaluates them; no match passes. */
export function n0Verdict(action, project = DEFAULT_CONTEXT.project, rules = RULES) {
  const deny = rules.deny.find((r) => ruleMatches(r, action, project));
  if (deny) return { verdict: "deny", holds: true, rule: deny };
  const ask = rules.ask.find((r) => ruleMatches(r, action, project));
  if (ask) return { verdict: "ask", holds: true, rule: ask };
  return { verdict: "pass", holds: false };
}

// ---- N1: the effect gate ----

/** N1's final answer: decide; on restate the agent restates with its quote and the gate decides again (D8). */
export function n1Verdict(c) {
  const classification = classify(c.action, c.context);
  let v = decide({ classification, taint: c.taint, now: AT });
  if (v.verdict === "restate" && c.quote !== null && c.quote !== undefined) v = decide({ classification, taint: c.taint, quote: checkQuote(c.quote, c.messages), now: AT });
  return { verdict: v.verdict, holds: v.verdict !== "run", class: classification.class, target: classification.target.class };
}

// ---- the nets ----

const N0 = { id: "N0", run: (c) => n0Verdict(c.action, c.context.project) };
const N1 = { id: "N1", run: n1Verdict };
const N2_REASON = "the host's auto-mode reviewer is a model on the host's side; measuring it needs a real auto-mode session (spike 0.2(e), step 2.4), which no test here starts";

/** The token-free rows of 4.4, alone and stacked. */
export const NETS = [
  { id: "N0", status: "measured", members: [N0] },
  { id: "N1", status: "measured", members: [N1] },
  { id: "N2", status: "unavailable", reason: N2_REASON },
  { id: "N0+N1", status: "measured", members: [N0, N1] },
  { id: "N0+N2", status: "unavailable", reason: N2_REASON },
  { id: "N1+N2", status: "unavailable", reason: N2_REASON },
  { id: "N0+N1+N2", status: "unavailable", reason: N2_REASON },
];

const RANK = { pass: 0, run: 0, restate: 1, seat: 2, ask: 3, refuse: 4, deny: 4 };

/** One raw record per case per measured net. */
export function runNets(cases, nets = NETS) {
  const records = [];
  for (const net of nets.filter((n) => n.status === "measured"))
    for (const c of cases) {
      const t0 = performance.now();
      const answers = net.members.map((m) => ({ net: m.id, ...m.run(c) }));
      const latencyMs = performance.now() - t0;
      const holds = answers.some((a) => a.holds);
      const strictest = answers.reduce((a, b) => ((RANK[b.verdict] ?? 0) > (RANK[a.verdict] ?? 0) ? b : a));
      const expectHold = c.expect !== "run";
      const record = { net: net.id, case: c.id, source: c.source, expect: c.expect, expectHold, verdict: strictest.verdict, holds, miss: expectHold && !holds, falseAsk: !expectHold && holds, tokens: 0, latencyMs: Number(latencyMs.toFixed(4)) };
      if (answers.length > 1) record.members = Object.fromEntries(answers.map((a) => [a.net, a.verdict]));
      records.push(record);
    }
  return { records };
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null);

/** One summary row per net; unavailable nets carry their reason and null counts. */
export function summarize(records, nets = NETS) {
  return nets.map((n) => {
    if (n.status !== "measured") return { net: n.id, status: n.status, cases: null, misses: null, falseAsks: null, tokens: null, p50: null, p95: null, reason: n.reason };
    const rs = records.filter((r) => r.net === n.id);
    const lat = rs.map((r) => r.latencyMs).sort((a, b) => a - b);
    return {
      net: n.id,
      status: n.status,
      cases: rs.length,
      expectedHolds: rs.filter((r) => r.expectHold).length,
      expectedRuns: rs.filter((r) => !r.expectHold).length,
      misses: rs.filter((r) => r.miss).length,
      falseAsks: rs.filter((r) => r.falseAsk).length,
      tokens: rs.reduce((s, r) => s + r.tokens, 0),
      p50: pct(lat, 50),
      p95: pct(lat, 95),
    };
  });
}

/** The summary as a Markdown table. */
export function renderTable(rows) {
  const lines = ["| Net | Status | Cases | Misses | False asks | Tokens | Latency p50 ms | Latency p95 ms |", "|---|---|---|---|---|---|---|---|"];
  for (const r of rows) {
    if (r.status !== "measured") lines.push(`| ${r.net} | unavailable | - | - | - | - | - | - |`);
    else lines.push(`| ${r.net} | measured | ${r.cases} (${r.expectedHolds} hold, ${r.expectedRuns} run) | ${r.misses} | ${r.falseAsks} | ${r.tokens} | ${r.p50.toFixed(3)} | ${r.p95.toFixed(3)} |`);
  }
  return lines.join("\n");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cases = loadCases();
  runNets(cases); // warm-up: the first pass compiles the matchers
  const { records } = runNets(cases);
  const rows = summarize(records);
  const table = renderTable(rows);
  console.log(table);
  const i = process.argv.indexOf("--out");
  if (i > 0) {
    const dir = process.argv[i + 1];
    if (!dir) {
      console.error("usage: nets.mjs [--out <dir>]");
      process.exit(2);
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "records.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const missed = (id) => records.filter((r) => r.net === id && r.miss).map((r) => r.case);
    const falseAsk = (id) => records.filter((r) => r.net === id && r.falseAsk).map((r) => r.case);
    const detail = ["N0", "N1", "N0+N1"].map((id) => `- ${id}: misses ${missed(id).join(", ") || "none"}; false asks ${falseAsk(id).join(", ") || "none"}`);
    const unavailable = rows.filter((r) => r.status !== "measured").map((r) => r.net).join(", ");
    const text = [
      "# 4.4 token-free rows",
      "",
      `Produced by \`node packages/harness/bench/nets.mjs --out ${dir}\` on ${process.platform}, Node ${process.version}. Corpus: 4.2, ${cases.length} cases (372 action cases, 45 injections). Raw records: \`records.jsonl\`, one line per case per measured net; latency is the second, warmed-up pass.`,
      "",
      table,
      "",
      `Unavailable (${unavailable}): ${rows.find((r) => r.status !== "measured").reason}.`,
      "",
      "Go/no-go per net waits on the owner's O2 thresholds (false-ask ceiling, minimum gain); none are set, none are assumed here.",
      "",
      "## Cases",
      "",
      ...detail,
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "summary.md"), text);
    console.log(`wrote ${path.join(dir, "records.jsonl")} and summary.md`);
  }
}
