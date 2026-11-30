import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { LoginLedger, ledgerFile, leaseOf, serializeLedgerLine, type LoginLedgerLine } from "../src/login-ledger.js";

const at = (m: number) => new Date(Date.parse("2026-11-29T12:00:00Z") + m * 60_000).toISOString();

function line(over: Partial<LoginLedgerLine> = {}): LoginLedgerLine {
  return { at: at(0), provider: "claude", profile: "work", state: "connected", liveSessions: 1, lease: "own", refreshEndsAt: null, lastRefreshOutcome: null, ...over };
}

function tmpFile(): string {
  return ledgerFile(fs.mkdtempSync(path.join(os.tmpdir(), "asw-ledger-")));
}

const read = (f: string) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("4.1: the ledger lives at <root>/login-ledger.jsonl", () => {
  assert.equal(ledgerFile("/r"), path.join("/r", "login-ledger.jsonl"));
});

test("4.1: one line per observed change of a profile's state; an unchanged state writes nothing", () => {
  const f = tmpFile();
  const l = new LoginLedger(f);
  assert.equal(l.observe([line(), line({ profile: "side", state: "expiring" })]).length, 2);
  assert.equal(l.observe([line({ at: at(1), liveSessions: 3 }), line({ at: at(1), profile: "side", state: "expiring" })]).length, 0);
  assert.equal(l.observe([line({ at: at(2), state: "sign-in-needed", lastRefreshOutcome: "still-expired" })]).length, 1);
  assert.deepEqual(read(f).map((r) => `${r.profile}:${r.state}`), ["work:connected", "side:expiring", "work:sign-in-needed"]);
});

test("4.1: a lease change is a change too; the last line per profile survives a restart", () => {
  const f = tmpFile();
  new LoginLedger(f).observe([line()]);
  const again = new LoginLedger(f); // a new service process reads the file's last lines
  assert.equal(again.observe([line({ at: at(5) })]).length, 0);
  assert.equal(again.observe([line({ at: at(6), lease: "borrowing" })]).length, 1);
  assert.equal(read(f).length, 2);
});

test("4.1: a serialized line carries only its scalar fields — no token material", () => {
  const hostile = { ...line({ lastRefreshOutcome: "refreshed", refreshEndsAt: at(9000) }), accessToken: "sk-ant-x", refresh_token: "rt", secret: "s" } as LoginLedgerLine;
  const s = serializeLedgerLine(hostile);
  assert.doesNotMatch(s, /token|secret|refresh_token/i);
  assert.deepEqual(Object.keys(JSON.parse(s)).sort(), ["at", "lastRefreshOutcome", "lease", "liveSessions", "profile", "provider", "refreshEndsAt", "state"]);
  for (const v of Object.values(JSON.parse(s))) assert.ok(v === null || ["string", "number"].includes(typeof v), "scalars only");
});

test("4.1: leaseOf names own, lent and borrowing", () => {
  assert.equal(leaseOf({ via: "own" }), "own");
  assert.equal(leaseOf({ via: "lease", lentTo: "p" }), "lent");
  assert.equal(leaseOf({ via: "lease", borrowedFrom: "a" }), "borrowing");
});
