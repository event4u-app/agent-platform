import { test } from "node:test";
import assert from "node:assert/strict";

import { checkRecord } from "../src/store/store.js";
import { bridgeLineage, clearedRecord, type CarryMark as HookCarry } from "../src/hooks.js";
import type { CarryMark as CoreCarry } from "../src/vendor/agent-core/index.js";

// road-to-a-window-that-keeps-its-conversation 1.6, C2: the `cleared` edge a bridge records for a
// successor it started reaches the store with its source and what was carried (counts, never text).

const input = (record: Record<string, unknown>) => ({ producer: "ring:claude/work", seq: 1, provider: "claude", account: "work", record });

test("checkRecord keeps a bridge-recorded cleared edge, source and carry", () => {
  const lineage = bridgeLineage("claude/work/aaaa-0001", "cleared", { kind: "note", pins: 2, automatic: true })!;
  const rec = clearedRecord("bbbb-0002", lineage, undefined, "2026-12-05T10:00:00.000Z");
  const c = checkRecord(input(rec as unknown as Record<string, unknown>));
  assert.deepEqual(c.data.lineage, { parent: "claude/work/aaaa-0001", kind: "cleared", source: "bridge", carry: { kind: "note", pins: 2, automatic: true } });
});

test("checkRecord reduces a carry to a known kind and counts; anything else in it is dropped", () => {
  const c = checkRecord(
    input({ event: "SessionStart", sessionId: "bbbb-0002", at: "2026-12-05T10:00:00.000Z", lineage: { parent: "aaaa-0001", kind: "cleared", source: "bridge", carry: { kind: "handoff", pins: -1, automatic: "yes", text: "secret note" } } }),
  );
  assert.deepEqual(c.data.lineage, { parent: "aaaa-0001", kind: "cleared", source: "bridge", carry: { kind: "handoff" } });
  const bad = checkRecord(input({ event: "SessionStart", sessionId: "bbbb-0002", at: "2026-12-05T10:00:00.000Z", lineage: { parent: "aaaa-0001", kind: "cleared", source: "bridge", carry: { kind: "summary" } } }));
  assert.deepEqual(bad.data.lineage, { parent: "aaaa-0001", kind: "cleared", source: "bridge" });
  const unknownSource = checkRecord(input({ event: "SessionStart", sessionId: "b", at: "2026-12-05T10:00:00.000Z", lineage: { parent: "aaaa-0001", kind: "cleared", source: "guess" } }));
  assert.equal(unknownSource.data.lineage, undefined);
});

test("one CarryMark: the hook module's is the session core's", () => {
  const a: CoreCarry = { kind: "none", pins: 0 };
  const b: HookCarry = a;
  const c: CoreCarry = b;
  assert.deepEqual(c, a);
});
