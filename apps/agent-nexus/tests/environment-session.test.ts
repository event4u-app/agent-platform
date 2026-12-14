// road-to-environments-started-from-nexus 5.1: the session's environment in its own variables. Nexus reads
// `agent-environment status --json --read-only` once at a session's start, finds the environment with a part in or
// holding the session's folder, and hands the session its id, its loopback address and the command that reads its
// state — never a secret, a share address or a folder. The spawn is injected: no real agent-environment runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { EnvironmentDeps, EnvironmentSpawn } from "../src/environment.js";
import {
  environmentForFolder,
  environmentsOf,
  loopbackUrl,
  placeOf,
  placed,
  readSessionEnvironmentSetting,
  SESSION_ENV_ID,
  SESSION_ENV_KEYS,
  SESSION_ENV_STATUS,
  SESSION_ENV_URL,
  sessionEnvironmentVars,
  setSessionEnvironmentSetting,
  withSessionEnvironment,
} from "../src/environment-session.js";

const json = (o: unknown) => `${JSON.stringify(o)}\n`;

function fake(answer: (args: string[]) => { status: number | null; stdout: string; timedOut?: boolean }, find = true): { deps: EnvironmentDeps; calls: string[][] } {
  const calls: string[][] = [];
  const spawn: EnvironmentSpawn = (_c, args) => {
    calls.push(args);
    const a = answer(args);
    return { status: a.status, stdout: a.stdout, timedOut: a.timedOut ?? false, failed: false };
  };
  return { deps: { find: () => (find ? { file: "/bin/agent-environment", prefix: [] } : null), spawn, env: { PATH: "/x" } }, calls };
}

function tmpTree(): { root: string; main: string; tree: string; other: string } {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-envsess-")));
  const main = path.join(root, "shop");
  const tree = path.join(root, "shop", ".worktrees", "feat-a");
  const other = path.join(root, "elsewhere");
  for (const d of [main, tree, path.join(tree, "src", "deep"), other]) fs.mkdirSync(d, { recursive: true });
  return { root, main, tree, other };
}

const record = (id: string, state: string, dirs: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  id,
  state,
  url: "http://127.0.0.1:47101/",
  trees: Object.fromEntries(Object.entries(dirs).map(([repo, dir]) => [repo, { dir, source: "tree" }])),
  secretKeys: ["STRIPE_KEY"],
  share: { url: "http://192.168.1.4:47101/", by: "person" },
  bind: { address: "0.0.0.0", shared: true },
  ...extra,
});

test("environmentsOf keeps only well-formed records and only id, state, url and the part folders", () => {
  const list = environmentsOf({
    contract: 1,
    environments: [record("shop.feat-a", "ready", { app: "/a" }), { id: 7 }, null, { id: "x y", state: "ready", trees: {} }, record("shop.main", "stopped", { app: "/b" })],
  });
  assert.deepEqual(
    list.map((e) => e.id),
    ["shop.feat-a", "shop.main"],
  );
  assert.deepEqual(Object.keys(list[0]!).sort(), ["dirs", "id", "state", "url"]);
  assert.deepEqual(list[0]!.dirs, ["/a"]);
});

test("loopbackUrl passes only a plain loopback http address; a share, credentials or a query are dropped", () => {
  assert.equal(loopbackUrl("http://127.0.0.1:47101/"), "http://127.0.0.1:47101/");
  assert.equal(loopbackUrl("http://localhost:47101/"), "http://localhost:47101/");
  assert.equal(loopbackUrl("http://[::1]:47101/"), "http://[::1]:47101/");
  for (const bad of ["http://192.168.1.4:47101/", "https://example.com/", "http://user:pw@127.0.0.1:47101/", "http://127.0.0.1:47101/?token=abc", "http://127.0.0.1:47101/#x", "file:///etc/passwd", "javascript:alert(1)", "", 5, null]) {
    assert.equal(loopbackUrl(bad), null, String(bad));
  }
});

test("placeOf: the session's folder inside a part, a running environment before a stopped one, nothing outside", () => {
  const t = tmpTree();
  try {
    const envs = environmentsOf({
      environments: [record("shop.main", "stopped", { app: t.tree }), record("shop.feat-a", "ready", { app: t.tree }), record("shop.x", "ready", { app: t.main })],
    });
    assert.equal(placeOf(envs, path.join(t.tree, "src", "deep"))?.id, "shop.feat-a");
    assert.equal(placeOf(envs, t.tree)?.id, "shop.feat-a");
    // The main checkout holds the tree's folder by name, but the tree is not inside the main's part: the nearest part wins.
    assert.equal(placeOf(envs, t.main)?.id, "shop.x");
    assert.equal(placeOf(envs, t.other), null);
    // A sibling whose name starts like a part is not inside it.
    assert.equal(placeOf(environmentsOf({ environments: [record("a.b", "ready", { app: t.main })] }), `${t.main}-copy`), null);
    // Through a link: compared by real paths.
    const link = path.join(t.root, "link");
    fs.symlinkSync(t.tree, link, "junction");
    assert.equal(placeOf(envs, link)?.id, "shop.feat-a");
  } finally {
    fs.rmSync(t.root, { recursive: true, force: true });
  }
});

test("placeOf on Windows compares without case and with either slash", () => {
  const envs = environmentsOf({ environments: [record("shop.feat-a", "ready", { app: "C:\\Work\\Shop\\.worktrees\\feat-a" })] });
  assert.equal(placeOf(envs, "c:/work/shop/.worktrees/FEAT-A/src", "win32", (p) => p)?.id, "shop.feat-a");
  assert.equal(placeOf(envs, "c:/work/shop", "win32", (p) => p), null);
});

test("environmentForFolder runs one read-only status and names the environment", () => {
  const t = tmpTree();
  try {
    const f = fake(() => ({ status: 0, stdout: json({ contract: 1, environments: [record("shop.feat-a", "ready", { app: t.tree })], warnings: [] }) }));
    const r = environmentForFolder(t.tree, f.deps);
    assert.deepEqual(f.calls, [["status", "--json", "--read-only"]]);
    assert.deepEqual(r, { kind: "found", environment: { id: "shop.feat-a", state: "ready", url: "http://127.0.0.1:47101/", statusCommand: "agent-environment status shop.feat-a --json --read-only" } });
    assert.equal(JSON.stringify(r).includes("STRIPE_KEY"), false);
    assert.equal(JSON.stringify(r).includes("192.168"), false);
    assert.equal(JSON.stringify(r).includes(t.tree), false);
    assert.deepEqual(environmentForFolder(t.other, f.deps), { kind: "none" });
  } finally {
    fs.rmSync(t.root, { recursive: true, force: true });
  }
});

test("environmentForFolder: absent, a failure, a timeout and a wrong contract name nothing", () => {
  assert.deepEqual(environmentForFolder("/x", fake(() => ({ status: 0, stdout: "" }), false).deps), { kind: "absent" });
  assert.deepEqual(environmentForFolder("/x", fake(() => ({ status: null, stdout: "", timedOut: true })).deps), { kind: "unavailable", reason: "timeout" });
  assert.deepEqual(environmentForFolder("/x", fake(() => ({ status: 0, stdout: json({ contract: 3, environments: [] }) })).deps), { kind: "unavailable", reason: "contract" });
  assert.deepEqual(environmentForFolder("/x", fake(() => ({ status: 3, stdout: json({ contract: 1, error: { exit: 3, message: "no" } }) })).deps), { kind: "unavailable", reason: "failed" });
  assert.deepEqual(environmentForFolder("", fake(() => ({ status: 0, stdout: "" })).deps), { kind: "none" });
});

test("sessionEnvironmentVars: id, loopback address and the state command; no address when it is not loopback", () => {
  assert.deepEqual(sessionEnvironmentVars({ id: "shop.feat-a", state: "ready", url: "http://127.0.0.1:47101/", statusCommand: "agent-environment status shop.feat-a --json" }), {
    [SESSION_ENV_ID]: "shop.feat-a",
    [SESSION_ENV_URL]: "http://127.0.0.1:47101/",
    [SESSION_ENV_STATUS]: "agent-environment status shop.feat-a --json",
  });
  assert.deepEqual(Object.keys(sessionEnvironmentVars({ id: "a.b", state: "stopped", url: null, statusCommand: "agent-environment status a.b --json" })).sort(), [SESSION_ENV_ID, SESSION_ENV_STATUS].sort());
  assert.deepEqual(sessionEnvironmentVars(null), {});
});

test("withSessionEnvironment: off by default; on, the session's own folder decides and an inherited value never survives", () => {
  const t = tmpTree();
  try {
    const f = fake(() => ({ status: 0, stdout: json({ contract: 1, environments: [record("shop.feat-a", "ready", { app: t.tree })] }) }));
    const inherited = { PATH: "/x", [SESSION_ENV_ID]: "other.env", [SESSION_ENV_URL]: "http://127.0.0.1:1/", [SESSION_ENV_STATUS]: "x" };
    // Off: nothing is read, the inherited names are dropped (they would name another session's environment).
    const off = withSessionEnvironment(inherited, t.tree, { enabled: () => false, deps: f.deps });
    assert.equal(f.calls.length, 0);
    for (const k of SESSION_ENV_KEYS) assert.equal(off[k], undefined);
    assert.equal(off.PATH, "/x");
    // On, in the tree: its environment.
    const on = withSessionEnvironment(inherited, path.join(t.tree, "src"), { enabled: () => true, deps: f.deps });
    assert.equal(on[SESSION_ENV_ID], "shop.feat-a");
    assert.equal(on[SESSION_ENV_URL], "http://127.0.0.1:47101/");
    // On, elsewhere: none, and the inherited one is gone.
    const none = withSessionEnvironment(inherited, t.other, { enabled: () => true, deps: f.deps });
    for (const k of SESSION_ENV_KEYS) assert.equal(none[k], undefined);
    // The input is not changed.
    assert.equal(inherited[SESSION_ENV_ID], "other.env");
  } finally {
    fs.rmSync(t.root, { recursive: true, force: true });
  }
});

test("withSessionEnvironment never starts anything: only the read-only status is ever run", () => {
  const t = tmpTree();
  try {
    const f = fake(() => ({ status: 0, stdout: json({ contract: 1, environments: [record("shop.feat-a", "stopped", { app: t.tree })] }) }));
    const on = withSessionEnvironment({} as Record<string, string | undefined>, t.tree, { enabled: () => true, deps: f.deps });
    assert.equal(on[SESSION_ENV_ID], "shop.feat-a");
    assert.deepEqual(f.calls, [["status", "--json", "--read-only"]]);
  } finally {
    fs.rmSync(t.root, { recursive: true, force: true });
  }
});

test("the setting ships off and is turned on and off again", () => {
  assert.equal(readSessionEnvironmentSetting(), false);
  setSessionEnvironmentSetting(true);
  assert.equal(readSessionEnvironmentSetting(), true);
  setSessionEnvironmentSetting(false);
  assert.equal(readSessionEnvironmentSetting(), false);
});

test("the overlays name every key: undefined (spawn drops it) or empty (tmux -e cannot unset) when there is none", async () => {
  const { sessionEnvironmentOverlay, tmuxEnvironmentOverlay } = await import("../src/environment-session.js");
  const t = tmpTree();
  try {
    const f = fake(() => ({ status: 0, stdout: json({ contract: 1, environments: [record("shop.feat-a", "ready", { app: t.tree })] }) }));
    const found = sessionEnvironmentOverlay(t.tree, { enabled: () => true, deps: f.deps });
    assert.deepEqual(Object.keys(found).sort(), [...SESSION_ENV_KEYS].sort());
    assert.equal(found[SESSION_ENV_ID], "shop.feat-a");
    const none = sessionEnvironmentOverlay(t.other, { enabled: () => true, deps: f.deps });
    assert.deepEqual(Object.keys(none).sort(), [...SESSION_ENV_KEYS].sort());
    for (const k of SESSION_ENV_KEYS) assert.equal(none[k], undefined);
    // Spread over an inherited environment, the overlay removes the inherited value once spawn drops undefined.
    assert.equal({ ...{ [SESSION_ENV_ID]: "other.env" }, ...none }[SESSION_ENV_ID], undefined);
    const tmuxOff = tmuxEnvironmentOverlay(t.tree, { enabled: () => false, deps: f.deps });
    assert.deepEqual(tmuxOff, { [SESSION_ENV_ID]: "", [SESSION_ENV_URL]: "", [SESSION_ENV_STATUS]: "" });
    assert.equal(tmuxEnvironmentOverlay(t.tree, { enabled: () => true, deps: f.deps })[SESSION_ENV_URL], "http://127.0.0.1:47101/");
  } finally {
    fs.rmSync(t.root, { recursive: true, force: true });
  }
});

test("the Codex app-server gets the overlay: a value of undefined removes an inherited variable", async () => {
  const { AppServer } = await import("../src/bridge/codex-bridge.js");
  const { EventEmitter } = await import("node:events");
  let seen: NodeJS.ProcessEnv | undefined;
  const fakeSpawn = ((_c: string, _a: string[], o: { env?: NodeJS.ProcessEnv }) => {
    seen = o.env;
    const child = new EventEmitter() as unknown as import("node:child_process").ChildProcess;
    Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: new EventEmitter(), pid: 1, kill: () => true });
    (child.stdout as unknown as { setEncoding: () => void }).setEncoding = () => undefined;
    (child.stderr as unknown as { setEncoding: () => void }).setEncoding = () => undefined;
    return child;
  }) as never;
  const prev = process.env[SESSION_ENV_ID];
  process.env[SESSION_ENV_ID] = "other.env";
  try {
    AppServer.spawn("/bin/codex", "/as/codex/work", fakeSpawn, { [SESSION_ENV_ID]: undefined, [SESSION_ENV_URL]: "http://127.0.0.1:47101/" });
  } finally {
    if (prev === undefined) delete process.env[SESSION_ENV_ID];
    else process.env[SESSION_ENV_ID] = prev;
  }
  assert.equal(seen?.[SESSION_ENV_ID], undefined);
  assert.equal(seen?.[SESSION_ENV_URL], "http://127.0.0.1:47101/");
  assert.equal(seen?.CODEX_HOME, "/as/codex/work");
});

test("review: the advertised command reads without a sweep (--read-only), so following it changes nothing", () => {
  assert.equal(placed({ id: "a.b", state: "ready", url: null, dirs: [] }).statusCommand, "agent-environment status a.b --json --read-only");
});

test("review: a state outside the product's states is 'unknown', and an address with a path is dropped", () => {
  const list = environmentsOf({ environments: [{ id: "a.b", state: "internal-project", url: "http://127.0.0.1:47101/private/token-value", trees: {} }] });
  assert.equal(list[0]!.state, "unknown");
  assert.equal(list[0]!.url, null);
  for (const s of ["starting", "ready", "degraded", "failed", "stopped", "parked"]) assert.equal(environmentsOf({ environments: [{ id: "a.b", state: s, trees: {} }] })[0]!.state, s);
});

test("review: an answer without an environments array is not an empty machine", () => {
  for (const environments of [null, undefined, {}, "x"]) {
    const f = fake(() => ({ status: 0, stdout: json({ contract: 1, environments }) }));
    assert.deepEqual(environmentForFolder("/x", f.deps), { kind: "unavailable", reason: "not-json" });
  }
});

test("review: `..` after a link is resolved on disk, not by name (POSIX)", { skip: process.platform === "win32" ? "symlinks need privileges on Windows; the Windows rule is pinned above" : false }, () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-envsess-dot-")));
  try {
    const child = path.join(root, "nested", "child");
    fs.mkdirSync(child, { recursive: true });
    fs.symlinkSync(child, path.join(root, "link"));
    const envs = environmentsOf({ environments: [record("top.main", "ready", { app: root }), record("nested.main", "stopped", { app: path.join(root, "nested") })] });
    // On disk root/link/.. is root/nested.
    assert.equal(placeOf(envs, path.join(root, "link") + "/.."), envs[1]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("review: remote environment.status refuses an answer without an environments array", async () => {
  const { environmentStatusAnswer } = await import("../src/remote.js");
  for (const titles of [false, true]) {
    const r = environmentStatusAnswer({ kind: "json", exit: 0, json: { contract: 1, environments: null } }, titles);
    assert.equal(r.ok, false);
  }
});

test("review: an ACP chat's agent gets the overlay; undefined removes an inherited value", async () => {
  const { spawnAcp } = await import("../src/bridge/acp-bridge.js");
  const { EventEmitter } = await import("node:events");
  let seen: NodeJS.ProcessEnv | undefined;
  const fakeSpawn = ((_c: string, _a: string[], o: { env?: NodeJS.ProcessEnv }) => {
    seen = o.env;
    const child = new EventEmitter() as unknown as import("node:child_process").ChildProcess;
    const out = new EventEmitter() as InstanceType<typeof EventEmitter> & { setEncoding?: () => void };
    out.setEncoding = () => undefined;
    Object.assign(child, { stdout: out, stderr: out, stdin: new EventEmitter(), pid: 1, kill: () => true });
    return child;
  }) as never;
  const prev = process.env[SESSION_ENV_ID];
  process.env[SESSION_ENV_ID] = "other.env";
  try {
    spawnAcp("/bin/agent", [], "/w", "/x", fakeSpawn, { [SESSION_ENV_ID]: undefined, [SESSION_ENV_STATUS]: "agent-environment status a.b --json --read-only" });
  } finally {
    if (prev === undefined) delete process.env[SESSION_ENV_ID];
    else process.env[SESSION_ENV_ID] = prev;
  }
  assert.equal(seen?.[SESSION_ENV_ID], undefined);
  assert.equal(seen?.[SESSION_ENV_STATUS], "agent-environment status a.b --json --read-only");
  assert.equal(seen?.PATH, "/x");
});

test("review: every tmux start and restart names the folder's environment unless the caller already did", async () => {
  const { TmuxHost } = await import("../src/host/tmux-host.js");
  const seen: string[] = [];
  const read = (cwd: string) => (seen.push(cwd), { [SESSION_ENV_ID]: "shop.feat-a", [SESSION_ENV_URL]: "", [SESSION_ENV_STATUS]: "s" });
  const o = { provider: "claude", account: "work", configDir: "/c", cwd: "/w/tree", bin: "/bin/claude", env: { AGENT_CONFIG_HOME: "/ac" } as Record<string, string> };
  const out = TmuxHost.withSessionEnvironment(o, read);
  assert.deepEqual(seen, ["/w/tree"]);
  assert.equal(out.env?.[SESSION_ENV_ID], "shop.feat-a");
  assert.equal(out.env?.AGENT_CONFIG_HOME, "/ac");
  // Already named by the caller (the terminal start): not read again, the caller's value stays.
  const named = TmuxHost.withSessionEnvironment({ ...o, env: { [SESSION_ENV_ID]: "", [SESSION_ENV_URL]: "", [SESSION_ENV_STATUS]: "" } }, read);
  assert.equal(seen.length, 1);
  assert.equal(named.env?.[SESSION_ENV_ID], "");
  assert.ok(TmuxHost.envArgs(out, "claude/work/x").includes(`${SESSION_ENV_ID}=shop.feat-a`));
});
