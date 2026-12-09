// Roadmap 1.2: CLI writes; no lost entry under parallel writers, the same-entry
// race aborts exactly one edit, shared/ needs the owner.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { guardWrite } from "../src/vendor/secret-guard/index.js";
import { addEntry, editEntry } from "../src/store.js";
import { SpaceError } from "../src/errors.js";
import { json, run, runAsync, tempHome, vaultDir } from "./helpers.js";

test("add, list, show, edit, done, drop through the CLI, all with --json", (t) => {
  const home = tempHome(t);
  const added = json(run(home, ["add", "--kind", "todo", "--title", "Buy stamps", "--body", "two of them", "--due", "2026-12-24", "--json"]));
  assert.equal(added.contract, 1);
  assert.match(added.id, /^[a-z0-9][a-z0-9-]{2,63}$/);
  assert.equal(added.header.state, "open");
  assert.equal(added.zone, "items");

  const listed = json(run(home, ["list", "--json"]));
  assert.equal(listed.contract, 1);
  assert.deepEqual(listed.entries.map((e: any) => e.id), [added.id]);
  assert.equal(listed.entries[0].body, undefined);

  const shown = json(run(home, ["show", added.id, "--json"]));
  assert.equal(shown.body, "two of them\n");
  assert.match(shown.hash, /^[0-9a-f]{64}$/);

  const edited = json(run(home, ["edit", added.id, "--title", "Buy stamps and envelopes", "--set", "colour=red", "--if-hash", shown.hash, "--json"]));
  assert.equal(edited.header.title, "Buy stamps and envelopes");
  assert.equal(edited.header.colour, "red");

  const stale = run(home, ["edit", added.id, "--title", "x", "--if-hash", shown.hash]);
  assert.equal(stale.status, 3);
  assert.match(stale.stderr, /changed since it was read; nothing written/);

  assert.equal(json(run(home, ["done", added.id, "--json"])).header.state, "done");
  assert.equal(json(run(home, ["list", "--state", "done", "--json"])).entries.length, 1);
  assert.equal(json(run(home, ["drop", added.id, "--json"])).header.state, "dropped");
  assert.ok(fs.existsSync(path.join(vaultDir(home), "items", `${added.id}.md`)), "drop never deletes the file");

  assert.equal(run(home, ["show", "nosuchid"]).status, 1);
  assert.equal(run(home, ["frobnicate"]).status, 2);
});

test("8 processes adding 250 entries each lose none of the 2,000", { timeout: 600_000 }, async (t) => {
  const home = tempHome(t);
  assert.equal(run(home, ["init"]).status, 0);
  const lane = async (n: number) => {
    const failures: string[] = [];
    for (let i = 0; i < 250; i++) {
      const r = await runAsync(home, ["add", "--kind", "note", "--title", `writer ${n} entry ${i}`]);
      if (r.status !== 0) failures.push(r.stderr);
    }
    return failures;
  };
  const started = Date.now();
  const failures = (await Promise.all(Array.from({ length: 8 }, (_, n) => lane(n)))).flat();
  t.diagnostic(`2,000 adds by 8 processes in ${Date.now() - started} ms`);
  assert.deepEqual(failures, []);
  const files = fs.readdirSync(path.join(vaultDir(home), "items")).filter((f) => f.endsWith(".md"));
  assert.equal(files.length, 2000);
  const titles = new Set(files.map((f) => /title: (.*)/.exec(fs.readFileSync(path.join(vaultDir(home), "items", f), "utf8"))![1]));
  assert.equal(titles.size, 2000);
});

test("the same-entry race: exactly one of two edits wins, 50 of 50", (t) => {
  const home = tempHome(t);
  const env = { EVENT4U_SPACE_HOME: home };
  for (let round = 0; round < 50; round++) {
    const { id } = addEntry({ env, vault: "personal", kind: "note", title: `race ${round}`, guard: guardWrite });
    const outcomes: string[] = [];
    const attempt = (title: string, hook?: () => void) => {
      try {
        editEntry({ env, vault: "personal", id, change: { title }, guard: guardWrite, afterRead: hook });
        outcomes.push(`won:${title}`);
      } catch (e) {
        if (e instanceof SpaceError && e.exit === 3) outcomes.push(`aborted:${title}`);
        else throw e;
      }
    };
    // A reads, then B reads, locks and writes, then A locks: A must see the change.
    attempt("A", () => attempt("B"));
    assert.deepEqual(outcomes.sort(), ["aborted:A", "won:B"], `round ${round}`);
    const text = fs.readFileSync(path.join(vaultDir(home), "items", `${id}.md`), "utf8");
    assert.match(text, /title: B/);
  }
});

test("shared/ without --owner is refused, and an unbound entry never goes there", (t) => {
  const home = tempHome(t);
  const noOwner = run(home, ["add", "--kind", "note", "--title", "x", "--zone", "shared", "--project", "widget"]);
  assert.equal(noOwner.status, 2);
  assert.match(noOwner.stderr, /--owner/);
  const unbound = run(home, ["add", "--kind", "note", "--title", "x", "--zone", "shared", "--owner"]);
  assert.equal(unbound.status, 2);
  assert.match(unbound.stderr, /private/);
  const ok = json(run(home, ["add", "--kind", "note", "--title", "release notes", "--zone", "shared", "--owner", "--project", "widget", "--json"]));
  assert.equal(ok.zone, "shared");
  assert.equal(ok.header.by, "owner");
  assert.ok(fs.existsSync(path.join(vaultDir(home), "shared", `${ok.id}.md`)));
  assert.equal(run(home, ["edit", ok.id, "--title", "y"]).status, 2, "an edit in shared/ needs --owner too");
  assert.equal(run(home, ["edit", ok.id, "--unset", "project", "--owner"]).status, 2, "unbinding a shared entry is refused");
  assert.equal(run(home, ["edit", ok.id, "--title", "y", "--owner"]).status, 0);
});

test("the body comes from --body, --body-file or stdin", (t) => {
  const home = tempHome(t);
  const file = path.join(path.dirname(home), "body.txt");
  fs.writeFileSync(file, "from a file\r\nsecond line\r\n");
  const a = json(run(home, ["add", "--kind", "note", "--title", "f", "--body-file", file, "--json"]));
  assert.equal(json(run(home, ["show", a.id, "--json"])).body, "from a file\r\nsecond line\r\n");
  const b = json(run(home, ["add", "--kind", "note", "--title", "s", "--body-file", "-", "--json"], { input: "from stdin\n" }));
  assert.equal(json(run(home, ["show", b.id, "--json"])).body, "from stdin\n");
});
