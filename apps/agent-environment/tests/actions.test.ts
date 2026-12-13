// Roadmap road-to-environments-that-leave-the-project-untouched 3.1: named actions.
// `run <env> <action>` runs a declared command in the environment's containers
// through its own Compose project and overlay; nothing is written into the tree.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { main } from "../src/cli.js";
import { parseManifest } from "../src/manifest.js";
import { createHandler } from "../src/mcp.js";
import { cli, deps, type Fixture, fixture, MANIFEST, type RunOpts } from "./helpers.js";

const ACTIONS = `actions:
  test: { service: api, command: [vendor/bin/phpunit, --colors=never], description: Runs the test suite }
  migrate: { service: api, command: "php artisan migrate --force", mode: run }
`;

const parse = (extra: string) => parseManifest(`${MANIFEST}${extra}`, "/w/shop/agent-environment.yml");

/** Every file below `dir` with its content, so a run can be shown to change nothing there. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const p = path.join(e.parentPath, e.name);
    out[path.relative(dir, p)] = fs.readFileSync(p, "utf8");
  }
  return out;
}

const composeOf = (f: Fixture) => f.engine.calls.map((c) => c.args).filter((a) => a[0] === "compose" && a.includes("-p"));

test("manifest: actions parse with their service, command (list or one line), mode and description; logs and shell are built in", () => {
  const m = parse(ACTIONS);
  assert.deepEqual(m.actions.test, { service: "api", command: ["vendor/bin/phpunit", "--colors=never"], mode: "exec", description: "Runs the test suite" });
  assert.deepEqual(m.actions.migrate, { service: "api", command: ["php", "artisan", "migrate", "--force"], mode: "run", description: null });
  assert.deepEqual(parse("").actions, {}, "no actions key: no declared actions");
  // shell may be declared with only a service (its command defaults to sh) or a command.
  assert.deepEqual(parse("actions:\n  shell: { service: api, command: bash }\n").actions.shell, { service: "api", command: ["bash"], mode: "exec", description: null });
  assert.deepEqual(parse("actions:\n  shell: { service: api }\n").actions.shell?.command, ["sh"]);
});

test("manifest: an unknown key, a bad name and a bad shape are refused with the key that is wrong", () => {
  const bad: [string, RegExp][] = [
    ["actions:\n  test: { service: api, command: [x], shell: true }\n", /actions\.test: unknown key "shell"/],
    ["actions:\n  Test: { service: api, command: [x] }\n", /"Test" is no action name/],
    ["actions:\n  shop.main: { service: api, command: [x] }\n", /"shop\.main" is no action name/],
    ["actions:\n  test: { command: [x] }\n", /actions\.test\.service: expected a text value/],
    ["actions:\n  test: { service: api }\n", /actions\.test\.command: name the command/],
    ["actions:\n  test: { service: api, command: [] }\n", /actions\.test\.command: name the command/],
    ["actions:\n  test: { service: api, command: [x], mode: detached }\n", /actions\.test\.mode: exec .* or run/],
    ["actions:\n  shell: { service: api, mode: run }\n", /actions\.shell\.mode: a shell opens in the running container/],
    ["actions:\n  test: { service: api, command: [x], description: \"a\\nb\" }\n", /actions\.test\.description: one line/],
    ["actions: [test]\n", /actions: expected a mapping/],
    ["actions:\n  test: [x]\n", /actions\.test: expected a mapping/],
  ];
  for (const [extra, re] of bad) assert.throws(() => parse(extra), re, extra);
});

test("run <env> test: compose exec -T in the declared service, through the environment's own project and overlay; the exit code comes back", async (t) => {
  const f = fixture(t, `${MANIFEST}${ACTIONS}`);
  assert.equal((await cli(f, ["up"])).code, 0);
  const before = snapshot(f.main);
  f.engine.calls = [];
  f.engine.actionAnswer = { code: 0, stdout: "OK (12 tests)\n", stderr: "" };
  const r = await cli(f, ["run", "shop.main", "test"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, "OK (12 tests)\n");
  const run = composeOf(f).find((a) => a.includes("exec")) as string[];
  const overlay = run[run.indexOf("-f") + 1] as string;
  assert.equal(run[run.indexOf("-p") + 1], "ae-shop-0");
  assert.ok(overlay.startsWith(f.home), "the overlay is the environment's, in the home");
  assert.deepEqual(run.slice(run.indexOf("exec")), ["exec", "-T", "api", "vendor/bin/phpunit", "--colors=never"]);
  assert.deepEqual(snapshot(f.main), before, "nothing in the tree changed");

  f.engine.actionAnswer = { code: 3, stdout: "FAILURES!\n", stderr: "1 failed\n" };
  const failed = await cli(f, ["run", "test"]);
  assert.equal(failed.code, 3, "the action's own exit code, from this folder's environment");
  assert.equal(failed.stderr, "1 failed\n");
  const j = await cli(f, ["run", "shop.main", "test", "--json"]);
  assert.equal(j.code, 3);
  assert.deepEqual(
    { ...j.json(), contract: undefined },
    { contract: undefined, env: "shop.main", action: "test", service: "api", command: ["vendor/bin/phpunit", "--colors=never"], mode: "exec", exit: 3, output: { foreign: true, source: "environment:shop.main/api", text: "FAILURES!\n1 failed\n", truncated: false } },
  );
});

test("a run action starts a one-off container; logs and shell are built in; a service only for those two", async (t) => {
  const f = fixture(t, `${MANIFEST}${ACTIONS}`);
  await cli(f, ["up"]);
  f.engine.calls = [];
  assert.equal((await cli(f, ["run", "migrate"])).code, 0);
  const migrate = composeOf(f).find((a) => a.includes("run")) as string[];
  assert.deepEqual(migrate.slice(migrate.indexOf("run")), ["run", "--rm", "--no-deps", "-T", "api", "php", "artisan", "migrate", "--force"]);

  const logs = await cli(f, ["run", "shop.main", "logs", "web", "--tail", "5", "--json"]);
  assert.equal(logs.code, 0, logs.stderr);
  assert.equal(logs.json().output.text, "web-1  | GET / 200\n");
  const call = composeOf(f).find((a) => a.includes("logs")) as string[];
  assert.deepEqual(call.slice(call.indexOf("logs")), ["logs", "--no-color", "--tail", "5", "web"]);

  assert.equal((await cli(f, ["run", "test", "web"])).code, 2, "a declared action runs where the manifest says");
  assert.match((await cli(f, ["run", "test", "--tail", "5"])).stderr, /--tail goes with the logs action alone/);
  const unknown = await cli(f, ["run", "deploy"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /has no action "deploy"; it has test, migrate, logs, shell/);
  assert.match((await cli(f, ["run", "logs", "nope"])).stderr, /starts no service "nope"/);
});

test("shell needs a terminal: refused with --json and without one, attached at one (default service: the browser's entry)", async (t) => {
  const f = fixture(t, `${MANIFEST}${ACTIONS}`);
  await cli(f, ["up"]);
  const json = await cli(f, ["run", "shell", "--json"]);
  assert.equal(json.code, 2);
  assert.match(json.json().error.message, /shell is interactive and needs a terminal/);
  assert.equal((await cli(f, ["run", "shell"])).code, 2, "no terminal");
  assert.equal(f.engine.attached.length, 0);
  f.engine.attachCode = 130;
  assert.equal((await cli(f, ["run", "shell", "api"], { tty: true })).code, 130, "the shell's own exit code");
  assert.equal((await cli(f, ["run", "shell"], { tty: true })).code, 130);
  const [api, web] = f.engine.attached as [string[], string[]];
  assert.deepEqual(api.slice(api.indexOf("exec")), ["exec", "api", "sh"]);
  assert.deepEqual(web.slice(web.indexOf("exec")), ["exec", "web", "sh"]);
  // A person at a terminal follows a declared action as it runs.
  f.engine.attachCode = 0;
  assert.equal((await cli(f, ["run", "test"], { tty: true })).code, 0);
  assert.deepEqual(f.engine.attached[2]?.slice(-4), ["-T", "api", "vendor/bin/phpunit", "--colors=never"]);
});

test("run needs a running environment; actions reads the declared ones and the addresses without one", async (t) => {
  const f = fixture(t, `${MANIFEST}${ACTIONS}`);
  const before = await cli(f, ["actions", "--json"]);
  assert.equal(before.code, 0, before.stderr);
  assert.deepEqual([before.json().env, before.json().state, before.json().url], ["shop.main", "absent", null]);
  assert.deepEqual(
    before.json().actions.map((a: { name: string; builtIn: boolean; interactive: boolean }) => [a.name, a.builtIn, a.interactive]),
    [["test", false, false], ["migrate", false, false], ["logs", true, false], ["shell", true, true]],
  );
  assert.equal((await cli(f, ["run", "test"])).code, 1, "no environment yet");
  await cli(f, ["up"]);
  const human = await cli(f, ["actions", "shop.main"]);
  assert.match(human.stdout, /shop\.main {2}ready {2}http:\/\/127\.0\.0\.1:47100\//);
  assert.match(human.stdout, /test +api: vendor\/bin\/phpunit --colors=never {2}— Runs the test suite/);
  await cli(f, ["stop"]);
  const stopped = await cli(f, ["run", "test"]);
  assert.equal(stopped.code, 2);
  assert.match(stopped.stderr, /does not run \(state stopped\); start it first: agent-environment start shop\.main/);
});

function server(f: Fixture, o: RunOpts & { readOnly?: boolean } = {}) {
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home, HOME: f.root };
  const handle = createHandler({ env, version: "0.0.0-test", deps: deps(f, { ...o, env }), readOnly: o.readOnly ?? false, run: main });
  let id = 0;
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<any> => (await handle({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }))?.result;
  const list = async (): Promise<string[]> => ((await handle({ jsonrpc: "2.0", id: ++id, method: "tools/list" }))?.result as any).tools.map((t: any) => t.name);
  return { call, list };
}

test("MCP: environment_howto reads the actions and addresses; environment_run runs one in the folder's environment, never a shell", async (t) => {
  const f = fixture(t, `${MANIFEST}${ACTIONS}`);
  await cli(f, ["up"]);
  const s = server(f);
  const tools = await s.list();
  assert.ok(tools.includes("environment_howto") && tools.includes("environment_run"));
  const howto = await s.call("environment_howto");
  assert.equal(howto.isError, false, howto.content[0].text);
  assert.equal(howto.structuredContent.url, "http://127.0.0.1:47100/");
  assert.deepEqual(howto.structuredContent.actions.map((a: { name: string }) => a.name), ["test", "migrate", "logs", "shell"]);

  f.engine.actionAnswer = { code: 1, stdout: "FAILURES!\n", stderr: "" };
  const run = await s.call("environment_run", { action: "test" });
  assert.equal(run.isError, false, "a failing test is a result, not a refusal");
  assert.equal(run.structuredContent.exit, 1);
  assert.deepEqual(run.structuredContent.output, { foreign: true, source: "environment:shop.main/api", text: "FAILURES!\n", truncated: false });

  const shell = await s.call("environment_run", { action: "shell" });
  assert.equal(shell.isError, true);
  assert.match(shell.content[0].text, /shell is interactive: it needs a person's terminal .* not offered over MCP/);
  assert.equal(f.engine.attached.length, 0);
  const other = await s.call("environment_run", { action: "test", env: "shop.other" });
  assert.equal(other.isError, true);
  assert.match(other.content[0].text, /takes no argument "env"/);
  assert.equal((await s.call("environment_run", {})).isError, true, "an action is needed");
  assert.equal((await s.call("environment_run", { action: "deploy" })).isError, true, "an unknown action is the CLI's refusal");
});

test("MCP read-only: environment_howto is served, environment_run is not", async (t) => {
  const f = fixture(t, `${MANIFEST}${ACTIONS}`);
  await cli(f, ["up"]);
  const s = server(f, { readOnly: true });
  const tools = await s.list();
  assert.ok(tools.includes("environment_howto"));
  assert.ok(!tools.includes("environment_run"));
  f.engine.calls = [];
  assert.equal((await s.call("environment_howto", { env: "shop.main" })).isError, false);
  assert.equal(f.engine.calls.length, 0, "a howto asks the engine nothing");
  const run = await s.call("environment_run", { action: "test" });
  assert.equal(run.isError, true);
  assert.match(run.content[0].text, /--read-only and starts or changes nothing/);
});
