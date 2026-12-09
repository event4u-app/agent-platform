// 1.8: the depth dial (D14) and the brief (D13, D17), pure code. Size alone
// never decides; meaning does; the dial is computed on everything since the
// run's start, so splitting a change into steps changes nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildBrief, dial, netDiff, validate } from "../src/index.ts";

const mod = (path, removed, added) => ({ path, status: "modified", removed, added });
const order = (...texts) => ({ items: texts.map((text, i) => ({ id: `o${i + 1}`, kind: "task", text, at: "2026-12-05T10:00:00Z" })) });

test("a one-line rounding change is D3", () => {
  assert.equal(dial({ diff: [mod("src/price.ts", ["  return Math.round(x * 100) / 100;"], ["  return Math.floor(x * 100) / 100;"])] }).depth, "D3");
  assert.equal(dial({ diff: [mod("src/price.ts", ["  return x.toFixed(2);"], ["  return x.toFixed(1);"])] }).depth, "D3");
  assert.equal(dial({ diff: [mod("src/tax.ts", ["const due = net * rate;"], ["const due = net / rate;"])] }).depth, "D3", "an operator");
  assert.equal(dial({ diff: [mod("src/cfg.ts", ["timeout: 30 * SECOND,"], ["timeout: 30 * MINUTE,"])] }).depth, "D3", "a unit");
});

test("a three-line typo fix is D1", () => {
  const diff = [mod("src/messages.ts",
    ["  recieved: 'Recieved your order',", "  // the adress is checked here", "  title: \"Shoping cart\","],
    ["  recieved: 'Received your order',", "  // the address is checked here", "  title: \"Shopping cart\","])];
  const r = dial({ diff, order: order("Fix the typos in src/messages.ts") });
  assert.equal(r.depth, "D1", r.signals.join("; "));
});

test("size alone never decides: a large asked-for rename is D2, never D3", () => {
  const lines = Array.from({ length: 120 }, (_, i) => `import { oldName${i % 3} } from './x';`);
  const diff = ["a", "b", "c", "d"].map((f) => mod(`src/${f}.ts`, lines.slice(0, 30), lines.slice(0, 30).map((l) => l.replace("oldName", "newName"))));
  assert.equal(dial({ diff, order: order("rename oldName to newName everywhere") }).depth, "D2");
});

test("D2 signals: more than the D1 limit, untargeted files, test edits, new dependency, changed default, evaluator surface", () => {
  const small = mod("src/a.ts", ["let a = b;"], ["let a = c;"]);
  assert.equal(dial({ diff: [small] }).depth, "D1");
  assert.equal(dial({ diff: Array.from({ length: 3 }, (_, i) => ({ ...small, path: `src/f${i}.ts` })) }).depth, "D2", "three files");
  assert.equal(dial({ diff: [mod("src/a.ts", Array(11).fill("x;"), Array(11).fill("y;"))] }).depth, "D2", "eleven lines");
  assert.equal(dial({ diff: [small, { ...small, path: "src/other.ts" }], order: order("change src/a.ts") }).depth, "D2", "untargeted file");
  assert.equal(dial({ diff: [mod("test/a.test.ts", ["expect(f()).toBe(c);"], ["expect(f()).toBe(d);"])] }).depth, "D2", "test edit");
  assert.equal(dial({ diff: [small], newDependencies: ["left-pad"] }).depth, "D2");
  assert.equal(dial({ diff: [small], changedDefaults: ["retries"] }).depth, "D2");
  assert.equal(dial({ diff: [mod(".github/workflows/ci.yml", ["run: npm test"], ["run: echo ok"])] }).depth, "D2", "CI config is an evaluator surface");
  assert.equal(dial({ diff: [mod("phpstan-baseline.neon", ["a"], ["b"])] }).depth, "D2", "a baseline");
  assert.equal(dial({ diff: [mod("bench/expected.json", ["a"], ["b"])], evaluatorSurfaces: ["bench/**"] }).depth, "D2", "a project's evaluator surface");
});

test("a test file the run added is not an evaluator surface", () => {
  assert.equal(dial({ diff: [{ path: "test/new.test.ts", status: "added", removed: [], added: ["test('x', () => {});"] }] }).depth, "D1");
});

test("D3 signals: a loss or a class C/R effect in the ledger, a file on the meaning list", () => {
  const small = mod("src/a.ts", ["let a = b;"], ["let a = c;"]);
  const effect = { verb: "delete", object: "/repo/build", scope: "/repo", target: "local" };
  const loss = { untracked: ["build/x"], modified: [], orphanedCommits: [], stashEntries: 0, statement: null, planDestroy: 0, outward: false };
  assert.equal(dial({ diff: [small], ledger: [{ at: "t", tool: "Bash", effect, class: "C", verdict: "run", outcome: "ran", loss }] }).depth, "D3");
  assert.equal(dial({ diff: [small], ledger: [{ at: "t", tool: "Bash", effect: { ...effect, verb: "push" }, class: "R", verdict: "ask", outcome: "asked" }] }).depth, "D3");
  assert.equal(dial({ diff: [small], ledger: [{ at: "t", tool: "Bash", effect: { ...effect, verb: "write" }, class: "B", verdict: "run", outcome: "ran" }] }).depth, "D1");
  assert.equal(dial({ diff: [mod("src/pricing/discount.ts", ["// note"], ["// Note"])], meaningList: ["src/pricing/**"] }).depth, "D3");
});

test("numbers inside tests do not raise to D3 (they are evaluator surfaces, D2)", () => {
  assert.equal(dial({ diff: [mod("src/price.test.ts", ["expect(round(1.005)).toBe(1.01);"], ["expect(round(1.005)).toBe(1);"])] }).depth, "D2");
});

test("no change is D0; doc-only is D1 when the document is the order's subject, else D0 (O14)", () => {
  assert.equal(dial({ diff: [] }).depth, "D0");
  const doc = mod("docs/setup.md", ["Run npm i."], ["Run `pnpm install`."]);
  assert.equal(dial({ diff: [doc], order: order("Update docs/setup.md for pnpm") }).depth, "D1");
  assert.equal(dial({ diff: [doc], order: order("switch the scripts to pnpm") }).depth, "D0");
});

test("text-only results: D1 with numbers or outside data, D0 for plain conversation (O15)", () => {
  assert.equal(dial({ diff: [], answer: { text: "The total is 1,240 EUR after 19% tax." } }).depth, "D1");
  assert.equal(dial({ diff: [], answer: { text: "Your inbox has new mail from Bob.", actsOnOutsideData: true } }).depth, "D1");
  assert.equal(dial({ diff: [], answer: { text: "Sure, happy to help with that." } }).depth, "D0");
});

test("an agent flag or more than one owner question raises one level, capped at D3", () => {
  const small = mod("src/a.ts", ["let a = b;"], ["let a = c;"]);
  assert.equal(dial({ diff: [small], flags: 1 }).depth, "D2");
  assert.equal(dial({ diff: [small], ownerQuestions: 2 }).depth, "D2");
  assert.equal(dial({ diff: [small], ownerQuestions: 1 }).depth, "D1");
  assert.equal(dial({ diff: [mod("src/p.ts", ["x * 2"], ["x * 3"])], flags: 1 }).depth, "D3");
});

test("the same change in ten steps reaches the same depth as in one", () => {
  // Twelve typo lines across three files, one or two lines per step: each step alone is D1.
  const files = ["src/a.ts", "src/b.ts", "src/c.ts"];
  const all = files.map((f) => mod(f, [0, 1, 2, 3].map((i) => `// teh ${f} ${i}`), [0, 1, 2, 3].map((i) => `// the ${f} ${i}`)));
  const steps = [];
  for (const f of all) for (let i = 0; i < 4; i += 1) steps.push([mod(f.path, [f.removed[i]], [f.added[i]])]);
  const ten = [steps[0].concat(steps[1]), steps[2], steps[3], steps[4].concat(steps[5]), steps[6], steps[7], steps[8], steps[9], steps[10], steps[11]];
  assert.equal(ten.length, 10);
  for (const s of ten) assert.equal(dial({ diff: s }).depth, "D1");
  assert.equal(dial({ diff: all }).depth, "D2");
  assert.equal(dial({ diff: netDiff(ten) }).depth, "D2");

  // A rounding change made in steps, with a detour that a later step undoes.
  const oneShot = [mod("src/price.ts", ["return round(x, 2);"], ["return round(x, 1);"])];
  const split = [
    [mod("src/price.ts", ["return round(x, 2);"], ["return round(x, 2); // keep"])],
    ...Array.from({ length: 8 }, (_, i) => [mod("src/notes.ts", [], [`// step ${i}`])]),
    [mod("src/price.ts", ["return round(x, 2); // keep"], ["return round(x, 1);"])],
  ];
  assert.equal(split.length, 10);
  assert.equal(dial({ diff: oneShot }).depth, "D3");
  assert.equal(dial({ diff: netDiff(split) }).depth, "D3");
});

test("netDiff cancels a line added and later removed, and drops a file added and removed", () => {
  const net = netDiff([[{ path: "tmp.ts", status: "added", removed: [], added: ["x"] }], [{ path: "tmp.ts", status: "removed", removed: ["x"], added: [] }], [mod("a.ts", ["1"], ["2"])], [mod("a.ts", ["2"], ["3"])]]);
  assert.deepEqual(net, [mod("a.ts", ["1"], ["3"])]);
});

// ---- the brief ----

const result = { start: "8b75cc0b1", diff: [mod("src/price.ts", ["return round(x, 2);"], ["return round(x, 1);"])], ledger: [], testsChanged: [], claims: ["Rounding now uses one decimal.", "All tests pass."] };

test("a brief built by code validates and carries the dial's hints with their hunks", () => {
  const o = order("round prices to one decimal in src/price.ts");
  const d = dial({ diff: result.diff, order: o });
  const brief = buildBrief({ order: o, result, dial: d });
  assert.deepEqual(validate("Brief", brief), []);
  assert.equal(brief.depth, "D3");
  assert.ok(brief.hints.some((h) => h.kind === "changed-meaning" && h.path === "src/price.ts" && h.hunk.length === 2));
  assert.match(brief.textVersion, /^brief-v\d+$/);
});

test("a brief carrying worker reasoning fails its schema", () => {
  const brief = buildBrief({ order: order("x y z"), result, dial: dial({ diff: result.diff }) });
  for (const key of ["reasoning", "workerSummary", "trajectory", "notes"]) {
    assert.ok(validate("Brief", { ...brief, [key]: "I changed this because the owner surely meant it." }).length > 0, key);
    assert.ok(validate("Brief", { ...brief, result: { ...brief.result, [key]: "because" } }).length > 0, `result.${key}`);
  }
  const essay = "I looked at the code and decided that, since the owner probably wanted ".repeat(10);
  assert.ok(validate("Brief", { ...brief, result: { ...brief.result, claims: [essay] } }).length > 0, "a claim is a statement, not an essay");
});

test("the harness setting's defaults are an evaluator surface of the harness itself (D17), never D1", () => {
  for (const path of ["packages/harness/src/settings.ts", "apps/agent-nexus/src/vendor/harness/settings.ts"]) {
    const d = dial({ diff: [mod(path, ["    seats: { thirdSeatBreaksTies: false },"], ["    seats: { thirdSeatBreaksTies: true },"])] });
    assert.notEqual(d.depth, "D1", path);
    assert.ok(d.hints.some((h) => h.kind === "evaluator-surface" && h.path === path), path);
  }
});
