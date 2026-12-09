// The help text is a contract with the person reading it; changes are reviewed via the snapshot.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { APP_DIR, lf, run, tempHome } from "./helpers.js";

const snapshot = path.join(APP_DIR, "tests", "snapshots", "help.txt");

test("help matches the committed snapshot (UPDATE_SNAPSHOTS=1 refreshes)", (t) => {
  const home = tempHome(t);
  const r = run(home, ["help"]);
  assert.equal(r.status, 0);
  if (process.env.UPDATE_SNAPSHOTS === "1") fs.writeFileSync(snapshot, r.stdout);
  assert.equal(lf(r.stdout), lf(fs.readFileSync(snapshot, "utf8")));
  assert.equal(run(home, ["--help"]).stdout, r.stdout);
});

test("--version prints the package version; unknown commands print usage, exit 2", (t) => {
  const home = tempHome(t);
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8"));
  assert.equal(run(home, ["--version"]).stdout.trim(), pkg.version);
  const r = run(home, ["nope"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: agent-space/);
  assert.equal(fs.existsSync(home), false, "help and errors write nothing");
});
