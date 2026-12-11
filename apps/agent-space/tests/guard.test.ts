// Roadmap 1.7: one guard before every write (D9), over the shared fixture corpus.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { SpaceError } from "../src/errors.js";
import { addEntry, writeGuarded } from "../src/store.js";
import { guardWrite, scanText } from "../src/vendor/secret-guard/index.js";
import { filesBelow, json, REPO_ROOT, run, tempDir, tempHome, vaultDir } from "./helpers.js";

interface Fixture {
  name: string;
  expect: "found" | "clean";
  file: string;
  text: string;
}
const corpusModule = await import(pathToFileURL(path.join(REPO_ROOT, "tests", "fixtures", "secrets", "corpus.mjs")).href);
const corpus: Fixture[] = corpusModule.loadCorpus();
const limits = new Set<string>(corpusModule.loadLimits());

/** The values the detector reports at high confidence: what must never reach a file. */
function tokens(text: string): string[] {
  const lines = text.split("\n");
  return scanText(text)
    .filter((f) => f.confidence === "high")
    .map((f) => {
      const rest = (lines[f.line - 1] ?? "").slice(Math.max(0, f.column - 1));
      const stop = rest.search(/[\s"'`]/);
      return stop < 0 ? rest : rest.slice(0, stop);
    })
    .filter((v) => v.length >= 8);
}

/** Every place a token could rest: each file below the home and each Git object of each vault. */
function leaks(home: string, needles: string[]): string[] {
  const out: string[] = [];
  for (const f of filesBelow(home)) {
    const bytes = fs.readFileSync(f, "latin1");
    for (const n of needles) if (bytes.includes(n)) out.push(f);
  }
  const vaults = path.join(home, "vaults");
  for (const v of fs.existsSync(vaults) ? fs.readdirSync(vaults) : []) {
    const r = spawnSync("git", ["-C", path.join(vaults, v), "cat-file", "--batch-all-objects", "--batch"], { encoding: "latin1", maxBuffer: 64 * 1024 * 1024 });
    // A scan that did not run would report no leak; it must have run.
    assert.equal(r.error, undefined, `git object scan of ${v}: ${r.error?.message}`);
    assert.equal(r.status, 0, `git object scan of ${v}: ${r.stderr}`);
    for (const n of needles) if (r.stdout.includes(n)) out.push(`git object in ${v}`);
  }
  return out;
}

const found = corpus.filter((f) => f.expect === "found" && !limits.has(f.name));
const clean = corpus.filter((f) => f.expect === "clean");

test("the corpus is AC's shared one and not empty", () => {
  assert.ok(found.length >= 20);
  assert.ok(clean.length >= 10);
});

for (const f of found) {
  test(`found/${f.name}: add refuses with exit 4 and the token rests nowhere`, (t) => {
    const home = tempHome(t);
    const body = path.join(path.dirname(home), "body.txt");
    fs.writeFileSync(body, f.text);
    const needles = tokens(f.text);
    assert.ok(needles.length > 0, "no token to look for");
    assert.equal(run(home, ["init"]).status, 0);
    const r = run(home, ["add", "--kind", "note", "--title", "pasted", "--body-file", body]);
    assert.equal(r.status, 4, r.stderr);
    assert.match(r.stderr, /refused: secret-found/);
    assert.match(r.stderr, /line \d+/);
    for (const n of needles) assert.ok(!r.stderr.includes(n) && !r.stdout.includes(n), "the refusal quoted the value");
    assert.deepEqual(leaks(home, needles), []);
    // Positive control: the same scan sees the token once it is in a file below the home.
    fs.writeFileSync(path.join(vaultDir(home), "items", "planted.txt"), f.text);
    assert.ok(leaks(home, needles).length > 0, "the leak scan could not have seen it");
  });
}

test("the git-object scan finds a token that only a commit holds (positive control)", (t) => {
  const home = tempHome(t);
  const f = found.find((x) => x.name === "github-pat")!;
  const needles = tokens(f.text);
  const repo = path.join(home, "vaults", "control");
  fs.mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => {
    // No background maintenance after the commit: its lock file comes and goes while the scan below walks the folder.
    const r = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args], {
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(repo, "no-such-config"), GIT_CONFIG_NOSYSTEM: "1" },
    });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  };
  git("init", "-q", "--template=");
  fs.writeFileSync(path.join(repo, "planted.txt"), f.text);
  git("add", "planted.txt");
  git("commit", "-q", "-m", "plant");
  fs.rmSync(path.join(repo, "planted.txt"));
  // Only the (compressed) Git objects hold it now: the plain file scan cannot see it.
  assert.ok(!filesBelow(home).some((p) => needles.some((n) => fs.readFileSync(p, "latin1").includes(n))));
  assert.deepEqual(leaks(home, needles), ["git object in control"]);
});

for (const f of clean) {
  test(`clean/${f.name}: accepted`, (t) => {
    const home = tempHome(t);
    const r = run(home, ["add", "--kind", "note", "--title", "look-alike", "--body-file", "-"], { input: f.text });
    assert.equal(r.status, 0, r.stderr);
  });
}

test("a token in the title or a --set value is refused too", (t) => {
  const home = tempHome(t);
  const token = tokens(found.find((f) => f.name === "github-pat")!.text)[0]!;
  assert.equal(run(home, ["add", "--kind", "note", "--title", token]).status, 4);
  const id = json(run(home, ["add", "--kind", "note", "--title", "fine", "--json"])).id;
  assert.equal(run(home, ["edit", id, "--set", `where=${token}`]).status, 4);
  assert.doesNotMatch(fs.readFileSync(path.join(vaultDir(home), "items", `${id}.md`), "utf8"), /where/);
});

test("a token in a shared/ entry is refused under its own store name and rests nowhere", (t) => {
  const home = tempHome(t);
  const needles = tokens(found.find((f) => f.name === "github-pat")!.text);
  const r = run(home, ["add", "--kind", "note", "--title", "release", "--zone", "shared", "--owner", "--project", "widget", "--body-file", "-"], { input: `${needles[0]}\n` });
  assert.equal(r.status, 4, r.stderr);
  assert.match(r.stderr, /space\.shared refused: secret-found/);
  for (const n of needles) assert.ok(!r.stderr.includes(n) && !r.stdout.includes(n), "the refusal quoted the value");
  assert.deepEqual(leaks(home, needles), []);
  const shared = path.join(vaultDir(home), "shared");
  assert.deepEqual(fs.existsSync(shared) ? fs.readdirSync(shared).filter((f) => f.endsWith(".md")) : [], []);
});

test("a missing or throwing guard refuses the write", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "x.md");
  for (const store of ["space.items", "space.shared"]) {
    const cases: Array<[unknown, string]> = [[undefined, "guard-missing"], [null, "guard-missing"], [() => { throw new Error("boom"); }, "guard-failed"]];
    for (const [guard, reason] of cases) {
      assert.throws(
        () => writeGuarded({ store, file, text: "harmless\n", guard: guard as never, root: dir }),
        (e: unknown) => e instanceof SpaceError && e.exit === 4 && e.message.includes(store) && e.message.includes(reason),
      );
      assert.equal(fs.existsSync(file), false);
    }
  }
  assert.throws(
    () => addEntry({ env: { EVENT4U_SPACE_HOME: path.join(dir, "space") }, vault: "personal", kind: "note", title: "x", zone: "shared", project: "widget", owner: true, guard: undefined }),
    (e: unknown) => e instanceof SpaceError && e.exit === 4 && e.message.includes("space.shared") && e.message.includes("guard-missing"),
  );
  const env = { EVENT4U_SPACE_HOME: path.join(dir, "space") };
  assert.throws(() => addEntry({ env, vault: "personal", kind: "note", title: "x", guard: undefined }), (e: unknown) => e instanceof SpaceError && e.exit === 4);
  assert.deepEqual(filesBelow(path.join(dir, "space")).filter((f) => f.endsWith(".md")), []);
  assert.equal(writeGuarded({ store: "space.items", file, text: "harmless\n", guard: guardWrite, root: dir }), undefined);
});

test("--false-positive lets exactly the named line through", (t) => {
  const home = tempHome(t);
  const text = found.find((f) => f.name === "aws-access-key")!.text;
  const probe = json(run(home, ["add", "--kind", "note", "--title", "probe", "--json"]));
  // The body starts after the header; find the hit's line in the full file text.
  const refused = run(home, ["add", "--kind", "note", "--title", "keys", "--body-file", "-", "--json"], { input: text });
  assert.equal(refused.status, 4);
  const hitLine: number = json(refused).error.findings[0].line;
  const wrong = run(home, ["add", "--kind", "note", "--title", "keys", "--body-file", "-", "--false-positive", String(hitLine + 1)], { input: text });
  assert.equal(wrong.status, 4);
  const allowed = run(home, ["add", "--kind", "note", "--title", "keys", "--body-file", "-", "--false-positive", String(hitLine)], { input: text });
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.ok(probe.id);
});
