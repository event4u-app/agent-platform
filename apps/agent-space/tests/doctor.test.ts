// Roadmap 1.8: `doctor`, mechanical, writes nothing.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { FIXTURES, json, run, snapshotFiles, tempHome, vaultDir } from "./helpers.js";

const dir = path.join(FIXTURES, "doctor");

/** Places the fixtures into the personal vault's items/ as <id>.md, mode 0600. */
function plant(home: string, names: string[]): void {
  for (const name of names) {
    const text = fs.readFileSync(path.join(dir, name), "utf8");
    const id = /^id: (.*)$/m.exec(text)![1]!.trim();
    const file = path.join(vaultDir(home), "items", `${id}.md`);
    fs.writeFileSync(file, text, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  }
}

function checks(home: string): string[] {
  const r = run(home, ["doctor", "--json"]);
  const answer = json(r);
  assert.equal(answer.contract, 1);
  assert.equal(r.status, answer.findings.length ? 1 : 0);
  return answer.findings.map((f: any) => f.check);
}

const cases: [string, string[]][] = [
  ["unparsable-header", ["unparsable-header.md"]],
  ["invalid-entry", ["invalid-entry.md"]],
  ["missing-link-target", ["missing-link-target.md"]],
  ["project-without-repos", ["project-without-repos.md"]],
  ["repos-in-vault", ["repos-in-vault.md"]],
  ["knowledge-without-paths", ["knowledge-without-paths.md"]],
  ["past-review-after", ["past-review-after.md"]],
  ["duplicate-answers", ["duplicate-answers-a.md", "duplicate-answers-b.md"]],
];

test("a clean Space has no findings and exit 0", (t) => {
  const home = tempHome(t);
  run(home, ["init"]);
  run(home, ["add", "--kind", "note", "--title", "fine"]);
  assert.deepEqual(checks(home), []);
});

for (const [check, files] of cases) {
  test(`doctor finds ${check}, and only that`, (t) => {
    const home = tempHome(t);
    run(home, ["init"]);
    plant(home, files);
    const found = checks(home);
    assert.ok(found.length > 0, "no finding");
    assert.deepEqual([...new Set(found)], [check]);
  });
}

test("doctor finds a mode wider than D4 (POSIX)", (t) => {
  if (process.platform === "win32") {
    t.diagnostic("Windows: no mode claims (D4), branch skipped on purpose");
    return;
  }
  const home = tempHome(t);
  run(home, ["init"]);
  const id = json(run(home, ["add", "--kind", "note", "--title", "m", "--json"])).id;
  fs.chmodSync(path.join(vaultDir(home), "items", `${id}.md`), 0o644);
  fs.chmodSync(path.join(vaultDir(home), "shared"), 0o755);
  const found = checks(home);
  assert.deepEqual([...new Set(found)], ["mode-too-wide"]);
  assert.equal(found.length, 2);
});

test("doctor finds a .git in the home root", (t) => {
  const home = tempHome(t);
  run(home, ["init"]);
  fs.mkdirSync(path.join(home, ".git"), { mode: 0o700 });
  assert.deepEqual(checks(home), ["git-in-home"]);
});

test("doctor changes no file, even with every finding present", (t) => {
  const home = tempHome(t);
  run(home, ["init"]);
  plant(home, cases.flatMap(([, f]) => f));
  const before = snapshotFiles(home);
  assert.equal(run(home, ["doctor"]).status, 1);
  assert.deepEqual(snapshotFiles(home), before);
});

test("doctor on a home that does not exist writes nothing", (t) => {
  const home = tempHome(t);
  assert.equal(run(home, ["doctor"]).status, 0);
  assert.equal(fs.existsSync(home), false);
});

test("5,000 entries are checked within the limit", { timeout: 120_000 }, (t) => {
  const home = tempHome(t);
  run(home, ["init"]);
  const items = path.join(vaultDir(home), "items");
  for (let i = 0; i < 5000; i++) {
    const id = `m${String(i).padStart(6, "0")}-abcdef`;
    const text = `---\nschema: 1\nid: ${id}\nkind: knowledge\nstate: open\ntitle: entry ${i}\ncreated: 2026-12-01T09:00:00.000Z\nupdated: 2026-12-01T09:00:00.000Z\npaths: ["p/${i}/**"]\nanswers: ["question ${i}"]\n---\nbody ${i}\n`;
    fs.writeFileSync(path.join(items, `${id}.md`), text, { mode: 0o600 });
    fs.chmodSync(path.join(items, `${id}.md`), 0o600);
  }
  const started = Date.now();
  const r = run(home, ["doctor", "--json"]);
  const ms = Date.now() - started;
  t.diagnostic(`doctor over 5,000 entries: ${ms} ms (whole process)`);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(json(r).entries, 5000);
  assert.ok(ms < 10_000, `${ms} ms`);
});
