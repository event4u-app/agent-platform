// Findings of the cross-model review of the MCP door (src/link), one test each:
// switch_decide decides only the caller's own requests (1), --scope compares real
// paths (2), ship_plan never hands out a URL's credentials (3), tier-0 reads write
// nothing (5), a scoped sessions_list page is filled before it is cut (9), and an
// outcome's detail is capped and masked (13).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore, type SwitchRequest } from "../src/link/requests.js";
import { DEFAULT_DOOR, inScope, parseDoor, type Door } from "../src/link/door.js";
import type { ReadDeps, ReadSession } from "../src/link/read.js";
import { pendingDir, readPending } from "../src/bridge/pending.js";
import { gatherCandidates } from "../src/commands/needs.js";
import { REQUESTS_DIR } from "../src/link/store.js";
import { ROOT } from "../src/profiles.js";
import { FIELD_FOREIGN_CHARS, ForeignBudget } from "../src/link/foreign.js";

const T0 = Date.parse("2026-12-06T12:00:00Z");
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nx-review-")));
const door = (d: Partial<Door>): Door => ({ ...DEFAULT_DOOR, ...d });
const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets/found");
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
    ...over,
  };
}
const call = (h: (m: Rpc) => unknown, name: string, args: Record<string, unknown> = {}) => h({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }) as any;

// ---- 1: switch_decide is the caller's own scope ------------------------------------------------

test("review 1: switch_decide refuses a request of another account or another session; its own still works", () => {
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
});

// ---- 2: --scope compares real paths -------------------------------------------------------------

test("review 2: a folder inside the scope by name but through a link outside it is outside", () => {
  const base = tmp();
  const scope = path.join(base, "repo");
  const outside = path.join(base, "outside");
  fs.mkdirSync(scope);
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(scope, "link"), "dir");
  const real = parseDoor({ scope }).scope;
  assert.equal(inScope(real, path.join(scope, "link")), false, "the link resolves outside");
  assert.equal(inScope(real, path.join(scope, "link", "deeper")), false, "a missing folder under the link is judged by the link");
  assert.equal(inScope(real, scope), true);
  fs.mkdirSync(path.join(scope, "sub"));
  assert.equal(inScope(real, path.join(scope, "sub")), true);
  fs.symlinkSync(scope, path.join(outside, "back"), "dir");
  assert.equal(inScope(real, path.join(outside, "back")), true, "a link into the scope is inside");
});

// ---- 3: ship_plan never hands out credentials -----------------------------------------------------

test("review 3: ship_plan strips userinfo and query from every URL in both representations", () => {
  const h = createMcpHandler(
    deps({ shipPlan: () => ({ pushUrl: "https://user:tok3n@github.example/x.git", remote: "origin", pr: { url: "https://github.example/x/pull/1?token=abc" }, ssh: "git@github.com:o/r.git" }) }),
  );
  const r = call(h, "ship_plan", { session: "claude/work/aaaa1111" }).result;
  assert.equal(r.isError, false, r.content[0].text);
  for (const text of [r.content[0].text, JSON.stringify(r.structuredContent)]) {
    assert.doesNotMatch(text, /tok3n|user:|token=abc/);
  }
  assert.equal(r.structuredContent.pushUrl, "https://github.example/x.git");
  assert.equal(r.structuredContent.pr.url, "https://github.example/x/pull/1");
  assert.equal(r.structuredContent.ssh, "git@github.com:o/r.git", "an scp-style remote has no secret to strip");
});

// ---- 5: tier-0 reads write nothing ------------------------------------------------------------------

const expiredOpen = (dir: string): SwitchRequest => {
  const r: SwitchRequest = {
    v: 1, id: "e".repeat(16), rev: 1, session: null, account: "claude/work",
    reason: { window: "five_hour", fill: 95, resetsAt: null }, raisedBy: "as-daemon",
    raisedAt: new Date(T0 - 7_200_000).toISOString(), expiresAt: new Date(T0 - 1).toISOString(), candidates: [], state: "open",
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${r.id}.json`), JSON.stringify(r));
  return r;
};

test("review 5: switch_list and switch_status read an expired request as expired without rewriting it", () => {
  const dir = tmp();
  const r = expiredOpen(dir);
  const file = path.join(dir, `${r.id}.json`);
  const before = fs.readFileSync(file, "utf8");
  const h = createMcpHandler(deps({}, new RequestStore(dir, () => T0)));
  assert.equal(call(h, "switch_list", { all: true }).result.structuredContent.items[0].state, "expired");
  assert.equal(call(h, "switch_status", { id: r.id }).result.structuredContent.state, "expired");
  assert.equal(fs.readFileSync(file, "utf8"), before, "the file is untouched");
  new RequestStore(dir, () => T0).list();
  assert.notEqual(fs.readFileSync(file, "utf8"), before, "the CLI's list still settles it");
});

test("review 5: needs read for MCP removes no stale pending file and rewrites no request", () => {
  const stale = path.join(pendingDir(ROOT), `${"f".repeat(32)}.json`);
  fs.mkdirSync(pendingDir(ROOT), { recursive: true });
  fs.writeFileSync(stale, JSON.stringify({ v: 1, key: "claude/work/s1", pid: 2 ** 22 + 7, items: [] }));
  const r = expiredOpen(REQUESTS_DIR);
  const reqFile = path.join(REQUESTS_DIR, `${r.id}.json`);
  const before = fs.readFileSync(reqFile, "utf8");
  gatherCandidates({ readOnly: true });
  assert.ok(fs.existsSync(stale), "the stale pending file stays for the CLI to sweep");
  assert.equal(fs.readFileSync(reqFile, "utf8"), before);
  assert.deepEqual(readPending(ROOT, () => false, false), [], "a dead bridge's items are not read");
  assert.ok(fs.existsSync(stale));
  readPending(ROOT, () => false);
  assert.ok(!fs.existsSync(stale), "the CLI path still sweeps");
});

// ---- 9: a scoped page is filled before it is cut ------------------------------------------------------

test("review 9: sessions_list with --scope finds matches beyond the first unscoped rows, with a cursor while more remain", () => {
  const rows: ReadSession[] = Array.from({ length: 30 }, (_, i) => ({
    key: `claude/work/s${String(i).padStart(4, "0")}`, provider: "claude", account: "work",
    cwd: i % 10 === 9 ? "/repo/a" : "/elsewhere", title: `t${i}`, lastActiveMs: T0 - i, live: false,
  }));
  const read: ReadDeps = { sessions: (limit) => rows.slice(0, limit), session: () => null, needs: () => [], history: () => ({ events: [] }) };
  const h = createMcpHandler(deps({ read, door: door({ groups: ["sessions"], scope: "/repo" }) }));
  const p1 = call(h, "sessions_list", { limit: 2 }).result.structuredContent;
  assert.deepEqual(p1.sessions.map((s: { key: string }) => s.key), ["claude/work/s0009", "claude/work/s0019"]);
  assert.equal(p1.next, 2);
  const p2 = call(h, "sessions_list", { limit: 2, cursor: p1.next }).result.structuredContent;
  assert.deepEqual(p2.sessions.map((s: { key: string }) => s.key), ["claude/work/s0029"]);
  assert.equal(p2.next, null);
});

// ---- 13: an outcome's detail is capped and masked ----------------------------------------------------

test("review 13: switch_status and switch_list cap an outcome's detail and mask a credential in it", () => {
  const dir = tmp();
  const store = new RequestStore(dir, () => T0);
  const h = createMcpHandler(deps({}, store));
  const id = call(h, "switch_request", { session: "claude/work/aaaa1111" }).result.structuredContent.request.id;
  store.decide(id, { kind: "approve", target: "claude/home", how: "after-turn", by: "cli" });
  store.claim(id);
  const file = path.join(dir, `${id}.json`);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...stored, state: "failed", outcome: { at: new Date(T0).toISOString(), ok: false, detail: `key ${AWS} ${"x".repeat(9000)}` } }));
  for (const r of [call(h, "switch_status", { id }).result.structuredContent, call(h, "switch_list", { all: true }).result.structuredContent.items[0]]) {
    assert.ok(r.outcome.detail.length <= FIELD_FOREIGN_CHARS, String(r.outcome.detail.length));
    assert.doesNotMatch(r.outcome.detail, new RegExp(AWS));
  }
});

test("review 13 (same defect, foreign fields): a credential the store guard knows is masked in every foreign field", () => {
  const f = new ForeignBudget().field(`title with ${AWS} inside`, "session:claude/work/aaaa1111")!;
  assert.doesNotMatch(f.text, new RegExp(AWS));
});
