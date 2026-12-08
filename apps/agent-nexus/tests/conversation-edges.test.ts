import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { clearedEdges, foldCandidates, foldConversations, readClearedEdges } from "../src/conversation-edges.js";
import { eventFile, type HookEventRecord } from "../src/hooks.js";
import { conversationIndex } from "../src/vendor/agent-core/index.js";

// road-to-a-window-that-keeps-its-conversation 1.1 and 1.4 (D1, D5): the edges
// come from the recorded `cleared` lineage only; a cleared successor is never a
// row of its own; the root row stands for the conversation with the tip's state.

const at = "2026-12-05T10:00:00.000Z";
const start = (sessionId: string, lineage?: HookEventRecord["lineage"] & { carry?: unknown }): HookEventRecord => ({ event: "SessionStart", sessionId, ...(lineage ? { lineage } : {}), at });

test("clearedEdges: only `cleared` lineage on a SessionStart is an edge; a bare parent id is read in the child's account", () => {
  const events = new Map<string, HookEventRecord[]>([
    [
      "work",
      [
        start("bbbb-0002", { parent: "claude/work/aaaa-0001", kind: "cleared", source: "hook" }),
        start("cccc-0003", { parent: "bbbb-0002", kind: "cleared", source: "host", carry: { kind: "note", pins: 2 } } as never),
        start("dddd-0004", { parent: "claude/work/aaaa-0001", kind: "council", source: "lineage" }),
        { event: "Stop", sessionId: "eeee-0005", lineage: { parent: "claude/work/aaaa-0001", kind: "cleared", source: "hook" }, at },
        start("ffff-0006", { parent: "claude/work/aaaa-0001", kind: "cleared", source: "hook", carry: { kind: "bogus" } } as never),
      ],
    ],
  ]);
  assert.deepEqual(clearedEdges("claude", events), [
    { child: "claude/work/bbbb-0002", parent: "claude/work/aaaa-0001" },
    { child: "claude/work/cccc-0003", parent: "claude/work/bbbb-0002", carry: { kind: "note", pins: 2 } },
    { child: "claude/work/ffff-0006", parent: "claude/work/aaaa-0001" },
  ]);
});

test("readClearedEdges reads every account's ring, the kept generation first", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-conv-"));
  try {
    const write = (file: string, rec: HookEventRecord) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(rec)}\n`);
    };
    write(`${eventFile(root, "claude", "work")}.1`, start("bbbb-0002", { parent: "claude/work/aaaa-0001", kind: "cleared", source: "hook" }));
    write(eventFile(root, "claude", "home"), start("cccc-0003", { parent: "claude/home/zzzz-0009", kind: "cleared", source: "hook" }));
    const edges = readClearedEdges("claude", ["work", "home"], root);
    assert.deepEqual(edges.map((e) => e.child).sort(), ["claude/home/cccc-0003", "claude/work/bbbb-0002"]);
    assert.deepEqual(readClearedEdges("claude", ["nobody"], root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** A list row as `sessions --json` builds it, cut to what the fold reads. */
const row = (sessionId: string, over: Record<string, unknown> = {}) => ({ provider: "claude", profile: "work", sessionId, summary: `${sessionId} summary`, live: false, mtimeMs: 1, context: null as unknown, ...over });

test("list snapshot: a conversation of three parts is one row, the root's, with the tip's state; other rows keep their place", () => {
  const edges = [
    { parent: "claude/work/aaaa-0001", child: "claude/work/bbbb-0002" },
    { parent: "claude/work/bbbb-0002", child: "claude/work/cccc-0003" },
  ];
  // Newest first, as the list sorts; the tip is live and full.
  const rows = [
    row("cccc-0003", { live: true, mtimeMs: 30, context: { pct: 41 }, parent: "claude/work/bbbb-0002", summary: "after the clear" }),
    row("xxxx-0007", { mtimeMs: 20 }),
    row("bbbb-0002", { mtimeMs: 10, parent: "claude/work/aaaa-0001", children: [{ kind: "cleared", sessionKey: "claude/work/cccc-0003" }, { kind: "council", sessionKey: "claude/work/seat-0008" }], childCount: 2 }),
    row("aaaa-0001", { mtimeMs: 5, children: [{ kind: "cleared", sessionKey: "claude/work/bbbb-0002" }], childCount: 1 }),
  ];
  const folded = foldConversations(rows, conversationIndex(edges), (root) => (root === "claude/work/aaaa-0001" ? { library: { name: "Login rewrite" } } : {}));
  assert.deepEqual(folded, [
    {
      provider: "claude",
      profile: "work",
      sessionId: "aaaa-0001",
      summary: "aaaa-0001 summary",
      live: true,
      mtimeMs: 30,
      context: { pct: 41 },
      library: { name: "Login rewrite" },
      conversation: { root: "claude/work/aaaa-0001", parts: ["claude/work/aaaa-0001", "claude/work/bbbb-0002", "claude/work/cccc-0003"], tip: "claude/work/cccc-0003", clears: 2 },
    },
    { ...row("xxxx-0007", { mtimeMs: 20 }), conversation: { root: "claude/work/xxxx-0007", parts: ["claude/work/xxxx-0007"], tip: "claude/work/xxxx-0007", clears: 0 } },
  ]);
});

test("the root stands even when only the tip is in the list, and keeps a parent outside its conversation", () => {
  const edges = [{ parent: "claude/work/aaaa-0001", child: "claude/work/bbbb-0002" }];
  const rows = [row("bbbb-0002", { live: true, parent: "claude/work/aaaa-0001", children: [{ kind: "council", sessionKey: "claude/work/seat-0008" }], childCount: 1 })];
  const [one, ...rest] = foldConversations(rows, conversationIndex(edges), () => ({ parent: "claude/work/lead-0000" }));
  assert.equal(rest.length, 0);
  assert.equal(one.sessionId, "aaaa-0001");
  assert.equal(one.live, true);
  assert.equal((one as { parent?: string }).parent, "claude/work/lead-0000");
  assert.deepEqual((one as { children?: unknown[] }).children, [{ kind: "council", sessionKey: "claude/work/seat-0008" }]);
  assert.equal(one.conversation.tip, "claude/work/bbbb-0002");
});

test("a row without a session id (a window before its first turn) passes through untouched", () => {
  const pre = { provider: "claude", profile: "work", hostKey: "claude/work/pending" };
  assert.deepEqual(foldConversations([pre as never], conversationIndex([]), () => ({})), [pre]);
});

test("resolveSession takes any part's key or id and returns the tip; `part: true` keeps the part asked for", async () => {
  const { ROOT } = await import("../src/profiles.js");
  const { resolveSession } = await import("../src/commands/library.js");
  const cfg = path.join(ROOT, "claude", "convo", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-tmp-conv"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  for (const id of ["aaaa-1001", "bbbb-1002", "cccc-1003"]) fs.writeFileSync(path.join(cfg, "projects", "-tmp-conv", `${id}.jsonl`), `${JSON.stringify({ cwd: "/tmp/conv" })}\n`);
  const ring = eventFile(ROOT, "claude", "convo");
  fs.mkdirSync(path.dirname(ring), { recursive: true });
  fs.writeFileSync(
    ring,
    [start("bbbb-1002", { parent: "claude/convo/aaaa-1001", kind: "cleared", source: "hook" }), start("cccc-1003", { parent: "claude/convo/bbbb-1002", kind: "cleared", source: "hook" })].map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  for (const ref of ["claude/convo/aaaa-1001", "claude/convo/bbbb-1002", "aaaa-1001"]) {
    const s = resolveSession(ref);
    assert.equal(s?.key, "claude/convo/cccc-1003", ref);
    assert.ok(s?.files.transcript.endsWith(path.join("-tmp-conv", "cccc-1003.jsonl")), ref);
    assert.equal(s?.conversation?.root, "claude/convo/aaaa-1001", ref);
  }
  assert.equal(resolveSession("claude/convo/aaaa-1001", { part: true })?.key, "claude/convo/aaaa-1001");
  // A tip whose transcript is not on disk yet: the newest part that is.
  fs.rmSync(path.join(cfg, "projects", "-tmp-conv", "cccc-1003.jsonl"));
  assert.equal(resolveSession("claude/convo/aaaa-1001")?.key, "claude/convo/bbbb-1002");
});

test("a ref names a conversation once: its parts fold into the tip's candidate, under the root's name", () => {
  const cand = (id: string, over: Record<string, unknown> = {}) => ({ key: `claude/work/${id}`, provider: "claude", account: "work", sessionId: id, cwd: "/code", title: `${id} title`, activeMs: 1, ...over });
  const edges = [{ parent: "claude/work/aaaa-0001", child: "claude/work/bbbb-0002" }];
  const names = new Map([["claude/work/aaaa-0001", "Login rewrite"]]);
  const out = foldCandidates([cand("aaaa-0001"), cand("xxxx-0009"), cand("bbbb-0002", { activeMs: 9 })], conversationIndex(edges), names);
  assert.deepEqual(out, [cand("xxxx-0009"), cand("bbbb-0002", { activeMs: 9, title: "Login rewrite" })]);
  // Unnamed: the root's own title, when the root is gathered.
  assert.equal(foldCandidates([cand("aaaa-0001"), cand("bbbb-0002")], conversationIndex(edges), new Map())[0].title, "aaaa-0001 title");
});

test("review #4: a clear stays recorded after the hook ring rotates its SessionStart away (any age), and the chain still holds", async () => {
  const { appendEvent, readEvents, waitingSessions } = await import("../src/hooks.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-conv-"));
  try {
    const f = eventFile(root, "claude", "work");
    const rotateBytes = 1_500;
    // Older than the 7-day age that lets kept "needs you" lines go: a clear never expires.
    const old = "2026-01-01T10:00:00.000Z";
    appendEvent(f, { event: "SessionStart", sessionId: "bbbb-0002", source: "clear", lineage: { parent: "claude/work/aaaa-0001", kind: "cleared", source: "hook" }, at: old } as HookEventRecord, { rotateBytes });
    appendEvent(f, { event: "SessionStart", sessionId: "cccc-0003", lineage: { parent: "claude/work/bbbb-0002", kind: "cleared", source: "bridge", carry: { kind: "note", pins: 1 } } as never, at: old }, { rotateBytes });
    // Later events of the same sessions must not release the edge (unlike a kept Notification).
    appendEvent(f, { event: "Stop", sessionId: "bbbb-0002", at: old }, { rotateBytes });
    appendEvent(f, { event: "Stop", sessionId: "cccc-0003", at: old }, { rotateBytes });
    // Several generations of ordinary traffic.
    for (let round = 0; round < 3; round++) for (let i = 0; i < 300; i++) appendEvent(f, { event: "Stop", sessionId: `noise${i % 7}`, at: old }, { rotateBytes });
    const ring = [`${f}.1`, f].flatMap((p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8").split(/\r?\n/).filter(Boolean) : []));
    assert.ok(!ring.some((l) => l.includes("\"cleared\"")), "the SessionStarts are out of the live and previous generation");
    const edges = readClearedEdges("claude", ["work"], root);
    assert.deepEqual(edges, [
      { child: "claude/work/bbbb-0002", parent: "claude/work/aaaa-0001" },
      { child: "claude/work/cccc-0003", parent: "claude/work/bbbb-0002", carry: { kind: "note", pins: 1 } },
    ]);
    assert.deepEqual(conversationIndex(edges)("claude/work/aaaa-0001").parts, ["claude/work/aaaa-0001", "claude/work/bbbb-0002", "claude/work/cccc-0003"]);
    // A kept edge is no "needs you" line: nobody waits because of it.
    assert.equal(waitingSessions(readEvents(f), () => 0).size, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
