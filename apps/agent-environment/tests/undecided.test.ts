// Roadmap 9.2: what init cannot decide becomes a doctor row (or a manifest
// field). These rows are advice: they never make doctor fail.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { cli, fixture, MANIFEST } from "./helpers.js";

test("a required .env in the tree and a service that builds are named; a declared manifest leaves nothing open", async (t) => {
  const f = fixture(t);
  const compose = fs.readFileSync(path.join(f.main, "compose.yml"), "utf8").replace("  redis:\n    image: redis:7\n", "  redis:\n    image: redis:7\n  worker:\n    build: ./worker\n    env_file: [.env]\n  side:\n    image: busybox\n    env_file:\n      - path: .env\n        required: false\n");
  fs.writeFileSync(path.join(f.main, "compose.yml"), compose);
  const r = await cli(f, ["doctor", "--json"]);
  const rows = r.json().undecided.map((x: any) => [x.check, x.detail.split(" ")[0]]);
  assert.deepEqual(rows.filter(([c]: string[]) => c === "env-file-in-tree"), [["env-file-in-tree", "worker"]], "an optional .env is no problem");
  assert.deepEqual(rows.filter(([c]: string[]) => c === "builds-image"), [["builds-image", "worker"]]);
  assert.ok(r.json().undecided.every((u: any) => r.json().findings.every((x: any) => x.detail !== u.detail)));

  const g = fixture(t, MANIFEST.replace("  caches: [redis]\n", "  caches: [redis]\n  class: synthetic\n"));
  assert.deepEqual((await cli(g, ["doctor", "--json"])).json().undecided, []);
});
