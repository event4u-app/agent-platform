// Findings of the cross-model review of the MCP door (src/link), the Agent
// Switch half — the same defects Agent Nexus fixed: a request id names a file
// in the requests folder only (a), switch_decide decides only the caller's own
// requests (b), switch_list and switch_status write nothing (c), and an
// outcome's detail is masked and capped (d).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore, type SwitchRequest } from "../src/link/requests.js";

const T0 = Date.parse("2026-12-06T12:00:00Z");
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-review-")));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.resolve(HERE, "../../../../tests/fixtures/secrets/found");
const AWS = /AKIA\w+/.exec(fs.readFileSync(path.join(CORPUS, "aws-access-key.txt"), "utf8").split("{{cut}}").join(""))![0];

function deps(over: Partial<McpDeps> = {}, store = new RequestStore(tmp(), () => T0)): McpDeps {
  return {
    version: "9.9.9",
    now: () => T0,
    enabled: () => true,
    status: () => ({}),
    limits: () => ({ v: 1, at: new Date(T0).toISOString(), accounts: [] }),
    whoami: () => ({ account: "claude/work", session: "claude/work/aaaa1111", source: "CLAUDE_CONFIG_DIR" }),
    store: () => store,
    request: (s, a) =>
      s.raise({
        account: a.account ?? a.session!.split("/").slice(0, 2).join("/"),
        session: a.session ?? null,
        reason: { window: "five_hour", fill: 91, resetsAt: new Date(T0 + 3_600_000).toISOString() },
        raisedBy: a.raisedBy,
        candidates: [{ target: "claude/home", provider: "claude", fill: 5, resetsAt: null, how: ["after-turn", "now"] }],
      }),
    decide: (s, a) => s.decide(a.id, a.decision === "approve" ? { kind: "approve", target: a.target ?? "claude/home", how: a.how ?? "after-turn", by: a.by } : { kind: a.decision, by: a.by }),
    accounts: { limits: () => ({ v: 1, at: new Date(T0).toISOString(), accounts: [] }), active: () => null, names: () => [], resolve: () => ({ name: null, why: [] }), home: os.homedir(), root: os.tmpdir() },
    ...over,
  };
}
const call = (h: (m: Rpc) => unknown, name: string, args: Record<string, unknown> = {}) => h({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }) as any;

const stored = (over: Partial<SwitchRequest> = {}): SwitchRequest => ({
  v: 1, id: "e".repeat(16), rev: 1, session: null, account: "claude/work",
  reason: { window: "five_hour", fill: 95, resetsAt: null }, raisedBy: "as-daemon",
  raisedAt: new Date(T0 - 7_200_000).toISOString(), expiresAt: new Date(T0 - 1).toISOString(), candidates: [], state: "open",
  ...over,
});

// ---- a: an id names a file in the requests folder only ---------------------------------------------

test("review a: an id with a path in it reads nothing outside the requests folder", () => {
  const base = tmp();
  const dir = path.join(base, "requests");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(base, "outside.json"), JSON.stringify(stored({ id: "outside", state: "approved" })));
  const store = new RequestStore(dir, () => T0);
  for (const id of ["../outside", "..\\outside", `${base}/outside`, "x".repeat(65)]) {
    assert.equal(store.get(id), null, id);
    assert.throws(() => store.decide(id, { kind: "decline", by: "cli" }), /no switch request/, id);
    assert.equal(store.claim(id), null, id);
  }
  const h = createMcpHandler(deps({}, store));
  const r = call(h, "switch_status", { id: "../outside" }).result;
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /no switch request/);
  assert.equal(call(h, "switch_status", { id: "x".repeat(5000) }).result.content[0].text.length < 200, true, "the echoed id is cut");
  // An ordinary id still reads.
  const own = call(h, "switch_request", { session: "claude/work/aaaa1111" }).result.structuredContent.request.id;
  assert.equal(call(h, "switch_status", { id: own }).result.isError, false);
});

// ---- b: switch_decide is the caller's own scope ----------------------------------------------------

test("review b: switch_decide refuses a request of another account or another session; its own still works", () => {
  const store = new RequestStore(tmp(), () => T0);
  const h = createMcpHandler(deps({}, store));
  const other = call(h, "switch_request", { account: "claude/other" }).result.structuredContent.request.id;
  const sibling = call(h, "switch_request", { session: "claude/work/zzzz9999" }).result.structuredContent.request.id;
  const own = call(h, "switch_request", { session: "claude/work/aaaa1111" }).result.structuredContent.request.id;
  for (const id of [other, sibling]) {
    for (const decision of ["approve", "decline", "snooze"]) {
      const r = call(h, "switch_decide", { id, decision }).result;
      assert.equal(r.isError, true, `${id} ${decision}`);
      assert.match(r.content[0].text, /not this session's|not this account's/);
    }
    assert.equal(store.get(id)!.state, "open");
  }
  assert.equal(call(h, "switch_decide", { id: own, decision: "approve" }).result.isError, false);
  const blind = createMcpHandler(deps({ whoami: () => ({ account: null, session: null, source: "none" }) }, store));
  const id2 = call(h, "switch_request", { account: "claude/work" }).result.structuredContent.request.id;
  const r = call(blind, "switch_decide", { id: id2, decision: "approve" }).result;
  assert.equal(r.isError, true, "an unknown caller owns nothing");
  assert.equal(store.get(id2)!.state, "open");
});

// ---- c: the MCP reads write nothing ----------------------------------------------------------------

test("review c: switch_list and switch_status read an expired request as expired without rewriting it", () => {
  const dir = tmp();
  const r = stored();
  fs.writeFileSync(path.join(dir, `${r.id}.json`), JSON.stringify(r));
  const file = path.join(dir, `${r.id}.json`);
  const before = fs.readFileSync(file, "utf8");
  const h = createMcpHandler(deps({}, new RequestStore(dir, () => T0)));
  assert.equal(call(h, "switch_list", { all: true }).result.structuredContent.items[0].state, "expired");
  assert.equal(call(h, "switch_status", { id: r.id }).result.structuredContent.state, "expired");
  assert.equal(fs.readFileSync(file, "utf8"), before, "the file is untouched");
  new RequestStore(dir, () => T0).list();
  assert.notEqual(fs.readFileSync(file, "utf8"), before, "the CLI's list still settles it");
});

// ---- d: an outcome's detail is masked and capped ---------------------------------------------------

test("review d: switch_status and switch_list cap an outcome's detail and mask a credential in it; it stays a string", () => {
  const dir = tmp();
  const store = new RequestStore(dir, () => T0);
  const h = createMcpHandler(deps({}, store));
  const id = call(h, "switch_request", { session: "claude/work/aaaa1111" }).result.structuredContent.request.id;
  const file = path.join(dir, `${id}.json`);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  // Written by an older build, before the store guard redacted details.
  fs.writeFileSync(file, JSON.stringify({ ...raw, state: "failed", outcome: { at: new Date(T0).toISOString(), ok: false, detail: `key ${AWS} ${"word ".repeat(2000)}` } }));
  for (const r of [call(h, "switch_status", { id }).result.structuredContent, call(h, "switch_list", { all: true }).result.structuredContent.items[0]]) {
    assert.equal(typeof r.outcome.detail, "string");
    assert.equal(r.outcome.detail.length, 4000, "cut at 4,000, not wiped by the pattern for long runs");
    assert.doesNotMatch(r.outcome.detail, new RegExp(AWS));
    assert.match(r.outcome.detail, /^key /);
  }
  const text = call(h, "switch_status", { id }).result.content[0].text;
  assert.doesNotMatch(text, new RegExp(AWS), "the text representation too");
});
