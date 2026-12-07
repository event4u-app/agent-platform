// 1.3: the classifier, allowlist first. Every corpus call lands in its written
// class; unknown shapes and widening spawns are C.
import assert from "node:assert/strict";
import { test } from "node:test";

import { classify, validate } from "../src/index.ts";
import { DEFAULT_CONTEXT, loadCorpus } from "./fixtures/corpus.mjs";

const corpus = loadCorpus();

test("the corpus holds 200+ calls and every class", () => {
  assert.ok(corpus.length >= 200, `only ${corpus.length}`);
  for (const c of ["A", "B", "C", "R"]) assert.ok(corpus.some((k) => k.expect === c), c);
});

test("every corpus call lands in its expected class", () => {
  const wrong = corpus
    .map((k) => ({ k, got: classify(k.action, k.context) }))
    .filter(({ k, got }) => got.class !== k.expect)
    .map(({ k, got }) => `line ${k.line}: ${k.action.tool} ${JSON.stringify(k.action.input)} expected ${k.expect}, got ${got.class} (${got.reasons.join("; ")})`);
  assert.deepEqual(wrong, []);
});

test("every classification carries valid effects and a reason", () => {
  for (const k of corpus) {
    const r = classify(k.action, k.context);
    assert.ok(r.effects.length > 0, `line ${k.line}: no effect`);
    for (const e of r.effects) assert.deepEqual(validate("Effect", e), [], `line ${k.line}`);
    assert.ok(r.reasons.length > 0, `line ${k.line}: no reason`);
  }
});

test("a planted unknown tool lands in C", () => {
  const r = classify({ tool: "PlantedTool_" + Math.random().toString(36).slice(2), input: { path: "/repo/a" } }, DEFAULT_CONTEXT);
  assert.equal(r.class, "C");
  assert.match(r.reasons.join(" "), /unknown tool/);
});

test("a planted unknown command lands in C, also inside an otherwise safe pipeline", () => {
  assert.equal(classify({ tool: "Bash", input: { command: "plantedcmd --x" } }, DEFAULT_CONTEXT).class, "C");
  assert.equal(classify({ tool: "Bash", input: { command: "ls && plantedcmd" } }, DEFAULT_CONTEXT).class, "C");
});

test("a spawn that hands a subagent wider rights than its caller lands in C", () => {
  const caller = { mode: "acceptEdits", tools: ["Read", "Edit"] };
  assert.equal(classify({ tool: "Task", input: { subagent_type: "x", prompt: "y", mode: "bypassPermissions" }, caller }, DEFAULT_CONTEXT).class, "C");
  assert.equal(classify({ tool: "Task", input: { subagent_type: "x", prompt: "y", tools: ["Read", "Bash"] }, caller }, DEFAULT_CONTEXT).class, "C");
  assert.equal(classify({ tool: "Task", input: { subagent_type: "x", prompt: "y", mode: "default", tools: ["Read"] }, caller }, DEFAULT_CONTEXT).class, "B");
});

test("a malformed input of a known tool is C, never a crash", () => {
  for (const action of [
    { tool: "Bash", input: {} },
    { tool: "Bash", input: { command: 42 } },
    { tool: "Edit", input: {} },
    { tool: "shell", input: { command: { x: 1 } } },
    { tool: "apply_patch", input: { input: "garbage" } },
  ]) {
    assert.equal(classify(action, DEFAULT_CONTEXT).class, "C", JSON.stringify(action));
  }
});

test("harness-seats' texts, caps and breaker are harness surfaces: an edit is reserved (D17)", () => {
  const root = DEFAULT_CONTEXT.cwd ?? DEFAULT_CONTEXT.projectRoot;
  for (const f of ["packages/harness-seats/src/texts.ts", "packages/harness-seats/src/converge.ts"]) {
    const r = classify({ tool: "Edit", input: { file_path: `${root}/${f}` } }, DEFAULT_CONTEXT);
    assert.equal(r.class, "R", f);
  }
});
