// `agent-nexus send` into a hosted session, end to end (road-to-one-session-behind-every-door AC5):
// the built CLI finds the session on the host, types the text through the input lease, and the
// text lands in that session's terminal only — never in a second hosted session beside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { InputLeases } from "../src/host/lease.js";
import { TmuxHost } from "../src/host/tmux-host.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = {
  skip: !fs.existsSync(CLI) ? "run `npm run build` first (dist/index.js missing)" : TmuxHost.available() ? false : "tmux is not installed here",
};

function waitFor(read: () => string, want: (s: string) => boolean, tries = 60): string {
  let s = read();
  for (let i = 0; i < tries && !want(s); i++) {
    spawnSync("sleep", ["0.05"]);
    s = read();
  }
  return s;
}

test("send types into the named hosted session only, through the lease, and releases it (AC5)", gate, () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "as-send-hosted-"));
  const socket = `as-test-send-${process.pid}`;
  const bin = path.join(h, "echoer");
  fs.writeFileSync(bin, '#!/bin/sh\nwhile printf "> "; IFS= read -r l; do echo "got: $l"; done\n', { mode: 0o755 });
  const host = new TmuxHost(h, { socket });
  try {
    const a = host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: h, bin });
    const b = host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: h, bin });
    assert.notEqual(a.key, b.key);
    for (const s of [a, b]) {
      const shown = waitFor(() => host.capture(s.key) ?? "", (x) => x.includes(">"));
      assert.ok(shown.includes(">"), `session ${s.key} never showed its prompt:\n${shown}`);
    }

    const text = `only for a ${process.pid}`;
    const send = (key: string, t: string) =>
      spawnSync(process.execPath, [CLI, "send", key, t, "--json"], {
        encoding: "utf8",
        timeout: 30_000,
        env: { ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h, AGENT_SWITCH_HOST_SOCKET: socket, NO_COLOR: "1" },
      });

    // The lease is really in the path: while a live other viewer holds it, the send types nothing.
    const leases = new InputLeases(h);
    const other = { id: "app-1", pid: process.pid, kind: "app" };
    leases.acquire(a.key, other);
    const blocked = send(a.key, "must not be typed");
    assert.notEqual(blocked.status, 0, "a send against a held lease must not succeed");
    spawnSync("sleep", ["0.3"]);
    assert.ok(!(host.capture(a.key) ?? "").includes("must not be typed"), "text was typed while another viewer held the lease");
    assert.ok(leases.release(a.key, other));

    const r = send(a.key, text);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.op, "send");
    assert.equal(out.via, "host");
    assert.equal(out.status, "delivered");
    assert.equal(out.key, a.key);

    const screenA = waitFor(() => host.capture(a.key) ?? "", (x) => x.includes("got:"));
    assert.ok(screenA.includes(`got: ${text}`), screenA);
    // Give a wrongly routed keystroke time to show before reading the other session.
    spawnSync("sleep", ["0.3"]);
    const screenB = host.capture(b.key);
    assert.notEqual(screenB, null, "the bystander session could not be captured");
    assert.ok(screenB !== null && !screenB.includes(text), `the text reached the other session:\n${screenB}`);
    assert.ok(!screenB.includes("got:"), screenB);

    // Read, never acquire: acquire would quietly reclaim a stale lease of the exited CLI.
    assert.equal(new InputLeases(h).read(a.key), null, "the lease is released afterwards");
  } finally {
    host.killServer();
    fs.rmSync(h, { recursive: true, force: true });
  }
});
