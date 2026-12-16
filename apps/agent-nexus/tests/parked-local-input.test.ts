// A hosted session parked for the chat view, whose bridge lease is gone (the window crashed, the lease went
// stale): its tmux window shows a notice that can look like an empty prompt. `clip paste --into` and `send`
// must not type into that notice; the chat owns the conversation (found by the review of the remote draft).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { TmuxHost } from "../src/host/tmux-host.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: !TmuxHost.available() ? "tmux is not installed here" : !fs.existsSync(CLI) ? "run `npm run build` first" : false };
const nap = (s: string) => spawnSync("sleep", [s]);

const NOTICE = `import * as fs from "node:fs";
const [out, ready] = process.argv.slice(2);
process.stdin.setRawMode(true);
process.stdout.write("\\x1b[?2004h> ");
const chunks = [];
let quiet;
const done = () => { fs.writeFileSync(out, Buffer.concat(chunks).toString("hex")); process.exit(0); };
process.stdin.on("data", (d) => { chunks.push(d); clearTimeout(quiet); quiet = setTimeout(done, 700); });
setTimeout(done, 5000);
fs.writeFileSync(ready, "");
`;

function parkedSession() {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-parked-")));
  const socket = `as-test-parked-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const recv = path.join(home, "notice.mjs");
  const out = path.join(home, "out.hex");
  const ready = path.join(home, "ready");
  fs.writeFileSync(recv, NOTICE);
  const host = new TmuxHost(home, { socket });
  const s = host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: home, bin: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] });
  host.park(s.key, [process.execPath, recv, out, ready]);
  for (let i = 0; i < 100 && !fs.existsSync(ready); i++) nap("0.05");
  assert.ok(fs.existsSync(ready), "the notice started");
  nap("0.4");
  const env = { ...process.env, AGENT_SWITCH_HOME: home, AGENT_SWITCH_HOST_SOCKET: socket, NO_COLOR: "1" };
  const run = (args: string[], input?: string) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", timeout: 60_000, ...(input !== undefined ? { input } : {}) });
  return {
    key: s.key,
    run,
    read: () => {
      for (let i = 0; i < 200 && !fs.existsSync(out); i++) nap("0.05");
      return Buffer.from(fs.readFileSync(out, "utf8").trim(), "hex");
    },
    stop: () => {
      host.killServer();
      fs.rmSync(path.join(process.env.TMUX_TMPDIR ?? "/tmp", `tmux-${process.getuid?.() ?? ""}`, socket), { force: true });
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

const last = (stdout: string) => JSON.parse(stdout.trim().split(/\r?\n/).at(-1)!);

test("clip paste --into a parked session with no bridge lease is refused, nothing is typed", gate, () => {
  const p = parkedSession();
  try {
    assert.equal(p.run(["clip", "on"]).status, 0);
    const id = last(p.run(["clip", "add", "--stdin", "--json"], "a clip for the chat").stdout).clip.id;
    const r = p.run(["clip", "paste", String(id), "--into", p.key, "--json"]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.equal(last(r.stdout).reason, "no-bridge");
    assert.equal(p.read().length, 0);
  } finally {
    p.stop();
  }
});

test("send to a parked session with no bridge lease goes to its chat, never into the notice", gate, () => {
  const p = parkedSession();
  try {
    const r = p.run(["send", p.key, "hello there", "--no-wait", "--json"]);
    const j = last(r.stdout);
    assert.equal(j.via, "chat", r.stdout + r.stderr);
    assert.equal(j.status, "queued", "handed to the chat's inbox, which delivers it or reports it expired");
    assert.equal(p.read().length, 0);
  } finally {
    p.stop();
  }
});
