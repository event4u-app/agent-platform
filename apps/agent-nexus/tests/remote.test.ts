import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { liveRemote, readRemote, remoteControlArgs, remoteControlName, rpc, RPC_METHODS, setClips, setRemoteControl, setSsh, windowsBusy, type RpcDeps } from "../src/remote.js";

test("windowsBusy: a lock deleted but not yet closed (EPERM) waits on Windows, and only there", () => {
  for (const code of ["EPERM", "EACCES", "EBUSY"]) {
    assert.equal(windowsBusy(Object.assign(new Error(code), { code }), "win32"), true, code);
    assert.equal(windowsBusy(Object.assign(new Error(code), { code }), "darwin"), false, code);
    assert.equal(windowsBusy(Object.assign(new Error(code), { code }), "linux"), false, code);
  }
  for (const code of ["EEXIST", "ENOENT", "EISDIR", undefined]) assert.equal(windowsBusy(Object.assign(new Error("x"), { code }), "win32"), false, String(code));
  assert.equal(windowsBusy(undefined, "win32"), false);
});

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "as-remote-")), "remote.json");

test("everything is off until turned on", () => {
  assert.deepEqual(readRemote(file()), { remoteControlAccounts: [], ssh: false, clips: false, clipDrafts: false, doors: [], start: { projects: [], productionProjects: [], production: false, unknown: false, elevated: false } });
});

test("R1: --remote-control only for Claude, per session or per account, never a permission mode", () => {
  const f = file();
  const off = readRemote(f);
  assert.deepEqual(remoteControlArgs("claude", "work", false, "x", off), []);
  assert.deepEqual(remoteControlArgs("claude", "work", true, "Fix: login/flow", off), ["--remote-control", "Fix login flow"]);
  const on = setRemoteControl("work", true, f);
  assert.deepEqual(remoteControlArgs("claude", "work", false, "s", on), ["--remote-control", "s"]);
  assert.deepEqual(remoteControlArgs("claude", "personal", false, "s", on), []);
  assert.deepEqual(remoteControlArgs("codex", "work", true, "s", on), []);
  assert.ok(!remoteControlArgs("claude", "work", true, "--permission-mode bypassPermissions", on).some((a) => a === "--permission-mode"));
  assert.deepEqual(setRemoteControl("work", false, f).remoteControlAccounts, []);
  assert.throws(() => setRemoteControl("../x", true, f), /account/);
});

test("remoteControlName keeps a safe, bounded name", () => {
  assert.equal(remoteControlName("$(rm -rf ~)"), "rm -rf");
  assert.equal(remoteControlName("ü"), "agent-nexus");
  assert.equal(remoteControlName("a".repeat(100)).length, 60);
});

function deps(): RpcDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    needs: () => ({ items: [] }),
    answer: async (key, id, d) => (calls.push(`${key}:${id}:${d}`), { status: "applied", reason: "ok" }),
  };
}

test("rpc: off by default, and nothing answers while off", async () => {
  const d = deps();
  const r = await rpc(JSON.stringify({ id: 1, method: "needs.list" }), d, { remoteControlAccounts: [], ssh: false, clips: false });
  assert.deepEqual(r, { id: 1, ok: false, error: { code: "off", message: "remote over SSH is off (agent-nexus remote ssh on)" } });
});

test("rpc: the method table is the whole surface; nothing escalates", async () => {
  const d = deps();
  const on = { remoteControlAccounts: [], ssh: true, clips: false };
  assert.deepEqual(Object.keys(RPC_METHODS).sort(), ["approval.allow_once", "approval.deny", "capacity.status", "environment.status", "needs.later", "needs.list", "needs.summary", "question.answer", "send", "session.interrupt", "session.start"]);
  for (const m of ["settings.set", "session.set_mode", "session.end", "approval.allow_always", "agents.add", "pairing.create", "door.add", "__proto__", "toString", "constructor"]) {
    const r = await rpc(JSON.stringify({ id: m, method: m, params: { mode: "bypassPermissions" } }), d, on);
    assert.equal(r.ok, false, m);
    assert.equal(!r.ok && r.error.code, "not_implemented", m);
  }
  assert.deepEqual(d.calls, []);
});

test("rpc: approvals need valid ids and go through the bridge's own decision", async () => {
  const d = deps();
  const on = { remoteControlAccounts: [], ssh: true, clips: false };
  const bad = await rpc(JSON.stringify({ id: 2, method: "approval.allow_once", params: { session: "claude/work/../../x", approval: "a1" } }), d, on);
  assert.equal(!bad.ok && bad.error.code, "bad_request");
  const ok = await rpc(JSON.stringify({ id: 3, method: "approval.deny", params: { session: "acp/gemini/s-1", approval: "t9" } }), d, on);
  assert.equal(ok.ok, true);
  assert.deepEqual(d.calls, ["acp/gemini/s-1:t9:deny"]);
  const none = await rpc(JSON.stringify({ id: 4, method: "approval.allow_once", params: { session: "claude/work/s1", approval: "a1" } }), { ...d, answer: async () => ({ status: "no-bridge", reason: "" }) }, on);
  assert.deepEqual(none, { id: 4, ok: false, error: { code: "rejected", message: "no chat holds this session right now" } });
  assert.equal((await rpc("{not json", d, on)).ok, false);
});

test("setSsh round-trips", () => {
  const f = file();
  assert.equal(setSsh(true, f).ssh, true);
  assert.equal(readRemote(f).ssh, true);
});

test("two processes writing remote.json at once lose neither's change", async () => {
  const { spawn } = await import("node:child_process");
  const { pathToFileURL, fileURLToPath } = await import("node:url");
  const mod = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/remote.js")).href;
  const f = file();
  const run = (prefix: string) =>
    new Promise<number | null>((resolve) => {
      const code = `const m = await import(${JSON.stringify(mod)}); for (let i = 0; i < 60; i++) m.setRemoteControl(${JSON.stringify(prefix)} + i, true, ${JSON.stringify(f)});`;
      const c = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "inherit"] });
      c.on("close", resolve);
    });
  const codes = await Promise.all([run("a"), run("b")]);
  assert.deepEqual(codes, [0, 0]);
  const got = readRemote(f).remoteControlAccounts;
  assert.equal(got.length, 120, `lost ${120 - got.length} writes`);
  assert.deepEqual(fs.readdirSync(path.dirname(f)).sort(), ["remote.json"], "no temp or lock file left");
});

test("remote clips off wins over a concurrent ssh toggle", async () => {
  const { spawn } = await import("node:child_process");
  const { pathToFileURL, fileURLToPath } = await import("node:url");
  const mod = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/remote.js")).href;
  const f = file();
  setClips(true, f);
  const run = (code: string) =>
    new Promise<number | null>((resolve) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(mod)}); ${code}`], { stdio: ["ignore", "ignore", "inherit"] });
      c.on("close", resolve);
    });
  await Promise.all([run(`for (let i = 0; i < 200; i++) m.setSsh(i % 2 === 0, ${JSON.stringify(f)});`), run(`for (let i = 0; i < 20; i++) m.setClips(false, ${JSON.stringify(f)});`)]);
  assert.equal(readRemote(f).clips, false);
});

test("liveRemote reads the file again on every access", () => {
  const f = file();
  const live = liveRemote(f);
  assert.equal(live.clips, false);
  setClips(true, f);
  assert.equal(live.clips, true);
  setClips(false, f);
  assert.equal(live.clips, false);
});
