// The help text is a contract with the person reading it; changes are reviewed via the snapshot.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { APP_DIR, lf, spawnCli, tempDir } from "./helpers.js";

const snapshot = path.join(APP_DIR, "tests", "snapshots", "help.txt");

test("help matches the committed snapshot (UPDATE_SNAPSHOTS=1 refreshes)", (t) => {
  const home = path.join(tempDir(t), "home");
  const r = spawnCli(["help"], { EVENT4U_ENVIRONMENT_HOME: home });
  assert.equal(r.status, 0);
  if (process.env.UPDATE_SNAPSHOTS === "1") fs.writeFileSync(snapshot, r.stdout);
  assert.equal(lf(r.stdout), lf(fs.readFileSync(snapshot, "utf8")));
  assert.equal(spawnCli(["--help"], { EVENT4U_ENVIRONMENT_HOME: home }).stdout, r.stdout);
});

test("--version prints the package version; unknown commands and options print usage, exit 2; nothing is written", (t) => {
  const home = path.join(tempDir(t), "home");
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8"));
  assert.equal(spawnCli(["--version"], { EVENT4U_ENVIRONMENT_HOME: home }).stdout.trim(), pkg.version);
  const r = spawnCli(["nope"], { EVENT4U_ENVIRONMENT_HOME: home });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: agent-environment/);
  const j = spawnCli(["status", "--colour", "--json"], { EVENT4U_ENVIRONMENT_HOME: home });
  assert.equal(j.status, 2);
  assert.equal(JSON.parse(j.stdout).error.exit, 2);
  assert.equal(spawnCli(["url", "a.main", "b"], { EVENT4U_ENVIRONMENT_HOME: home }).status, 2);
  assert.equal(fs.existsSync(home), false);
});

test("both command names are the same entry", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8"));
  assert.deepEqual(pkg.bin, { "agent-environment": "dist/index.js", "agent-env": "dist/index.js" });
});
