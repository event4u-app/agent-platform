import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { readAcpUnknown, recordAcpUnknown } from "../src/acp-unknown.js";
import { acpUnknownCheck } from "../src/doctor.js";

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "acp-unknown-")), "acp-unknown.json");

test("counts add up per agent and kind across turns", () => {
  const file = tmp();
  recordAcpUnknown("gemini", { "acp:something_new": 2, "acp:config_thing": 1 }, file);
  recordAcpUnknown("gemini", { "acp:something_new": 1 }, file);
  recordAcpUnknown("goose", { "acp-request:fs/stat": 1 }, file);
  assert.deepEqual(readAcpUnknown(file), { gemini: { "acp:something_new": 3, "acp:config_thing": 1 }, goose: { "acp-request:fs/stat": 1 } });
});

test("only counts are kept: a kind that could carry content is stored as an unreadable mark, a bad agent id not at all", () => {
  const file = tmp();
  recordAcpUnknown("gemini", { [`acp:${"x".repeat(200)}`]: 1, "acp:has space and text": 2, "not-acp": 5 }, file);
  recordAcpUnknown("../evil", { "acp:a": 1 }, file);
  const stored = readAcpUnknown(file);
  assert.deepEqual(stored, { gemini: { "acp:(unreadable)": 3 } });
  assert.ok(!fs.readFileSync(file, "utf8").includes("text"));
});

test("the kinds per agent are capped; the rest are counted together", () => {
  const file = tmp();
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`acp:k${i}`, 1]));
  recordAcpUnknown("gemini", many, file);
  const kinds = readAcpUnknown(file).gemini!;
  assert.equal(Object.keys(kinds).length, 33);
  assert.equal(kinds["acp:(more)"], 8);
});

test("a missing or broken file reads as nothing", () => {
  const file = tmp();
  assert.deepEqual(readAcpUnknown(file), {});
  fs.writeFileSync(file, "{nope");
  assert.deepEqual(readAcpUnknown(file), {});
});

test("doctor shows each agent's unknown kinds with their counts", () => {
  const file = tmp();
  recordAcpUnknown("gemini", { "acp:something_new": 2, "acp:config_thing": 1 }, file);
  const c = acpUnknownCheck(readAcpUnknown(file));
  assert.equal(c?.id, "acp-unknown");
  assert.equal(c?.status, "info");
  assert.match(c!.detail, /gemini: acp:something_new ×2, acp:config_thing ×1/);
  assert.equal(acpUnknownCheck({}), null, "nothing seen, no line");
});
