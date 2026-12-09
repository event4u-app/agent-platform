// road-to-a-memory-that-travels-with-its-owner 3.4 (E4), the CLI as the window runs it:
// `needs questions --json` and `needs question-open` against an isolated state root.
// The canary: a question's title never lands in a file under the state root, on
// stderr, or in the attention queue (`needs --json`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { fixtureText, makeRepo, project, tmp } from "./owner-questions-fixture.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const CANARY = "CANARY-e4-7f3a";

function home(repo: string): { home: string; bin: string } {
  const h = tmp("oq-home-");
  fs.writeFileSync(path.join(h, "projects.json"), JSON.stringify({ schema: 1, projects: [project("Canary", repo)] }));
  const bin = tmp("oq-bin-");
  // A stand-in `code` on PATH so the editor counts as installed; --dry-run never starts it.
  // On Windows the stand-in is `code.cmd`, the shape VS Code's own launcher has there.
  fs.writeFileSync(path.join(bin, "code"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  if (process.platform === "win32") fs.writeFileSync(path.join(bin, "code.cmd"), "@exit /b 0\r\n");
  return { home: h, bin };
}

function run(h: { home: string; bin: string }, args: string[]) {
  const r = spawnSync("node", [CLI, ...args], {
    // Run from the temp home: the folder the CLI runs in is a candidate, and this checkout must never be read.
    cwd: h.home,
    env: { ...process.env, AGENT_SWITCH_HOME: h.home, HOME: h.home, USERPROFILE: h.home, NO_COLOR: "1", PATH: `${h.bin}${path.delimiter}${process.env.PATH ?? ""}` },
    encoding: "utf8",
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(p) : e.isFile() ? [p] : [];
  });
}

test("CLI: needs questions --json lists the open questions of a project's repository", gate, () => {
  const repo = makeRepo();
  const h = home(repo);
  const r = run(h, ["needs", "questions", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.schema, 1);
  assert.equal(out.count, 2);
  assert.deepEqual(out.repos.map((x: { name: string; questions: { id: string }[] }) => [x.name, x.questions.map((q) => q.id)]), [["Canary", ["OQ-54", "OQ-55"]]]);
  const text = run(h, ["needs", "questions"]);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /^OQ-54 {2}Where a logging-route answer lives {2}\(Canary · main\)$/m);
});

test("CLI: needs questions without any source says so", gate, () => {
  const h = tmp("oq-empty-");
  const r = spawnSync("node", [CLI, "needs", "questions"], { cwd: h, env: { ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h }, encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "No open owner questions.");
  const j = spawnSync("node", [CLI, "needs", "questions", "--json"], { cwd: h, env: { ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h }, encoding: "utf8" });
  assert.deepEqual(JSON.parse(j.stdout), { schema: 1, count: 0, repos: [] });
});

test("CLI: question-open refuses an unknown tree and a gone id with exit 2", gate, () => {
  const repo = makeRepo();
  const h = home(repo);
  const unknown = run(h, ["needs", "question-open", "--tree", tmp("oq-x-"), "--id", "OQ-54", "--json"]);
  assert.equal(unknown.status, 2);
  assert.deepEqual(JSON.parse(unknown.stdout), { ok: false, error: "unknown-tree" });
  const gone = run(h, ["needs", "question-open", "--tree", repo, "--id", "OQ-61", "--dry-run", "--json"]);
  assert.equal(gone.status, 2);
  assert.deepEqual(JSON.parse(gone.stdout), { ok: false, error: "gone" });
});

test("CLI canary: a title never reaches the state root, stderr, or the attention queue", gate, () => {
  const repo = makeRepo(fixtureText().replace("Where a logging-route answer lives", CANARY));
  const h = home(repo);
  const list = run(h, ["needs", "questions", "--json"]);
  assert.equal(list.status, 0, list.stderr);
  assert.ok(list.stdout.includes(CANARY), "the list itself carries the title (stdout, to the window's memory)");
  const open = run(h, ["needs", "question-open", "--tree", repo, "--id", "OQ-54", "--with", "vscode", "--dry-run", "--json"]);
  const opened = JSON.parse(open.stdout);
  if (process.platform === "win32") {
    // VS Code's launcher on Windows is code.cmd, which only a shell can run: refused, never run through one.
    assert.equal(open.status, 2, open.stderr);
    assert.deepEqual(opened, { ok: false, error: "launch-failed" });
  } else {
    assert.equal(open.status, 0, open.stderr);
    assert.equal(opened.ok, true);
    assert.equal(opened.target, "vscode");
    assert.equal(typeof opened.line, "number");
  }
  assert.ok(!open.stdout.includes(CANARY), "question-open never names the title");
  const queue = run(h, ["needs", "--json"]);
  assert.equal(queue.status, 0, queue.stderr);
  assert.ok(!queue.stdout.includes(CANARY), "the attention queue never carries an owner question");
  for (const r of [list, open, queue]) assert.ok(!r.stderr.includes(CANARY), "stderr never carries the title");
  for (const f of filesUnder(h.home)) assert.ok(!fs.readFileSync(f).includes(CANARY), `${f} carries the canary`);
});

test("CLI: question-open --nth picks the second heading of one id; a bad --nth is bad-args", gate, () => {
  const repo = makeRepo("## Open\n\n### OQ-54 — the first\n\n### OQ-54 — the second\n");
  const h = home(repo);
  const list = JSON.parse(run(h, ["needs", "questions", "--json"]).stdout);
  assert.deepEqual(list.repos[0].questions.map((q: { trees: { nth?: number }[] }) => q.trees[0].nth ?? null), [null, 2]);
  const two = run(h, ["needs", "question-open", "--tree", repo, "--id", "OQ-54", "--nth", "2", "--json"]);
  const bad = run(h, ["needs", "question-open", "--tree", repo, "--id", "OQ-54", "--nth", "0", "--json"]);
  assert.equal(bad.status, 2);
  assert.deepEqual(JSON.parse(bad.stdout), { ok: false, error: "bad-args" });
  if (process.platform === "win32") {
    assert.deepEqual(JSON.parse(two.stdout), { ok: false, error: "launch-failed" });
    return;
  }
  const dry = run(h, ["needs", "question-open", "--tree", repo, "--id", "OQ-54", "--nth", "2", "--dry-run", "--json"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).line, 5);
});

test("CLI: the folder it runs in counts as a candidate when agent-config is installed there", gate, () => {
  const repo = makeRepo(undefined, "cwd-ac");
  fs.writeFileSync(path.join(repo, ".agent-settings.yml"), "x: 1\n");
  const h = tmp("oq-empty-");
  const env = { ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h };
  const here = JSON.parse(spawnSync("node", [CLI, "needs", "questions", "--json"], { cwd: repo, env, encoding: "utf8" }).stdout);
  assert.deepEqual(here.repos.map((r: { name: string }) => r.name), ["cwd-ac"]);
  const elsewhere = JSON.parse(spawnSync("node", [CLI, "needs", "questions", "--json"], { cwd: h, env, encoding: "utf8" }).stdout);
  assert.deepEqual(elsewhere.repos, []);
});
