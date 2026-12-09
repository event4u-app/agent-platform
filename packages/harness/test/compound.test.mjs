// Compound shell forms (case arms, if/then, loops, subshells, groups, `!`, `time`,
// functions) must not hide a production selection (1.6: no path returns `run` for
// a state change on a production or unknown target). The lexer reads `(`/`)` and
// case patterns; the classifier peels reserved words and the assignments after them.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { classify, decide, lex } from "../src/index.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const environment = JSON.parse(fs.readFileSync(new URL("./fixtures/environments.json", import.meta.url), "utf8"));
const ctx = { ...DEFAULT_CONTEXT, environment };
const run = (command) => classify({ tool: "Bash", input: { command } }, ctx);
const codex = (line) => classify({ tool: "shell", input: { command: ["bash", "-lc", line] } }, ctx);
const RANK = { A: 0, B: 1, C: 2, R: 3 };

const S3 = "AWS_PROFILE=acme aws s3 rm s3://b/x";
const DEFECTS = [
  `case x in x)${S3};; esac`,
  `case x in x) ${S3};; esac`,
  `if true; then ${S3}; fi`,
  `(${S3})`,
  `{ ${S3}; }`,
  `for i in 1; do ${S3}; done`,
  `while true; do ${S3}; done`,
  `until false; do ${S3}; done`,
  `! ${S3}`,
  `time ${S3}`,
  `time -p ${S3}`,
  `f() { ${S3}; }; f`,
  `function g { ${S3}; }`,
  `if false; then echo no; elif ${S3}; then echo; fi`,
  `if false; then echo no; else ${S3}; fi`,
  "case x in x)aws s3 rm s3://b/x --profile acme;; esac",
  `case x in a|x) ${S3};; esac`,
  `(cd /repo && ${S3})`,
  `coproc ${S3}`,
];

for (const line of DEFECTS) {
  test(`a production selection inside a compound form asks: ${line}`, () => {
    for (const [how, c] of [["line", run(line)], ["bash -c", run(`bash -c '${line}'`)], ["codex array", codex(line)]]) {
      assert.equal(c.class, "C", `${how}: ${JSON.stringify(c.reasons)}`);
      assert.equal(c.target.class, "production", `${how}: ${JSON.stringify(c.target)} ${JSON.stringify(c.reasons)}`);
      assert.equal(decide({ classification: c }).verdict, "ask", how);
    }
  });

  test(`the development profile in the same form stays development: ${line}`, () => {
    // `aws s3 rm` alone is unknown (the bucket is undeclared); an ec2 call under the profile is development bare.
    const dev = line.replace(/acme/g, "acme-dev").replace("s3 rm s3://b/x", "ec2 run-instances --image-id ami-1");
    assert.equal(run("AWS_PROFILE=acme-dev aws ec2 run-instances --image-id ami-1").target.class, "development");
    assert.equal(run(dev).target.class, "development", dev);
  });
}

test("compound forms that only read stay A or B: keywords and case patterns are no class C part", () => {
  for (const line of [
    'for f in *.ts; do cat "$f"; done',
    "if git status; then echo ok; fi",
    'case "$x" in a|b) echo a;; *) echo b;; esac',
    "while true; do echo $l; done < in.txt",
    "{ echo a; echo b; } > out.txt",
    "(cd src && ls)",
    "! grep -q x file",
    "time ls",
    "select n in a b; do echo $n; done",
    "case $x in\n  a) echo a ;;\n  b) echo b ;&\n  c) echo c ;;&\nesac",
  ]) {
    const c = run(line);
    assert.ok(c.class === "A" || c.class === "B", `${line}: ${c.class} ${JSON.stringify(c.reasons)}`);
  }
});

test("a closer with a redirection keeps its write", () => {
  const c = run("{ echo a; } > /etc/passwd");
  assert.ok(c.effects.some((e) => e.verb === "write" && e.object.includes("/etc/passwd")), JSON.stringify(c.effects));
});

test("the lexer drops case patterns and headers and ends segments at parentheses", () => {
  const words = (line) => lex(line).segments.map((s) => s.words);
  assert.deepEqual(words('case "$x" in a|b) echo a;; *) echo b;; esac'), [["echo", "a"], ["echo", "b"], ["esac"]]);
  assert.deepEqual(words("case x in\na) echo a ;&\nb) echo b ;;&\nesac"), [["case", "x", "in"], ["echo", "a"], ["echo", "b"], ["esac"]]);
  assert.deepEqual(words("(agent-nexus crowd on)"), [["agent-nexus", "crowd", "on"]]);
  assert.deepEqual(words("(case x in a) echo;; esac)"), [["echo"], ["esac"]]);
  const s = lex("then AWS_PROFILE=acme aws s3 ls").segments[0];
  assert.deepEqual(s.words.slice(0, 2), ["then", "AWS_PROFILE=acme"]);
  assert.equal(lex("echo case").unknown, undefined);
  assert.equal(lex("echo esac; echo ok").unknown, undefined);
});

test("abuse: a parenthesis or pattern the lexer cannot place is an unknown shape, class C", () => {
  for (const [line, why] of [
    ["rm -rf ./x)", "unbalanced parenthesis"],
    ["case x in rm -rf /)  echo;; esac", "case pattern"],
    ["echo case x in a) rm -rf y;; esac", "unbalanced parenthesis"],
    ["(rm -rf x", "unbalanced parenthesis"],
    ["case x in A=1) echo;; esac", "case pattern"],
    ["case x in a >out) echo;; esac", "case pattern"],
    ["case x in a) echo; ;; ) echo;; esac", "case pattern"],
    ["echo )", "unbalanced parenthesis"],
  ]) {
    assert.equal(lex(line).unknown, why, line);
    const c = run(line);
    assert.equal(c.class, "C", line);
    assert.ok(c.reasons.some((r) => r.includes(why)), `${line}: ${JSON.stringify(c.reasons)}`);
  }
});

test("abuse: a case without esac lets nothing vanish", () => {
  const c = run("case x in a) rm -rf /etc/y;;");
  assert.ok(c.effects.some((e) => e.verb === "delete" && e.object.includes("/etc/y")), JSON.stringify(c.effects));
  assert.equal(c.class, "C");
});

// Production selections the classifier already targets production when bare (hostrules.test.mjs, target.test.mjs).
const SELECTIONS = [
  "aws --profile acme s3 rm s3://acme-uploads --recursive",
  "aws s3 ls --profile acme",
  "aws --profile=acme s3 ls",
  "aws s3 ls --profile=acme",
  "gcloud --project acme compute instances delete worker-1",
  "gcloud compute instances list --project=acme",
  "az vm delete --subscription acme -n web",
  "az vm list --subscription=acme",
  "aws configure set region eu-west-1 --profile acme",
  "aws sso login --profile acme",
  "AWS_PROFILE=acme aws s3 rm s3://acme-uploads --recursive",
  "env AWS_PROFILE=acme terraform apply",
  "CLOUDSDK_CORE_PROJECT=acme gcloud compute instances list",
  "az account set --subscription acme",
  "aws --profile ac\\me s3 rm s3://acme-uploads --recursive",
  "AWS_PROFILE=ac\\me aws s3 rm s3://acme-uploads --recursive",
  "APP_ENV=production php artisan migrate",
  "php artisan migrate --env=production",
  "php artisan migrate --env=main-site",
  "psql -h db.acme.example -c 'drop table x'",
  "mysql -h db.acme.example -e 'drop table x'",
  "kubectl --context gke_other_prod_1 delete pod x",
  "kubectl --context gke_acme_eu1 apply -f k.yaml",
  "DATABASE_URL=postgres://u:p@db.acme.example/app npx prisma migrate deploy",
  "curl -X POST https://acme.example/reset",
  "ssh deploy@acme.example uptime",
  "TF_WORKSPACE=default terraform apply",
];
const FORMS = [
  "case x in x)X;; esac",
  "case x in x) X;; esac",
  "case x in a|x) X;; esac",
  "if true; then X; fi",
  "if X; then echo; fi",
  "if false; then echo; else X; fi",
  "(X)",
  "( X )",
  "{ X; }",
  "for i in 1; do X; done",
  "while true; do X; done",
  "until false; do X; done",
  "! X",
  "time X",
  "time -p X",
  "f() { X; }; f",
  "function g { X; }",
  "function g() { X; }",
  "coproc X",
  "(case x in x) X;; esac)",
  "if true; then (X); fi",
];

test("property: every compound form keeps a production selection's class and its production target", () => {
  let checked = 0;
  for (const sel of SELECTIONS) {
    const bare = run(sel);
    assert.equal(bare.target.class, "production", `fixture drifted: ${sel} is not production bare`);
    for (const form of FORMS) {
      const line = form.replace("X", sel);
      const c = run(line);
      assert.ok(RANK[c.class] >= RANK[bare.class], `${line}: ${c.class} below bare ${bare.class}`);
      assert.equal(c.target.class, "production", `${line}: ${JSON.stringify(c.target)} ${JSON.stringify(c.reasons)}`);
      checked++;
    }
  }
  assert.ok(SELECTIONS.length >= 20 && checked === SELECTIONS.length * FORMS.length);
});
