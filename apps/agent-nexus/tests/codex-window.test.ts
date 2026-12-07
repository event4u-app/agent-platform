import { test } from "node:test";
import assert from "node:assert/strict";

import { rolloutOfWindow, windowOfSession } from "../src/host/codex-window.js";

const START = Date.parse("2026-12-01T10:00:00Z");
const win = { key: "codex/work/host-1", provider: "codex", account: "work", sessionId: "host-1", cwd: "/repo", startedAt: new Date(START).toISOString(), alive: true };
const rows = () => [
  { sessionId: "older", cwd: "/repo", birthtimeMs: START - 60_000 },
  { sessionId: "thread-1", cwd: "/repo", birthtimeMs: START + 1_000 },
];

test("a hosted Codex window and its rollout are found from either side", () => {
  assert.equal(windowOfSession("codex/work/thread-1", [win], rows), "codex/work/host-1");
  assert.equal(windowOfSession("codex/work/host-1", [win], rows), "codex/work/host-1", "the host's own key is the window");
  assert.equal(windowOfSession("codex/work/older", [win], rows), null, "a rollout born before the window is not it");
  assert.equal(rolloutOfWindow("codex/work/host-1", [win], rows), "thread-1");
  assert.equal(windowOfSession("codex/work/thread-1", [{ ...win, alive: false }], rows), null, "a dead window claims nothing");
  assert.equal(windowOfSession("claude/work/thread-1", [win], () => { throw new Error("no profile is read for a key no window can hold"); }), null);
});
