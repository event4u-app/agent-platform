// Roadmap 1.9: a start that asks before it files.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { json, run, tempHome, vaultDir } from "./helpers.js";

const answers = {
  who: "Sam, a freelance developer",
  work: ["client work for Acme", "my own small products"],
  vaults: ["personal", "work"],
  projects: [
    { title: "Widget", vault: "work", repos: ["git@github.com:Acme/widget.git"] },
    { title: "Garden planner", vault: "personal" },
  ],
};

function writeAnswers(home: string): string {
  const file = path.join(path.dirname(home), "answers.json");
  fs.writeFileSync(file, JSON.stringify(answers));
  return file;
}

test("--interview prints the questions and writes nothing", (t) => {
  const home = tempHome(t);
  const r = run(home, ["init", "--interview"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /who/i);
  assert.match(r.stdout, /work/i);
  assert.match(r.stdout, /project/i);
  const j = json(run(home, ["init", "--interview", "--json"]));
  assert.equal(j.contract, 1);
  assert.deepEqual(j.questions.map((q: any) => q.key), ["who", "work", "projects"]);
  assert.equal(fs.existsSync(home), false);
});

test("--answers prints the proposed tree and index, still writes nothing", (t) => {
  const home = tempHome(t);
  const file = writeAnswers(home);
  const r = run(home, ["init", "--interview", "--answers", file]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /vaults\/work\/items\//);
  assert.match(r.stdout, /index\.md/);
  assert.match(r.stdout, /github\.com\/Acme\/widget/);
  assert.ok(!r.stdout.includes("git@github.com"), "origins are shown canonical");
  const j = json(run(home, ["init", "--interview", "--answers", file, "--json"]));
  assert.equal(j.written, false);
  assert.deepEqual(j.proposal.vaults, ["personal", "work"]);
  assert.match(j.proposal.index, /^# Space index/);
  assert.equal(fs.existsSync(home), false);
});

test("--confirm writes the proposal, and doctor passes on it", (t) => {
  const home = tempHome(t);
  const file = writeAnswers(home);
  const j = json(run(home, ["init", "--interview", "--answers", file, "--confirm", "--json"]));
  assert.equal(j.written, true);
  assert.ok(fs.existsSync(path.join(vaultDir(home, "work"), "vault.json")));
  const index = fs.readFileSync(path.join(home, "index.md"), "utf8");
  assert.equal(index, j.proposal.index);
  const work = json(run(home, ["list", "--vault", "work", "--json"])).entries;
  assert.deepEqual(work.map((e: any) => [e.kind, e.title]), [["project", "Widget"]]);
  // The project's id comes from its title (the same on every machine); its origin stays in this machine's map (E14).
  assert.equal(work[0].id, "widget");
  assert.ok(fs.readFileSync(path.join(home, "projects.json"), "utf8").includes("github.com/Acme/widget"));
  assert.ok(!fs.readFileSync(path.join(vaultDir(home, "work"), "items", "widget.md"), "utf8").includes("Acme"));
  assert.equal(json(run(home, ["project", "of", "--origin", "git@github.com:Acme/widget.git", "--json"])).active, "widget");
  const doctor = run(home, ["doctor"]);
  assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr);
  // A second confirm changes nothing already there and adds no duplicate.
  assert.equal(run(home, ["init", "--interview", "--answers", file, "--confirm"]).status, 0);
  assert.equal(json(run(home, ["list", "--vault", "work", "--json"])).entries.length, 1);
});

test("an answers file with a credential is refused before anything is written", (t) => {
  const home = tempHome(t);
  const file = path.join(path.dirname(home), "answers.json");
  const key = ["AK", "IAFAKEFIXTURE00000"].join("");
  fs.writeFileSync(file, JSON.stringify({ ...answers, who: `aws_access_key_id = ${key}` }));
  const r = run(home, ["init", "--interview", "--answers", file, "--confirm"]);
  assert.equal(r.status, 4);
  assert.ok(!r.stderr.includes(key) && !r.stdout.includes(key), "the refusal quoted the value");
  assert.equal(fs.existsSync(path.join(home, "index.md")), false);
});
