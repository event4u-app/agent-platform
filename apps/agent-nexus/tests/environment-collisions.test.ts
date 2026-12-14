// road-to-environments-that-leave-the-project-untouched 3.3: the collision check on the card of a session's
// environment. Nexus reads `status --json --read-only` to place the folder, then `doctor --collisions --json` in that
// folder (so the project's own `doctor: { collisions: false }` decides), and keeps the collisions its environment is
// among. Read-only: no start, no write, no credential. The spawn is injected: no real agent-environment runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { EnvironmentDeps, EnvironmentSpawn } from "../src/environment.js";
import { collisionsForFolder, collisionsOf } from "../src/environment-session.js";

const json = (o: unknown) => `${JSON.stringify(o)}\n`;

function fake(answer: (args: string[], cwd: string) => { status: number | null; stdout: string }, find = true): { deps: EnvironmentDeps; calls: { args: string[]; cwd: string }[] } {
  const calls: { args: string[]; cwd: string }[] = [];
  const spawn: EnvironmentSpawn = (_c, args, cwd) => {
    calls.push({ args, cwd });
    const a = answer(args, cwd);
    return { status: a.status, stdout: a.stdout, timedOut: false, failed: false };
  };
  return { deps: { find: () => (find ? { file: "/bin/agent-environment", prefix: [] } : null), spawn, env: { PATH: "/x" } }, calls };
}

const finding = (alias: string, network: string, projects: string[], environments: string[], extra: Record<string, unknown> = {}) => ({
  check: "alias-collision",
  file: "(engine)",
  line: 0,
  detail: `${alias} on network ${network} ...`,
  alias,
  network,
  projects,
  services: [alias],
  environments,
  ...extra,
});

test("collisionsOf keeps the collisions the environment is among, as alias, network, projects and services only", () => {
  const out = collisionsOf(
    {
      contract: 2,
      collisions: "on",
      findings: [
        finding("api", "ae-shop-1_default", ["ae-shop-1", "container pairhand"], ["shop.main"], { secret: "x" }),
        finding("db", "shared", ["alpha", "beta"], []),
        finding("cache", "ae-shop-1_default", ["ae-shop-1", "other"], ["other.main"]),
        { check: "foreign-writer", detail: "shop.main" },
      ],
    },
    "shop.main",
  );
  assert.deepEqual(out, [{ alias: "api", network: "ae-shop-1_default", projects: ["ae-shop-1", "container pairhand"], services: ["api"] }]);
});

test("collisionsOf drops a malformed finding and a name that is no engine name", () => {
  const out = collisionsOf(
    {
      findings: [
        null,
        { check: "alias-collision", alias: 5, network: "n", projects: [], environments: ["a.b"] },
        finding("api", "n\u001b[31m", ["p", "q"], ["a.b"]),
        finding("web", "n", ["p", "<script>", "q"], ["a.b"]),
      ],
    },
    "a.b",
  );
  assert.deepEqual(out, [{ alias: "web", network: "n", projects: ["p", "q"], services: ["web"] }]);
  assert.deepEqual(collisionsOf({ findings: "nope" }, "a.b"), []);
  assert.deepEqual(collisionsOf(null, "a.b"), []);
});

function tmp(): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-envcoll-")));
}

const status = (dir: string) => ({ contract: 2, environments: [{ id: "shop.main", state: "ready", url: "http://127.0.0.1:47101/", trees: { app: { dir, source: "tree" } } }] });

test("collisionsForFolder: one status, then doctor --collisions in the session's folder; findings exit 1 is a reading", () => {
  const dir = tmp();
  const { deps, calls } = fake((args) =>
    args[0] === "status" ? { status: 0, stdout: json(status(dir)) } : { status: 1, stdout: json({ contract: 2, ok: false, collisions: "on", findings: [finding("api", "net", ["ae-shop-1", "container x"], ["shop.main"])], engine: null }) },
  );
  const r = collisionsForFolder(dir, deps);
  assert.deepEqual(r, { kind: "read", environment: "shop.main", check: "on", collisions: [{ alias: "api", network: "net", projects: ["ae-shop-1", "container x"], services: ["api"] }] });
  assert.deepEqual(
    calls.map((c) => c.args),
    [
      ["status", "--json", "--read-only"],
      ["doctor", "--collisions", "--json"],
    ],
  );
  assert.equal(calls[1]!.cwd, dir, "doctor reads the project's manifest from the session's folder");
  for (const c of calls) for (const word of ["up", "start", "stop", "remove", "share", "sweep", "lifetime", "switch", "run"]) assert.ok(!c.args.includes(word), `no ${word}`);
});

test("collisionsForFolder: the project's off switch is passed on, and no environment means no doctor call", () => {
  const dir = tmp();
  const off = fake((args) => (args[0] === "status" ? { status: 0, stdout: json(status(dir)) } : { status: 0, stdout: json({ contract: 2, ok: true, collisions: "off", findings: [], engine: null }) }));
  assert.deepEqual(collisionsForFolder(dir, off.deps), { kind: "read", environment: "shop.main", check: "off", collisions: [] });
  const none = fake(() => ({ status: 0, stdout: json({ contract: 2, environments: [] }) }));
  assert.deepEqual(collisionsForFolder(tmp(), none.deps), { kind: "read", environment: null, check: null, collisions: [] });
  assert.equal(none.calls.length, 1);
});

test("collisionsForFolder: without Agent Environment, or with an answer that is no doctor reading, says so", () => {
  const dir = tmp();
  assert.deepEqual(collisionsForFolder(dir, fake(() => ({ status: 0, stdout: "" }), false).deps), { kind: "absent" });
  const broken = fake((args) => (args[0] === "status" ? { status: 0, stdout: json(status(dir)) } : { status: 2, stdout: json({ contract: 2, error: { exit: 2, message: "doctor takes no --collisions" } }) }));
  assert.deepEqual(collisionsForFolder(dir, broken.deps), { kind: "unavailable", reason: "failed" });
});

test("collisionsForFolder: an engine the doctor could not read is no clean reading", () => {
  const dir = tmp();
  const { deps } = fake((args) =>
    args[0] === "status" ? { status: 0, stdout: json(status(dir)) } : { status: 1, stdout: json({ contract: 2, ok: false, collisions: "on", findings: [], engine: "the engine could not list its networks: permission denied" }) },
  );
  assert.deepEqual(collisionsForFolder(dir, deps), { kind: "unavailable", reason: "failed" });
});
