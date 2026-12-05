import { test } from "node:test";
import assert from "node:assert/strict";

import type { AsEvent } from "../src/timeline/events.js";
import { sessionTrust } from "../src/order/trust.js";

const tool = (id: string, name: string, input: Record<string, unknown>): AsEvent => ({ t: "tool.started", id, name, summary: "", input, parentToolId: null });

test("8.2: a session that only edits its own files is clean and local", () => {
  const s = sessionTrust([tool("t1", "Edit", { file_path: "/p/a.ts", old_string: "a", new_string: "b" })], { project: "/p" });
  assert.deepEqual(s, { taint: "clean", target: "local" });
});

test("8.2: a web read taints the session; the target is the worst one a state change reached", () => {
  const s = sessionTrust(
    [
      tool("t1", "WebFetch", { url: "https://example.com", prompt: "x" }),
      tool("t2", "Bash", { command: "git push origin feat/x" }),
      tool("t3", "Bash", { command: "git push origin main" }),
    ],
    { project: "/p", branch: "feat/x" },
  );
  assert.equal(s.taint, "tainted");
  assert.equal(s.target, "production", "a push to a protected branch outranks the development push before it");
});

test("8.2: no state change yet: no target claimed", () => {
  assert.deepEqual(sessionTrust([], { project: "/p" }), { taint: "clean", target: null });
});
