// Roadmap road-to-one-harness-under-every-product step 1.13 (product roadmap
// road-to-an-environment-every-tree-can-start 5.2): every command the
// agent-environment CLI accepts has a classifier row, under both of its names.
// A command added to apps/agent-environment/src/args.ts `COMMANDS` without a
// row falls to the classifier's "unknown command" and fails here. The internal
// `__` commands keep no row, so they stay class C.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { classify } = await import(pathToFileURL(path.join(ROOT, "packages/harness/src/index.ts")).href);

const NAMES = ["agent-environment", "agent-env"];
const CTX = { project: "/repo", cwd: "/repo", branch: "feat/x" };
/** Commands whose shortest valid form needs a subcommand (args.ts gives them two positionals at least). */
const FORM = { mcp: "mcp serve", machine: "machine list" };

/** The keys of `COMMANDS` in args.ts, read as text: the CLI's sources import with `.js` specifiers. */
export function commandsOf(source) {
  const block = /export const COMMANDS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(source);
  if (!block) throw new Error("COMMANDS not found in args.ts");
  return [...block[1].matchAll(/^\s*(?:"([\w-]+)"|([\w-]+))\s*:/gm)].map((m) => m[1] ?? m[2]);
}

const commands = commandsOf(fs.readFileSync(path.join(ROOT, "apps/agent-environment/src/args.ts"), "utf8"));
const run = (cmd) => classify({ tool: "Bash", input: { command: cmd } }, CTX);
const unknown = (c) => c.class === "C" && c.effects.some((e) => e.verb === "unknown");

test("args.ts COMMANDS is read and holds the known commands", () => {
  for (const c of ["up", "remove", "share", "status"]) assert.ok(commands.includes(c), c);
});

test("every public agent-environment command has a classifier row, under both names", () => {
  const missing = [];
  for (const name of NAMES) for (const c of commands.filter((c) => !c.startsWith("__"))) if (unknown(run(`${name} ${FORM[c] ?? c}`))) missing.push(`${name} ${c}`);
  assert.deepEqual(missing, [], "commands without a row in packages/harness/src/classify.ts agentEnvironment()");
});

test("the internal commands and an unnamed command keep the default class C", () => {
  for (const name of NAMES) {
    for (const c of [...commands.filter((c) => c.startsWith("__")), "no-such-command"]) assert.ok(unknown(run(`${name} ${c} x`)), `${name} ${c}`);
  }
});

test("the guard's reader sees a command added without a row", () => {
  const planted = commandsOf('export const COMMANDS: X = {\n  up: { options: [] },\n  "grow-forever": { options: [] },\n};\n');
  assert.deepEqual(planted, ["up", "grow-forever"]);
  assert.ok(unknown(run("agent-env grow-forever")));
});

test("another machine: sending trees and installing there are outward C, listing reads", () => {
  const outward = (c) => c.class === "C" && c.effects.some((e) => e.outward);
  assert.ok(outward(run("agent-env up --for 4h --machine box")));
  assert.ok(outward(run("agent-environment plan --machine=box")));
  assert.ok(outward(run("agent-env machine install box")));
  assert.equal(run("agent-env machine uninstall box --data").class, "C");
  assert.equal(run("agent-env machine list").class, "A");
  assert.equal(run("agent-env status --machine box").class, "A");
});

test("reset on another machine keeps its delete effect", () => {
  const c = run("agent-env reset shop.main --machine box");
  assert.equal(c.class, "C");
  assert.ok(c.effects.some((e) => e.verb === "delete"));
});
