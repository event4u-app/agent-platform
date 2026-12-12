// Agent Nexus is a superset of Agent Switch: every command
// Switch dispatches or documents exists in Nexus too.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const APPS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "apps");
const read = (module, file) => fs.readFileSync(path.join(APPS, module, file), "utf8");

const dispatched = (module) => new Set([...read(module, "src/index.ts").matchAll(/case "([a-z0-9_-]+)"/g)].map((m) => m[1]));

/** Switch's own hand-over to Nexus (O7, R20): it reports whether Switch passes
 *  its commands on, which has no meaning inside Nexus itself. */
const SWITCH_ONLY = new Set(["nexus-bridge"]);

/** Flags of a Switch-only subcommand under a shared command: `service return [--json]`
 *  offers Switch's own service again once Nexus is gone, and `service return release
 *  --confirm --offer <token>` releases a stale Nexus claim (road-to-nexus-beside-switch 1.3);
 *  neither has a meaning inside Nexus. */
const SWITCH_ONLY_FLAGS = new Set(["service --json", "service --confirm", "service --offer"]);

/** `agent-switch|agent-nexus <command> [<subcommand>]` of every help line, plus its flags. */
function documented(module) {
  const commands = new Set();
  const flags = new Set();
  for (const line of read(module, "tests/fixtures/cli-snapshots/help.txt").split("\n")) {
    const m = /^\s*agent-(?:switch|nexus) ([a-z][a-z-]*)(.*?)(\s{2,}|$)/.exec(line);
    if (!m) continue;
    commands.add(m[1]);
    for (const flag of m[2].match(/--[a-z][a-z-]*/g) ?? []) flags.add(`${m[1]} ${flag}`);
  }
  return { commands, flags };
}

const missing = (from, into) => [...from].filter((x) => !into.has(x) && !SWITCH_ONLY.has(x.split(" ")[0])).sort();

test("the comparison sees Switch's commands", () => {
  assert.ok(dispatched("agent-switch").size > 50);
  assert.ok(documented("agent-switch").commands.size > 20);
  assert.ok(documented("agent-switch").flags.size > 20);
});

test("Nexus dispatches every command Switch dispatches", () => {
  assert.deepEqual(missing(dispatched("agent-switch"), dispatched("agent-nexus")), []);
});

test("Nexus documents every command and flag Switch documents", () => {
  const sw = documented("agent-switch");
  const nx = documented("agent-nexus");
  assert.deepEqual(missing(sw.commands, nx.commands), []);
  assert.deepEqual(missing(sw.flags, nx.flags).filter((f) => !SWITCH_ONLY_FLAGS.has(f)), []);
});
