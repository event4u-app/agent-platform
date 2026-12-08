// Roadmap road-to-one-session-behind-every-door 5.4: the SDK owns the session
// contract's types and line check (packages/agent-sdk/src/contract.ts); Agent
// Nexus checks the lines its bridges write with its own
// (apps/agent-nexus/src/contract/session-line.ts). The two must give the same
// answer on every line, or a client and the bridge disagree on what the
// contract is. Corpus: the SDK's recorded chat, its off-contract lines, and
// every one-field mutation of each recorded line.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIX = path.join(ROOT, "packages/agent-sdk/test/fixtures");
const sdk = await import(pathToFileURL(path.join(ROOT, "packages/agent-sdk/src/contract.ts")).href);
const nexus = await import(pathToFileURL(path.join(ROOT, "apps/agent-nexus/src/contract/session-line.ts")).href);

const read = (f) => fs.readFileSync(path.join(FIX, f), "utf8").split("\n").filter(Boolean);
const RECORDED = read("claude-chat.jsonl");
const OFF = read("off-contract.jsonl");
// The lines a window's clear adds (road-to-a-window-that-keeps-its-conversation C2, C3).
const CLEARED = read("cleared-chat.jsonl");

/** Each recorded line with one field (top level or in its event) dropped, nulled, mistyped, or one field added. */
function mutations(text) {
  const o = JSON.parse(text);
  const out = [];
  const vary = (target, put) => {
    for (const k of Object.keys(target)) {
      for (const bad of [undefined, null, 7, "x", true, [], {}]) {
        const copy = structuredClone(target);
        if (bad === undefined) delete copy[k];
        else copy[k] = bad;
        out.push(JSON.stringify(put(copy)));
      }
    }
    out.push(JSON.stringify(put({ ...target, zz: 1 })));
  };
  vary(o, (x) => x);
  if (o.event) vary(o.event, (e) => ({ ...o, event: e }));
  out.push(JSON.stringify({ v: 1, ...o }), JSON.stringify({ v: 2, ...o }));
  return out;
}

const CORPUS = [...RECORDED, ...OFF, ...CLEARED, ...RECORDED.flatMap(mutations), ...CLEARED.flatMap(mutations)];

/** The corpus lines on which two line checks disagree. */
function parityDiff(a, b, lines = CORPUS) {
  return lines.filter((l) => JSON.stringify(a(l)) !== JSON.stringify(b(l)));
}

test("the corpus is the recorded chat, the off-contract lines and their mutations", () => {
  assert.ok(RECORDED.length >= 20 && OFF.length >= 20 && CORPUS.length >= 800, `${CORPUS.length}`);
  assert.ok(RECORDED.every((l) => nexus.checkLine(l).length === 0), "every recorded line is a contract line for Nexus");
  assert.ok(CLEARED.every((l) => nexus.checkLine(l).length === 0), "every line a clear adds is a contract line for Nexus");
});

test("a planted difference on either side turns the comparison red", () => {
  const target = CORPUS.find((l) => nexus.checkLine(l).length > 0);
  const planted = (l) => (l === target ? [] : nexus.checkLine(l));
  assert.deepEqual(parityDiff(nexus.checkLine, nexus.checkLine), []);
  assert.deepEqual(parityDiff(planted, nexus.checkLine), [target]);
  assert.deepEqual(parityDiff(nexus.checkLine, planted), [target]);
});

test("the SDK's line check and Nexus' agree on every corpus line, error for error", () => {
  assert.deepEqual(parityDiff(sdk.checkLine, nexus.checkLine), []);
});

test("both name the same version and input modes", () => {
  assert.equal(sdk.SESSION_CONTRACT_VERSION, nexus.SESSION_CONTRACT_VERSION);
  assert.deepEqual(sdk.INPUT_MODES_V1, nexus.INPUT_MODES_V1);
});
