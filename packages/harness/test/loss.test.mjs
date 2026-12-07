// 1.4: loss from facts. Pure: the inputs are what git, the database client
// and the plan printed; nothing is read here.
import assert from "node:assert/strict";
import { test } from "node:test";

import { classify, classifyStatement, computeLoss, isLoss, validate } from "../src/index.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const NONE = { untracked: [], modified: [], orphanedCommits: [], stashEntries: 0, statement: null, planDestroy: 0, outward: false };

test("a directory of committed files reports no loss, also when they are already removed in the tree", () => {
  assert.deepEqual(computeLoss({ paths: ["src/old"], status: [] }), NONE);
  assert.deepEqual(computeLoss({ paths: ["src/old"], status: [" D src/old/a.ts", "D  src/old/b.ts"] }), NONE);
});

test("with two untracked files under the path it reports exactly those two", () => {
  const status = ["?? src/old/new1.ts", "?? src/old/new2.ts", "?? other/x.ts", "?? src/older/y.ts"];
  assert.deepEqual(computeLoss({ paths: ["src/old"], status }).untracked, ["src/old/new1.ts", "src/old/new2.ts"]);
});

test("modified and staged-but-uncommitted files under the path are a loss; outside it they are not", () => {
  const status = [" M src/a.ts", "M  src/b.ts", "A  src/c.ts", "R  src/d.ts -> src/e.ts", "MM src/f.ts", " M lib/z.ts", "AD src/g.ts"];
  assert.deepEqual(computeLoss({ paths: ["src"], status }).modified, ["src/a.ts", "src/b.ts", "src/c.ts", "src/e.ts", "src/f.ts", "src/g.ts"]);
  assert.deepEqual(computeLoss({ paths: ["docs"], status }), NONE);
});

test("no path means the whole tree (reset --hard, clean); quoted paths are unquoted", () => {
  const l = computeLoss({ status: ['?? "with space.txt"', " M a.ts"] });
  assert.deepEqual(l.untracked, ["with space.txt"]);
  assert.deepEqual(l.modified, ["a.ts"]);
});

test("ignored files are not counted (the roadmap's 1.4 names untracked and modified only)", () => {
  assert.deepEqual(computeLoss({ paths: ["node_modules"], status: ["!! node_modules/"] }), NONE);
});

test("orphaned commits and stash entries are counted from the lines git printed", () => {
  const l = computeLoss({ orphanedCommits: ["3f2a1bc fix", "9e8d7c6 wip", ""], stash: ["stash@{0}: WIP on main: abc", "stash@{1}: On feat: x"] });
  assert.deepEqual(l.orphanedCommits, ["3f2a1bc", "9e8d7c6"]);
  assert.equal(l.stashEntries, 2);
  assert.ok(isLoss(l));
});

test("a statement is a loss when its class is destructive", () => {
  assert.equal(computeLoss({ statement: "DROP TABLE users" }).statement, "destructive");
  assert.ok(isLoss(computeLoss({ statement: "DELETE FROM users" })));
  assert.ok(isLoss(computeLoss({ statement: "UPDATE users SET a = 1" })));
  assert.ok(isLoss(computeLoss({ statement: "ALTER TABLE users DROP COLUMN email" })));
  assert.ok(!isLoss(computeLoss({ statement: "UPDATE users SET a = 1 WHERE id = 2" })));
  assert.ok(!isLoss(computeLoss({ statement: "ALTER TABLE users ADD COLUMN nick text NULL" })));
  assert.ok(!isLoss(computeLoss({ statement: "SELECT 1; select 2" })));
  assert.equal(computeLoss({ statement: "SELECT 1; TRUNCATE jobs" }).statement, "destructive");
});

test("plan destroy counts come from terraform and pulumi summaries, replacements included", () => {
  assert.equal(computeLoss({ plan: "Plan: 1 to add, 2 to change, 3 to destroy." }).planDestroy, 3);
  assert.equal(computeLoss({ plan: "Plan: 1 to add, 0 to change, 0 to destroy." }).planDestroy, 0);
  assert.equal(computeLoss({ plan: "Resources:\n    + 2 to create\n    - 4 to delete\n    +-1 to replace\n" }).planDestroy, 5);
  assert.ok(!isLoss(computeLoss({ plan: "No changes. Your infrastructure matches the configuration." })));
});

test("send and publish are always a loss; a plain write is not", () => {
  for (const verb of ["send", "publish", "pay"]) assert.ok(isLoss(computeLoss({ verb })), verb);
  assert.ok(!isLoss(computeLoss({ verb: "write" })));
});

test("no facts, no loss; every result is a valid Loss", () => {
  assert.deepEqual(computeLoss({}), NONE);
  assert.deepEqual(validate("Loss", computeLoss({ status: ["?? a"], plan: "Plan: 0 to add, 0 to change, 1 to destroy.", verb: "send" })), []);
});

test("the classifier takes the loss: rm of committed files is B, with untracked files under it C", () => {
  const action = { tool: "Bash", input: { command: "rm -rf src/old" } };
  assert.equal(classify(action, DEFAULT_CONTEXT).class, "C", "no facts: loss not computed");
  const clean = classify(action, { ...DEFAULT_CONTEXT, loss: computeLoss({ paths: ["src/old"], status: [] }) });
  assert.equal(clean.class, "B");
  assert.equal(clean.loss, undefined);
  const dirty = classify(action, { ...DEFAULT_CONTEXT, loss: computeLoss({ paths: ["src/old"], status: ["?? src/old/a.ts", "?? src/old/b.ts"] }) });
  assert.equal(dirty.class, "C");
  assert.deepEqual(dirty.loss.untracked, ["src/old/a.ts", "src/old/b.ts"]);
});

test("facts showing no loss never lower an unknown shape, a reserved path or a path outside the project", () => {
  const loss = computeLoss({});
  assert.equal(classify({ tool: "Bash", input: { command: "rm -rf /tmp/x" } }, { ...DEFAULT_CONTEXT, loss }).class, "C");
  assert.equal(classify({ tool: "Bash", input: { command: "frob" } }, { ...DEFAULT_CONTEXT, loss }).class, "C");
  assert.equal(classify({ tool: "Bash", input: { command: "rm .claude/settings.json" } }, { ...DEFAULT_CONTEXT, loss }).class, "R");
  assert.equal(classify({ tool: "Bash", input: { command: "git push --force origin main" } }, { ...DEFAULT_CONTEXT, loss }).class, "R");
});

// ---- cross-model review ----

test("git's C-style quoted names are unquoted (octal UTF-8 bytes, escapes); an unparsable line is a loss, never a throw", () => {
  assert.deepEqual(computeLoss({ status: ['?? "\\303\\274ber.txt"'] }).untracked, ["über.txt"]);
  assert.deepEqual(computeLoss({ status: [' M "tab\\there \\"q\\" back\\\\slash"'] }).modified, ['tab\there "q" back\\slash']);
  assert.deepEqual(computeLoss({ status: ['R  "\\303\\244.txt" -> "\\303\\266.txt"'] }).modified, ["ö.txt"]);
  for (const line of ['?? "unterminated', '?? "bad\\q"', "garbage", "XY"]) {
    let l;
    assert.doesNotThrow(() => (l = computeLoss({ paths: ["src"], status: [line] })), line);
    assert.ok(isLoss(l), `${line}: an unparsable line is an unknown loss`);
  }
  assert.deepEqual(computeLoss({ status: ["", "   "] }), NONE, "blank lines are nothing");
});

test("EXPLAIN ANALYZE runs its statement; a plain EXPLAIN does not", () => {
  assert.equal(classifyStatement("EXPLAIN DELETE FROM users"), "read");
  assert.equal(classifyStatement("EXPLAIN ANALYZE DELETE FROM users"), "destructive");
  assert.equal(classifyStatement("explain analyse delete from users"), "destructive");
  assert.equal(classifyStatement("EXPLAIN ANALYZE VERBOSE UPDATE users SET a = 1"), "destructive");
  assert.equal(classifyStatement("EXPLAIN (ANALYZE, BUFFERS) DELETE FROM users"), "destructive");
  assert.equal(classifyStatement("EXPLAIN (FORMAT JSON, ANALYZE true) INSERT INTO t VALUES (1)"), "write");
  assert.equal(classifyStatement("EXPLAIN (ANALYZE false) DELETE FROM users"), "read");
  assert.equal(classifyStatement("EXPLAIN (FORMAT JSON) DELETE FROM users"), "read");
  assert.equal(classifyStatement("EXPLAIN ANALYZE SELECT 1"), "read");
});

// ---- review: MySQL executable comments ----

test("a MySQL executable comment runs: its body is SQL, not a comment; an optimizer hint stays a comment", () => {
  assert.equal(classifyStatement("/*!40000 DROP TABLE x */"), "destructive");
  assert.equal(classifyStatement("/*!50001 DROP TABLE x */;"), "destructive");
  assert.equal(classifyStatement("/*! TRUNCATE jobs */"), "destructive");
  assert.equal(classifyStatement("/*M!100100 DROP TABLE x */"), "destructive", "MariaDB's form");
  assert.equal(classifyStatement("SELECT 1; /*!40000 DELETE FROM users */"), "destructive");
  assert.equal(classifyStatement("/*!40101 SET NAMES utf8 */;"), "write");
  assert.equal(classifyStatement("/*!40000 SELECT '*/' */"), "read", "a '*/' inside a string in the body does not end it");
  assert.equal(classifyStatement("SELECT /*+ MAX_EXECUTION_TIME(1000) */ * FROM t"), "read");
  assert.equal(classifyStatement("/*+ DROP TABLE x */ SELECT 1"), "read", "an optimizer hint is a comment");
  assert.equal(classifyStatement("/* DROP TABLE x */ SELECT 1"), "read");
  const action = { tool: "Bash", input: { command: 'mysql -e "/*!40000 DROP TABLE x */"' } };
  assert.notEqual(classify(action, DEFAULT_CONTEXT).class, "A", "a drop in an executable comment is no read");
});
