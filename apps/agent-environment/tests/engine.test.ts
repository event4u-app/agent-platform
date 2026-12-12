// The engine's standard input is closed: a docker that asks (Compose's "recreate?" over an open
// pipe) reads end-of-file and goes on with its default instead of waiting for ever. Seen on the
// another-machine run: `compose up --no-start` held an `up` for ten minutes until it was killed.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { DockerEngine } from "../src/engine.js";
import { tempDir } from "./helpers.js";

test("a docker that reads its standard input gets end-of-file, not a pipe left open", { skip: process.platform === "win32" && "a POSIX shell script stands in for docker" }, async (t) => {
  const dir = tempDir(t);
  const fake = path.join(dir, "docker");
  fs.writeFileSync(fake, '#!/bin/sh\nif read answer; then echo "read:$answer"; else echo eof; fi\n', { mode: 0o755 });
  const started = Date.now();
  const r = await new DockerEngine(fake).run(["compose", "up"], { timeoutMs: 5_000 });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), "eof");
  assert.ok(Date.now() - started < 4_000, "it answered at once");
});
