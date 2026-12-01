// Nothing agent-config tracks is lost by the import (4.2, D5): once
// apps/agent-config exists, it holds exactly the files of the imported tip minus
// the declared repo-wide set, plus the platform's own files. The check itself is
// proven red and green on a throw-away import in tests/sync-line.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { MANIFEST_LINES, checkParity } from "../scripts/import-parity.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("every line with a manifest declares one outside its module", () => {
  assert.ok(MANIFEST_LINES.some((l) => l.id === "config"));
  for (const l of MANIFEST_LINES) assert.ok(!l.manifest.startsWith(`${l.dir}/`), `${l.id}: the manifest sits inside ${l.dir}`);
});

for (const line of MANIFEST_LINES) {
  const problems = checkParity(ROOT, line);
  test(`${line.dir} holds every file its source tracks`, { skip: problems === null ? `${line.dir} not imported yet` : false }, () => {
    assert.deepEqual(problems, []);
  });
}
