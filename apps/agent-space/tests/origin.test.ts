// Roadmap 1.1: origins in canonical form (AC's canonicalOrigin semantics), bindings.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { canonicalOrigin, repoValue } from "../src/origin.js";
import { json, run, tempHome } from "./helpers.js";

test("the seven spellings of one repository collapse to one value", () => {
  const forms = [
    "https://github.com/Acme/widget.git",
    "https://github.com/Acme/widget",
    "https://GitHub.com:443/Acme/widget/",
    "ssh://git@github.com/Acme/widget.git",
    "ssh://git@github.com:22/Acme/widget",
    "git@github.com:Acme/widget.git",
    "git+ssh://git@github.com/Acme/widget.git",
  ];
  assert.deepEqual(new Set(forms.map((f) => canonicalOrigin(f))), new Set(["github.com/Acme/widget"]));
});

test("userinfo, tokens, query and fragment are stripped", () => {
  assert.equal(canonicalOrigin("https://x-access-token:ghp_SECRET@github.com/Acme/widget.git?token=abc#frag"), "github.com/Acme/widget"); // secret-allow: synthetic userinfo fixture for origin stripping, grants nothing
  assert.equal(canonicalOrigin("https://ghp_SECRET@github.com/Acme/widget"), "github.com/Acme/widget");
});

test("a non-default port is kept", () => {
  assert.equal(canonicalOrigin("https://git.example.com:8443/team/app.git"), "git.example.com:8443/team/app");
});

test("repos: refuses a local path and a 12-hex machine-keyed id", () => {
  assert.equal(repoValue("git@github.com:Acme/widget.git"), "github.com/Acme/widget");
  for (const bad of ["/home/me/widget", "../widget", "file:///srv/widget.git", "C:\\work\\widget", "0123456789ab", "ABCDEF012345"]) {
    assert.throws(() => repoValue(bad), /repos/, bad);
  }
});

test("CLI: repos are stored canonical and without credentials; two bindings are refused", (t) => {
  const home = tempHome(t);
  const r = run(home, ["add", "--kind", "project", "--title", "Widget", "--repos", "https://tok:SECRET@github.com/Acme/widget.git,git@github.com:Acme/widget-docs.git", "--json"]); // secret-allow: synthetic userinfo fixture for origin stripping, grants nothing
  assert.equal(r.status, 0, r.stderr);
  const entry = json(r);
  assert.equal(entry.contract, 1);
  // projects.origins_travel ships off: the origins go to this machine's project map, not the entry (E14).
  assert.equal(entry.header.repos, undefined);
  assert.deepEqual(entry.origins.local, ["github.com/Acme/widget", "github.com/Acme/widget-docs"]);
  assert.ok(!r.stdout.includes("SECRET"));
  assert.ok(!fs.readFileSync(path.join(home, "projects.json"), "utf8").includes("SECRET"));
  assert.equal(run(home, ["settings", "set", "projects.origins_travel", "on"]).status, 0);
  const on = json(run(home, ["add", "--kind", "project", "--title", "Widget 2", "--repos", "https://tok:SECRET@github.com/Acme/widget.git", "--json"])); // secret-allow: synthetic userinfo fixture for origin stripping, grants nothing
  assert.deepEqual(on.header.repos, ["github.com/Acme/widget"]);

  const local = run(home, ["add", "--kind", "project", "--title", "Local", "--repos", "/srv/widget"]);
  assert.equal(local.status, 2);
  assert.match(local.stderr, /repos/);

  const two = run(home, ["add", "--kind", "note", "--title", "Both", "--project", "widget", "--product", "suite"]);
  assert.equal(two.status, 2);
  assert.match(two.stderr, /binding/);

  const team = run(home, ["add", "--kind", "note", "--title", "Team", "--set", "team=true"]);
  assert.equal(team.status, 2);
  assert.match(team.stderr, /Phase 7/);

  for (const key of ["scope", "visibility", "private"]) {
    const bad = run(home, ["add", "--kind", "note", "--title", "x", "--set", `${key}=work`]);
    assert.equal(bad.status, 2, key);
  }
});
