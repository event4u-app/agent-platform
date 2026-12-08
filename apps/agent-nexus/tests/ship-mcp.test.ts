// road-to-a-tree-of-its-own-and-one-step-to-ship 3.6 (ADR-012 decision 10, road W12): over MCP `ship` is a
// plan only. The read tier returns the preview; no MCP verb carries it out.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore } from "../src/link/requests.js";

function deps(shipPlan: McpDeps["shipPlan"]): McpDeps {
  const store = new RequestStore(fs.mkdtempSync(path.join(os.tmpdir(), "asw-shipmcp-")), () => 0);
  return {
    version: "9.9.9",
    enabled: () => true,
    status: () => ({}),
    limits: () => ({ v: 1, at: "", accounts: [] }),
    whoami: () => ({ account: "claude/work", session: "claude/work/sid-1", source: "test" }),
    store: () => store,
    request: () => {
      throw new Error("not in this test");
    },
    decide: () => {
      throw new Error("not in this test");
    },
    shipPlan,
  };
}

type Listed = { name: string; description: string; annotations: { readOnlyHint?: boolean } };
const list = (h: (m: Rpc) => unknown) => (h({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as { result: { tools: Listed[] } }).result.tools;

test("ship_plan is in the read tier and returns the plan; it is the only tool that names ship", () => {
  const asked: { session: string; noPr?: boolean }[] = [];
  const h = createMcpHandler(deps((session, o) => (asked.push({ session, ...o }), { next: "commit-push-pr", stages: { commit: "not done", push: "not done", pr: "not done" } })));
  const tools = list(h);
  const ship = tools.filter((t) => /ship/i.test(t.name));
  assert.deepEqual(ship.map((t) => t.name), ["ship_plan"]);
  assert.equal(ship[0].annotations.readOnlyHint, true);
  assert.match(ship[0].description, /nothing here commits, pushes or opens a PR/);
  // The verbs that write stay the two switch verbs: none of them ships.
  assert.deepEqual(tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name).sort(), ["switch_decide", "switch_request"]);
  const r = h({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ship_plan", arguments: { no_pr: true } } }) as { result: { isError: boolean; structuredContent: { next: string } } };
  assert.equal(r.result.isError, false);
  assert.equal(r.result.structuredContent.next, "commit-push-pr");
  assert.deepEqual(asked, [{ session: "claude/work/sid-1", noPr: true }], "this session by default");
  const exec = h({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ship", arguments: {} } }) as { error: { code: number } };
  assert.equal(exec.error.code, -32602, "no ship verb exists");
});

test("the MCP server is wired to the plan alone: no executing ship reaches it", () => {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!fs.existsSync(path.join(dir, "src", "link", "mcp.ts"))) dir = path.dirname(dir);
  const mcp = fs.readFileSync(path.join(dir, "src", "link", "mcp.ts"), "utf8");
  const link = fs.readFileSync(path.join(dir, "src", "commands", "link.ts"), "utf8");
  assert.doesNotMatch(mcp, /from "\.\.\/commands\/ship\.js"/, "the server imports no ship code");
  assert.match(link, /import \{ shipPlanFor \} from "\.\/ship\.js";/);
  assert.doesNotMatch(link, /\b(ship|cmdShip)\(/, "only the plan is wired");
});

test("ship_plan under --scope: a reached checkout outside the scope is left out of `repositories` (projects 4.1)", () => {
  const scope = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-shipmcp-scope-")));
  const inside = path.join(scope, "app");
  const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-shipmcp-out-")));
  fs.mkdirSync(inside);
  const plan = { next: "nothing", repositories: [{ toplevel: inside, name: "app", start: true, branch: "main", changed: 0 }, { toplevel: outside, name: "x", start: false, branch: "main", changed: 2 }] };
  const call = (door?: McpDeps["door"]) => {
    const h = createMcpHandler({ ...deps(() => plan), sessionCwd: () => inside, ...(door ? { door } : {}) });
    const r = h({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ship_plan", arguments: {} } }) as { result: { structuredContent: { repositories: { toplevel: string }[] } } };
    return r.result.structuredContent.repositories.map((x) => x.toplevel);
  };
  assert.deepEqual(call(), [inside, outside], "no scope: every reached checkout");
  assert.deepEqual(call({ tier: 2, groups: ["link"], readOnly: false, scope }), [inside]);
});

test("ship_plan under --scope refuses a session outside the scope before any plan is made", () => {
  const scope = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-shipmcp-sscope-")));
  const inside = path.join(scope, "app");
  fs.mkdirSync(inside);
  const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-shipmcp-sout-")));
  const door: McpDeps["door"] = { tier: 2, groups: ["link"], readOnly: false, scope };
  type Res = { result: { isError: boolean; content: { text: string }[]; structuredContent?: { next?: string } } };
  const run = (folders: Record<string, string | null> | undefined, args: Record<string, unknown>, withDoor = true) => {
    const asked: string[] = [];
    const looked: string[] = [];
    const h = createMcpHandler({
      ...deps((session) => (asked.push(session), { next: "commit-push-pr", repositories: [] })),
      ...(withDoor ? { door } : {}),
      ...(folders ? { sessionCwd: (s: string) => (looked.push(s), folders[s] ?? null) } : {}),
    });
    const r = h({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ship_plan", arguments: args } }) as Res;
    return { r: r.result, asked, looked };
  };
  const folders = { "claude/work/sid-1": inside, "claude/work/sid-out": outside, "claude/work/sid-none": null };

  const ok = run(folders, {});
  assert.equal(ok.r.isError, false, "this session inside the scope is planned");
  assert.deepEqual(ok.asked, ["claude/work/sid-1"]);
  assert.deepEqual(ok.looked, ["claude/work/sid-1"]);

  const named = run(folders, { session: "claude/work/sid-1" });
  assert.equal(named.r.isError, false, "a named session inside the scope is planned");

  const self = run({ "claude/work/sid-1": outside }, {});
  assert.equal(self.r.isError, true, "this session outside the scope is refused");
  assert.match(self.r.content[0].text, /outside this server's scope \(--scope\)/);
  assert.deepEqual(self.asked, [], "no plan is made for it");

  const other = run(folders, { session: "claude/work/sid-out" });
  assert.equal(other.r.isError, true, "a named session outside the scope is refused");
  assert.match(other.r.content[0].text, /claude\/work\/sid-out is outside this server's scope/);
  assert.deepEqual(other.asked, []);

  const unknown = run(folders, { session: "claude/work/sid-none" });
  assert.equal(unknown.r.isError, true, "a session with no known folder is refused under a scope");
  assert.match(unknown.r.content[0].text, /--scope/);
  assert.deepEqual(unknown.asked, []);

  const blind = run(undefined, {});
  assert.equal(blind.r.isError, true, "a scope with no way to learn the folder fails closed");
  assert.match(blind.r.content[0].text, /--scope/);
  assert.deepEqual(blind.asked, []);

  const free = run(undefined, { session: "claude/work/sid-out" }, false);
  assert.equal(free.r.isError, false, "no scope: unchanged, no folder needed");
  assert.deepEqual(free.asked, ["claude/work/sid-out"]);
});

test("mcp serve wires ship_plan's scope check to the session's own folder", () => {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!fs.existsSync(path.join(dir, "src", "link", "mcp.ts"))) dir = path.dirname(dir);
  const link = fs.readFileSync(path.join(dir, "src", "commands", "link.ts"), "utf8");
  assert.match(link, /sessionCwd: \(session\) =>/);
});

test("the scope check judges the session's checkout toplevel, not only its folder (a scope below the toplevel refuses)", async () => {
  const { spawnSync } = await import("node:child_process");
  const { shipCheckoutOf } = await import("../src/commands/link.js");
  const { inScope } = await import("../src/link/door.js");
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-shipmcp-top-")));
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: top }).status, 0);
  const app = path.join(top, "app");
  fs.mkdirSync(app);
  assert.equal(shipCheckoutOf(app), top, "a subfolder's checkout is the toplevel");
  assert.equal(inScope(app, shipCheckoutOf(app)), false, "scope = the subfolder: the toplevel is outside, so the plan is refused");
  assert.equal(inScope(top, shipCheckoutOf(app)), true);
  const plain = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-shipmcp-plain-")));
  assert.equal(shipCheckoutOf(plain), plain, "no checkout: the folder itself");
});
