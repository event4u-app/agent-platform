// The help text is a contract with the person reading it; changes are reviewed via the snapshot.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { APP_DIR, json, lf, run, tempHome } from "./helpers.js";

const snapshot = path.join(APP_DIR, "tests", "snapshots", "help.txt");

test("help matches the committed snapshot (UPDATE_SNAPSHOTS=1 refreshes)", (t) => {
  const home = tempHome(t);
  const r = run(home, ["help"]);
  assert.equal(r.status, 0);
  if (process.env.UPDATE_SNAPSHOTS === "1") fs.writeFileSync(snapshot, r.stdout);
  assert.equal(lf(r.stdout), lf(fs.readFileSync(snapshot, "utf8")));
  assert.equal(run(home, ["--help"]).stdout, r.stdout);
  assert.equal(run(home, []).stdout, r.stdout);
});

test("--version prints the package version; unknown commands and options print usage, exit 2", (t) => {
  const home = tempHome(t);
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8"));
  assert.equal(run(home, ["--version"]).stdout.trim(), pkg.version);
  const r = run(home, ["nope"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: agent-environment/);
  assert.equal(run(home, ["plan", "--bogus"]).status, 2);
  assert.equal(run(home, ["home", "--tree", "x"]).status, 2, "an option another command takes is refused");
  assert.equal(run(home, ["home", "extra"]).status, 2);
  assert.equal(fs.existsSync(home), false, "help and errors write nothing");
});

test("an error under --json is a JSON answer with contract 1 and the exit code", (t) => {
  const home = tempHome(t);
  const r = run(home, ["nope", "--json"]);
  assert.equal(r.status, 2);
  const j = json(r);
  assert.equal(j.contract, 1);
  assert.equal(j.error.exit, 2);
  assert.match(j.error.message, /unknown command/);
});

test("package.json offers the command and its alias, both on the one entry", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8"));
  assert.deepEqual(pkg.bin, { "agent-environment": "dist/index.js", "agent-env": "dist/index.js" });
});

// ---- review fixes (cmd-review) ----
test("--version and help with --json print the JSON contract, also after a command", (t) => {
  const home = tempHome(t);
  const v = json(run(home, ["--version", "--json"]));
  assert.equal(v.contract, 1);
  assert.match(v.version, /^\d+\.\d+\.\d+/);
  for (const args of [["help", "--json"], ["home", "--help", "--json"], ["--help", "--json"]]) {
    const h = json(run(home, args));
    assert.equal(h.contract, 1);
    assert.match(h.help, /^usage: agent-environment/);
  }
});
