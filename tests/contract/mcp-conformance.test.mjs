// Every MCP server of this repository against docs/contracts/mcp.md: handshake,
// tools/list, names, annotations against the tool register's tiers, the answer
// shape, stdout carrying only JSON-RPC, no network, and the budgets. The verb
// list, the tool register, the protocol list and the budgets are read from the
// contract page itself, so the page and the test cannot drift apart.
//
//   CONTRACT_MODULE=agent-nexus node --test tests/contract/mcp-conformance.test.mjs
//
// Without CONTRACT_MODULE both products are asked. Needs both builds first.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
const DOC = fs.readFileSync(path.join(ROOT, "docs", "contracts", "mcp.md"), "utf8");
const GUARD = path.join(HERE, "privacy-guard.mjs");
const FIXTURE = path.join(HERE, "fixtures", "mcp-fixture-server.mjs");
const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
const NAME = /^[a-z][a-z0-9]*_[a-z][a-z0-9]*$/;

// ---- what the contract page says ------------------------------------------------

function section(heading) {
  const from = DOC.indexOf(`\n${heading}`);
  assert.ok(from >= 0, `docs/contracts/mcp.md has no "${heading}"`);
  const rest = DOC.slice(from + heading.length + 1);
  const to = rest.search(/\n#{2,3} /);
  return to < 0 ? rest : rest.slice(0, to);
}

const VERBS = new Set([...(/^Verbs \*\(read by the test\)\*: (.+)$/m.exec(DOC)?.[1] ?? "").matchAll(/`([a-z]+)`/g)].map((m) => m[1]));
const REGISTER = new Map(
  [...section("### Tool register").matchAll(/^\| `([a-z0-9_]+)` \| (0|1|2|3|never) \|/gm)].map((m) => [m[1], m[2] === "never" ? "never" : Number(m[2])]),
);
const PROTOCOLS = [...section("## Protocol versions").matchAll(/`(\d{4}-\d{2}-\d{2})`/g)].map((m) => m[1]);
const budget = (label) => {
  const m = new RegExp(`^\\| ${label} \\| ≤ ([\\d,]+)`, "m").exec(section("## Budgets"));
  assert.ok(m, `the Budgets table has no "${label}" row`);
  return Number(m[1].replaceAll(",", ""));
};
const MAX_TOOLS = budget("Main tools per group");
const MAX_LIST_BYTES = budget("`tools/list` result");
const MAX_INSTRUCTIONS = budget("`initialize` instructions");

test("the contract page gives the test what it reads", () => {
  assert.ok(VERBS.size >= 10 && VERBS.has("get") && VERBS.has("decide"), [...VERBS].join(" "));
  assert.ok(REGISTER.size >= 8, [...REGISTER.keys()].join(" "));
  assert.ok([...REGISTER.values()].includes("never"));
  for (const name of REGISTER.keys()) assert.match(name, NAME, `register row ${name}`);
  assert.ok(PROTOCOLS.length >= 1, "no protocol version listed");
  assert.deepEqual([MAX_TOOLS > 0, MAX_LIST_BYTES > 0, MAX_INSTRUCTIONS > 0], [true, true, true]);
});

// ---- talking to a server ----------------------------------------------------------

/** Runs one stdio session: writes `lines`, closes stdin, returns what came back. */
function session(spawn, lines) {
  const r = spawn(lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
  const raw = r.stdout.split("\n").filter((l) => l.trim());
  const answers = [];
  const stray = [];
  for (const line of raw) {
    try {
      const msg = JSON.parse(line);
      if (msg?.jsonrpc === "2.0") answers.push(msg);
      else stray.push(line);
    } catch {
      stray.push(line);
    }
  }
  return { status: r.status, stderr: r.stderr, answers, stray, byId: (id) => answers.find((a) => a.id === id) };
}

const init = (id, protocolVersion) => ({ jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion, capabilities: {}, clientInfo: { name: "conformance", version: "1" } } });
const INITIALIZED = { jsonrpc: "2.0", method: "notifications/initialized" };

/** Every way `spawn`'s server breaks the contract, as sentences; [] when it keeps it. */
function audit(spawn) {
  const problems = [];
  const facts = {};
  const a = session(spawn, [init(1, "2025-06-18"), INITIALIZED, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { jsonrpc: "2.0", id: 3, method: "no/such" }, "not json"]);
  if (a.status !== 0) problems.push(`exited ${a.status}: ${a.stderr.slice(0, 300)}`);
  for (const line of a.stray) problems.push(`stdout carries a non-JSON-RPC line: ${line.slice(0, 120)}`);

  const hello = a.byId(1)?.result;
  if (!hello) return [...problems, "no initialize answer"];
  if (typeof hello.serverInfo?.name !== "string" || typeof hello.serverInfo?.version !== "string") problems.push("initialize: serverInfo needs name and version");
  if (hello.protocolVersion !== "2025-06-18") problems.push(`initialize: asked 2025-06-18, got ${hello.protocolVersion}`);
  if (hello.instructions !== undefined && Buffer.byteLength(hello.instructions) > MAX_INSTRUCTIONS)
    problems.push(`initialize: instructions are ${Buffer.byteLength(hello.instructions)} bytes, budget ${MAX_INSTRUCTIONS}`);
  if (a.byId(3)?.error?.code !== -32601) problems.push("an unknown method is not answered -32601");
  if (!a.answers.some((m) => m.id === null && m.error?.code === -32700)) problems.push("an unparseable line is not answered -32700");

  const listed = a.byId(2)?.result?.tools;
  if (!Array.isArray(listed)) return [...problems, "tools/list: no tools array"];
  const listBytes = Buffer.byteLength(JSON.stringify(a.byId(2).result));
  facts.tools = listed.map((t) => t.name);
  facts.listBytes = listBytes;
  facts.instructionsBytes = Buffer.byteLength(hello.instructions ?? "");
  if (listBytes > MAX_LIST_BYTES) problems.push(`tools/list: ${listBytes} bytes, budget ${MAX_LIST_BYTES}`);
  if (listed.length > MAX_TOOLS) problems.push(`tools/list: ${listed.length} tools in one group, budget ${MAX_TOOLS}`);

  for (const t of listed) {
    const name = String(t.name);
    if (!NAME.test(name)) {
      problems.push(`${name}: not <area>_<verb>`);
    } else if (!VERBS.has(name.split("_")[1])) {
      problems.push(`${name}: "${name.split("_")[1]}" is not in the contract's verb list`);
    }
    const tier = REGISTER.get(name);
    if (tier === undefined) problems.push(`${name}: no row in the tool register`);
    if (tier === "never") problems.push(`${name}: a never-class tool is served`);
    const h = t.annotations ?? {};
    const missing = HINTS.filter((k) => typeof h[k] !== "boolean");
    if (missing.length) {
      problems.push(`${name}: missing annotation ${missing.join(", ")}`);
      continue;
    }
    if (h.readOnlyHint && (h.destructiveHint || !h.idempotentHint)) problems.push(`${name}: read-only but destructive or not idempotent`);
    if (typeof tier === "number") {
      if (tier === 0 && !h.readOnlyHint) problems.push(`${name}: tier 0 but not read-only`);
      if (tier <= 1 && h.destructiveHint) problems.push(`${name}: tier ${tier} but destructive`);
      if (tier <= 2 && h.openWorldHint) problems.push(`${name}: tier ${tier} but open-world`);
    }
  }

  // An unknown requested version gets one the contract lists; every tier-0 tool answers in the agreed shape.
  const reads = listed.filter((t) => REGISTER.get(t.name) === 0).map((t) => t.name);
  const b = session(spawn, [init(1, "1999-01-01"), INITIALIZED, ...reads.map((name, i) => ({ jsonrpc: "2.0", id: 10 + i, method: "tools/call", params: { name, arguments: {} } }))]);
  for (const line of b.stray) problems.push(`stdout carries a non-JSON-RPC line: ${line.slice(0, 120)}`);
  const v = b.byId(1)?.result?.protocolVersion;
  if (!PROTOCOLS.includes(v)) problems.push(`initialize: an unknown version is answered ${v}, not one of ${PROTOCOLS.join(", ")}`);
  reads.forEach((name, i) => {
    const r = b.byId(10 + i)?.result;
    const shaped =
      r &&
      typeof r.isError === "boolean" &&
      Array.isArray(r.content) &&
      r.content.length === 1 &&
      r.content[0].type === "text" &&
      typeof r.content[0].text === "string" &&
      (r.isError || (r.structuredContent !== null && typeof r.structuredContent === "object" && !Array.isArray(r.structuredContent)));
    if (!shaped) problems.push(`${name}: tools/call answer is not { content: [one text], structuredContent: object, isError }`);
  });
  return Object.assign(problems, { facts });
}

// ---- the planted faults turn it red ------------------------------------------------

const fixture = (fault) => (input) => spawnSync(process.execPath, [FIXTURE, fault], { input, encoding: "utf8", timeout: 15_000 });

test("the check passes a server that keeps the contract", () => {
  assert.deepEqual([...audit(fixture("ok"))], []);
});

for (const [fault, expected] of [
  ["missing-hint", /limits_get: missing annotation destructiveHint, idempotentHint/],
  ["ro-destructive", /limits_get: read-only but destructive/],
  ["bad-name", /getLimits: not <area>_<verb>/],
  ["stray-stdout", /stdout carries a non-JSON-RPC line: fixture: booted/],
]) {
  test(`the check fails a planted fault: ${fault}`, () => {
    const problems = audit(fixture(fault));
    assert.ok(problems.some((p) => expected.test(p)), problems.join("\n") || "no problem found");
  });
}

// ---- the product servers -----------------------------------------------------------

const MODULES = process.env.CONTRACT_MODULE ? [process.env.CONTRACT_MODULE] : ["agent-switch", "agent-nexus"];

for (const module of MODULES) {
  const dir = path.join(ROOT, "apps", module);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const bin = path.join(dir, pkg.bin[module]);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-conformance-"));
  const netLog = path.join(home, "network.log");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CODEX|ANTIGRAVITY|EVENT4U|AGENT_SWITCH|NODE_OPTIONS)/.test(k))),
    HOME: home,
    USERPROFILE: home,
    AGENT_SWITCH_HOME: path.join(home, ".agent-switch"),
    NODE_OPTIONS: `--import=${pathToFileURL(GUARD).href}`,
    PRIVACY_NET_LOG: netLog,
  };
  const spawn = (input) => spawnSync(process.execPath, [bin, "mcp", "serve"], { env, input, encoding: "utf8", timeout: 30_000 });

  test(`${module}: mcp serve keeps docs/contracts/mcp.md`, () => {
    assert.ok(fs.existsSync(bin), `${bin} is not built`);
    const problems = audit(spawn);
    assert.deepEqual([...problems], []);
    assert.ok(problems.facts.tools.length > 0, "the link is on in a fresh state, so tools are offered");
    const net = fs.existsSync(netLog) ? fs.readFileSync(netLog, "utf8").split("\n").filter(Boolean) : [];
    assert.deepEqual(net, [], "mcp serve opened no network connection");
  });
}

test("agent-config: mcp server", (t) => {
  const bundle = path.join(ROOT, "apps", "agent-config", "dist", "mcp", "server.mjs");
  // Its server runs only under its own install (tsx, @modelcontextprotocol/sdk) or as the built bundle,
  // and the platform workspace has neither; changing it waits for its writer freeze.
  t.skip(
    fs.existsSync(bundle)
      ? "after the writer freeze, OQ-S8: agent-config's tool names deviate (docs/contracts/mcp.md § Known deviations)"
      : "after the writer freeze, OQ-S8: agent-config's server needs its own install or dist/mcp/server.mjs, absent in this workspace",
  );
});
