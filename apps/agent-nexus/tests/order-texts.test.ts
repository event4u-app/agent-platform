import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";

import { buildBrief, dial } from "../src/vendor/harness/index.js";
import { CLOSING_TEXTS, CLOSING_TEXT_VERSION, PACKET_TEXTS, PACKET_TEXT_VERSION, renderPacket } from "../src/order/texts.js";

/** sha256 of each version's JSON. A pinned version is never edited and never removed. */
const TEXT_PINS: Readonly<Record<string, string>> = {
  "packet-v1": "a99a00a20c369ea0d279f1054f93cffade2c61fea163eba124bd35b06d47d0c8",
  "closing-v1": "133bda6b964ca4cd70b1988be9e84754fe34cfd07fb0959198dc1ae339a45d46",
};

const sha = (v: unknown) => crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex");

test("5.1/6.4: packet and closing texts are byte-pinned; a wording change is a new version", () => {
  for (const [version, text] of Object.entries({ ...PACKET_TEXTS, ...CLOSING_TEXTS })) {
    assert.ok(TEXT_PINS[version], `${version} has a pin`);
    assert.equal(sha(text), TEXT_PINS[version], `${version} changed: add a new version instead of editing this one`);
  }
  assert.ok(PACKET_TEXTS[PACKET_TEXT_VERSION]);
  assert.ok(CLOSING_TEXTS[CLOSING_TEXT_VERSION]);
});

test("5.1: every pinned version stays readable", () => {
  for (const version of Object.keys(TEXT_PINS)) assert.ok(version in PACKET_TEXTS || version in CLOSING_TEXTS, `${version} was removed`);
});

test("5.1: the packet is rendered from the brief alone and records its text versions", () => {
  const order = { items: [{ id: "u1", kind: "task" as const, text: "Rename the button.", at: "unknown" }] };
  const result = { start: "tree:abc", diff: [{ path: "a.ts", status: "modified" as const, added: ["b"], removed: ["a"] }], ledger: [], testsChanged: [], claims: ["Renamed it."] };
  const brief = buildBrief({ order, result, dial: dial({ diff: result.diff, order }) });
  const text = renderPacket(brief);
  assert.match(text, new RegExp(`^text-version: ${PACKET_TEXT_VERSION} \\(brief ${brief.textVersion}\\)`));
  assert.match(text, /u1 \[task\] Rename the button\./);
  assert.match(text, /claim: Renamed it\./);
  assert.equal(renderPacket(brief), text, "deterministic");
  assert.throws(() => renderPacket(brief, "packet-v0"), /unknown packet text version/);
});
