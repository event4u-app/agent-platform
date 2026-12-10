// The engine protocol's catalog (road-to-parts-that-say-what-they-can-do 1.3): the ops,
// the capability keys with their versions, and the watch topics, in one place. A change
// to any of them is a protocol change; each failure says what else to update and where.
// The `remote rpc` method table is pinned beside its code (tests/remote.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";

import { CAPABILITIES, OPS, WATCH_TOPICS } from "../src/protocol/messages.js";

const CATALOG = {
  ops: ["hello", "ingest", "hook", "sessions", "children", "watch", "timeline"],
  capabilities: { ingest: 1, hook: 1, sessions: 1, children: 1, watch: 2, timeline: 1 },
  watchTopics: ["sessions", "needs", "limits", "runs"],
};

const WHERE =
  "update the catalog in tests/protocol-catalog.test.ts, CAPABILITIES in src/protocol/messages.ts " +
  "(a new op is a new key at 1; a changed shape raises that key's number, never PROTOCOL_VERSION), " +
  "the hello answer in src/engine/server.ts, and ADR-006's op list (docs/adr/ADR-006-v3-module-split.md)";

test("OPS is the catalog's op list", () => {
  assert.deepEqual([...OPS], CATALOG.ops, `OPS in src/protocol/messages.ts changed: ${WHERE}.`);
});

test("CAPABILITIES is the catalog's map, keys and versions", () => {
  assert.deepEqual({ ...CAPABILITIES }, CATALOG.capabilities, `CAPABILITIES in src/protocol/messages.ts changed: ${WHERE}.`);
});

test("every op but hello is a capability, and every capability an op", () => {
  const ops = OPS.filter((o) => o !== "hello");
  const caps = Object.keys(CAPABILITIES);
  assert.deepEqual(
    ops.filter((o) => !caps.includes(o)),
    [],
    `an op without a capability key: a client cannot ask whether an engine serves it; ${WHERE}.`,
  );
  assert.deepEqual(
    caps.filter((c) => !(OPS as readonly string[]).includes(c)),
    [],
    `a capability key that is no op: ${WHERE}.`,
  );
});

test("the watch topics are part of the watch contract", () => {
  assert.deepEqual(
    [...WATCH_TOPICS],
    CATALOG.watchTopics,
    `WATCH_TOPICS in src/protocol/messages.ts changed: a new topic raises CAPABILITIES.watch; ${WHERE}.`,
  );
});
