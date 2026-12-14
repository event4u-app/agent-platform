// road-to-environments-started-from-nexus 5.2: Nexus MCP names a session's environment. `environment_get` is a
// tier-0 read behind the catalog only (like projects_list, so the tools/list budget holds): the id, state, loopback
// address and status command of the environment whose part holds the session's folder, and nothing else — no secret
// name, share address, bind address or folder. Starting, stopping, extending or sharing one stays Agent Environment's
// own MCP server; Nexus offers no acting environment tool. The reading is injected: no real agent-environment runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { DEFAULT_DOOR, GROUPS, type Door, type Group } from "../src/link/door.js";
import type { ReadDeps, ReadSession } from "../src/link/read.js";
import type { EnvironmentSpawn } from "../src/environment.js";
import { environmentForFolder, type CollisionReading, type FolderEnvironment } from "../src/environment-session.js";

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-mcp-env-")));
const shop = path.join(root, "shop");
const work = path.join(shop, "src");
const elsewhere = path.join(root, "elsewhere");
for (const d of [work, elsewhere]) fs.mkdirSync(d, { recursive: true });

const SESSIONS: ReadSession[] = [
  { key: "claude/work/s-in", provider: "claude", account: "work", cwd: work, title: "t", lastActiveMs: 0, live: true },
  { key: "claude/work/s-out", provider: "claude", account: "work", cwd: elsewhere, title: "t", lastActiveMs: 0, live: false },
  { key: "claude/work/s-nofolder", provider: "claude", account: "work", cwd: null, title: "t", lastActiveMs: 0, live: false },
];
const read = (): ReadDeps => ({
  sessions: () => SESSIONS,
  session: (ref) => SESSIONS.find((s) => s.key === ref || s.key.endsWith(`/${ref}`)) ?? null,
  needs: () => [],
  history: () => ({ events: [] }),
});

/** A `status --json` answer that carries everything the record has: secrets, a share, a bind address, folders. */
const STATUS = {
  contract: 1,
  environments: [
    {
      id: "shop.main",
      state: "ready",
      url: "http://127.0.0.1:47101/",
      trees: { app: { dir: shop, source: "tree" } },
      secretKeys: ["STRIPE_KEY"],
      share: { url: "http://192.168.1.4:47101/", by: "person" },
      bind: { address: "0.0.0.0", shared: true },
      databases: [{ name: "shop_db", url: "postgres://u:pw@127.0.0.1/shop_db" }],
    },
  ],
};

/** The real core over a fake spawn: one `status --json --read-only`, the answer above. */
function realCore(stdout = `${JSON.stringify(STATUS)}\n`): { environment: (cwd: string) => FolderEnvironment; calls: string[][]; cwds: string[] } {
  const calls: string[][] = [];
  const cwds: string[] = [];
  const spawn: EnvironmentSpawn = (_c, args) => {
    calls.push(args);
    return { status: 0, stdout, timedOut: false, failed: false };
  };
  return {
    environment: (cwd) => {
      cwds.push(cwd);
      return environmentForFolder(cwd, { find: () => ({ file: "/bin/agent-environment", prefix: [] }), spawn, env: { PATH: "/x" } });
    },
    calls,
    cwds,
  };
}

const ALL: Door = { ...DEFAULT_DOOR, tier: 0, groups: ["link", "sessions", "catalog"] };
const deps = (door: Door, environment?: (cwd: string) => FolderEnvironment, me: string | null = "claude/work/s-in"): McpDeps =>
  ({
    version: "9.9.9",
    now: () => 0,
    enabled: () => true,
    status: () => ({ enabled: true, contract: 1 }),
    whoami: () => ({ account: "claude/work", session: me, source: "test" }),
    door,
    read: read(),
    ...(environment ? { environment } : {}),
  }) as unknown as McpDeps;
type Result = { isError: boolean; structuredContent: any; content: { text: string }[] };
const call = async (h: (m: Rpc) => unknown, name: string, args: Record<string, unknown> = {}): Promise<Result> =>
  ((await h({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } })) as { result: Result }).result;
const listed = async (h: (m: Rpc) => unknown): Promise<string[]> => ((await h({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as any).result.tools.map((t: { name: string }) => t.name);
const get = (h: (m: Rpc) => unknown, session?: string) => call(h, "nexus_read", { name: "environment_get", arguments: session === undefined ? {} : { session } });

test("5.2: environment_get is a catalog read verb in the sessions group, not a main tool", async () => {
  const h = createMcpHandler(deps(ALL, realCore().environment));
  assert.ok(!(await listed(h)).includes("environment_get"), "the tools/list budget holds");
  const found = (await call(h, "nexus_find", { words: "environment" })).structuredContent.verbs;
  assert.deepEqual(
    found.map((v: { name: string }) => v.name),
    ["environment_get"],
  );
  assert.equal(found[0].tier, 0);
});

test("5.2: without the reading, environment_get is not offered", async () => {
  const h = createMcpHandler(deps(ALL));
  assert.deepEqual((await call(h, "nexus_find", { words: "environment" })).structuredContent.verbs, []);
  assert.equal((await get(h)).isError, true);
});

test("5.2: found — the four fields of the environment holding the session's folder, read once, the session's folder asked", async () => {
  const core = realCore();
  const r = await get(createMcpHandler(deps(ALL, core.environment)), "claude/work/s-in");
  assert.equal(r.isError, false, r.content[0]?.text);
  assert.equal(r.structuredContent.name, "environment_get");
  const out = r.structuredContent.result;
  assert.equal(out.session, "claude/work/s-in");
  assert.equal(out.installed, true);
  assert.deepEqual(out.environment, { id: "shop.main", state: "ready", url: "http://127.0.0.1:47101/", statusCommand: "agent-environment status shop.main --json --read-only" });
  assert.match(out.start, /agent-environment mcp serve/);
  assert.deepEqual(core.cwds, [work]);
  assert.deepEqual(core.calls, [["status", "--json", "--read-only"]]);
});

test("5.2: the answer carries no secret name, share or bind address, database or folder", async () => {
  const r = await get(createMcpHandler(deps(ALL, realCore().environment)), "claude/work/s-in");
  const text = JSON.stringify(r.structuredContent) + r.content.map((c) => c.text).join("");
  for (const leak of ["STRIPE_KEY", "secretKeys", "192.168.1.4", "0.0.0.0", "share", "bind", "shop_db", "postgres", "trees", root, shop, work]) {
    assert.ok(!text.includes(leak), `the answer must not carry ${leak}`);
  }
});

test("5.2: omitting session names this session's environment (whoami)", async () => {
  const core = realCore();
  const r = await get(createMcpHandler(deps(ALL, core.environment)));
  assert.equal(r.isError, false, r.content[0]?.text);
  assert.equal(r.structuredContent.result.session, "claude/work/s-in");
  assert.deepEqual(core.cwds, [work]);
  const unknown = await get(createMcpHandler(deps(ALL, core.environment, null)));
  assert.equal(unknown.isError, true);
});

test("5.2: none — installed, no environment for the folder", async () => {
  const r = await get(createMcpHandler(deps(ALL, () => ({ kind: "none" }))), "claude/work/s-in");
  assert.equal(r.isError, false);
  assert.equal(r.structuredContent.result.installed, true);
  assert.equal(r.structuredContent.result.environment, null);
});

test("5.2: absent — Agent Environment is not installed", async () => {
  const r = await get(createMcpHandler(deps(ALL, () => ({ kind: "absent" }))), "claude/work/s-in");
  assert.equal(r.isError, false);
  assert.equal(r.structuredContent.result.installed, false);
  assert.equal(r.structuredContent.result.environment, null);
});

test("5.2: unavailable — an error naming the reason, never the product's output", async () => {
  for (const reason of ["timeout", "failed", "contract", "not-json"] as const) {
    const r = await get(createMcpHandler(deps(ALL, () => ({ kind: "unavailable", reason }))), "claude/work/s-in");
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, new RegExp(reason));
  }
  const garbage = await get(createMcpHandler(deps(ALL, realCore("STRIPE_KEY=sk_live_123 not json").environment)), "claude/work/s-in");
  assert.equal(garbage.isError, true);
  assert.doesNotMatch(garbage.content[0].text, /STRIPE|sk_live/);
});

test("5.2: a session outside --scope, unknown, or without a folder answers alike, and nothing is read", async () => {
  const core = realCore();
  const scoped = createMcpHandler(deps({ ...ALL, scope: shop }, core.environment));
  const out = await get(scoped, "claude/work/s-out");
  assert.equal(out.isError, true);
  assert.equal(out.content[0].text, "no session claude/work/s-out");
  const unknown = await get(scoped, "claude/work/nope");
  assert.equal(unknown.content[0].text, "no session claude/work/nope");
  const nofolder = await get(createMcpHandler(deps(ALL, core.environment)), "claude/work/s-nofolder");
  assert.equal(nofolder.content[0].text, "no session claude/work/s-nofolder");
  assert.deepEqual(core.cwds, []);
  const inside = await get(scoped, "claude/work/s-in");
  assert.equal(inside.isError, false, inside.content[0]?.text);
});

test("5.2: without the sessions group the verb is not served", async () => {
  const r = await get(createMcpHandler(deps({ ...ALL, groups: ["link", "catalog"] }, realCore().environment)), "claude/work/s-in");
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /sessions/);
});

test("5.2: it is read-only tier 0, so --read-only still serves it", async () => {
  const r = await get(createMcpHandler(deps({ ...ALL, readOnly: true }, realCore().environment)), "claude/work/s-in");
  assert.equal(r.isError, false, r.content[0]?.text);
  assert.equal(r.structuredContent.result.environment.id, "shop.main");
});

test("5.2: Nexus offers no acting environment tool, in any group, through tools/list or the catalog", async () => {
  const acting = /^environment_(start|share|stop|remove|extend|toggle|unshare|keep)/;
  const combos: Group[][] = [["link"], ["link", "sessions", "catalog"], [...GROUPS]];
  for (const groups of combos) {
    for (const tier of [0, 1, 2, 3] as const) {
      const h = createMcpHandler(deps({ ...ALL, tier, groups }, realCore().environment));
      assert.deepEqual((await listed(h)).filter((n) => n.startsWith("environment_")), [], `tools/list at ${groups.join(",")} tier ${tier}`);
      if (!groups.includes("catalog")) continue;
      const verbs = (await call(h, "nexus_find", {})).structuredContent.verbs.map((v: { name: string }) => v.name);
      assert.deepEqual(verbs.filter((n: string) => acting.test(n)), []);
      for (const name of ["environment_start", "environment_share", "environment_stop", "environment_remove"]) {
        assert.equal((await call(h, "nexus_read", { name, arguments: {} })).isError, true, name);
        const direct = (await h({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: {} } })) as { error?: { message: string } };
        assert.match(direct.error?.message ?? "", /unknown tool/, name);
      }
    }
  }
});

// road-to-environments-that-leave-the-project-untouched 3.3: the collision check, asked for with `collisions: true`.
test("3.3: environment_get reads the collision check only when asked, in the session's folder, engine names only", async () => {
  const core = realCore();
  const asked: string[] = [];
  const reading = (cwd: string): CollisionReading => {
    asked.push(cwd);
    return { kind: "read", environment: "shop.main", check: "on", collisions: [{ alias: "api", network: "ae-shop-1_default", projects: ["ae-shop-1", "container pairhand"], services: ["api"] }] };
  };
  const h = createMcpHandler({ ...deps(ALL, core.environment), environmentCollisions: reading } as McpDeps);
  const plain = await get(h, "claude/work/s-in");
  assert.equal(plain.isError, false, plain.content[0]?.text);
  assert.equal("collisions" in plain.structuredContent.result, false, "not asked: not read");
  assert.deepEqual(asked, []);
  const r = await call(h, "nexus_read", { name: "environment_get", arguments: { session: "claude/work/s-in", collisions: true } });
  assert.equal(r.isError, false, r.content[0]?.text);
  assert.deepEqual(r.structuredContent.result.collisions, { check: "on", found: [{ alias: "api", network: "ae-shop-1_default", projects: ["ae-shop-1", "container pairhand"], services: ["api"] }] });
  assert.deepEqual(asked, [work]);
  const failing = createMcpHandler({ ...deps(ALL, core.environment), environmentCollisions: () => ({ kind: "unavailable", reason: "timeout" }) } as McpDeps);
  const f = await call(failing, "nexus_read", { name: "environment_get", arguments: { session: "claude/work/s-in", collisions: true } });
  assert.equal(f.isError, false, "the environment is still named");
  assert.equal(f.structuredContent.result.collisions, null);
});
