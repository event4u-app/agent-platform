// road-to-a-window-that-keeps-its-conversation 1.1 (D1): a conversation is the
// chain of recorded `cleared` edges; its identity is the root key, the session
// that runs now is the tip. Pure, and safe on records that loop.
import assert from "node:assert/strict";
import { test } from "node:test";

import { conversationIndex, conversationOf, tipOf } from "../src/index.ts";

const k = (id) => `claude/work/${id}`;
const edge = (parent, child, carry) => ({ parent: k(parent), child: k(child), ...(carry ? { carry } : {}) });

test("a key with no edges is its own one-part conversation", () => {
  assert.deepEqual(conversationOf(k("solo"), []), { root: k("solo"), parts: [k("solo")], tip: k("solo"), clears: 0 });
  assert.equal(tipOf(k("solo"), [edge("a", "b")]), k("solo"));
});

test("a chain of four: every part names the same root, parts oldest first, the newest is the tip", () => {
  const edges = [edge("c", "d"), edge("a", "b"), edge("b", "c")];
  const want = { root: k("a"), parts: [k("a"), k("b"), k("c"), k("d")], tip: k("d"), clears: 3 };
  for (const id of ["a", "b", "c", "d"]) assert.deepEqual(conversationOf(k(id), edges), want, id);
  assert.equal(tipOf(k("a"), edges), k("d"));
});

test("a loop in the records ends: it is broken at its smallest key, the same from every start", () => {
  const edges = [edge("a", "b"), edge("b", "c"), edge("c", "a")];
  const want = { root: k("a"), parts: [k("a"), k("b"), k("c")], tip: k("c"), clears: 2 };
  for (const id of ["a", "b", "c"]) assert.deepEqual(conversationOf(k(id), edges), want, id);
  assert.deepEqual(conversationOf(k("x"), [edge("x", "x")]), { root: k("x"), parts: [k("x")], tip: k("x"), clears: 0 }, "a self edge is no edge");
});

test("two records for one part: the one recorded last wins, for a second successor and for a second parent", () => {
  assert.equal(tipOf(k("a"), [edge("a", "b"), edge("a", "c")]), k("c"));
  assert.equal(conversationOf(k("b"), [edge("a", "b"), edge("a", "c")]).root, k("a"), "the other successor still belongs to the conversation");
  assert.equal(conversationOf(k("c"), [edge("a", "c"), edge("b", "c")]).root, k("b"));
});

test("a carry mark rides on the edge and changes nothing about the chain", () => {
  assert.deepEqual(conversationOf(k("b"), [edge("a", "b", { kind: "note", pins: 2 })]).parts, [k("a"), k("b")]);
});

/** A small seeded generator, so a failing run can be replayed. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

test("property: random forests with loops injected end, and root and tip are stable across every part", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed);
    const n = 1 + Math.floor(r() * 12);
    const ids = Array.from({ length: n }, (_, i) => `s${String(i).padStart(2, "0")}`);
    const edges = [];
    for (let i = 1; i < n; i++) if (r() < 0.75) edges.push(edge(ids[Math.floor(r() * i)], ids[i]));
    // Records that loop back, a second parent, a self edge: what torn or replayed rings could hold.
    const extra = Math.floor(r() * 4);
    for (let j = 0; j < extra; j++) edges.push(edge(ids[Math.floor(r() * n)], ids[Math.floor(r() * n)]));
    const has = new Set(edges.map((e) => `${e.parent}>${e.child}`));
    const index = conversationIndex(edges);
    for (const id of ids) {
      const c = conversationOf(k(id), edges);
      assert.deepEqual(index(k(id)), c, `seed ${seed}: the index answers like conversationOf`);
      assert.equal(c.parts[0], c.root, `seed ${seed}`);
      assert.equal(c.parts.at(-1), c.tip, `seed ${seed}`);
      assert.equal(new Set(c.parts).size, c.parts.length, `seed ${seed}: no part twice`);
      assert.equal(c.clears, c.parts.length - 1, `seed ${seed}`);
      for (let i = 1; i < c.parts.length; i++) assert.ok(has.has(`${c.parts[i - 1]}>${c.parts[i]}`), `seed ${seed}: every step is a recorded edge`);
      assert.equal(tipOf(c.root, edges), c.tip, `seed ${seed}`);
      for (const p of c.parts) assert.deepEqual(conversationOf(p, edges), c, `seed ${seed}: ${p} names the same conversation`);
    }
  }
});
