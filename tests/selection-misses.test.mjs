// Selection misses (roadmap step 2.3): the nightly report names the pull
// request whose test selection skipped a test that later failed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { findMisses, listMergedPrs, parseJunit, renderReport, run } from "../scripts/selection-misses.mjs";

const NODE_XML = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<testsuites name="x">',
  '  <testsuite name="a" tests="2" failures="1">',
  '    <testcase name="passes" time="0.1" file="/ci/work/apps/agent-nexus/dist-test/tests/ok.test.js"/>',
  '    <testcase time="0.2" name="breaks &amp; burns" file="/ci/work/apps/agent-nexus/dist-test/tests/git-facts.test.js">',
  '      <failure message="boom">stack</failure>',
  "    </testcase>",
  '    <testcase name="win" file="C:\\work\\apps\\agent-switch\\dist-test\\tests\\w.test.js" failure="nope"></testcase>',
  '    <testcase name="elsewhere" file="/somewhere/else.js"><failure/></testcase>',
  "  </testsuite>",
  "</testsuites>",
].join("\r\n");

const VITEST_XML = [
  "<testsuites>",
  '<testsuite name="src/a.test.ts" tests="2">',
  '<testcase classname="src/a.test.ts" name="ok" time="0"></testcase>',
  '<testcase name="bad" classname="src/a.test.ts" time="0"><failure message="x" type="AssertionError">t</failure></testcase>',
  "</testsuite>",
  "</testsuites>",
].join("\r\n");

test("node junit: failed cases map to product, suite and dist-test-relative path", () => {
  const { failures, unmapped } = parseJunit(NODE_XML);
  const keys = failures.map((f) => `${f.product}/${f.suite}/${f.test}`).sort();
  assert.deepEqual(keys, ["agent-nexus/node/tests/git-facts.test.js", "agent-switch/node/tests/w.test.js"]);
  assert.equal(failures.find((f) => f.test.endsWith("git-facts.test.js")).name, "breaks & burns");
  assert.equal(unmapped.length, 1);
  assert.equal(unmapped[0].name, "elsewhere");
});

test("vitest junit: classname resolves through the suite context, any attribute order", () => {
  const { failures, unmapped } = parseJunit(VITEST_XML, { product: "agent-switch", suite: "gui" });
  assert.deepEqual(failures.map((f) => [f.product, f.suite, f.test]), [["agent-switch", "gui", "src/a.test.ts"]]);
  assert.equal(unmapped.length, 0);
});

test("vitest junit without context is listed as unmappable, never dropped", () => {
  const { failures, unmapped } = parseJunit(VITEST_XML);
  assert.equal(failures.length, 0);
  assert.equal(unmapped.length, 1);
});

test("an absolute file attribute under gui maps without context", () => {
  const xml = '<testcase name="n" file="/r/apps/agent-nexus/gui/src/x.test.tsx"><failure/></testcase>';
  assert.deepEqual(parseJunit(xml).failures.map((f) => [f.product, f.suite, f.test]), [["agent-nexus", "gui", "src/x.test.tsx"]]);
});

const failure = { product: "agent-nexus", suite: "node", test: "tests/t.test.js", name: "n" };
const sel = (spec) => () => ({ "agent-nexus": { node: spec, gui: "all" }, "agent-switch": { node: "all", gui: "all" } });

test("miss logic: list without the test and none are misses; all and containing list are not", () => {
  const missFor = (spec) => findMisses({ failures: [failure], prs: [{ number: 3, files: ["x"] }], select: sel(spec) });
  assert.deepEqual(missFor(["tests/other.test.js"]).misses.map((m) => m.prs.map((p) => p.number)), [[3]]);
  assert.equal(missFor("none").misses.length, 1);
  assert.equal(missFor("all").misses.length, 0);
  assert.equal(missFor(["tests/t.test.js"]).misses.length, 0);
  assert.equal(missFor("all").plain.length, 1);
});

test("miss logic: several skipping PRs are all named", () => {
  const r = findMisses({
    failures: [failure],
    prs: [{ number: 1, files: ["a"] }, { number: 2, files: ["b"] }],
    select: sel("none"),
  });
  assert.deepEqual(r.misses[0].prs.map((p) => p.number), [1, 2]);
});

test("report: warning line per miss, plain failure said so", () => {
  const r = findMisses({
    failures: [failure, { ...failure, test: "tests/u.test.js" }],
    prs: [{ number: 7, files: ["a"] }],
    select: (f) => ({ "agent-nexus": { node: ["tests/u.test.js"], gui: "all" } }),
  });
  const { markdown, warnings } = renderReport({ ...r, unmapped: [], hasRange: true });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^::warning title=Selection miss::/);
  assert.match(warnings[0], /tests\/t\.test\.js/);
  assert.match(warnings[0], /#7/);
  assert.match(markdown, /not a selection miss/i);
});

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test("end to end: the nightly report names PR #7 and not #8", () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "selmiss-")));
  try {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "commit.gpgsign", "false");
    const put = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    };
    put("README.md", "x\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    const since = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "-b", "pr7");
    put("apps/agent-nexus/src/a.ts", "a\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "feat: a");
    git(dir, "checkout", "-q", "main");
    put("other.md", "o\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "docs: o");
    git(dir, "merge", "-q", "--no-ff", "-m", "Merge pull request #7 from x/y", "pr7");
    put("apps/agent-switch/src/b.ts", "b\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "fix: z (#8)");

    const prs = listMergedPrs({ since, head: "HEAD", cwd: dir });
    assert.deepEqual(prs.map((p) => p.number), [7, 8]);
    assert.deepEqual(prs[0].files, ["apps/agent-nexus/src/a.ts"]);
    assert.deepEqual(prs[1].files, ["apps/agent-switch/src/b.ts"]);

    const xml = path.join(dir, "night.xml");
    fs.writeFileSync(xml, NODE_XML);
    const select = (files) => ({
      "agent-nexus": { node: files.some((f) => f.endsWith("a.ts")) ? ["tests/other.test.js"] : "all", gui: "all" },
      "agent-switch": { node: "all", gui: "all" },
    });
    const out = run({ junit: [{ file: xml }], since, head: "HEAD", cwd: dir, select });
    assert.match(out.markdown, /#7/);
    assert.match(out.markdown, /tests\/git-facts\.test\.js/);
    assert.doesNotMatch(out.markdown, /#8/);
    assert.equal(out.warnings.length, 1);
    assert.match(out.warnings[0], /#7/);
    assert.doesNotMatch(out.warnings[0], /#8/);
    assert.match(out.markdown, /tests\/w\.test\.js/);
    assert.match(out.markdown, /elsewhere/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the real selection: a product the PR did not select ran none of its tests", async () => {
  const { adaptSelectTests } = await import("../scripts/selection-misses.mjs");
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const select = await adaptSelectTests(root);
  const nexusOnly = select(["apps/agent-nexus/src/git-facts.ts"]);
  assert.deepEqual(nexusOnly["agent-switch"], { node: "none", gui: "none" });
  assert.ok(Array.isArray(nexusOnly["agent-nexus"].node) && nexusOnly["agent-nexus"].node.includes("tests/git-facts.test.js"));
  assert.deepEqual(select(["scripts/affected-products.mjs"])["agent-switch"], { node: "all", gui: "all" });
});

test("no test report is not a clean night: the report says nothing was compared", () => {
  const { markdown } = run({ junit: [], since: "", select: () => ({}) });
  assert.doesNotMatch(markdown, /No selection miss/);
  assert.match(markdown, /No test report/);
});

test("a miss is worded as tonight's recomputed selection, not as a fact about the PR's own run", () => {
  const out = renderReport({ misses: [{ failure: { product: "agent-nexus", suite: "node", test: "tests/t.test.js" }, prs: [7] }], plain: [] });
  assert.match(out.warnings[0], /would skip it with tonight's graph/);
  assert.doesNotMatch(out.warnings[0], /skipped it/);
});

test("every changed-file list comes from git without rename detection, so a moved file's old path is seen", () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (const script of ["scripts/selection-misses.mjs", "scripts/affected-products.mjs", "scripts/select-tests.mjs"]) {
    const text = fs.readFileSync(path.join(root, script), "utf8");
    const calls = [...text.matchAll(/["']diff["'][^\n]*["']--name-only["'][^\n]*/g)].map((m) => m[0]);
    assert.ok(calls.length > 0, script);
    for (const c of calls) assert.match(c, /--no-renames/, `${script}: ${c}`);
  }
});
