// Moved with src/session-pin.ts from both products (their tests/session-pin.test.ts
// keep testing the vendored copy through the product's re-export). Pure: no files.
import { test } from "node:test";
import assert from "node:assert/strict";

import { pinSession, sessionRequest } from "../src/session-pin.ts";

const ID = "0d6b5a8e-1c2f-4b7a-9e3d-5f6a7b8c9d0e";

test("sessionRequest reads Claude's resume and continue flags", () => {
  assert.deepEqual(sessionRequest("claude", ["--resume", ID]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("claude", [`--resume=${ID}`]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("claude", ["-r", ID, "--model", "opus"]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("claude", ["--model", "opus", "--continue"]), { kind: "continue" });
  assert.deepEqual(sessionRequest("claude", ["-c"]), { kind: "continue" });
  assert.deepEqual(sessionRequest("claude", ["-p", "hi", "--resume", ID]), { kind: "id", id: ID });
});

test("sessionRequest ignores what is no session: a plain start, the picker, a search term, text after `--`", () => {
  assert.equal(sessionRequest("claude", []), null);
  assert.equal(sessionRequest("claude", ["-p", "fix the bug"]), null);
  assert.equal(sessionRequest("claude", ["--resume"]), null, "no value opens Claude's picker");
  assert.equal(sessionRequest("claude", ["--resume", "--model", "opus"]), null);
  assert.equal(sessionRequest("claude", ["--resume", "my old chat"]), null, "a search term is not an id");
  assert.equal(sessionRequest("claude", ["--resume", "../../etc"]), null, "never a path");
  assert.equal(sessionRequest("claude", ["--", "--resume", ID]), null, "after `--` it is prompt text");
});

test("sessionRequest reads `codex resume <id>` and `codex exec resume <id>`", () => {
  assert.deepEqual(sessionRequest("codex", ["resume", ID]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("codex", ["exec", "resume", ID, "next step"]), { kind: "id", id: ID });
  assert.equal(sessionRequest("codex", ["resume"]), null, "no id opens Codex's picker");
  assert.equal(sessionRequest("codex", ["exec", "write resume", ID]), null);
  assert.equal(sessionRequest("codex", ["--resume", ID]), null, "Claude's flag means nothing to Codex");
  // Global options before the subcommand do not hide it.
  assert.deepEqual(sessionRequest("codex", ["-C", "/repo", "resume", ID]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("codex", ["--cd=/repo", "-m", "o3", "exec", "resume", ID]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("codex", ["--search", "--model", "o3", "-c", "a=b", "resume", ID]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("codex", ["--full-auto", "-s", "read-only", "-a", "never", "resume", ID]), { kind: "id", id: ID });
  assert.equal(sessionRequest("codex", ["-C", "resume", ID]), null, "`resume` here is the value of -C");
  assert.equal(sessionRequest("antigravity", ["--resume", ID]), null);
});

const held = (holders) => (n) => holders[n] ?? null;

test("pinSession: the one holder of a session wins, with a reason that names the session", () => {
  const r = pinSession("claude", { kind: "id", id: ID }, { names: ["a", "b"], holds: held({ b: 1 }), problem: () => null, preferred: "a" });
  assert.ok(r && "holder" in r);
  assert.equal(r.holder, "b");
  assert.match(r.reason, new RegExp(`session ${ID} lives on claude/b`, "i"));
});

test("pinSession: several holders (a shared history) keep the pick routing made", () => {
  const r = pinSession("claude", { kind: "id", id: ID }, { names: ["a", "b"], holds: held({ a: 1, b: 1 }), problem: () => null, preferred: "b" });
  assert.ok(r && "holder" in r);
  assert.equal(r.holder, "b");
  const first = pinSession("claude", { kind: "id", id: ID }, { names: ["a", "b"], holds: held({ a: 1, b: 1 }), problem: () => null, preferred: null });
  assert.ok(first && "holder" in first);
  assert.equal(first.holder, "a");
});

test("pinSession: continue takes the newest transcript for the folder", () => {
  const r = pinSession("claude", { kind: "continue" }, { names: ["a", "b", "c"], holds: held({ a: 100, b: 300, c: 200 }), problem: () => null, preferred: "a" });
  assert.ok(r && "holder" in r);
  assert.equal(r.holder, "b");
  assert.match(r.reason, /newest claude session for this folder lives on claude\/b/i);
});

test("pinSession: an unusable holder is reported, never replaced by another account", () => {
  const r = pinSession("claude", { kind: "id", id: ID }, { names: ["a", "b"], holds: held({ b: 1 }), problem: (n) => (n === "b" ? "signed out" : null), preferred: "a" });
  assert.ok(r && "unusable" in r);
  assert.equal(r.unusable, "b");
  assert.equal(r.problem, "signed out");
});

test("pinSession: nobody holds the session → null (routing as today)", () => {
  assert.equal(pinSession("claude", { kind: "id", id: ID }, { names: ["a", "b"], holds: held({}), problem: () => null, preferred: "a" }), null);
  assert.equal(pinSession("claude", { kind: "continue" }, { names: ["a"], holds: held({}), problem: () => null, preferred: "a" }), null);
});

test("sessionRequest skips options after `resume` (and after `exec`) before the id", () => {
  assert.deepEqual(sessionRequest("codex", ["resume", "--model", "m", ID]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("codex", ["exec", "resume", "-m", "m", ID, "next"]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("codex", ["exec", "--json", "-m", "m", "resume", "--full-auto", ID]), { kind: "id", id: ID });
  assert.deepEqual(sessionRequest("codex", ["resume", "--model=m", "-c", "a=b", ID]), { kind: "id", id: ID });
  assert.equal(sessionRequest("codex", ["resume", "--last"]), null, "`--last` names no id");
  assert.equal(sessionRequest("codex", ["resume", "-m", ID]), null, "the id here is the value of -m");
});
