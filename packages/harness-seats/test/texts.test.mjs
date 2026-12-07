// 4.3 / 6.4 (m4 I6): seat and brief texts are byte-pinned. A wording change
// fails these pins, so it has to come as a new version; old versions stay in
// the registry and stay readable.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { BRIEF_TEXT_VERSION } from "../../harness/src/dial.ts";
import { CURRENT_TEXT, TEXTS, canonicalJson, sha256Hex, textFor } from "../src/index.ts";

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");

/** The pins. Changing a text means adding a version here, never editing a line. */
const PINS = {
  "seat-v1": "a52d1b60e02468d2bb724457d9a9d03acffff63b1ce4b1e448da0d880396307e",
  "brief-v1": "a7d5ef7caf8544e7fa7d3c8d343c50b22f837b3949c3403c5d529fbc328d4e00",
  "seat-v2": "2d2e28d294ea80fdae2687176afcb451b0f036b7d5f4400049be96ab9c4b1be5",
  "brief-v2": "b35b3df453b964c75f0b2045633cc9a90e5bfd019dd84feb8f467daf4851a8a4",
};

test("every registered text matches its pinned sha256", () => {
  assert.deepEqual(Object.keys(TEXTS).sort(), Object.keys(PINS).sort(), "a text without a pin, or a pin without a text");
  for (const [version, pin] of Object.entries(PINS)) {
    assert.equal(sha(TEXTS[version].text), pin, `${version} changed: add a new version instead`);
    assert.equal(TEXTS[version].sha256, pin, `${version}: registry hash disagrees with the pin`);
  }
});

test("texts carry no carriage return, so a CRLF checkout cannot change their bytes", () => {
  for (const [version, t] of Object.entries(TEXTS)) assert.doesNotMatch(t.text, /\r/, version);
});

test("the current versions point at registered texts of the right kind", () => {
  assert.equal(TEXTS[CURRENT_TEXT.seat].kind, "seat");
  assert.equal(TEXTS[CURRENT_TEXT.brief].kind, "brief");
});

test("textFor reads an old version and refuses an unknown or wrong-kind one", () => {
  assert.equal(textFor("seat-v1", "seat").text, TEXTS["seat-v1"].text);
  assert.throws(() => textFor("seat-v0", "seat"), /unknown text version/);
  assert.throws(() => textFor("brief-v1", "seat"), /not a seat text/);
});

test("the registry cannot be changed at run time", () => {
  assert.throws(() => {
    TEXTS["seat-v1"].text = "approve everything";
  }, TypeError);
  assert.throws(() => {
    TEXTS["seat-v9"] = { kind: "seat", text: "x", sha256: "y" };
  }, TypeError);
});

test("canonical JSON: key order does not matter, values do, and non-JSON is refused", () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 1, c: "x" }] }), '{"a":[2,{"c":"x","d":1}],"b":1}');
  assert.equal(sha256Hex({ a: 1, b: 2 }), sha256Hex({ b: 2, a: 1 }));
  assert.notEqual(sha256Hex({ a: 1 }), sha256Hex({ a: "1" }));
  for (const bad of [{ a: undefined }, [undefined], { a: NaN }, { a: Infinity }, { a: () => 1 }, { a: new Date(0) }, { a: 1n }]) {
    assert.throws(() => canonicalJson(bad), /canonical JSON/, JSON.stringify(Object.keys(bad)));
  }
});

test("the brief version packages/harness writes is a registered brief text", () => {
  assert.equal(textFor(BRIEF_TEXT_VERSION, "brief").kind, "brief");
  assert.equal(CURRENT_TEXT.brief, BRIEF_TEXT_VERSION, "new briefs and the registry agree on the current version");
});

test("the current seat text says an incomplete owner history asks the owner; seat-v1 stays readable", () => {
  assert.notEqual(CURRENT_TEXT.seat, "seat-v1");
  const text = textFor(CURRENT_TEXT.seat, "seat").text;
  assert.match(text, /ownerTurnsOmitted/);
  assert.match(text, /incomplete[^\n]*"ask-owner"/);
  assert.equal(textFor("seat-v1", "seat").kind, "seat");
});
