// clip_add on the stdio MCP server (roadmap step 9.1; clips contract "Agents",
// C8, O8): an agent may add a clip and never read one. Off means nothing is
// created; a refusal names the reason, never the value; success answers only
// the new clip's id and size.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore } from "../src/link/requests.js";
import { ProposalStore } from "../src/link/proposals.js";
import { DEFAULT_DOOR, GROUPS, parseDoor, type Door } from "../src/link/door.js";
import { MAX_TEXT_BYTES } from "../src/clips/settings.js";
import { openClipStore } from "../src/clips/store.js";
import { sourceAppFor } from "../src/link/clips.js";
import { openDriverSync } from "../src/store/driver.js";

const T0 = Date.parse("2026-12-07T12:00:00Z");
const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
const LIMITS = new Set(
  fs
    .readFileSync(path.join(CORPUS, "limits.txt"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean),
);
const FOUND = fs
  .readdirSync(path.join(CORPUS, "found"))
  .filter((f) => f.endsWith(".txt") && !LIMITS.has(f.slice(0, -4)))
  .sort()
  .map((f) => fs.readFileSync(path.join(CORPUS, "found", f), "utf8").replace(/\r\n/g, "\n").split("{{cut}}").join(""));
const needles = (text: string) => [...new Set((text.match(/[A-Za-z0-9+/_=.-]{12,}/g) ?? []).map((n) => n.toLowerCase()))];

const CLIPS_DOOR: Door = { tier: 1, groups: ["clips"], readOnly: false, scope: null };

/** A fresh state folder per test: clipsDir() reads $AGENT_SWITCH_HOME on every call. */
function home(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-clipmcp-"));
  process.env.AGENT_SWITCH_HOME = dir;
  return path.join(dir, "clips");
}

function turnOn(dir: string): void {
  const s = openClipStore({ dir, open: openDriverSync });
  s.settings.set({ on: true });
  s.close();
}

function clipCount(dir: string): number {
  const s = openClipStore({ dir, open: openDriverSync });
  try {
    return s.list({ limit: 100 }).length;
  } finally {
    s.close();
  }
}

function deps(door: Door): McpDeps {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nx-clipmcp-deps-"));
  const store = new RequestStore(tmp, () => T0);
  const proposals = new ProposalStore(tmp, () => T0);
  const never = () => {
    throw new Error("not called");
  };
  return {
    version: "0.0.0",
    now: () => T0,
    enabled: () => true,
    status: () => ({ enabled: true, contract: 1 }),
    limits: () => ({ v: 1, at: new Date(T0).toISOString(), accounts: [] }),
    whoami: () => ({ account: null, session: null, source: "none" }),
    store: () => store,
    request: never,
    decide: never,
    read: { sessions: () => [], session: () => null, needs: () => [], history: () => ({ events: [] }) },
    proposals: () => proposals,
    mcpStatus: () => ({}),
    shipPlan: () => ({}),
    act: { runner: { headless: never, verb: async () => never(), deliver: async () => never() }, home: null, startsFile: path.join(tmp, "act-starts.json") },
    door,
  };
}

type Answer = { result: { isError: boolean; structuredContent?: any; content: { text: string }[] } };
const hello = (h: (m: Rpc) => unknown, name = "claude-code") =>
  h({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name } } });
const call = (h: (m: Rpc) => unknown, args: Record<string, unknown>) =>
  h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "clip_add", arguments: args } }) as Answer;
const listed = (h: (m: Rpc) => unknown) => (h({ jsonrpc: "2.0", id: 2, method: "tools/list" }) as { result: { tools: { name: string; annotations: any }[] } }).result.tools;

test("clips off (no folder): clip_add is refused and nothing is created", () => {
  const dir = home();
  const h = createMcpHandler(deps(CLIPS_DOOR));
  const r = call(h, { text: "hello" });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /clips are off; the person turns them on in Agent Nexus/);
  assert.equal(fs.existsSync(dir), false, "the clips folder was created");
});

test("clips off (folder there, setting off): refused, no clip added", () => {
  const dir = home();
  openClipStore({ dir, open: openDriverSync }).close();
  const h = createMcpHandler(deps(CLIPS_DOOR));
  const r = call(h, { text: "hello" });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /clips are off/);
  assert.equal(clipCount(dir), 0);
});

test("clips on: the clip is added and the answer is its id and size only", () => {
  const dir = home();
  turnOn(dir);
  const h = createMcpHandler(deps(CLIPS_DOOR));
  hello(h, "claude-code");
  const text = "a note the agent leaves for the person";
  const r = call(h, { text, name: "note" });
  assert.equal(r.result.isError, false, r.result.content[0].text);
  assert.deepEqual(Object.keys(r.result.structuredContent).sort(), ["bytes", "id"]);
  assert.equal(r.result.structuredContent.bytes, Buffer.byteLength(text));
  assert.ok(!r.result.content[0].text.includes(text), "the text is echoed back");
  const s = openClipStore({ dir, open: openDriverSync });
  const clip = s.get(r.result.structuredContent.id)!;
  s.close();
  assert.equal(clip.text, text);
  assert.equal(clip.name, "note");
  assert.equal(clip.sourceApp, "agent:claude-code");
});

test("an identical clip_add twice keeps two clips: the client's own name does not decide dedupe", () => {
  const dir = home();
  turnOn(dir);
  const h = createMcpHandler(deps(CLIPS_DOOR));
  hello(h, "claude-code");
  const a = call(h, { text: "same text" });
  const b = call(h, { text: "same text" });
  assert.equal(a.result.isError, false, a.result.content[0].text);
  assert.equal(b.result.isError, false, b.result.content[0].text);
  assert.notEqual(a.result.structuredContent.id, b.result.structuredContent.id);
  assert.equal(clipCount(dir), 2);
});

test("without a client name the source is agent:mcp", () => {
  const dir = home();
  turnOn(dir);
  const r = call(createMcpHandler(deps(CLIPS_DOOR)), { text: "x" });
  assert.equal(r.result.isError, false);
  const s = openClipStore({ dir, open: openDriverSync });
  assert.equal(s.get(r.result.structuredContent.id)!.sourceApp, "agent:mcp");
  s.close();
});

test("a secret is refused: the reason only, the value neither in the answer nor on disk", () => {
  const dir = home();
  turnOn(dir);
  const h = createMcpHandler(deps(CLIPS_DOOR));
  assert.ok(FOUND.length >= 20);
  for (const secret of FOUND) {
    const r = call(h, { text: secret });
    assert.equal(r.result.isError, true, secret.slice(0, 40));
    const out = JSON.stringify(r).toLowerCase();
    assert.match(out, /secret/);
    for (const n of needles(secret)) assert.ok(!out.includes(n), `the answer holds ${n}`);
  }
  assert.equal(clipCount(dir), 0);
  const leaked: string[] = [];
  const all = FOUND.flatMap(needles);
  const walk = (p: string) => {
    if (fs.lstatSync(p).isDirectory()) return fs.readdirSync(p).forEach((n) => walk(path.join(p, n)));
    const body = fs.readFileSync(p).toString("latin1").toLowerCase();
    for (const n of all) if (body.includes(n)) leaked.push(`${path.basename(p)}: ${n}`);
  };
  walk(dir);
  assert.deepEqual(leaked, []);
});

test("text over the store's cap is refused before the store is asked", () => {
  const dir = home();
  turnOn(dir);
  const r = call(createMcpHandler(deps(CLIPS_DOOR)), { text: "a".repeat(MAX_TEXT_BYTES + 1) });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /too-large/);
  assert.equal(clipCount(dir), 0);
});

test("text is required and must be a string", () => {
  home();
  const h = createMcpHandler(deps(CLIPS_DOOR));
  for (const args of [{}, { text: 5 }, { text: "x", name: 7 }]) assert.equal(call(h, args).result.isError, true, JSON.stringify(args));
});

test("tools/list holds clip_add and no other clip tool; the default door does not offer it", () => {
  const every: Door = { tier: 3, groups: [...GROUPS], readOnly: false, scope: null };
  const names = listed(createMcpHandler(deps(every))).map((t) => t.name);
  assert.ok(names.includes("clip_add"), names.join(" "));
  assert.deepEqual(names.filter((n) => n.startsWith("clip")), ["clip_add"]);
  assert.ok(!listed(createMcpHandler(deps(DEFAULT_DOOR))).some((t) => t.name.startsWith("clip")));
  const tool = listed(createMcpHandler(deps(CLIPS_DOOR))).find((t) => t.name === "clip_add")!;
  assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
});

test("clip_add is tier 1: refused at tier 0 and on a --read-only server", () => {
  const dir = home();
  turnOn(dir);
  for (const door of [{ ...CLIPS_DOOR, tier: 0 }, { ...CLIPS_DOOR, readOnly: true }] as Door[]) {
    const r = call(createMcpHandler(deps(door)), { text: "x" });
    assert.equal(r.result.isError, true);
  }
  assert.equal(clipCount(dir), 0);
});

test("mcp serve accepts --groups clips beside at most two other groups", () => {
  assert.deepEqual(parseDoor({ groups: "clips" }).groups, ["clips"]);
  assert.deepEqual(parseDoor({ groups: "link,sessions,clips" }).groups, ["link", "sessions", "clips"]);
  assert.throws(() => parseDoor({ groups: "link,sessions,catalog,clips" }), /clips is served beside at most two other groups/);
});

test("a name over 255 characters is refused and nothing is saved", () => {
  const dir = home();
  turnOn(dir);
  const h = createMcpHandler(deps(CLIPS_DOOR));
  const r = call(h, { text: "x", name: "n".repeat(256) });
  assert.equal(r.result.isError, true);
  assert.equal(clipCount(dir), 0);
  assert.equal(call(h, { text: "x", name: "n".repeat(255) }).result.isError, false);
});

test("the source app is sanitised: only [A-Za-z0-9._:-], at most 100 characters, else agent:mcp", () => {
  assert.equal(sourceAppFor("claude-code"), "agent:claude-code");
  assert.equal(sourceAppFor("my app/x"), "agent:mcp");
  assert.equal(sourceAppFor("bad\u0000name"), "agent:mcp");
  assert.equal(sourceAppFor("a".repeat(95)), "agent:mcp");
  assert.equal(sourceAppFor("a".repeat(94)), `agent:${"a".repeat(94)}`);
  assert.equal(sourceAppFor(""), "agent:mcp");
});
