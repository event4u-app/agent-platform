// init, plan, doctor and home start no process: run each under a preload that makes every child_process starter throw.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { CLI, copyFixture, FIXTURES, tempDir, tempHome } from "./helpers.js";

const PRELOAD = pathToFileURL(path.join(FIXTURES, "cmd-review-no-exec", "block-exec.mjs")).href;

function blocked(home: string, cwd: string, script: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, ["--import", PRELOAD, script, ...args], {
    cwd,
    env: { ...process.env, EVENT4U_ENVIRONMENT_HOME: home },
    input: "",
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

test("the preload really blocks: a script that spawns fails under it", (t) => {
  const r = blocked(tempHome(t), tempDir(t), path.join(FIXTURES, "cmd-review-no-exec", "spawns.mjs"), []);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /child_process\.spawnSync is blocked/);
});

test("init, plan, doctor and home succeed on the shop fixture with every process starter blocked", (t) => {
  const root = copyFixture(t, "shop");
  const api = path.join(root, "shop-api");
  const web = path.join(root, "shop-web");
  const home = tempHome(t);
  const init = blocked(home, root, CLI, ["init", "--repo", api, "--repo", web, "--json"]);
  assert.equal(init.status, 0, init.stderr);
  const doctor = blocked(home, root, CLI, ["doctor", "--repo", api, "--json"]);
  assert.equal(doctor.status, 1, doctor.stderr);
  assert.ok(JSON.parse(doctor.stdout).findings.length > 0);
  const homeRun = blocked(home, root, CLI, ["home", "--json"]);
  assert.equal(homeRun.status, 0, homeRun.stderr);
});

test("plan succeeds with every process starter blocked", (t) => {
  const root = copyFixture(t, "doctor-vars");
  const r = blocked(tempHome(t), root, CLI, ["plan", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).environment, "vars@main");
});

test("project (the environment repository's reader) succeeds with every process starter blocked", (t) => {
  const repo = path.join(tempDir(t), "shop-environment");
  fs.mkdirSync(path.join(repo, "shop-api", ".git"), { recursive: true });
  fs.writeFileSync(path.join(repo, "agent-environment.yml"), "schema: 1\nname: shop\nproject:\n  members:\n    api: { path: shop-api }\n");
  const r = blocked(tempHome(t), path.join(repo, "shop-api"), CLI, ["project", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).members[0].state, "present");
});
