import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { TmuxHost } from "../src/host/tmux-host.js";
import { waitForScreen } from "./tmux-wait.js";

// A hosted Codex window is keyed by the host's id; Codex writes its rollout under
// its own thread id. Named by the rollout's id or key, the window-taking commands
// (continue, host attach/end/adopt, send) must reach that window — and adopt must
// never start a second Codex for it.

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: !fs.existsSync(CLI) ? "run `npm run build` first" : TmuxHost.available() ? false : "tmux is not installed here" };
const THREAD = "019a0000-1111-4222-8333-444455556666";

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-cxw-"));
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-cxw-repo-")));
  const socket = `as-test-cxw-${process.pid}-${Math.floor(Math.random() * 1e6)}`;
  const cfg = path.join(home, "codex", "work", "config");
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, "auth.json"), "{}");
  const bin = path.join(home, "echoer");
  fs.writeFileSync(bin, '#!/bin/sh\nwhile printf "> "; IFS= read -r l; do echo "got: $l"; done\n', { mode: 0o755 });
  const host = new TmuxHost(home, { socket });
  const s = host.start({ provider: "codex", account: "work", configDir: cfg, cwd: repo, bin });
  // Codex writes its rollout after the window started, under its own thread id.
  const dir = path.join(cfg, "sessions", "2026", "12", "06");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `rollout-2026-12-06T10-00-00-${THREAD}.jsonl`), JSON.stringify({ type: "session_meta", payload: { id: THREAD, cwd: repo, thread_source: "user" } }) + "\n");
  const cli = (args: string[]) => {
    const r = spawnSync("node", [CLI, ...args], { cwd: repo, env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOST_SOCKET: socket, NO_COLOR: "1" }, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
    return { out: r.stdout, err: r.stderr, status: r.status };
  };
  const done = () => {
    host.killServer();
    for (const d of [home, repo]) fs.rmSync(d, { recursive: true, force: true });
  };
  const ready = waitForScreen(() => host.capture(s.key), (x) => x.includes(">"));
  if (!ready.includes(">")) {
    done();
    assert.fail(`the program never drew its input line: ${ready}`);
  }
  return { host, s, cli, done };
}

test("`continue` by the rollout's key and by its id types into the hosted Codex window", gate, () => {
  const t = setup();
  try {
    assert.notEqual(t.s.sessionId, THREAD, "the host chose its own id");
    for (const ref of [`codex/work/${THREAD}`, THREAD]) {
      // The echoer draws its input line again after each answer; type only once it is there.
      const line = waitForScreen(() => t.host.capture(t.s.key), (x) => /> ?$/.test(x.trimEnd() + " "));
      assert.match(line.trimEnd() + " ", /> ?$/, "the input line is drawn again");
      const r = t.cli(["continue", ref, "--text", "hello"]);
      assert.equal(r.status, 0, `${ref}: ${r.err}`);
      assert.match(r.out, new RegExp(`Sent to ${t.s.key}`));
    }
  } finally {
    t.done();
  }
});

test("`send` by the rollout's key goes through the hosted window", gate, () => {
  const t = setup();
  try {
    const r = t.cli(["send", `codex/work/${THREAD}`, "hello", "--json"]);
    assert.equal(r.status, 0, r.err + r.out);
    const o = JSON.parse(r.out);
    assert.equal(o.via, "host");
    assert.equal(o.key, t.s.key);
  } finally {
    t.done();
  }
});

test("`host end` and `host adopt` by the rollout's key name the window: adopt never starts a second Codex", gate, () => {
  const t = setup();
  try {
    const a = t.cli(["host", "adopt", `codex/work/${THREAD}`]);
    assert.notEqual(a.status, 0);
    assert.match(a.err, /already runs in Agent Nexus/, a.err + a.out);
    assert.equal(t.host.list().length, 1, "no second window");
    const e = t.cli(["host", "end", `codex/work/${THREAD}`, "--yes"]);
    assert.equal(e.status, 0, e.err);
    assert.equal(t.host.list().filter((h) => h.alive).length, 0);
  } finally {
    t.done();
  }
});

test("`compact` and `open-targets` by the rollout's key reach the hosted window", gate, () => {
  const t = setup();
  try {
    const c = t.cli(["compact", `codex/work/${THREAD}`, "--dry-run"]);
    assert.equal(c.status, 0, c.err);
    assert.match(c.out, new RegExp(`would type /compact into ${t.s.key}`));
    const o = t.cli(["open-targets", `codex/work/${THREAD}`, "--json"]);
    assert.equal(o.status, 0, o.err);
    assert.equal(JSON.parse(o.out).terminal.attachTmux, true);
  } finally {
    t.done();
  }
});
