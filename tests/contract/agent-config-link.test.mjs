// What another tool (agent-config) relies on, asked of the built CLI of each
// product: its command (`agent-switch` or `agent-nexus`, owner decision O7), link
// contract 1, the calls it spawns and the MCP server it registers under that
// command. Apart from the command both products answer alike.
//
//   CONTRACT_MODULE=agent-switch node --test tests/contract/*.test.mjs
//
// Without CONTRACT_MODULE every module is asked. Needs `npm run build` first.
// With CONTRACT_INSTALL=<package dir> the one named module is asked as installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const APPS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "apps");
const MODULES = process.env.CONTRACT_MODULE ? [process.env.CONTRACT_MODULE] : ["agent-switch", "agent-nexus"];
const TOOLS = ["limits_get", "link_status", "session_whoami", "switch_decide", "switch_list", "switch_request", "switch_status"];

for (const module of MODULES) {
  const dir = process.env.CONTRACT_INSTALL ?? path.join(APPS, module);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  // Each product's command is its module name; the link status says which.
  const command = module;
  const bin = path.join(dir, pkg.bin[command] ?? "missing");

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "contract-"));
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CODEX|ANTIGRAVITY|EVENT4U|AGENT_SWITCH)/.test(k))),
    HOME: home,
    USERPROFILE: home,
    AGENT_SWITCH_HOME: path.join(home, ".agent-switch"),
  };
  const run = (args, input) => spawnSync(process.execPath, [bin, ...args], { env, input, encoding: "utf8", timeout: 30_000 });
  const json = (args) => {
    const r = run(args);
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
    return JSON.parse(r.stdout);
  };

  test(`${module}: provides the ${command} command`, () => {
    assert.ok(pkg.bin[command], `package.json bin has no ${command} entry`);
    assert.ok(fs.existsSync(bin), `${bin} is not built`);
  });

  test(`${module}: link status names contract 1 and the MCP command; the link ships off and a person turns it on`, () => {
    // Arena 2026-12-12: "Let agent-config connect" ships off; `link on` is the way in, `link off` the way out.
    assert.equal(json(["link", "status", "--json"]).enabled, false);
    assert.equal(run(["link", "on"]).status, 0);
    const status = json(["link", "status", "--json"]);
    assert.equal(status.contract, 1);
    assert.equal(status.enabled, true);
    assert.equal(typeof status.version, "string");
    assert.deepEqual(status.mcp, { command, args: ["mcp", "serve"] });
  });

  test(`${module}: the CLI fallback calls answer with the agreed shapes`, () => {
    const limits = json(["limits", "--json"]);
    assert.equal(limits.v, 1);
    assert.ok(Array.isArray(limits.accounts));
    assert.deepEqual(json(["switch", "list", "--json"]), []);
    assert.deepEqual(json(["switch", "list", "--all", "--json"]), []);
    json(["list", "--json"]);
  });

  test(`${module}: an unknown switch request is an error, not an answer`, () => {
    assert.notEqual(run(["switch", "show", "0000000000000000", "--json"]).status, 0);
  });

  test(`${module}: dir --provider --json is accepted`, () => {
    const r = run(["dir", "--provider", "claude", "--json"]);
    // No account exists in the empty state: either a JSON answer or a refusal
    // that is not a usage error.
    assert.doesNotMatch(r.stderr, /unknown (command|flag)|usage:/i);
  });

  test(`${module}: mcp serve offers the contract's tools`, () => {
    const input = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "contract", version: "1" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ];
    const r = run(["mcp", "serve"], input.map((m) => JSON.stringify(m)).join("\n") + "\n");
    const answers = r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const tools = answers.find((a) => a.id === 2)?.result?.tools ?? [];
    // The contract's tools, exactly; a product may add read-only tools of its own (Nexus: `ship_plan`, ADR-012 decision 10).
    assert.deepEqual(tools.filter((t) => TOOLS.includes(t.name)).map((t) => t.name).sort(), TOOLS);
    const extra = tools.filter((t) => !TOOLS.includes(t.name));
    assert.deepEqual(extra.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name), [], "an added tool is read-only");
  });
}
