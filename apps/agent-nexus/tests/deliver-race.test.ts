import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { inboxDir } from "../src/bridge/inbox.js";
import { InputLeases } from "../src/host/lease.js";
import { ROOT } from "../src/profiles.js";
import { deliver } from "../src/commands/send.js";

// The shared send path (`send`, and `needs accept` for an MCP proposal): when the
// chat claimed the message but never acknowledged it, the outcome is unknown —
// never "withdrawn, not delivered", which a claimed message may well have been.

test("deliver: a message the chat claimed but never acknowledged is reported unknown, not withdrawn", async () => {
  const key = "claude/work/dddd0000-0000-4000-8000-000000000001";
  const leases = new InputLeases(ROOT);
  const bridge = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" };
  leases.acquire(key, bridge);
  try {
    const p = deliver(key, "run the tests", { source: "mcp", mode: "mcp", wait: true, waitMs: 100 });
    // The chat's bridge claims it (and then stops before acknowledging).
    const dir = inboxDir(ROOT, key);
    const f = fs.readdirSync(dir).find((n) => n.endsWith(".json"))!;
    fs.renameSync(path.join(dir, f), path.join(dir, f.replace(/\.json$/, ".taken")));
    const r = await p;
    assert.notEqual(r.status, "expired", `told the sender it was withdrawn: ${r.reason}`);
    assert.equal(r.status, "refused");
    assert.match(r.reason, /did not acknowledge/);
  } finally {
    leases.release(key, bridge);
  }
});
