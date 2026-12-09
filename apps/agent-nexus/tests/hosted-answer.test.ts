// Defect G2 at the command line: typing text + Enter into a hosted session that
// waits for the person picks an option there. `send` answers such a prompt only
// with `--answer` (the bundled SDK and any script call `send <key> - --json`
// without it), and `compact` never types there, `--force` or not.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { TmuxHost } from "../src/host/tmux-host.js";
import { waitForScreen } from "./tmux-wait.js";

const gate = { skip: TmuxHost.available() ? false : "tmux is not installed here" };
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-ans-"));

/** A program that waits for input and draws a prompt. */
function waiter(dir: string): string {
  const bin = path.join(dir, "waiter");
  fs.writeFileSync(bin, '#!/bin/sh\nwhile printf "> "; IFS= read -r l; do echo "got: $l"; done\n', { mode: 0o755 });
  return bin;
}

/** A hosted Claude window whose own session registry says it waits at a permission prompt. */
function hostedWaiting(tag: string) {
  const home = tmp();
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "sessions"), { recursive: true });
  const socket = `as-test-${tag}-${process.pid}`;
  const host = new TmuxHost(home, { socket });
  const s = host.start({ provider: "claude", account: "work", configDir: cfg, cwd: home, bin: waiter(home) });
  const status = (st: string) => fs.writeFileSync(path.join(cfg, "sessions", `${process.pid}.json`), JSON.stringify({ sessionId: s.sessionId, status: st, statusUpdatedAt: Date.now() }));
  status("waiting");
  const env = { ...process.env, AGENT_SWITCH_HOME: home, AGENT_SWITCH_HOST_SOCKET: socket };
  const cli = (args: string[], input?: string) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", ...(input !== undefined ? { input } : {}) });
  return { host, s, status, cli };
}

test("send: a waiting hosted session takes a text only with --answer; the SDK's call and a plain send are refused", gate, () => {
  assert.ok(fs.existsSync(CLI), "build first: dist/index.js");
  const { host, s, cli } = hostedWaiting("ans");
  try {
    assert.ok(waitForScreen(() => host.capture(s.key), (x) => x.includes(">")).includes(">"));
    // What vendor/agent-sdk/client.ts runs.
    const sdk = cli(["send", s.key, "-", "--json"], "go on");
    assert.equal(sdk.status, 1, sdk.stderr);
    const r = JSON.parse(sdk.stdout);
    assert.deepEqual([r.status, r.code, r.via], ["refused", "not_offered", "host"]);
    assert.match(r.reason, /waits for you at a permission prompt/);
    assert.match(r.reason, /--answer/, "the refusal says how a person answers it");
    const plain = cli(["send", s.key, "go on"]);
    assert.equal(plain.status, 1);
    assert.match(plain.stderr, /waits for you at a permission prompt.*--answer/s);
    assert.doesNotMatch(host.capture(s.key) ?? "", /go on/, "nothing reached the window");
    const answered = cli(["send", s.key, "1", "--answer", "--json"]);
    assert.equal(answered.status, 0, answered.stdout + answered.stderr);
    assert.equal(JSON.parse(answered.stdout).status, "delivered");
    assert.match(waitForScreen(() => host.capture(s.key), (x) => x.includes("got: 1")), /got: 1/);
  } finally {
    host.killServer();
  }
});

test("compact: a hosted session that waits for the person is refused, --force too; idle, it is typed", gate, () => {
  assert.ok(fs.existsSync(CLI), "build first: dist/index.js");
  const { host, s, status, cli } = hostedWaiting("cmp");
  try {
    assert.ok(waitForScreen(() => host.capture(s.key), (x) => x.includes(">")).includes(">"));
    for (const extra of [[], ["--force"], ["--clear", "--force"]]) {
      const r = cli(["compact", s.key, ...extra]);
      assert.notEqual(r.status, 0, `compact ${extra.join(" ")}: ${r.stdout}`);
      assert.match(r.stderr, /waits for you at a permission prompt/);
    }
    assert.doesNotMatch(host.capture(s.key) ?? "", /\/compact|\/clear/);
    status("idle");
    const ok = cli(["compact", s.key]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(waitForScreen(() => host.capture(s.key), (x) => x.includes("got: /compact")), /got: \/compact/);
  } finally {
    host.killServer();
  }
});
