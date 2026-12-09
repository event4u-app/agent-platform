// Review findings on the compound-form lexer (2026-12-09): a valid compound form
// must not become an unknown that hides what ran before it, a wrapper's profile
// targets every inner command, the shell's own state (exported variables, a
// subshell's cwd) carries as bash carries it, and a quoted word is never a keyword.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { classify, decide, lex } from "../src/index.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const environment = JSON.parse(fs.readFileSync(new URL("./fixtures/environments.json", import.meta.url), "utf8"));
const ctx = { ...DEFAULT_CONTEXT, environment };
const run = (command, extra = {}) => classify({ tool: "Bash", input: { command } }, { ...ctx, ...extra });
const argv = (command) => classify({ tool: "Bash", input: { command } }, ctx);
// The strictest gate input: an owner quote found verbatim. Production must still ask.
const verdict = (c) => decide({ classification: c, quote: { found: true } }).verdict;
const show = (c) => `${c.class} ${JSON.stringify(c.target)} ${JSON.stringify(c.reasons)}`;

test("1: a case arm after a reserved word is a valid pattern", () => {
  const line = "if true; then case x in x) echo after;; esac; fi";
  assert.equal(lex(line).unknown, undefined);
  assert.deepEqual(lex(line).segments.map((s) => s.words), [["if", "true"], ["echo", "after"], ["esac"], ["fi"]]);
  assert.ok(["A", "B"].includes(run(line).class), show(run(line)));
  assert.equal(lex("while true; do case x in a|b) echo;; esac; done").unknown, undefined);
});

test("1: an unknown shape keeps the production effect lexed before it", () => {
  const S3 = "AWS_PROFILE=acme aws s3 rm s3://b/x";
  for (const tail of ["echo $(date)", "echo `date`", "echo )", "case x in rm -rf /) echo;; esac", "echo 'open", "diff <(ls) x"]) {
    const line = `${S3}; ${tail}`;
    assert.ok(lex(line).unknown, line);
    const c = run(line);
    assert.equal(c.class, "C", line);
    assert.equal(c.target.class, "production", `${line}: ${show(c)}`);
    assert.equal(verdict(c), "ask", line);
  }
});

test("2: aws-vault exec targets every inner command with its profile", () => {
  for (const line of ["aws-vault exec acme ./fixture.sh", "aws-vault exec acme -- node deploy.js", "aws-vault exec acme -- python -c 'x'"]) {
    const c = run(line);
    assert.equal(c.target.class, "production", `${line}: ${show(c)}`);
    assert.equal(verdict(c), "ask", line);
  }
  const read = run("aws-vault exec acme -- cat README.md");
  assert.equal(read.class, "A", show(read));
  assert.equal(decide({ classification: read }).verdict, "run");
  assert.equal(run("aws-vault exec acme-dev -- ./fixture.sh").target.class, "development");
  // Still this machine's files: a write under the wrapper is the project's file, not a remote one.
  const w = run("aws-vault exec acme-dev -- touch sample");
  assert.ok(w.effects.some((e) => e.object === "/repo/sample"), JSON.stringify(w.effects));
});

test("3: exported variables carry into later commands", () => {
  const facts = { facts: { cloudProfile: "acme-dev" } };
  assert.equal(run("aws ec2 run-instances --image-id ami-1", facts).target.class, "development", "fixture: the fact is development");
  for (const line of [
    "export AWS_PROFILE=acme; aws ec2 run-instances --image-id ami-1",
    "AWS_PROFILE=acme; aws ec2 run-instances --image-id ami-1",
    "AWS_PROFILE=acme\naws ec2 run-instances --image-id ami-1",
    "declare -x AWS_PROFILE=acme; aws ec2 run-instances --image-id ami-1",
    "typeset -x AWS_PROFILE=acme; aws ec2 run-instances --image-id ami-1",
    "readonly AWS_PROFILE=acme; aws ec2 run-instances --image-id ami-1",
    "export A=1 AWS_PROFILE=acme && aws ec2 run-instances --image-id ami-1",
    "assume acme; aws ec2 run-instances --image-id ami-1",
    "export AWS_PROFILE=acme; unset AWS_PROFILE; aws ec2 run-instances --image-id ami-1",
    "{ export AWS_PROFILE=acme; }; aws ec2 run-instances --image-id ami-1",
  ]) {
    const c = run(line, facts);
    assert.equal(c.target.class, "production", `${line}: ${show(c)}`);
    assert.equal(verdict(c), "ask", line);
  }
  // A subshell's export does not reach the line after it.
  assert.equal(run("(export AWS_PROFILE=acme); aws ec2 run-instances --image-id ami-1", facts).target.class, "development");
});

test("4: a quoted reserved word or an argv word runs an executable of that name", () => {
  for (const c of [run('"for" i'), run("\\for i"), run("'fi'"), argv(["for", "i"]), argv(["fi"]), run("env for i")]) {
    assert.notEqual(c.class, "A", show(c));
    assert.notEqual(decide({ classification: c }).verdict, "run", show(c));
  }
  assert.equal(run("for i in 1; do echo; done").class, "A");
});

test("5: a subshell's cd stays inside the subshell", () => {
  const touch = run("(cd /repo/src); touch sample");
  assert.ok(touch.effects.some((e) => e.object === "/repo/sample"), JSON.stringify(touch.effects));
  assert.ok(!touch.effects.some((e) => e.object === "/repo/src/sample"), JSON.stringify(touch.effects));
  const git = run("(cd /tmp); rm -rf .git");
  assert.ok(git.effects.some((e) => e.object === "/repo/.git"), JSON.stringify(git.effects));
  assert.ok(git.reasons.some((r) => r.includes("inside .git")), show(git));
  // Inside it, the cd holds; a group does not isolate.
  assert.ok(run("(cd /repo/src; touch a)").effects.some((e) => e.object === "/repo/src/a"));
  assert.ok(run("{ cd /repo/src; }; touch b").effects.some((e) => e.object === "/repo/src/b"));
  assert.ok(run("(cd /repo/src; (cd lib); touch c); touch d").effects.some((e) => e.object === "/repo/src/c"));
  assert.ok(run("(cd /repo/src; (cd lib); touch c); touch d").effects.some((e) => e.object === "/repo/d"));
});

test("6: an array assignment and a case pattern's optional ( are no commands", () => {
  assert.equal(run("x=(one two)").class, "A", show(run("x=(one two)")));
  assert.deepEqual(lex("x=(one two)").segments.map((s) => s.words), [[]]);
  const opt = run("case x in (x) echo after;; esac");
  assert.equal(opt.class, "A", show(opt));
  assert.equal(run("case x in\n  (a) echo a ;;\n  (b|c) echo b ;;\nesac").class, "A");
  // Abuse: the rm still counts.
  for (const line of ["case x in a) (rm -rf y);; esac", "x=(a b); rm -rf y", "x=(a b) rm -rf y", "case x in (a) rm -rf y;; esac"]) {
    const c = run(line);
    assert.ok(c.effects.some((e) => e.verb === "delete" && e.object === "/repo/y"), `${line}: ${JSON.stringify(c.effects)}`);
  }
  assert.ok(lex("x=($(rm -rf y))").unknown, "a substitution inside an array is unknown");
  assert.ok(lex("x=(a b").unknown, "an unclosed array is unknown");
});
