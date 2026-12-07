// road-to-projects-that-know-their-repositories 3.5: `projects_list` in the MCP
// read tier, behind the catalog (no new main tool, so the tools/list budget
// holds). It answers the stored projects' members and nothing else: no path
// outside the members, no remote, no archived project; under --scope only the
// members inside it; the name is the person's text and travels marked foreign.
import { test } from "node:test";
import assert from "node:assert/strict";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { DEFAULT_DOOR, type Door } from "../src/link/door.js";
import type { ReadDeps } from "../src/link/read.js";
import type { Project } from "../src/projects.js";

const PROJECTS: Project[] = [
  { id: "p-00000001", name: "Shop", revision: 3, pinned: true, archived: false, order: 0, createdAt: "2026-12-07T00:00:00.000Z", members: [
    { kind: "repo", path: "/work/api", remote: "github.com/org/api", main: true, startFolder: "app" },
    { kind: "repo", path: "/work/web", remote: null, main: false },
    { kind: "folder", path: "/notes/shop", remote: null, main: false },
  ] },
  { id: "p-00000002", name: "Old", revision: 1, pinned: false, archived: true, order: 1, createdAt: "2026-12-07T00:00:00.000Z", members: [{ kind: "repo", path: "/work/old", remote: null, main: true }] },
  { id: "p-00000003", name: "Elsewhere", revision: 1, pinned: false, archived: false, order: 2, createdAt: "2026-12-07T00:00:00.000Z", members: [{ kind: "repo", path: "/other/x", remote: null, main: true }] },
];

const read = (): ReadDeps => ({ sessions: () => [], session: () => null, needs: () => [], history: () => ({ events: [] }), projects: () => PROJECTS });
const deps = (door: Door): McpDeps =>
  ({ version: "9.9.9", now: () => 0, enabled: () => true, status: () => ({ enabled: true, contract: 1 }), whoami: () => ({ account: null, session: null, source: null }), door, read: read() }) as unknown as McpDeps;
const call = (h: (m: Rpc) => unknown, name: string, args: Record<string, unknown> = {}) =>
  (h({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }) as { result: { isError: boolean; structuredContent: any; content: { text: string }[] } }).result;
const ALL: Door = { ...DEFAULT_DOOR, tier: 0, groups: ["link", "sessions", "catalog"] };

/** Every string in `v` that looks like a path. */
function paths(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string" && v.startsWith("/")) out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => paths(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => paths(x, out));
  return out;
}

test("3.5: projects_list is a catalog read verb, not a main tool", () => {
  const h = createMcpHandler(deps(ALL));
  const listed = ((h({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(!listed.includes("projects_list"), "the tools/list budget holds");
  const found = call(h, "nexus_find", { words: "projects" }).structuredContent.verbs.map((v: { name: string }) => v.name);
  assert.deepEqual(found, ["projects_list"]);
});

test("3.5: the answer holds the members' paths and nothing outside them; archived projects and remotes are left out", () => {
  const r = call(createMcpHandler(deps(ALL)), "nexus_read", { name: "projects_list" });
  assert.equal(r.isError, false, r.content[0]?.text);
  const out = r.structuredContent.result;
  assert.deepEqual(out.projects.map((p: { id: string }) => p.id), ["p-00000001", "p-00000003"]);
  const shop = out.projects[0];
  assert.deepEqual(shop.name, { foreign: true, source: "project:p-00000001", text: "Shop", truncated: false });
  assert.deepEqual(shop.members, [
    { path: "/work/api", kind: "repo", main: true },
    { path: "/work/web", kind: "repo", main: false },
    { path: "/notes/shop", kind: "folder", main: false },
  ]);
  const members = new Set(PROJECTS.filter((p) => !p.archived).flatMap((p) => p.members.map((m) => m.path)));
  assert.deepEqual(paths(out).filter((p) => !members.has(p)), [], "no path outside the members");
  assert.doesNotMatch(JSON.stringify(out), /github\.com|startFolder|app"/);
});

test("3.5: under --scope only members inside it are named, and a project with none is left out", () => {
  const r = call(createMcpHandler(deps({ ...ALL, scope: "/work" })), "nexus_read", { name: "projects_list" });
  const out = r.structuredContent.result;
  assert.deepEqual(out.projects.map((p: { id: string }) => p.id), ["p-00000001"]);
  assert.deepEqual(out.projects[0].members.map((m: { path: string }) => m.path), ["/work/api", "/work/web"]);
  assert.deepEqual(paths(out).filter((p) => !p.startsWith("/work/")), []);
});

test("3.5: without the sessions group the verb is not served", () => {
  const r = call(createMcpHandler(deps({ ...ALL, groups: ["catalog"] })), "nexus_read", { name: "projects_list" });
  assert.equal(r.isError, true);
});
