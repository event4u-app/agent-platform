// Roadmap road-to-a-memory-that-travels-with-its-owner, step 1.1 and F15: a
// Space `project` entry names its repositories in agent-config's canonical
// origin form, so one repository has one value in both products. AC keeps no
// fixture file for `canonicalOrigin` (its cases are inline in
// apps/agent-config/tests/scripts/code_graph/repo_identity.test.ts), so this
// test runs both implementations over one case list and fails on any
// difference. Until agent-config's cutover (6.2) AC's copy is the writer.
import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadAc } from "../scripts/ac-run.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// agent-config is reached only through loadAc, so its allowlist and import-closure
// check (tests/ac-tooling.test.mjs) cover what this test runs.
const ac = await loadAc("src/scripts/code_graph/repo_identity.ts");
const space = await import(pathToFileURL(path.join(ROOT, "apps/agent-space/src/origin.ts")).href);

/** AC's own cases, plus spellings a person types into `--repos`. */
const CASES = [
  "https://github.com/Acme/widget.git",
  "https://github.com/Acme/widget",
  "https://GitHub.com:443/Acme/widget/",
  "ssh://git@github.com/Acme/widget.git",
  "ssh://git@github.com:22/Acme/widget",
  "git@github.com:Acme/widget.git",
  "git+ssh://git@github.com/Acme/widget.git",
  "https://x-access-token:ghp_SECRET@github.com/Acme/widget.git?token=abc#frag", // secret-allow: synthetic userinfo fixture for origin stripping, grants nothing
  "https://ghp_SECRET@github.com/Acme/widget",
  "https://git.example.com:8443/team/app.git",
  "http://git.example.com:80/team/app",
  "git://git.example.com/team/app.git",
  "  git@gitlab.com:group/sub/project.git  ",
  "https://gitlab.com/group//sub/project.git/",
  "https://example.com/%7Euser/repo.git",
  "https://github.com/team/my%20repo.git",
  "git@github.com:team/my%20repo.git",
  "git@localhost:team/app.git",
];

test("Space and agent-config give every origin spelling the same canonical value", () => {
  for (const raw of CASES) assert.equal(space.canonicalOrigin(raw), ac.canonicalOrigin(raw), raw);
});

test("the seven forms of one repository collapse to one value in Space", () => {
  assert.deepEqual(new Set(CASES.slice(0, 7).map((c) => space.canonicalOrigin(c))), new Set(["github.com/Acme/widget"]));
});

// The CLI boundary: `add --repos` stores repoValue(raw), and the header
// validator accepts a stored value only when repoValue gives it back unchanged.
// So whatever repoValue accepts is AC's canonical value and reads back as itself;
// anything else is refused at input, never stored and then rejected.
test("what add --repos stores is AC's canonical value and passes the header validator", () => {
  for (const raw of CASES) {
    let stored;
    try {
      stored = space.repoValue(raw);
    } catch (e) {
      assert.equal(e.name, "RepoRefused", raw);
      continue;
    }
    assert.equal(stored, ac.canonicalOrigin(raw), raw);
    assert.ok(space.isCanonicalOrigin(stored), `${raw} -> ${stored}`);
    assert.equal(space.repoValue(stored), stored, `${raw}: the validator would reject what add stored`);
  }
  assert.throws(() => space.repoValue("https://github.com/team/my%20repo.git"), /has a space after decoding/);
});
