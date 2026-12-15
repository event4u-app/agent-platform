// `host interrupt` / `anx stop` (road-to-one-session-behind-every-door 1.3): Esc into a hosted
// window stops the running turn and leaves the session. Against a fake program on the test's own
// tmux socket — never a real agent: the program shows "esc to interrupt" while it "works", and
// writes GOT-ESC to the screen and a file on every Esc it receives, so a refusal can prove that
// nothing was pressed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { InputLeases } from "../src/host/lease.js";
import { TmuxHost } from "../src/host/tmux-host.js";
import { interruptHere, interruptHosted, interruptKeyOf, interruptExit, INTERRUPT_MARKER } from "../src/host/interrupt.js";
import { waitForScreen } from "./tmux-wait.js";

const gate = { skip: process.platform === "win32" ? "no tmux on Windows" : TmuxHost.available() ? false : "tmux is not installed here" };
const me = { id: "cli-9", pid: process.pid, kind: "cli" };
const nap = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The fake program. Modes: working (shows the hint, stops on Esc), idle (an input line only),
// menu (a permission menu, and the hint, as Claude shows both), deaf (shows the hint, ignores Esc).
const FAKE = `
const fs = require("node:fs");
const mode = process.env.FAKE_MODE, log = process.env.FAKE_LOG;
process.stdin.setRawMode?.(true);
process.stdin.resume();
const draw = (s) => process.stdout.write("\\x1b[2J\\x1b[H" + s);
if (mode === "working" || mode === "deaf") draw("* Working on it (12s · esc to interrupt)\\n");
else if (mode === "menu") draw("Allow this command?\\n\\u276f 1. Yes\\n  2. No\\n* (esc to interrupt)\\n");
else draw("> ");
process.stdin.on("data", (d) => {
  if (!d.includes(0x1b)) return;
  fs.appendFileSync(log, "GOT-ESC\\n");
  if (mode === "working") draw("Interrupted - what should I do instead?\\n> ");
  else process.stdout.write("GOT-ESC\\n");
});
`;

function fixture(name: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `asw-int-${name}-`));
  const script = path.join(root, "fake.cjs");
  fs.writeFileSync(script, FAKE);
  const bin = path.join(root, "fake-agent");
  fs.writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, { mode: 0o755 });
  const host = new TmuxHost(root, { socket: `as-test-int-${name}-${process.pid}` });
  const log = path.join(root, "esc.log");
  const start = (mode: string, provider: "claude" | "codex" = "claude") => {
    const s = host.start({ provider, account: "work", configDir: "/cfg", cwd: root, bin, env: { FAKE_MODE: mode, FAKE_LOG: log } });
    const ready = waitForScreen(() => host.capture(s.key), (x) => x.includes(mode === "idle" ? ">" : "esc to interrupt"));
    assert.ok(ready.trim(), `the fake program never drew: ${ready}`);
    return s.key;
  };
  const escs = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0);
  return { root, host, start, escs, leases: new InputLeases(root) };
}

test("the interrupt key is Esc for Claude and Codex, none for Antigravity", () => {
  assert.equal(interruptKeyOf("claude"), "Escape");
  assert.equal(interruptKeyOf("codex"), "Escape");
  assert.equal(interruptKeyOf("antigravity"), null);
  assert.equal(interruptKeyOf("nonsense"), null);
  assert.match("Working (3s • esc to interrupt)", INTERRUPT_MARKER);
  assert.match("✻ Thinking… (12s · ↑ 3k tokens · Esc to interrupt)", INTERRUPT_MARKER);
  assert.doesNotMatch("> ", INTERRUPT_MARKER);
});

test("exit codes: interrupted and pressed 0, refused 1", () => {
  assert.equal(interruptExit("interrupted"), 0);
  assert.equal(interruptExit("pressed"), 0);
  assert.equal(interruptExit("refused"), 1);
});

test("a running turn is interrupted: Esc once, the session stays, the lease is released", gate, () => {
  const f = fixture("run");
  try {
    for (const provider of ["claude", "codex"] as const) {
      const key = f.start("working", provider);
      const before = f.escs();
      const r = interruptHosted(f.host, f.leases, key, me, { runtimeOf: () => ({ state: { state: "working", source: "host", observedAt: Date.now() } }) });
      assert.equal(r.status, "interrupted", JSON.stringify(r));
      assert.equal(r.op, "interrupt");
      assert.equal(r.via, "host");
      assert.equal(r.key, key);
      assert.equal(f.escs() - before, 1, "exactly one Esc reached the program");
      assert.ok(f.host.list().some((s) => s.key === key && s.alive), "the session keeps running");
      assert.match(f.host.capture(key) ?? "", /Interrupted/);
      assert.equal(f.leases.read(key), null, "the lease is released afterwards");
    }
  } finally {
    f.host.killServer();
  }
});

test("an unknown runtime state still interrupts on the program's own hint (a Codex window that never reported)", gate, () => {
  const f = fixture("unknown");
  try {
    const key = f.start("working", "codex");
    const r = interruptHosted(f.host, f.leases, key, me, { runtimeOf: () => null });
    assert.equal(r.status, "interrupted", JSON.stringify(r));
  } finally {
    f.host.killServer();
  }
});

test("between turns nothing is pressed (no hint on the screen)", gate, () => {
  const f = fixture("idle");
  try {
    const key = f.start("idle");
    const r = interruptHosted(f.host, f.leases, key, me, { runtimeOf: () => null });
    assert.equal(r.status, "refused");
    assert.equal(r.code, "not_running");
    assert.match(r.reason, /no turn is running/);
    nap(300);
    assert.equal(f.escs(), 0, "Esc was pressed between turns");
    // The runtime state alone refuses too, before the screen is read.
    const r2 = interruptHosted(f.host, f.leases, key, me, { runtimeOf: () => ({ state: { state: "idle", source: "host", observedAt: Date.now() } }) });
    assert.equal(r2.code, "not_running");
    assert.equal(f.leases.read(key), null);
  } finally {
    f.host.killServer();
  }
});

test("at an open prompt nothing is pressed (council 2026-12-15: Esc there is an answer)", gate, () => {
  const f = fixture("menu");
  try {
    // Seen on the screen: a menu, although the hint shows too.
    const key = f.start("menu");
    const r = interruptHosted(f.host, f.leases, key, me, { runtimeOf: () => null });
    assert.equal(r.status, "refused", JSON.stringify(r));
    assert.equal(r.code, "waiting");
    assert.match(r.reason, /in its window/);
    // Told by the runtime state: refused before the screen is read.
    const key2 = f.start("working");
    const r2 = interruptHosted(f.host, f.leases, key2, me, { runtimeOf: () => ({ state: { state: "needs-you", source: "hook", observedAt: Date.now() }, waitsFor: "a permission prompt" }) });
    assert.equal(r2.code, "waiting");
    assert.match(r2.reason, /a permission prompt/);
    nap(300);
    assert.equal(f.escs(), 0, "Esc was pressed at an open prompt");
  } finally {
    f.host.killServer();
  }
});

test("a lease someone else holds refuses it; nothing is pressed", gate, () => {
  const f = fixture("lease");
  try {
    const key = f.start("working");
    const other = { id: "app-1", pid: process.pid, kind: "app" };
    f.leases.acquire(key, other);
    const r = interruptHosted(f.host, f.leases, key, me, { runtimeOf: () => null });
    assert.equal(r.status, "refused");
    assert.equal(r.code, "lease_held");
    assert.match(r.reason, /app/);
    nap(300);
    assert.equal(f.escs(), 0);
    assert.equal(f.leases.read(key)?.holder.id, "app-1", "the other holder keeps its lease");
  } finally {
    f.host.killServer();
  }
});

test("a program that does not stop on Esc is reported as pressed, not interrupted", gate, () => {
  const f = fixture("deaf");
  try {
    const key = f.start("deaf");
    const r = interruptHosted(f.host, f.leases, key, me, { runtimeOf: () => null, settleMs: 600 });
    assert.equal(r.status, "pressed", JSON.stringify(r));
    assert.match(r.reason, /still shows/);
    assert.equal(f.escs(), 1);
  } finally {
    f.host.killServer();
  }
});

test("not hosted, and a provider without a known interrupt key, are refused before anything is read", gate, () => {
  const f = fixture("none");
  try {
    const r = interruptHosted(f.host, f.leases, "claude/work/not-hosted", me, { runtimeOf: () => null });
    assert.equal(r.status, "refused");
    assert.equal(r.code, "not_offered");
    assert.match(r.reason, /not hosted by Agent Nexus/);
    const a = interruptHosted(f.host, f.leases, "antigravity/work/x", me, { runtimeOf: () => null });
    assert.equal(a.code, "not_offered");
    assert.match(a.reason, /no known interrupt key/);
  } finally {
    f.host.killServer();
  }
});

// The built CLI, end to end: `host interrupt <key> --json`, and its exit codes.
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const built = { skip: !fs.existsSync(CLI) ? "run `npm run build` first (dist/index.js missing)" : gate.skip };

test("built: host interrupt --json interrupts a hosted turn and refuses between turns", built, () => {
  const f = fixture("cli");
  try {
    const run = (key: string) =>
      spawnSync(process.execPath, [CLI, "host", "interrupt", key, "--json"], {
        encoding: "utf8",
        timeout: 30_000,
        env: { ...process.env, AGENT_SWITCH_HOME: f.root, HOME: f.root, USERPROFILE: f.root, AGENT_SWITCH_HOST_SOCKET: f.host.socket, NO_COLOR: "1" },
      });
    const working = f.start("working");
    const r = run(working);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual({ v: out.v, op: out.op, key: out.key, via: out.via, status: out.status }, { v: 1, op: "interrupt", key: working, via: "host", status: "interrupted" });
    assert.ok(f.host.list().some((s) => s.key === working && s.alive), "the session keeps running");

    const idle = f.start("idle");
    const before = f.escs();
    const r2 = run(idle);
    assert.equal(r2.status, 1);
    assert.equal(JSON.parse(r2.stdout).code, "not_running");
    nap(300);
    assert.equal(f.escs(), before);
  } finally {
    f.host.killServer();
  }
});

test("without tmux (Windows, ephemeral hosting) it is refused and nothing is read", () => {
  let called = 0;
  const r = interruptHere("ephemeral", "claude/work/x", () => (called++, { v: 1, op: "interrupt", key: "claude/work/x", via: "host", status: "interrupted", reason: "" }));
  assert.equal(r.status, "refused");
  assert.equal(r.code, "not_offered");
  assert.match(r.reason, /no tmux/);
  assert.equal(called, 0);
  assert.equal(interruptHere("persistent", "claude/work/x", () => (called++, { v: 1, op: "interrupt", key: "claude/work/x", via: "host", status: "interrupted", reason: "" })).status, "interrupted");
  assert.equal(called, 1);
});

test("the key goes out under ONE server-side condition that holds both no-menu and the hint (Codex review 2026-12-15)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asw-int-cond-"));
  const calls: string[][] = [];
  const host = {
    root,
    windowOf: () => "@1",
    run: (args: string[]) => {
      calls.push(args);
      if (args[0] === "display-message") return { ok: true, out: "%3\n", err: "" };
      return { ok: true, out: "nexus-interrupt-pressed\n", err: "" };
    },
  } as unknown as TmuxHost;
  const leases = new InputLeases(root);
  leases.acquire("claude/work/k", me);
  assert.equal(leases.pressInterrupt(host, "claude/work/k", me, "Escape", "[Ee][Ss][Cc] to interrupt"), "pressed");
  const withKey = calls.filter((a) => a.some((x) => x.includes("send-keys")));
  assert.equal(withKey.length, 1, "one tmux call carries the key");
  const [cmd, flag, t, pane, cond, yes] = withKey[0]!;
  assert.deepEqual([cmd, flag, t, pane], ["if-shell", "-F", "-t", "%3"]);
  assert.match(cond!, /\[Ee\]\[Ss\]\[Cc\] to interrupt/, "the hint is in the condition that guards the key");
  assert.match(cond!, /\[0-9\]\+\\\./, "the menu search is in the same condition");
  assert.match(yes!, /^send-keys -t %3 Escape\b/, "the key is the condition's own branch, not a nested one");
  assert.ok(!yes!.includes("if-shell"), "no second condition between the check and the key");
  leases.release("claude/work/k", me);
});
