// The modules share one install at the repository root. A task that looks for it
// inside a module never finds it and installs again on every start.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const APPS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "apps");

test("each module installs the command line's dependencies where the shared lockfile is", () => {
  // agent-config stays outside the pnpm workspace with its own npm lockfile
  // until the cutover (D2, 6.5): its Taskfile installs in its own folder.
  for (const app of fs.readdirSync(APPS).filter((a) => a !== "agent-config")) {
    const text = fs.readFileSync(path.join(APPS, app, "Taskfile.yml"), "utf8");
    const block = /\n {2}deps:\n((?: {4}.*\n)+)/.exec(text)?.[1] ?? "";
    assert.match(block, /\n? {4}dir: \.\.\/\.\.\n/, `${app}: runs at the repository root`);
    assert.match(block, / {6}- pnpm-lock\.yaml\n/, `${app}: watches the shared lockfile`);
    assert.match(block, / {6}- apps\/\*\/package\.json\n/, `${app}: watches every module's manifest`);
    assert.match(block, / {6}- node_modules\/\.modules\.yaml\n/, `${app}: knows the install by the file pnpm writes`);
  }
});
