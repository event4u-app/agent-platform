import { test } from "node:test";
import assert from "node:assert/strict";
import { answerFor, selectOption } from "../src/voice/options.js";

const de = ["Jetzt refactoren", "Später refactoren", "Abbrechen", "Nur die Tests"];
const en = ["Refactor now", "Refactor later", "Cancel", "Only the tests"];

test("a number, an ordinal and the wording hit the same option", () => {
  for (const said of ["zwei", "2", "die zweite", "zweitens", "Option 2", "ich nehme die zweite", "Später refactoren", "später"]) {
    assert.equal(selectOption(said, "de", de), 1, said);
  }
  for (const said of ["two", "2", "the second", "the second one", "option two", "I'll take the second", "Refactor later", "later"]) {
    assert.equal(selectOption(said, "en", en), 1, said);
  }
});

test("last, first and other numbers", () => {
  assert.equal(selectOption("die letzte", "de", de), 3);
  assert.equal(selectOption("eins", "de", de), 0);
  assert.equal(selectOption("the last", "en", en), 3);
  assert.equal(selectOption("the first", "en", en), 0);
});

test("a number outside the options is null", () => {
  assert.equal(selectOption("fünf", "de", de), null);
  assert.equal(selectOption("0", "en", en), null);
  assert.equal(selectOption("the seventh", "en", en), null);
});

test("an ambiguous wording is null", () => {
  assert.equal(selectOption("refactor", "en", en), null);
  assert.equal(selectOption("refactoren", "de", de), null);
});

test("unrelated speech and empty input are null", () => {
  assert.equal(selectOption("what is the weather", "en", en), null);
  assert.equal(selectOption("", "en", en), null);
  assert.equal(selectOption("zwei", "de", []), null);
});

test("yes and no options are picked by their wording", () => {
  assert.equal(selectOption("ja bitte", "de", ["Ja", "Nein"]), 0);
  assert.equal(selectOption("nein", "de", ["Ja", "Nein"]), 1);
  assert.equal(selectOption("yes please", "en", ["Yes", "No"]), 0);
  assert.equal(selectOption("no", "en", ["Yes", "No"]), 1);
});

test("an answer to a settled question returns refused", () => {
  assert.deepEqual(answerFor("q1", ["q1", "q2"]), { kind: "answer", questionId: "q1" });
  assert.deepEqual(answerFor("q1", new Set(["q1"])), { kind: "answer", questionId: "q1" });
  assert.equal(answerFor("q3", ["q1", "q2"]).kind, "refused");
  assert.equal(answerFor("q1", new Set<string>()).kind, "refused");
});

test("a negated answer never selects the option it negates, in en and de", () => {
  const deploy = ["Deploy", "Keep current"];
  for (const said of ["don't deploy", "do not deploy", "not deploy", "no deploy", "never deploy", "dont deploy", "deploy not", "no, deploy"]) {
    assert.equal(selectOption(said, "en", deploy), null, said);
  }
  const deDeploy = ["Deployen", "Aktuell lassen"];
  for (const said of ["nicht deployen", "kein deployen", "keine deployen", "nein deployen", "nie deployen", "niemals deployen"]) {
    assert.equal(selectOption(said, "de", deDeploy), null, said);
  }
  for (const said of ["nicht die zweite", "die zweite nicht", "keine zwei", "nicht 2"]) assert.equal(selectOption(said, "de", de), null, said);
  for (const said of ["not the second", "not two", "don't take the second", "never 2", "the second, no"]) assert.equal(selectOption(said, "en", en), null, said);
  // The un-negated answers still select.
  assert.equal(selectOption("deploy", "en", deploy), 0);
  assert.equal(selectOption("keep current", "en", deploy), 1);
});

test("a negation that is part of the option's own words still selects it", () => {
  const opts = ["Deploy", "Don't deploy"];
  assert.equal(selectOption("don't deploy", "en", opts), 1);
  assert.equal(selectOption("nicht deployen", "de", ["Deployen", "Nicht deployen"]), 1);
  assert.equal(selectOption("no", "en", ["Yes", "No"]), 1);
  assert.equal(selectOption("nein", "de", ["Ja", "Nein"]), 1);
});
