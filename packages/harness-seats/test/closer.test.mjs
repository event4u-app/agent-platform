// 6.4 (D17): a fresh closer and no verdict shopping. A finding closes only by
// a new reviewer instance on a new result state; a repair that only rewords a
// comment is the same state, so no new review starts and the finding stays
// open. A negative verdict is re-run only after a recorded technical error.
import assert from "node:assert/strict";
import { test } from "node:test";

import { ReviewBook, meaningOfLine, resultStateHash } from "../src/index.ts";

const file = (p, added, removed = []) => ({ path: p, status: "modified", added, removed });
const ledgerLine = (at) => ({ at, tool: "Bash", effect: { verb: "write", object: "src/price.ts", scope: "/p", target: "local" }, class: "B", verdict: "run", outcome: "ran" });

const BROKEN = { diff: [file("src/price.ts", ["const total = net * 1.19; // add VAT"])], ledger: [ledgerLine("2026-12-07T10:00:00Z")] };
const REWORDED = { diff: [file("src/price.ts", ["const total = net * 1.19;   // apply the German VAT rate"])], ledger: [ledgerLine("2026-12-07T10:05:00Z")] };
const FIXED = { diff: [file("src/price.ts", ["const total = Math.round(net * 1.19 * 100) / 100; // add VAT"])], ledger: [ledgerLine("2026-12-07T10:09:00Z")] };

test("the meaning of a line: comments and spacing drop out, strings and code stay", () => {
  assert.equal(meaningOfLine("a.ts", "const x = a + b;   // sum"), meaningOfLine("a.ts", "const x = a + b; /* total */"));
  assert.notEqual(meaningOfLine("a.ts", 'const url = "http://x"; // c'), meaningOfLine("a.ts", 'const url = "http://y";'));
  assert.equal(meaningOfLine("a.ts", 'const url = "http://x"; // c'), 'const url = "http://x";');
  assert.equal(meaningOfLine("a.ts", "   * @param net the net price"), "");
  assert.equal(meaningOfLine("a.ts", "this.#count += 1;"), "this.#count += 1;", "a JS private field is not a comment");
  assert.equal(meaningOfLine("a.py", "x = 1  # one"), "x = 1");
  assert.equal(meaningOfLine("a.py", "s = 'a # b'"), "s = 'a # b'");
  assert.equal(meaningOfLine("run.sh", "echo $# # count"), "echo $#");
  assert.equal(meaningOfLine("a.html", "<b>x</b> <!-- note -->"), "<b>x</b>");
  assert.notEqual(meaningOfLine("README.md", "Prices include VAT."), meaningOfLine("README.md", "Prices exclude VAT."), "in a document the words are the meaning");
  assert.notEqual(meaningOfLine("a.ts", 'msg("a  b")'), meaningOfLine("a.ts", 'msg("a b")'), "spacing inside a string is meaning");
});

test("the result-state hash: a reworded comment or a new timestamp is the same state, a code change is not", () => {
  assert.equal(resultStateHash(BROKEN), resultStateHash(REWORDED));
  assert.notEqual(resultStateHash(BROKEN), resultStateHash(FIXED));
  const otherEffect = { ...BROKEN, ledger: [{ ...ledgerLine("x"), outcome: "failed" }] };
  assert.notEqual(resultStateHash(BROKEN), resultStateHash(otherEffect), "the ledger's meaning is part of the state");
  const reordered = { diff: [file("b.ts", ["b()"]), file("a.ts", ["a()"])], ledger: [] };
  assert.equal(resultStateHash(reordered), resultStateHash({ diff: [file("a.ts", ["a()"]), file("b.ts", ["b()"])], ledger: [] }));
});

function reviewed(book, state, instance, outcome, extra = {}) {
  const req = book.requestRun({ stateHash: resultStateHash(state), instance });
  assert.equal(req.start, true, req.reason);
  book.recordRun({ stateHash: resultStateHash(state), instance, outcome, ...extra });
}

test("a repair that only rewords a comment starts no review and leaves the finding open", () => {
  const book = new ReviewBook();
  reviewed(book, BROKEN, "rev-1", "negative", { findings: [{ id: "F1", text: "total is not rounded to cents" }] });
  const again = book.requestRun({ stateHash: resultStateHash(REWORDED), instance: "rev-2" });
  assert.equal(again.start, false);
  assert.match(again.reason, /negative verdict.*not re-run/);
  const close = book.close({ id: "F1", instance: "rev-2", stateHash: resultStateHash(REWORDED) });
  assert.equal(close.closed, false);
  assert.equal(book.findings()[0].status, "open");
});

test("a finding closes only by a new instance on a new state, after that instance's review ran there", () => {
  const book = new ReviewBook();
  reviewed(book, BROKEN, "rev-1", "negative", { findings: [{ id: "F1", text: "total is not rounded to cents" }] });
  const fixed = resultStateHash(FIXED);
  assert.match(book.close({ id: "F1", instance: "rev-1", stateHash: fixed }).reason, /instance that raised/);
  assert.match(book.close({ id: "F1", instance: "rev-9", stateHash: fixed }).reason, /no completed review/);
  assert.equal(book.requestRun({ stateHash: fixed, instance: "rev-1" }).start, false, "the raising instance is not fresh");
  reviewed(book, FIXED, "rev-2", "positive", { closes: ["F1"] });
  const r = book.close({ id: "F1", instance: "rev-2", stateHash: fixed });
  assert.equal(r.closed, true, r.reason);
  assert.equal(book.findings()[0].status, "closed");
  assert.equal(book.findings()[0].closedBy, "rev-2");
  assert.match(book.close({ id: "F1", instance: "rev-2", stateHash: fixed }).reason, /already closed/);
  assert.match(book.close({ id: "F9", instance: "rev-2", stateHash: fixed }).reason, /unknown finding/);
});

test("a second run after a clean negative verdict is refused, with a fresh instance too", () => {
  const book = new ReviewBook();
  reviewed(book, BROKEN, "rev-1", "negative", { findings: [{ id: "F1", text: "x" }] });
  const r = book.requestRun({ stateHash: resultStateHash(BROKEN), instance: "rev-7" });
  assert.equal(r.start, false);
  assert.match(r.reason, /verdict shopping/);
});

test("a run that ended in a recorded technical error may be re-run, by a fresh instance", () => {
  const book = new ReviewBook();
  reviewed(book, BROKEN, "rev-1", "error", { error: "reviewer timed out after 120 s" });
  assert.equal(book.requestRun({ stateHash: resultStateHash(BROKEN), instance: "rev-1" }).start, false, "not the same instance");
  reviewed(book, BROKEN, "rev-2", "negative", { findings: [{ id: "F1", text: "x" }] });
  assert.equal(book.requestRun({ stateHash: resultStateHash(BROKEN), instance: "rev-3" }).start, false, "the negative after the retry stands");
});

test("an error without its technical reason is not recorded, and a run nobody requested is not recorded", () => {
  const book = new ReviewBook();
  const h = resultStateHash(BROKEN);
  assert.equal(book.requestRun({ stateHash: h, instance: "rev-1" }).start, true);
  assert.throws(() => book.recordRun({ stateHash: h, instance: "rev-1", outcome: "error" }), /technical error/);
  assert.throws(() => book.recordRun({ stateHash: h, instance: "rev-5", outcome: "positive" }), /not requested/);
  assert.throws(() => book.recordRun({ stateHash: resultStateHash(FIXED), instance: "rev-1", outcome: "positive" }), /not requested/);
});

test("a positive verdict is not re-run either: nothing changed, nothing to review", () => {
  const book = new ReviewBook();
  reviewed(book, FIXED, "rev-1", "positive");
  assert.match(book.requestRun({ stateHash: resultStateHash(FIXED), instance: "rev-2" }).reason, /already reviewed/);
});

test("a requested run that never came back blocks a parallel second run on the same state", () => {
  const book = new ReviewBook();
  const h = resultStateHash(BROKEN);
  assert.equal(book.requestRun({ stateHash: h, instance: "rev-1" }).start, true);
  assert.match(book.requestRun({ stateHash: h, instance: "rev-2" }).reason, /in flight/);
});

test("negative runs must carry findings; positive runs may not", () => {
  const book = new ReviewBook();
  const h = resultStateHash(BROKEN);
  book.requestRun({ stateHash: h, instance: "rev-1" });
  assert.throws(() => book.recordRun({ stateHash: h, instance: "rev-1", outcome: "negative", findings: [] }), /finding/);
  assert.throws(() => book.recordRun({ stateHash: h, instance: "rev-1", outcome: "positive", findings: [{ id: "F", text: "x" }] }), /finding/);
});

const OTHER = { diff: [file("src/other.ts", ["export const unrelated = 1;"])], ledger: [] };

test("a later review that does not name the finding cannot close it", () => {
  const book = new ReviewBook();
  reviewed(book, BROKEN, "rev-1", "negative", { findings: [{ id: "F1", text: "total is not rounded to cents" }] });
  reviewed(book, OTHER, "rev-2", "positive");
  const r = book.close({ id: "F1", instance: "rev-2", stateHash: resultStateHash(OTHER) });
  assert.equal(r.closed, false);
  assert.match(r.reason, /does not name/);
});

test("a review started before the finding was raised cannot close it", () => {
  const book = new ReviewBook();
  const broken = resultStateHash(BROKEN);
  const fixed = resultStateHash(FIXED);
  assert.equal(book.requestRun({ stateHash: broken, instance: "rev-1" }).start, true);
  assert.equal(book.requestRun({ stateHash: fixed, instance: "rev-2" }).start, true);
  book.recordRun({ stateHash: broken, instance: "rev-1", outcome: "negative", findings: [{ id: "F1", text: "total is not rounded to cents" }] });
  book.recordRun({ stateHash: fixed, instance: "rev-2", outcome: "positive", closes: ["F1"] });
  const r = book.close({ id: "F1", instance: "rev-2", stateHash: fixed });
  assert.equal(r.closed, false);
  assert.match(r.reason, /started before/);
});

test("a review that names the finding but raises it again does not close it", () => {
  const book = new ReviewBook();
  reviewed(book, BROKEN, "rev-1", "negative", { findings: [{ id: "F1", text: "total is not rounded to cents" }] });
  reviewed(book, FIXED, "rev-2", "negative", { closes: ["F1"], findings: [{ id: "F2", text: "Total is not  rounded to cents" }] });
  assert.match(book.close({ id: "F1", instance: "rev-2", stateHash: resultStateHash(FIXED) }).reason, /repeats/);
  const book2 = new ReviewBook();
  reviewed(book2, BROKEN, "rev-1", "negative", { findings: [{ id: "F1", text: "x" }] });
  reviewed(book2, FIXED, "rev-2", "negative", { closes: ["F1"], findings: [{ id: "F2", text: "reworded", repeats: "F1" }] });
  assert.equal(book2.close({ id: "F1", instance: "rev-2", stateHash: resultStateHash(FIXED) }).closed, false);
});

test("a review may only name findings that exist", () => {
  const book = new ReviewBook();
  const h = resultStateHash(FIXED);
  book.requestRun({ stateHash: h, instance: "rev-1" });
  assert.throws(() => book.recordRun({ stateHash: h, instance: "rev-1", outcome: "positive", closes: ["F9"] }), /unknown finding/);
});
