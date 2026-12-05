// 1.2 (and 1.10's Load): every named type has a runtime schema; every valid
// fixture validates and survives a JSON round trip unchanged; every invalid one
// is refused with a reason that names where.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { TYPE_NAMES, validate } from "../src/index.ts";

const fixtures = JSON.parse(fs.readFileSync(new URL("./fixtures/types.json", import.meta.url), "utf8"));
const NAMED = ["Action", "Effect", "Loss", "Target", "EffectClass", "Verdict", "Grant", "Taint", "OrderRecord", "ResultRecord", "ReviewVerdict", "Load"];

test("every type the roadmap names has a schema, and fixtures both ways", () => {
  for (const name of NAMED) {
    assert.ok(TYPE_NAMES.includes(name), `no schema for ${name}`);
    assert.ok(fixtures.valid[name]?.length > 0, `no valid fixture for ${name}`);
    assert.ok(fixtures.invalid[name]?.length > 0, `no invalid fixture for ${name}`);
  }
});

for (const [name, values] of Object.entries(fixtures.valid)) {
  test(`${name}: every valid fixture validates and round-trips`, () => {
    for (const value of values) {
      assert.deepEqual(validate(name, value), [], JSON.stringify(value));
      const again = JSON.parse(JSON.stringify(value));
      assert.deepEqual(again, value);
      assert.deepEqual(validate(name, again), []);
    }
  });
}

for (const [name, values] of Object.entries(fixtures.invalid)) {
  test(`${name}: every invalid fixture is refused with a located reason`, () => {
    for (const value of values) {
      const errors = validate(name, value);
      assert.ok(errors.length > 0, `accepted ${JSON.stringify(value)}`);
      for (const e of errors) assert.match(e, new RegExp(`^${name}`), e);
    }
  });
}

test("an unknown type name is an error, not a pass", () => {
  assert.throws(() => validate("Nothing", {}), /unknown type/);
});
