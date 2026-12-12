// The switch tools under `mcp serve --scope`: an agent scoped to one folder neither reads nor opens
// nor decides switch requests about sessions outside it (docs/contracts/mcp.md § --scope).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore, type SwitchRequest } from "../src/link/requests.js";
import { inScope, parseDoor, type Door } from "../src/link/door.js";
import { planMove, type MoveContext } from "../src/link/execute.js";
import { appendEvent, clearedRecord, eventFile } from "../src/hooks.js";
import { ROOT } from "../src/profiles.js";
import { switchSessionFolder } from "../src/link/session-folder.js";
import { findTarget } from "../src/commands/bridge.js";
import { readSources } from "../src/link/read-sources.js";

const T0 = Date.parse("2026-11-05T12:00:00Z");
const RESET = new Date(T0 + 3_600_000).toISOString();
const CAND = [{ target: "claude/home", provider: "claude" as const, fill: 5, resetsAt: null, how: ["after-turn" as const, "now" as const] }];

const tmp = (p: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));

/** A scope with folders around it that only look inside: a prefix sibling, a link out, `..` out, and a Windows-style spelling. */
function world() {
  const scope = tmp("asw-swscope-");
  const inside = path.join(scope, "app");
  fs.mkdirSync(inside);
  const sibling = `${scope}-other`;
  fs.mkdirSync(sibling);
  const outside = tmp("asw-swscope-out-");
  const link = path.join(scope, "link");
  fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  // Not collapsed by name: the file system walks app/../.. up out of the scope into the sibling.
  const dots = [scope, "app", "..", "..", path.basename(sibling)].join(path.sep);
  // win32: the same folder spelled in upper case is the same folder (inside); elsewhere `C:\…` is a relative name, not this folder (outside).
  const win = process.platform === "win32" ? inside.toUpperCase() : `C:\\${path.basename(scope)}\\app`;
  const winInside = process.platform === "win32";
  const folders: Record<string, string | null> = {
    "claude/work/sid-in": inside,
    "claude/work/sid-sib": sibling,
    "claude/work/sid-out": outside,
    "claude/work/sid-link": link,
    "claude/work/sid-dots": dots,
    "claude/work/sid-win": win,
    "claude/work/sid-unknown": null,
  };
  return { scope, inside, outside, folders, winInside };
}

const OUT = ["claude/work/sid-sib", "claude/work/sid-out", "claude/work/sid-link", "claude/work/sid-dots", "claude/work/sid-unknown"];

function deps(over: Partial<McpDeps> = {}): McpDeps {
  const store = new RequestStore(fs.mkdtempSync(path.join(os.tmpdir(), "asw-swscope-store-")), () => T0);
  return {
    version: "9.9.9",
    now: () => T0,
    enabled: () => true,
    status: () => ({}),
    limits: () => ({ v: 1, at: new Date(T0).toISOString(), accounts: [] }),
    whoami: () => ({ account: "claude/work", session: "claude/work/sid-in", source: "test" }),
    store: () => store,
    request: (s, a) =>
      s.raise({
        account: a.account ?? a.session!.split("/").slice(0, 2).join("/"),
        session: a.session ?? null,
        reason: { window: "five_hour", fill: 91, resetsAt: RESET },
        raisedBy: a.raisedBy,
        candidates: CAND,
      }),
    decide: (s, a) => s.decide(a.id, a.decision === "approve" ? { kind: "approve", target: a.target ?? "claude/home", how: a.how ?? "after-turn", by: a.by, ...(a.scope ? { scope: a.scope } : {}) } : { kind: a.decision, by: a.by }),
    ...over,
  };
}

const scoped = (scope: string, groups: Door["groups"] = ["link"]): Door => ({ tier: 2, groups, readOnly: false, scope });

type Res = { result: { isError: boolean; structuredContent: any; content: { text: string }[] } };
const call = (h: (m: Rpc) => unknown, name: string, args: Record<string, unknown> = {}) => h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) as Res;

/** One request per session key, an account-level one on this account and one on another account. */
function seed(store: RequestStore, keys: string[]): Map<string, SwitchRequest> {
  const out = new Map<string, SwitchRequest>();
  for (const k of keys) out.set(k, store.raise({ account: "claude/work", session: k, reason: { window: "five_hour", fill: 92, resetsAt: RESET }, raisedBy: "as-daemon", candidates: CAND }).request);
  out.set("own-account", store.raise({ account: "claude/work", session: null, reason: { window: "five_hour", fill: 92, resetsAt: RESET }, raisedBy: "as-daemon", candidates: CAND }).request);
  out.set("other-account", store.raise({ account: "codex/cx", session: null, reason: { window: "five_hour", fill: 92, resetsAt: RESET }, raisedBy: "as-daemon", candidates: CAND }).request);
  return out;
}

test("the path tricks land where the file system puts them (fixture check)", async () => {
  const { scope, folders, winInside } = world();
  const { inScope } = await import("../src/link/door.js");
  assert.equal(inScope(scope, folders["claude/work/sid-in"]), true);
  for (const k of OUT) assert.equal(inScope(scope, folders[k]), false, k);
  assert.equal(inScope(scope, folders["claude/work/sid-win"]), winInside, `win-style path on ${process.platform}`);
});

test("switch_list under --scope shows only requests about sessions inside it, and this account's account-level ones", () => {
  const w = world();
  const d = deps({ sessionFolder: (s) => w.folders[s] ?? null, door: scoped(w.scope) });
  const reqs = seed(d.store(), Object.keys(w.folders));
  const h = createMcpHandler(d);
  const ids = (r: Res) => (r.result.structuredContent.items as { id: string }[]).map((x) => x.id).sort();
  const want = [reqs.get("claude/work/sid-in")!.id, reqs.get("own-account")!.id, ...(w.winInside ? [reqs.get("claude/work/sid-win")!.id] : [])].sort();
  assert.deepEqual(ids(call(h, "switch_list")), want);
  assert.deepEqual(ids(call(h, "switch_list", { all: true })), want);
  for (const k of OUT) {
    const got = ids(call(h, "switch_list", { session: k }));
    assert.ok(!got.includes(reqs.get(k)!.id), `${k}'s own request is not listed through the session filter`);
  }
  assert.ok(!ids(call(h, "switch_list", { session: "codex/cx/x" })).includes(reqs.get("other-account")!.id), "another account's account-level request stays out");
  // Through the catalog the same tool answers the same rows.
  const hc = createMcpHandler({ ...d, door: scoped(w.scope, ["link", "catalog"]) });
  const via = call(hc, "nexus_read", { name: "switch_list" }).result.structuredContent.result as { id: string }[];
  assert.deepEqual(via.map((x) => x.id).sort(), want);
});

test("switch_list without --scope is unchanged: every request, no folder looked up", () => {
  const w = world();
  let looked = 0;
  const d = deps({ sessionFolder: (s) => (looked++, w.folders[s] ?? null) });
  const reqs = seed(d.store(), Object.keys(w.folders));
  const h = createMcpHandler(d);
  assert.equal(call(h, "switch_list").result.structuredContent.items.length, reqs.size);
  assert.equal(looked, 0);
});

test("switch_status under --scope answers a request outside it exactly like an unknown id", () => {
  const w = world();
  const d = deps({ sessionFolder: (s) => w.folders[s] ?? null, door: scoped(w.scope) });
  const reqs = seed(d.store(), Object.keys(w.folders));
  const h = createMcpHandler(d);
  assert.equal(call(h, "switch_status", { id: reqs.get("claude/work/sid-in")!.id }).result.isError, false);
  assert.equal(call(h, "switch_status", { id: reqs.get("own-account")!.id }).result.isError, false, "this account's account-level request");
  for (const k of [...OUT, "other-account"]) {
    const id = reqs.get(k)!.id;
    const r = call(h, "switch_status", { id });
    assert.equal(r.result.isError, true, k);
    assert.equal(r.result.content[0].text, `no switch request ${id}`, `${k}: indistinguishable from an unknown id`);
  }
  assert.equal(call(h, "switch_status", { id: reqs.get("claude/work/sid-win")!.id }).result.isError, !w.winInside, `win-style path on ${process.platform}`);
  // Unscoped: every id answers.
  const free = createMcpHandler({ ...d, door: undefined });
  for (const r of reqs.values()) assert.equal(call(free, "switch_status", { id: r.id }).result.isError, false);
});

test("switch_request under --scope opens nothing for a session or account outside it", () => {
  const w = world();
  const d = deps({ sessionFolder: (s) => w.folders[s] ?? null, door: scoped(w.scope) });
  const h = createMcpHandler(d);
  const count = () => d.store().peekAll().length;
  for (const k of OUT) {
    const r = call(h, "switch_request", { session: k });
    assert.equal(r.result.isError, true, k);
    assert.match(r.result.content[0].text, /outside this server's scope \(--scope\)/, k);
  }
  const win = call(h, "switch_request", { session: "claude/work/sid-win" });
  assert.equal(win.result.isError, !w.winInside, `win-style path on ${process.platform}`);
  const other = call(h, "switch_request", { account: "codex/cx" });
  assert.equal(other.result.isError, true, "another account's account-level request");
  assert.match(other.result.content[0].text, /--scope/);
  // A session named with a mismatched account is judged by the session.
  assert.equal(call(h, "switch_request", { session: "claude/work/sid-out", account: "claude/work" }).result.isError, true);
  assert.equal(count(), w.winInside ? 1 : 0, "nothing opened outside the scope");
  assert.equal(call(h, "switch_request", { session: "claude/work/sid-in" }).result.isError, false, "a session inside");
  assert.equal(call(h, "switch_request").result.isError, false, "this session, inside");
  assert.equal(call(h, "switch_request", { account: "claude/work" }).result.isError, false, "this account while this session is inside");
});

test("switch_request under --scope: this session outside, or a scope with no way to learn folders, fails closed", () => {
  const w = world();
  const away = createMcpHandler(deps({ sessionFolder: (s) => w.folders[s] ?? null, door: scoped(w.scope), whoami: () => ({ account: "claude/work", session: "claude/work/sid-out", source: "test" }) }));
  assert.equal(call(away, "switch_request").result.isError, true, "this session outside the scope");
  assert.equal(call(away, "switch_request", { account: "claude/work" }).result.isError, true, "this account while this session is outside");
  const blind = createMcpHandler(deps({ door: scoped(w.scope) }));
  assert.equal(call(blind, "switch_request").result.isError, true, "no folder source: refused");
  assert.equal(call(blind, "switch_list").result.structuredContent.items.length, 0);
  // Session unknown (Codex): the account-level request is judged by the folder the server runs in.
  const codexIn = createMcpHandler(deps({ sessionFolder: () => null, home: w.inside, door: scoped(w.scope), whoami: () => ({ account: "codex/cx", session: null, source: "test" }) }));
  assert.equal(call(codexIn, "switch_request").result.isError, false, "server folder inside: this account");
  const codexOut = createMcpHandler(deps({ sessionFolder: () => null, home: w.outside, door: scoped(w.scope), whoami: () => ({ account: "codex/cx", session: null, source: "test" }) }));
  assert.equal(call(codexOut, "switch_request").result.isError, true, "server folder outside");
  const codexNoHome = createMcpHandler(deps({ sessionFolder: () => null, door: scoped(w.scope), whoami: () => ({ account: "codex/cx", session: null, source: "test" }) }));
  assert.equal(call(codexNoHome, "switch_request").result.isError, true, "server folder unknown");
  // Unscoped: anything goes, as before.
  const free = createMcpHandler(deps());
  for (const k of OUT) assert.equal(call(free, "switch_request", { session: k }).result.isError, false, k);
});

test("switch_decide under --scope refuses a request about a session outside it, even on this account", () => {
  const w = world();
  // A caller whose session is unknown owns every request on its account (notMine): the scope must still hold.
  const d = deps({ sessionFolder: (s) => w.folders[s] ?? null, home: w.inside, door: scoped(w.scope), whoami: () => ({ account: "claude/work", session: null, source: "test" }) });
  const reqs = seed(d.store(), Object.keys(w.folders));
  const h = createMcpHandler(d);
  for (const k of OUT) {
    const id = reqs.get(k)!.id;
    const r = call(h, "switch_decide", { id, decision: "decline" });
    assert.equal(r.result.isError, true, k);
    assert.equal(r.result.content[0].text, `no switch request ${id}`, k);
    assert.equal(d.store().peek(id)!.state, "open", `${k} stays undecided`);
  }
  assert.equal(call(h, "switch_decide", { id: reqs.get("claude/work/sid-in")!.id, decision: "decline" }).result.isError, false);
  assert.equal(call(h, "switch_decide", { id: reqs.get("own-account")!.id, decision: "snooze" }).result.isError, false);
  // Unscoped: notMine alone, as before.
  const d2 = deps({ whoami: () => ({ account: "claude/work", session: null, source: "test" }) });
  const r2 = seed(d2.store(), ["claude/work/sid-out"]);
  assert.equal(call(createMcpHandler(d2), "switch_decide", { id: r2.get("claude/work/sid-out")!.id, decision: "decline" }).result.isError, false);
});

// ---- review round 1 ---------------------------------------------------------------------------

let seq = 0;
/** A Claude transcript in this test's own state folder (isolate-state), recorded in `cwd`. */
function seedSession(account: string, cwd: string): string {
  const id = `scope-${process.pid}-${++seq}-0000`;
  const dir = path.join(ROOT, "claude", account, "config", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date(T0).toISOString();
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: "user", uuid: `u${seq}`, cwd, sessionId: id, timestamp: at, message: { role: "user", content: "hi" } }) + "\n");
  return `claude/${account}/${id}`;
}
/** `successor` continues `parent` after a /clear: lookups by the parent's key now land on the successor. */
function clearInto(parent: string, successor: string, cwd: string): void {
  const [, account, id] = successor.split("/");
  appendEvent(eventFile(ROOT, "claude", account), clearedRecord(id, { parent, kind: "cleared", source: "bridge" } as Parameters<typeof clearedRecord>[1], cwd, new Date(T0).toISOString()));
}

test("review H1: the production folder lookup judges exactly the session named, never its /clear successor", () => {
  const w = world();
  const acct = `scopea${process.pid}`;
  const plain = seedSession(acct, w.inside);
  assert.equal(switchSessionFolder(plain), w.inside, "a real session resolves to its own folder");
  // Out-of-scope original, in-scope successor: the move acts on the original's id, so it must not pass.
  const outOrig = seedSession(acct, w.outside);
  const inSucc = seedSession(acct, w.inside);
  clearInto(outOrig, inSucc, w.inside);
  assert.equal(inScope(w.scope, switchSessionFolder(outOrig)), false, "original outside, successor inside: outside");
  // In-scope original, out-of-scope successor: a move by id resolving to the successor lands outside.
  const inOrig = seedSession(acct, w.inside);
  const outSucc = seedSession(acct, w.outside);
  clearInto(inOrig, outSucc, w.outside);
  assert.equal(inScope(w.scope, switchSessionFolder(inOrig)), false, "original inside, successor outside: outside");
  // Both in one folder: that folder.
  const a = seedSession(acct, w.inside);
  const b = seedSession(acct, w.inside);
  clearInto(a, b, w.inside);
  assert.equal(switchSessionFolder(a), w.inside);
  assert.equal(switchSessionFolder(`claude/${acct}/nosuch-0000`), null);
  // Through the switch tools with the production lookup.
  const d = deps({ sessionFolder: switchSessionFolder, door: scoped(w.scope), whoami: () => ({ account: `claude/${acct}`, session: plain, source: "test" }) });
  const h = createMcpHandler(d);
  assert.equal(call(h, "switch_request", { session: outOrig }).result.isError, true);
  assert.match(call(h, "switch_request", { session: outOrig }).result.content[0].text, /--scope/);
  assert.equal(call(h, "switch_request", { session: plain }).result.isError, false);
});

/** Every context the executor may meet at approval time. */
const CTXS: MoveContext[] = [
  { busy: () => false, hosted: () => false },
  { busy: () => true, hosted: () => false },
  { busy: () => false, hosted: () => true },
  { busy: () => true, hosted: () => true },
];

test("review H2: under --scope an approval goes through only when no move it plans can rebind the account", () => {
  const w = world();
  const decided: { provider: string; how: string; level: string; ok: boolean }[] = [];
  for (const provider of ["claude", "codex"] as const) {
    for (const how of ["after-turn", "now", "handoff"] as const) {
      for (const level of ["session", "account"] as const) {
        const account = `${provider}/work`;
        const session = level === "session" ? `${account}/sid-in` : null;
        const d = deps({ sessionFolder: () => w.inside, home: w.inside, door: scoped(w.scope), whoami: () => ({ account, session: `${account}/sid-in`, source: "test" }) });
        const cand = [{ target: `${provider}/home`, provider, fill: 5, resetsAt: null, how: [how] }];
        const r = d.store().raise({ account, session, reason: { window: "five_hour", fill: 92, resetsAt: RESET }, raisedBy: "as-daemon", candidates: cand }).request;
        const out = call(createMcpHandler(d), "switch_decide", { id: r.id, decision: "approve", target: `${provider}/home`, how });
        const stored = d.store().peek(r.id)!;
        decided.push({ provider, how, level, ok: !out.result.isError });
        if (out.result.isError) {
          assert.match(out.result.content[0].text, /decides it in Agent Nexus/, `${provider} ${how} ${level}`);
          assert.equal(stored.state, "open", "refused: nothing decided");
          continue;
        }
        assert.equal((stored.decision as { scope?: string }).scope, w.scope, "the approval records the scope it was judged under");
        // Carried through move planning: no context turns it into an account-wide rebind.
        for (const ctx of CTXS) {
          const plan = planMove(stored, ctx);
          assert.notEqual(plan.argv?.[0], "rebind", `${provider} ${how} ${level}: ${JSON.stringify(plan.argv)}`);
          if (plan.argv) assert.ok(plan.argv.includes("sid-in"), "the move names the session itself");
        }
      }
    }
  }
  const allowed = decided.filter((x) => x.ok).map((x) => `${x.provider} ${x.how} ${x.level}`).sort();
  assert.deepEqual(allowed, ["claude handoff session", "codex handoff session"], "a Codex takeover writes trust entries outside the scope: decided in the app");
  // Decline and snooze stay open for an account-level request inside; unscoped approve is unchanged.
  const d = deps({ home: w.inside, door: scoped(w.scope) });
  const acc = d.store().raise({ account: "claude/work", session: null, reason: { window: "five_hour", fill: 92, resetsAt: RESET }, raisedBy: "as-daemon", candidates: CAND }).request;
  assert.equal(call(createMcpHandler({ ...d, whoami: () => ({ account: "claude/work", session: null, source: "test" }) }), "switch_decide", { id: acc.id, decision: "decline" }).result.isError, false);
  const free = deps();
  const fr = free.store().raise({ account: "claude/work", session: "claude/work/sid-in", reason: { window: "five_hour", fill: 92, resetsAt: RESET }, raisedBy: "as-daemon", candidates: CAND }).request;
  assert.equal(call(createMcpHandler(free), "switch_decide", { id: fr.id, decision: "approve" }).result.isError, false, "unscoped: a Claude approval as before");
});

test("review M: the registered scope is not re-resolved — swapping its folder for a link later does not move it", () => {
  const base = tmp("asw-swscope-swap-");
  const repo = path.join(base, "repo");
  const elsewhere = path.join(base, "elsewhere");
  fs.mkdirSync(repo);
  fs.mkdirSync(path.join(elsewhere, "x"), { recursive: true });
  const door: Door = { ...parseDoor({ scope: repo }), groups: ["link"] };
  const d = deps({ sessionFolder: () => path.join(repo, "x"), door, whoami: () => ({ account: "claude/work", session: "claude/work/sid-x", source: "test" }) });
  const h = createMcpHandler(d);
  fs.renameSync(repo, `${repo}.bak`);
  fs.symlinkSync(elsewhere, repo, process.platform === "win32" ? "junction" : "dir");
  assert.equal(inScope(door.scope, path.join(elsewhere, "x")), false, "the scope stays the folder registered");
  assert.equal(call(h, "switch_request", { session: "claude/work/sid-x" }).result.isError, true, "repo/x now lies elsewhere: outside");
});

// The built server over real stdio, the way a host starts it: the production wiring of the folder lookups.
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const built = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

async function serveIn(home: string, cwd: string, args: string[]) {
  const { spawn, spawnSync } = await import("node:child_process");
  const env = { ...process.env, AGENT_SWITCH_HOME: home, CLAUDE_CONFIG_DIR: path.join(home, "claude", "work", "config"), CODEX_HOME: "", AGENT_SWITCH_HOST_PANE: "" };
  spawnSync(process.execPath, [CLI, "link", "on"], { env }); // the link ships off
  const child = spawn(process.execPath, [CLI, "mcp", "serve", ...args], { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const waiting = new Map<number, (m: any) => void>();
  child.stdout.on("data", (b) => {
    buf += b;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const m = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      waiting.get(m.id)?.(m);
    }
  });
  let id = 0;
  const ask = (method: string, params: object = {}) =>
    new Promise<any>((resolve) => {
      waiting.set(++id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  await ask("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "scope-test" }, capabilities: {} });
  return { call: (name: string, a: object = {}) => ask("tools/call", { name, arguments: a }), close: () => new Promise((r) => (child.on("close", r), child.stdin.end())) };
}

test("built: `mcp serve --scope` judges a named session by its recorded folder, and an unknown caller by the folder it runs in", built, async () => {
  const home = tmp("asw-swscope-home-");
  const repo = path.join(home, "repo");
  const other = path.join(home, "other");
  fs.mkdirSync(repo);
  fs.mkdirSync(other);
  const sid = (cwd: string, id: string) => {
    const dir = path.join(home, "claude", "work", "config", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: "user", uuid: "u1", cwd, sessionId: id, timestamp: new Date().toISOString(), message: { role: "user", content: "hi" } }) + "\n");
    return `claude/work/${id}`;
  };
  const inKey = sid(repo, "aaaa1111-0000");
  const outKey = sid(other, "bbbb2222-0000");
  const scopeErr = /outside this server's scope/;
  const inside = await serveIn(home, repo, ["--scope", repo]);
  try {
    // Past the scope the request fails on the empty limits (no account can take work): proof it was judged inside.
    const a = (await inside.call("switch_request", { session: inKey })).result;
    assert.doesNotMatch(a.content[0].text, scopeErr, a.content[0].text);
    const b = (await inside.call("switch_request", { session: outKey })).result;
    assert.equal(b.isError, true);
    assert.match(b.content[0].text, scopeErr);
    // No session of its own (no live registry entry): this account, judged by the server's own folder.
    const c = (await inside.call("switch_request")).result;
    assert.doesNotMatch(c.content[0].text, scopeErr, c.content[0].text);
  } finally {
    await inside.close();
  }
  const away = await serveIn(home, other, ["--scope", repo]);
  try {
    const c = (await away.call("switch_request")).result;
    assert.equal(c.isError, true);
    assert.match(c.content[0].text, scopeErr, "the server runs outside its scope: its own account-level request is refused");
  } finally {
    await away.close();
  }
});

// ---- review round 2 ---------------------------------------------------------------------------

/** A hook event the agent's host recorded for `key` in `cwd` (where a lookup by id says it runs now). */
function hookAt(key: string, cwd: string): void {
  const [, account, id] = key.split("/");
  appendEvent(eventFile(ROOT, "claude", account), { event: "Stop", sessionId: id, cwd, at: new Date(T0).toISOString() } as Parameters<typeof appendEvent>[1]);
}

test("review2 #3: every folder a move uses is judged — the transcript's start folder and its latest recorded one", () => {
  const w = world();
  const acct = `scopeb${process.pid}`;
  const h = createMcpHandler(deps({ sessionFolder: switchSessionFolder, door: scoped(w.scope), whoami: () => ({ account: `claude/${acct}`, session: null, source: "test" }), home: w.inside }));
  const startOut = seedSession(acct, w.outside);
  hookAt(startOut, w.inside);
  assert.equal(call(h, "switch_request", { session: startOut }).result.isError, true, "started outside, now inside: the handoff reads the start folder");
  const nowOut = seedSession(acct, w.inside);
  hookAt(nowOut, w.outside);
  assert.equal(call(h, "switch_request", { session: nowOut }).result.isError, true, "started inside, now outside");
  const sub = path.join(w.inside, "sub");
  fs.mkdirSync(sub);
  const moved = seedSession(acct, w.inside);
  hookAt(moved, sub);
  assert.equal(call(h, "switch_request", { session: moved }).result.isError, false, "both inside the scope");
});

/** A Codex rollout in this test's state folder: the folder is in `session_meta.payload.cwd`, never top-level. */
function seedCodex(account: string, cwd: string): string {
  const id = `0000${String(process.pid).padStart(4, "0").slice(-4)}-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const dir = path.join(ROOT, "codex", account, "config", "sessions", "2026", "11", "05");
  fs.mkdirSync(dir, { recursive: true });
  const lines = [{ timestamp: new Date(T0).toISOString(), type: "session_meta", payload: { id, cwd, originator: "codex_cli_rs" } }, { type: "event_msg", payload: { type: "user_message", message: "hi" } }];
  fs.writeFileSync(path.join(dir, `rollout-2026-11-05T12-00-00-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return `codex/${account}/${id}`;
}

test("review2 #5: a Codex session resolves to the folder its rollout records, through the production lookup", () => {
  const w = world();
  const acct = `scopec${process.pid}`;
  const inKey = seedCodex(acct, w.inside);
  const outKey = seedCodex(acct, w.outside);
  assert.equal(switchSessionFolder(inKey), w.inside);
  assert.equal(switchSessionFolder(outKey), w.outside);
  const d = deps({ sessionFolder: switchSessionFolder, door: scoped(w.scope), whoami: () => ({ account: `codex/${acct}`, session: null, source: "test" }), home: w.inside });
  const req = (k: string) => d.store().raise({ account: `codex/${acct}`, session: k, reason: { window: "five_hour", fill: 92, resetsAt: RESET }, raisedBy: "as-daemon", candidates: CAND }).request;
  const a = req(inKey);
  const b = req(outKey);
  const ids = (call(createMcpHandler(d), "switch_list").result.structuredContent.items as { id: string }[]).map((x) => x.id);
  assert.ok(ids.includes(a.id), "a Codex request inside the scope is listed");
  assert.ok(!ids.includes(b.id));
});

test("review2 #6: the scope parseDoor resolved is the one the server keeps — nothing resolves it a second time", () => {
  const base = tmp("asw-swscope-once-");
  const repo = path.join(base, "repo");
  const elsewhere = path.join(base, "elsewhere");
  fs.mkdirSync(repo);
  fs.mkdirSync(path.join(elsewhere, "x"), { recursive: true });
  const door: Door = parseDoor({ scope: repo });
  // Swapped between registration and the handler's start.
  fs.renameSync(repo, `${repo}.bak`);
  fs.symlinkSync(elsewhere, repo, process.platform === "win32" ? "junction" : "dir");
  const h = createMcpHandler(deps({ sessionFolder: () => path.join(elsewhere, "x"), door, whoami: () => ({ account: "claude/work", session: "claude/work/sid-x", source: "test" }) }));
  assert.equal(call(h, "switch_request", { session: "claude/work/sid-x" }).result.isError, true);
  // A door built by hand (no parseDoor) is still resolved once, by the handler.
  const raw = tmp("asw-swscope-raw-");
  const h2 = createMcpHandler(deps({ sessionFolder: () => path.join(raw, "y"), door: { tier: 2, groups: ["link"], readOnly: false, scope: raw }, whoami: () => ({ account: "claude/work", session: "claude/work/sid-y", source: "test" }) }));
  fs.mkdirSync(path.join(raw, "y"));
  assert.equal(call(h2, "switch_request", { session: "claude/work/sid-y" }).result.isError, false);
});

test("findTarget reads a Codex session's folder from its rollout, so the read group judges Codex sessions by their real folder", () => {
  const w = world();
  const acct = `scoped${process.pid}`;
  const inKey = seedCodex(acct, w.inside);
  const outKey = seedCodex(acct, w.outside);
  const t = findTarget(inKey);
  assert.ok(!("error" in t), JSON.stringify(t));
  assert.equal((t as { cwd: string }).cwd, w.inside);
  assert.equal(readSources.session(outKey)?.cwd, w.outside);
  const h = createMcpHandler(deps({ door: scoped(w.scope, ["sessions"]), read: readSources }));
  const got = call(h, "session_get", { session: inKey });
  assert.equal(got.result.isError, false, got.result.content[0].text);
  assert.equal(got.result.structuredContent.key, inKey);
  const hidden = call(h, "session_get", { session: outKey });
  assert.equal(hidden.result.isError, true, "a Codex session outside the scope stays hidden");
  assert.match(hidden.result.content[0].text, /--scope/);
});
