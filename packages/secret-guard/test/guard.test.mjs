import assert from "node:assert/strict";
import { test } from "node:test";

import { loadCorpus, loadLimits } from "../../../tests/fixtures/secrets/corpus.mjs";
import { describeRefusal, guardWrite, requireGuard, scanText } from "../src/index.ts";

const corpus = loadCorpus();
const limits = new Set(loadLimits());
const highs = (text) => scanText(text).filter((f) => f.confidence === "high");

test("the corpus is not empty and every limit names a found/ fixture", () => {
  assert.ok(corpus.filter((f) => f.expect === "found").length >= 20);
  assert.ok(corpus.filter((f) => f.expect === "clean").length >= 10);
  const found = new Set(corpus.filter((f) => f.expect === "found").map((f) => f.name));
  for (const name of limits) assert.ok(found.has(name), `limits.txt names ${name}, which is no found/ fixture`);
});

for (const f of corpus) {
  if (f.expect === "found" && !limits.has(f.name)) {
    test(`found/${f.name}: reported at high confidence and refused`, () => {
      assert.ok(highs(f.text).length > 0, "no high-confidence finding");
      assert.equal(guardWrite("test-store", f.text).ok, false);
    });
  } else if (f.expect === "found") {
    test(`found/${f.name}: a listed limit, still not caught at high (else drop it from limits.txt)`, () => {
      assert.deepEqual(highs(f.text), []);
    });
  } else {
    test(`clean/${f.name}: no high-confidence finding, write allowed`, () => {
      assert.deepEqual(highs(f.text), []);
      assert.deepEqual(guardWrite("test-store", f.text), { ok: true, store: "test-store" });
    });
  }
}

test("a refusal carries store, rule, category and position, never a byte of the value", () => {
  for (const f of corpus.filter((c) => c.expect === "found" && !limits.has(c.name))) {
    const r = guardWrite("nexus.events", f.text);
    assert.equal(r.ok, false);
    assert.equal(r.store, "nexus.events");
    assert.equal(r.reason, "secret-found");
    for (const finding of r.findings) {
      assert.deepEqual(Object.keys(finding).sort(), ["column", "confidence", "kind", "line", "masked", "rule"]);
      assert.equal(finding.masked, "<masked>");
    }
    // Rule and category names are the refusal's purpose; drop them before looking
    // for value bytes, so `github-pat` does not read as the value's `gith`.
    let shown = JSON.stringify(r) + describeRefusal(r);
    for (const finding of r.findings) shown = shown.split(finding.rule).join("").split(finding.kind).join("");
    for (const d of scanText(f.text)) {
      // The detector's own preview holds the value's first four characters.
      const head = d.masked.split("…")[0];
      if (head.length >= 4) assert.ok(!shown.includes(head), `${f.name}: refusal shows ${head}`);
    }
  }
});

test("refuseAt: medium also refuses medium findings", () => {
  const opaque = corpus.find((f) => f.name === "bearer-header-opaque").text;
  assert.equal(guardWrite("s", opaque).ok, true);
  assert.equal(guardWrite("s", opaque, { refuseAt: "medium" }).ok, false);
});

test("requireGuard: a missing guard refuses every write", () => {
  for (const missing of [undefined, null]) {
    const r = requireGuard(missing)("switch.profiles", "plain text");
    assert.deepEqual(r, { ok: false, store: "switch.profiles", reason: "guard-missing", findings: [] });
  }
});

test("requireGuard: a guard that throws or answers garbage refuses, and drops the error", () => {
  const thrower = () => {
    throw new Error("boom with the text in it");
  };
  const r = requireGuard(thrower)("s", "x");
  assert.deepEqual(r, { ok: false, store: "s", reason: "guard-failed", findings: [] });
  assert.ok(!describeRefusal(r).includes("boom"));
  assert.equal(requireGuard(() => undefined)("s", "x").reason, "guard-failed");
  assert.equal(requireGuard(() => "ok")("s", "x").reason, "guard-failed");
});

test("requireGuard: a working guard passes its answers through", () => {
  const g = requireGuard(guardWrite);
  assert.equal(g("s", "hello").ok, true);
  const leak = corpus.find((f) => f.name === "github-pat").text;
  assert.equal(g("s", leak).reason, "secret-found");
});

test("describeRefusal names store, reason and categories", () => {
  const leak = corpus.find((f) => f.name === "db-url-postgres").text;
  assert.equal(describeRefusal(guardWrite("mail.settings", leak)), "write to mail.settings refused: secret-found (db-connection-uri)");
});

// An automated writer stores the redacted text (privacy D7/D9): no fixture the
// guard refuses leaves anything the guard still finds, and clean text passes
// unchanged.
import { REDACTED, redactForWrite } from "../src/index.ts";

for (const f of corpus.filter((c) => c.expect === "found" && !limits.has(c.name))) {
  test(`found/${f.name}: redacted text passes the guard and keeps its surroundings`, () => {
    const wrapped = `before ${f.text} after`;
    const r = redactForWrite("hook.events", wrapped);
    assert.equal(guardWrite("hook.events", r.text).ok, true, r.text.slice(0, 0));
    assert.ok(r.findings.length > 0);
    assert.ok(r.text.includes(REDACTED) || r.whole);
    if (!r.whole) assert.ok(r.text.startsWith("before ") && r.text.endsWith(" after"));
    for (const finding of r.findings) assert.equal(finding.masked, "<masked>");
  });
}

test("clean text passes redaction unchanged", () => {
  for (const f of corpus.filter((c) => c.expect === "clean")) assert.deepEqual(redactForWrite("s", f.text), { store: "s", text: f.text, findings: [], whole: false });
});

test("a value is cut at its delimiter and the rest of the line stays", () => {
  const pat = ["gh", "p_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
  assert.equal(redactForWrite("s", `token="${pat}", next`).text, `token="${REDACTED}", next`);
});
