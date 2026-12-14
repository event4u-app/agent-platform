// Roadmap 5.1 and 5.4: `mcp serve`, the CLI behind an agent's door; and the
// read-only door a reviewer gets.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";

import { main } from "../src/cli.js";
import { createHandler, foreign } from "../src/mcp.js";
import { CLI, cli, deps, type Fixture, fixture, MANIFEST, type RunOpts, SECRET, START, tempDir } from "./helpers.js";

function server(f: Fixture, o: RunOpts & { readOnly?: boolean } = {}) {
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home, HOME: f.root, ...(o.env ?? {}) };
  const handle = createHandler({ env, version: "0.0.0-test", deps: deps(f, { ...o, env }), readOnly: o.readOnly ?? false, run: main });
  let id = 0;
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<any> => (await handle({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }))?.result;
  const list = async (): Promise<string[]> => ((await handle({ jsonrpc: "2.0", id: ++id, method: "tools/list" }))?.result as any).tools.map((t: any) => t.name);
  return { handle, call, list };
}

const text = (r: any): string => r.content[0].text;

test("initialize and tools/list: eleven tools, every hint set, the server's name", async (t) => {
  const f = fixture(t);
  const s = server(f);
  const hello = (await s.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } }))?.result as any;
  assert.equal(hello.serverInfo.name, "agent-environment");
  assert.equal(hello.protocolVersion, "2025-06-18");
  assert.ok(Buffer.byteLength(hello.instructions) <= 1024);
  const tools = ((await s.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }))?.result as any).tools;
  assert.deepEqual(
    tools.map((x: any) => x.name),
    ["environment_plan", "environment_status", "url_get", "logs_read", "actions_list", "environment_start", "environment_stop", "environment_toggle", "environment_repair", "environment_run", "lifetime_extend"],
  );
  for (const x of tools) for (const h of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) assert.equal(typeof x.annotations[h], "boolean", `${x.name} ${h}`);
  assert.ok(!tools.some((x: any) => /share|remove|never|reset/.test(x.name)), "no share, no removal, no never");
  assert.equal(await s.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.equal(((await s.handle({ jsonrpc: "2.0", id: 3, method: "nope" })) as any).error.code, -32601);
});

test("an agent starts, reads, extends once and stops its own folder's environment", async (t) => {
  const f = fixture(t);
  const spawned: string[][] = [];
  const clock = { t: START };
  const s = server(f, { spawned, clock });
  const plan = await s.call("environment_plan");
  assert.equal(plan.isError, false, text(plan));
  assert.equal(plan.structuredContent.plan.id, "shop.main");
  const start = await s.call("environment_start", { for: "2h" });
  assert.equal(start.isError, false, text(start));
  assert.equal(start.structuredContent.event, "accepted");
  assert.equal(start.structuredContent.env, "shop.main");
  assert.deepEqual(spawned.map((a) => a[0]), ["__supervise", "__op"], "the operation runs detached; the supervisor watches it");
  // The detached worker, run here in its place.
  assert.equal((await cli(f, ["__op", start.structuredContent.op], { clock })).code, 0);
  const st = await s.call("environment_status", { env: "shop.main" });
  assert.equal(st.structuredContent.environment.state, "ready");
  assert.deepEqual(st.structuredContent.warnings, []);
  assert.equal((await s.call("url_get")).structuredContent.url, "http://127.0.0.1:47100/");
  const ext = await s.call("lifetime_extend", { by: "1h" });
  assert.equal(ext.isError, false, text(ext));
  assert.equal(ext.structuredContent.clocks.lifetime.deadline, new Date(START + 3 * 3_600_000).toISOString());
  const again = await s.call("lifetime_extend", { by: "1h" });
  assert.equal(again.isError, true);
  assert.match(text(again), /extends a lifetime once/);
  const stop = await s.call("environment_stop");
  assert.equal(stop.isError, false, text(stop));
  assert.equal(stop.structuredContent.state, "stopped");
});

test("over MCP never is refused, whatever the process looks like, and no argument reaches another tree", async (t) => {
  const f = fixture(t);
  const s = server(f, { tty: true });
  const never = await s.call("environment_start", { for: "never" });
  assert.equal(never.isError, true);
  assert.match(text(never), /never is a person's act; this call came through the MCP server/);
  const other = await s.call("environment_stop", { env: "shop.other" });
  assert.equal(other.isError, true);
  assert.match(text(other), /takes no argument "env": it acts only on the environment of the folder this server runs in/);
  const flag = await s.call("environment_plan", { tree: "--manifest=/etc/x" });
  assert.equal(flag.isError, true, "an argument never turns into an option");
  assert.equal((await s.call("lifetime_extend", {})).isError, true);
});

test("environment_repair runs repair <env> <service> on the folder's environment; an unknown part is refused", async (t) => {
  const f = fixture(t);
  f.engine.probeFails.add("web");
  assert.equal((await cli(f, ["up"])).code, 1, "degraded: the link from web is broken");
  f.engine.probeFails.clear();
  const s = server(f, { env: { CLAUDECODE: "1" } });
  const r = await s.call("environment_repair", { service: "web" });
  assert.equal(r.isError, false, text(r));
  const j = JSON.parse(text(r));
  assert.deepEqual([j.id, j.service, j.recreated, j.state], ["shop.main", "web", ["web"], "ready"]);
  const unknown = await s.call("environment_repair", { service: "nope" });
  assert.equal(unknown.isError, true);
  assert.match(text(unknown), /runs no part nope/);
  assert.equal((await s.call("environment_repair", {})).isError, true, "the part is required");
  assert.equal((await server(f, { readOnly: true }).call("environment_repair", { service: "web" })).isError, true, "a reviewer does not repair");
});

test("environment_toggle runs switch <env> <name> <value> on the folder's environment; an unknown value is refused", async (t) => {
  const f = fixture(t, `${MANIFEST}switches:\n  flags: { off: { api: { FEATURE: "0" } }, on: { api: { FEATURE: "1" } } }\n`);
  assert.equal((await cli(f, ["up"])).code, 0);
  const s = server(f, { env: { CLAUDECODE: "1" } });
  const r = await s.call("environment_toggle", { name: "flags", value: "on" });
  assert.equal(r.isError, false, text(r));
  const j = JSON.parse(text(r));
  assert.deepEqual([j.id, j.switch, j.was, j.value], ["shop.main", "flags", "off", "on"]);
  assert.equal((await cli(f, ["status", "shop.main", "--json"])).json().environment.switches.flags, "on");
  const bad = await s.call("environment_toggle", { name: "flags", value: "maybe" });
  assert.equal(bad.isError, true);
  assert.match(text(bad), /value is one of on, off, shared, own, built, watch/);
  const unknown = await s.call("environment_toggle", { name: "nope", value: "on" });
  assert.equal(unknown.isError, true, "the CLI's refusal comes back as isError");
});

test("logs_read: container output is foreign, masked and capped, newest lines kept", async (t) => {
  const f = fixture(t);
  await cli(f, ["up"]);
  const r = await server(f).call("logs_read", { service: "web", tail: 10 });
  assert.equal(r.isError, false, text(r));
  assert.deepEqual(r.structuredContent.logs, { foreign: true, source: "environment:shop.main/web", text: "web-1  | GET / 200\n", truncated: false });
  const long = foreign(`${"old line\n".repeat(1000)}newest ${SECRET}\n`, "environment:x");
  assert.equal(long.truncated, true);
  assert.ok(long.text.length <= 4000);
  assert.match(long.text, /newest /);
  assert.ok(!long.text.includes(SECRET), "a credential is masked before the cut");
  assert.equal((await server(f).call("logs_read", { tail: 0 })).isError, true);
});

test("the read-only door (a reviewer): five reads, no acting tool, and a read sweeps nothing", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  await cli(f, ["up", "--for", "1h"], { clock });
  clock.t += 2 * 3_600_000;
  const s = server(f, { readOnly: true, clock });
  assert.deepEqual(await s.list(), ["environment_plan", "environment_status", "url_get", "logs_read", "actions_list"]);
  const before = f.engine.calls.length;
  const st = await s.call("environment_status");
  assert.equal(st.structuredContent.environments[0].state, "ready", "past its lifetime, yet the read stopped nothing");
  assert.equal((await s.call("url_get", { env: "shop.main" })).structuredContent.url, "http://127.0.0.1:47100/");
  assert.equal((await s.call("logs_read", { env: "shop.main" })).isError, false);
  assert.equal(f.engine.calls.filter((c) => c.args.includes("stop")).length, 0);
  assert.ok(f.engine.calls.slice(before).every((c) => c.args.includes("logs")), "only the logs were read from the engine");
  const stop = await s.call("environment_stop");
  assert.equal(stop.isError, true);
  assert.match(text(stop), /--read-only and starts or changes nothing/);
  const hello = (await s.handle({ jsonrpc: "2.0", id: 9, method: "initialize", params: {} }))?.result as any;
  assert.match(hello.instructions, /read-only/);
  // The same from the command line: --read-only skips the sweep.
  assert.equal((await cli(f, ["url", "--read-only", "--json"], { clock })).json().state, "ready");
  assert.equal((await cli(f, ["status", "--json"], { clock })).json().environments[0].state, "stopped", "without it the sweep runs as always");
});

test("mcp serve over stdio answers only JSON-RPC on stdout; mcp without serve is a usage error", (t) => {
  const home = path.join(tempDir(t), "home");
  const input = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "environment_status", arguments: {} } },
  ]
    .map((m) => JSON.stringify(m))
    .join("\n");
  const r = spawnSync(process.execPath, [CLI, "mcp", "serve", "--read-only"], { input: `${input}\nnot json\n`, env: { ...process.env, EVENT4U_ENVIRONMENT_HOME: home }, cwd: path.dirname(home), encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.id), [1, 2, null]);
  assert.deepEqual(lines[1].result.structuredContent, { environments: [], warnings: [], capabilities: ["removal-claim"] });
  assert.equal(lines[2].error.code, -32700);
  const bad = spawnSync(process.execPath, [CLI, "mcp", "start"], { env: { ...process.env, EVENT4U_ENVIRONMENT_HOME: home }, encoding: "utf8" });
  assert.equal(bad.status, 2);
});
