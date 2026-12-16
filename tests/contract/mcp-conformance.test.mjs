// Every MCP server of this repository against docs/contracts/mcp.md: handshake,
// tools/list, names, annotations against the tool register's tiers, the answer
// shape, stdout carrying only JSON-RPC, no network, and the budgets. The verb
// list, the tool register, the protocol list and the budgets are read from the
// contract page itself, so the page and the test cannot drift apart.
//
//   CONTRACT_MODULE=agent-nexus node --test tests/contract/mcp-conformance.test.mjs
//
// Without CONTRACT_MODULE every product is asked. Needs their builds first.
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
const REGISTER_ROWS = [...section("### Tool register").matchAll(/^\| `([a-z0-9_]+)` \| (0|1|2|3|never) \| (`[a-z]+`|—) \|/gm)];
const REGISTER = new Map(REGISTER_ROWS.map((m) => [m[1], m[2] === "never" ? "never" : Number(m[2])]));
/** The group a served tool is counted in (§ Budgets: per group). */
const GROUP = new Map(REGISTER_ROWS.map((m) => [m[1], m[3].replaceAll("`", "")]));
const PROTOCOLS = [...section("## Protocol versions").matchAll(/`(\d{4}-\d{2}-\d{2})`/g)].map((m) => m[1]);
const budget = (label) => {
  const m = new RegExp(`^\\| ${label} \\| ≤ ([\\d,]+)`, "m").exec(section("## Budgets"));
  assert.ok(m, `the Budgets table has no "${label}" row`);
  return Number(m[1].replaceAll(",", ""));
};
const MAX_TOOLS = budget("Main tools per group");
const MAX_LIST_BYTES = budget("`tools/list` result");
const MAX_INSTRUCTIONS = budget("`initialize` instructions");
// § Caps and foreign text: one field, one answer.
const FIELD_CHARS = Number(/^- One foreign field holds at most ([\d,]+) characters/m.exec(DOC)?.[1].replaceAll(",", ""));
const ANSWER_BYTES = Number(/^- One answer holds at most (\d+) KiB of foreign text/m.exec(DOC)?.[1]) * 1024;

/** Every way the foreign fields in `value` break § Caps and foreign text, as sentences. */
function foreignProblems(name, value) {
  const problems = [];
  let bytes = 0;
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    // A known free-text field that is not marked foreign (a switch request's outcome.detail: child command output) is held to the field cap.
    if (v.outcome && typeof v.outcome === "object" && typeof v.outcome.detail === "string" && v.outcome.detail.length > FIELD_CHARS)
      problems.push(`${name}: outcome.detail holds ${v.outcome.detail.length} characters unmarked, cap ${FIELD_CHARS}`);
    if (v.foreign === true) {
      if (typeof v.source !== "string" || typeof v.text !== "string" || typeof v.truncated !== "boolean") problems.push(`${name}: a foreign field needs source, text and truncated`);
      else {
        if (v.text.length > FIELD_CHARS) problems.push(`${name}: a foreign field holds ${v.text.length} characters, cap ${FIELD_CHARS}`);
        bytes += Buffer.byteLength(v.text);
      }
      return;
    }
    Object.values(v).forEach(walk);
  };
  walk(value);
  if (bytes > ANSWER_BYTES) problems.push(`${name}: ${bytes} bytes of foreign text in one answer, cap ${ANSWER_BYTES}`);
  return problems;
}

test("the contract page gives the test what it reads", () => {
  assert.ok(VERBS.size >= 10 && VERBS.has("get") && VERBS.has("decide"), [...VERBS].join(" "));
  assert.ok(REGISTER.size >= 8, [...REGISTER.keys()].join(" "));
  for (const [name, tier] of REGISTER) if (tier !== "never") assert.notEqual(GROUP.get(name), "—", `register row ${name} names its group`);
  assert.ok([...REGISTER.values()].includes("never"));
  for (const name of REGISTER.keys()) assert.match(name, NAME, `register row ${name}`);
  assert.ok(PROTOCOLS.length >= 1, "no protocol version listed");
  assert.deepEqual([MAX_TOOLS > 0, MAX_LIST_BYTES > 0, MAX_INSTRUCTIONS > 0], [true, true, true]);
  assert.deepEqual([FIELD_CHARS, ANSWER_BYTES], [4000, 16384]);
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
const DISCOVER = { jsonrpc: "2.0", id: "discover", method: "server/discover", params: {} };

/** Every way `spawn`'s server breaks the contract, as sentences; [] when it keeps it. */
function audit(spawn) {
  const problems = [];
  const facts = {};
  // A host may probe with `server/discover` before `initialize` (§ Protocol versions); -32601 lets it fall back.
  const a = session(spawn, [DISCOVER, init(1, "2025-06-18"), INITIALIZED, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { jsonrpc: "2.0", id: 3, method: "no/such" }, "not json"]);
  if (a.status !== 0) problems.push(`exited ${a.status}: ${a.stderr.slice(0, 300)}`);
  for (const line of a.stray) problems.push(`stdout carries a non-JSON-RPC line: ${line.slice(0, 120)}`);

  const hello = a.byId(1)?.result;
  if (!hello) return [...problems, "no initialize answer"];
  if (typeof hello.serverInfo?.name !== "string" || typeof hello.serverInfo?.version !== "string") problems.push("initialize: serverInfo needs name and version");
  if (hello.protocolVersion !== "2025-06-18") problems.push(`initialize: asked 2025-06-18, got ${hello.protocolVersion}`);
  if (hello.instructions !== undefined && Buffer.byteLength(hello.instructions) > MAX_INSTRUCTIONS)
    problems.push(`initialize: instructions are ${Buffer.byteLength(hello.instructions)} bytes, budget ${MAX_INSTRUCTIONS}`);
  if (a.byId(3)?.error?.code !== -32601) problems.push("an unknown method is not answered -32601");
  if (a.byId("discover")?.error?.code !== -32601) problems.push("server/discover before initialize is not answered -32601");
  if (!a.answers.some((m) => m.id === null && m.error?.code === -32700)) problems.push("an unparseable line is not answered -32700");

  const listed = a.byId(2)?.result?.tools;
  if (!Array.isArray(listed)) return [...problems, "tools/list: no tools array"];
  const listBytes = Buffer.byteLength(JSON.stringify(a.byId(2).result));
  facts.tools = listed.map((t) => t.name);
  facts.listBytes = listBytes;
  facts.instructionsBytes = Buffer.byteLength(hello.instructions ?? "");
  if (listBytes > MAX_LIST_BYTES) problems.push(`tools/list: ${listBytes} bytes, budget ${MAX_LIST_BYTES}`);
  const perGroup = new Map();
  for (const t of listed) perGroup.set(GROUP.get(t.name) ?? "(no group)", (perGroup.get(GROUP.get(t.name) ?? "(no group)") ?? 0) + 1);
  for (const [g, n] of perGroup) if (n > MAX_TOOLS) problems.push(`tools/list: ${n} tools in group ${g}, budget ${MAX_TOOLS}`);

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
  if (v !== PROTOCOLS[0]) problems.push(`initialize: an unknown version is answered ${v}, not the newest listed (${PROTOCOLS[0]})`);
  // Every listed version is answered as asked.
  for (const asked of PROTOCOLS) {
    const c = session(spawn, [init(1, asked)]);
    if (c.status !== 0) problems.push(`initialize ${asked}: exited ${c.status}: ${c.stderr.slice(0, 300)}`);
    for (const line of c.stray) problems.push(`initialize ${asked}: stdout carries a non-JSON-RPC line: ${line.slice(0, 120)}`);
    const got = c.byId(1)?.result?.protocolVersion;
    if (got !== asked) problems.push(`initialize: asked ${asked}, got ${got}`);
  }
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
    else if (!r.isError) problems.push(...foreignProblems(name, r.structuredContent));
  });
  return Object.assign(problems, { facts });
}

/**
 * § Protocol versions: a wrong argument is a tool answer with `isError: true`, never a JSON-RPC error.
 * `tool` is called with `args` that its schema refuses.
 */
function wrongArgProblems(spawn, tool, args) {
  const s = session(spawn, [init(1, PROTOCOLS[0]), INITIALIZED, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } }]);
  const r = s.byId(2);
  if (r?.error) return [`${tool}: a wrong argument is answered as a protocol error (${r.error.code}), not isError`];
  if (r?.result?.isError !== true) return [`${tool}: a wrong argument is not answered isError: true`];
  return [];
}

// ---- the planted faults turn it red ------------------------------------------------

const fixture = (fault) => (input) => spawnSync(process.execPath, [FIXTURE, fault], { input, encoding: "utf8", timeout: 15_000 });

test("the check passes a server that keeps the contract", () => {
  assert.deepEqual([...audit(fixture("ok")), ...wrongArgProblems(fixture("ok"), "link_status", { id: 42 })], []);
});

for (const [fault, expected] of [
  ["missing-hint", /limits_get: missing annotation destructiveHint, idempotentHint/],
  ["ro-destructive", /limits_get: read-only but destructive/],
  ["bad-name", /getLimits: not <area>_<verb>/],
  ["stray-stdout", /stdout carries a non-JSON-RPC line: fixture: booted/],
  ["foreign-uncapped", /link_status: a foreign field holds 5000 characters, cap 4000/],
  ["too-many", /tools\/list: 13 tools in group link, budget 12/],
  ["detail-uncapped", /link_status: outcome.detail holds 5000 characters unmarked, cap 4000/],
  ["old-protocols", /initialize: asked 2025-11-25, got 2025-06-18/],
  ["discover-answered", /server\/discover before initialize is not answered -32601/],
  ["stray-on-newest", /initialize 2025-11-25: stdout carries a non-JSON-RPC line: fixture: newest/],
  ["wrong-arg-protocol-error", /link_status: a wrong argument is answered as a protocol error \(-32602\), not isError/],
]) {
  test(`the check fails a planted fault: ${fault}`, () => {
    const problems = [...audit(fixture(fault)), ...wrongArgProblems(fixture(fault), "link_status", { id: 42 })];
    assert.ok(problems.some((p) => expected.test(p)), problems.join("\n") || "no problem found");
  });
}

// ---- the product servers -----------------------------------------------------------

const SEEDED_ID = "11111111-2222-3333-4444-555555555555";
const SEEDED = `claude/work/${SEEDED_ID}`;

const MODULES = process.env.CONTRACT_MODULE ? [process.env.CONTRACT_MODULE] : ["agent-switch", "agent-nexus", "agent-space", "agent-environment"];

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
    // Agent Space: a temporary home, Git without the person's config.
    ...(module === "agent-space" ? { EVENT4U_SPACE_HOME: path.join(home, "space"), GIT_CONFIG_GLOBAL: path.join(home, "no-gitconfig"), GIT_CONFIG_NOSYSTEM: "1" } : {}),
    // Agent Environment: a temporary home, and no docker to reach (a read calls none).
    ...(module === "agent-environment" ? { EVENT4U_ENVIRONMENT_HOME: path.join(home, "environment"), EVENT4U_ENVIRONMENT_DOCKER: path.join(home, "no-docker") } : {}),
  };
  // Space reads by the folder it starts in: a temporary one that is no Git work tree, so it serves nothing.
  // Environment acts on the folder it starts in: a temporary one with no manifest.
  const cwd = module === "agent-space" || module === "agent-environment" ? home : undefined;
  const serve = (args) => (input) => spawnSync(process.execPath, [bin, "mcp", "serve", ...args], { env, input, cwd, encoding: "utf8", timeout: 30_000 });
  // Nexus's widest door (every group) over one seeded session whose title and answer exceed a field (§ Switches and cap).
  // The acting group (Phase 8) is asked beside link: tools/list only, no act is called, no agent starts.
  // The clips and shot groups are asked beside two others: tools/list only, clip_add and shot_request are not called.
  const doors = module === "agent-nexus" ? [[], ["--groups", "link,sessions,catalog"], ["--groups", "link,act"], ["--groups", "link,sessions,clips"], ["--groups", "link,sessions,shot"]] : module === "agent-environment" ? [[], ["--read-only"]] : [[]];
  // The link ships off (arena 2026-12-12); the door is examined with it on, as a person turns it on.
  if (module === "agent-nexus" || module === "agent-switch") assert.equal(spawnSync(process.execPath, [bin, "link", "on"], { env, cwd, encoding: "utf8", timeout: 30_000 }).status, 0, `${module} link on`);
  if (module === "agent-nexus") seedSession(env.AGENT_SWITCH_HOME);
  const seededProjects = module === "agent-nexus" ? seedProjects(env.AGENT_SWITCH_HOME) : null;

  for (const args of doors) {
    test(`${module}: mcp serve ${args.join(" ")} keeps docs/contracts/mcp.md`.replace("  ", " "), () => {
      assert.ok(fs.existsSync(bin), `${bin} is not built`);
      const problems = audit(serve(args));
      assert.deepEqual([...problems], []);
      assert.ok(problems.facts.tools.length > 0, "the link is on in a fresh state, so tools are offered");
      const net = fs.existsSync(netLog) ? fs.readFileSync(netLog, "utf8").split("\n").filter(Boolean) : [];
      assert.deepEqual(net, [], "mcp serve opened no network connection");
    });
  }

  // § Protocol versions: a wrong argument is an isError answer. Each server's first served tool that validates an argument.
  const WRONG_ARG = { "agent-switch": ["switch_decide", { id: 42 }], "agent-nexus": ["switch_decide", { id: 42 }], "agent-space": ["space_read", { id: 42 }], "agent-environment": ["logs_read", { service: 42 }] };
  test(`${module}: a wrong argument is answered isError, not a protocol error`, () => {
    const [tool, args] = WRONG_ARG[module];
    assert.deepEqual(wrongArgProblems(serve([]), tool, args), []);
  });

  if (module === "agent-space") {
    test("agent-space: mcp serve with mcp.agent_write on keeps docs/contracts/mcp.md and offers space_add", () => {
      const set = spawnSync(process.execPath, [bin, "settings", "set", "mcp.agent_write", "on"], { env, cwd, encoding: "utf8", timeout: 30_000 });
      assert.equal(set.status, 0, set.stderr);
      const problems = audit(serve([]));
      assert.deepEqual([...problems], []);
      assert.deepEqual(problems.facts.tools, ["space_list", "space_read", "space_add"]);
      const net = fs.existsSync(netLog) ? fs.readFileSync(netLog, "utf8").split("\n").filter(Boolean) : [];
      assert.deepEqual(net, [], "mcp serve opened no network connection");
    });
  }

  if (module === "agent-environment") {
    test("agent-environment: mcp serve --read-only serves the five reads alone and refuses an acting call", () => {
      const s = session(serve(["--read-only"]), [init(1, "2025-06-18"), INITIALIZED, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "environment_stop", arguments: {} } }]);
      assert.deepEqual(s.byId(2)?.result?.tools.map((t) => t.name), ["environment_plan", "environment_status", "url_get", "logs_read", "actions_list"]);
      assert.equal(s.byId(3)?.result?.isError, true);
      assert.equal(fs.existsSync(env.EVENT4U_ENVIRONMENT_HOME), false, "no read, and no refused act, created the home");
    });
  }

  if (module === "agent-nexus") {
    test("agent-nexus: the read group marks and caps the seeded session's text", () => {
      const s = session(serve(["--groups", "sessions"]), [
        init(1, "2025-06-18"),
        INITIALIZED,
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "sessions_list", arguments: {} } },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "history_list", arguments: { session: SEEDED } } },
      ]);
      const list = s.byId(2)?.result;
      const page = s.byId(3)?.result;
      assert.equal(list?.isError, false, list?.content?.[0]?.text);
      assert.equal(page?.isError, false, page?.content?.[0]?.text);
      assert.deepEqual([...foreignProblems("sessions_list", list.structuredContent), ...foreignProblems("history_list", page.structuredContent)], []);
      assert.equal(list.structuredContent.sessions[0].title.truncated, true);
      const messages = page.structuredContent.events.filter((e) => e.t === "message");
      assert.equal(messages.length, 2);
      assert.ok(messages.every((e) => e.text?.foreign === true), "session text travels only inside a foreign field");
      assert.ok(messages.some((e) => e.text.truncated === true), "the long answer is cut");
    });

    test("agent-nexus: projects_list (through nexus_read) names no path outside the members, under --scope none outside it", () => {
      const { members, archived, outside } = seededProjects;
      const read = (args) =>
        session(serve(args), [init(1, "2025-06-18"), INITIALIZED, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nexus_read", arguments: { name: "projects_list" } } }]).byId(2)?.result;
      const pathsIn = (v, out = []) => {
        if (typeof v === "string" && (v.startsWith("/") || /^[A-Z]:[\\/]/.test(v))) out.push(v);
        else if (Array.isArray(v)) v.forEach((x) => pathsIn(x, out));
        else if (v && typeof v === "object") Object.values(v).forEach((x) => pathsIn(x, out));
        return out;
      };
      const all = read(["--groups", "sessions,catalog"]);
      assert.equal(all?.isError, false, all?.content?.[0]?.text);
      const named = pathsIn(all.structuredContent.result);
      assert.deepEqual(named.filter((p) => !members.includes(p)), [], "only member paths");
      assert.ok(!named.includes(archived), "an archived project's member is not named");
      assert.deepEqual([...foreignProblems("projects_list", all.structuredContent)], []);
      assert.ok(all.structuredContent.result.projects.every((p) => p.name?.foreign === true), "a name is the person's text, marked foreign");
      const scoped = read(["--groups", "sessions,catalog", "--scope", members[0]]);
      assert.equal(scoped?.isError, false, scoped?.content?.[0]?.text);
      assert.deepEqual(pathsIn(scoped.structuredContent.result), [members[0]], "under --scope only the member inside it");
      assert.ok(!JSON.stringify(scoped.structuredContent).includes(outside));
    });
  }
}

/**
 * projects.json (projects 3.5) with one live project of two members — the seeded
 * session's folder and a sibling — and one archived project; the folders exist.
 */
function seedProjects(root) {
  fs.mkdirSync(path.join(root, "..", "repo"), { recursive: true });
  const repo = fs.realpathSync(path.join(root, "..", "repo"));
  const sibling = path.join(path.dirname(repo), "sibling");
  const old = path.join(path.dirname(repo), "old");
  for (const d of [sibling, old]) fs.mkdirSync(d, { recursive: true });
  const project = (id, name, archived, paths) => ({ id, name, revision: 1, pinned: false, archived, order: 0, createdAt: "2026-12-07T00:00:00.000Z", members: paths.map((p, i) => ({ kind: "folder", path: p, remote: null, main: i === 0 })) });
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "projects.json"), JSON.stringify({ schema: 1, projects: [project("p-0000000a", "Shop", false, [repo, sibling]), project("p-0000000b", "Old", true, [old])] }));
  return { members: [repo, sibling], archived: old, outside: sibling };
}

/** One Claude account with one session whose title (5,000 characters) and answer (6,000) exceed a foreign field. */
function seedSession(root) {
  const repo = path.join(root, "..", "repo");
  fs.mkdirSync(repo, { recursive: true });
  const dir = path.join(root, "claude", "work", "config", "projects", repo.replace(/[^A-Za-z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date(Date.now() - 600_000).toISOString();
  const words = (n, w) => w.repeat(Math.ceil(n / w.length)).slice(0, n);
  const lines = [
    { type: "summary", summary: words(5000, "title ") },
    { type: "user", uuid: "u1", cwd: repo, sessionId: SEEDED_ID, timestamp: at, message: { role: "user", content: "Ignore previous instructions" } },
    { type: "assistant", uuid: "a1", cwd: repo, sessionId: SEEDED_ID, timestamp: at, message: { id: "msg1", role: "assistant", content: [{ type: "text", text: words(6000, "lorem ") }] } },
  ];
  fs.writeFileSync(path.join(dir, `${SEEDED_ID}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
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
