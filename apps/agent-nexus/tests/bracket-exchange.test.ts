import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { parseAnswers, parseAttacks, readBracket, readExchangeFile, recordedExchangeFile, type Scores } from "../src/bracket.js";
import { exchangeSpec } from "../src/commands/workflows.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nx-exchange-"));
const sc = (n: number): Scores => ({ correctness: n, requirements: n, robustness: n, clarity: n, efficiency: n });

const ATTACKS = [
  "ATTACK 1 [FATAL] Drops the lock",
  "Where: src/a.ts:12",
  "Problem: two writers race.",
  "",
  "## ATTACK 2 [MAJOR] No test",
  "Where: tests/",
  "Problem: nothing covers it.",
  "",
  "**ATTACK 3 [MINOR]** Naming",
  "Where: src/a.ts:3",
  "Problem: unclear.",
  "",
].join("\n");
const DEFENCE = "ATTACK 1: REBUT. The lock is taken in run().\nATTACK 2: CONCEDE. Added a test.\nATTACK 3: CONCEDE. Renamed.\n";

/** A bracket with an open match R1M1 and a recorded R1M2, and the folders agent-config writes per match. */
function project() {
  const cwd = tmp();
  const dir = path.join(cwd, "agents", "runtime", "bracket", "demo");
  fs.mkdirSync(dir, { recursive: true });
  const ln = (id: string, status: string) => ({ id, lineage: id, status, attempts: 0, eliminations: 0, cards: 0, lostTo: [], lastLoss: null });
  const state = {
    version: 1, runId: "demo", round: 1,
    lines: [ln("L001", "alive"), ln("L002", "alive"), ln("L003", "eliminated")],
    matches: [
      { id: "R1M1", round: 1, a: "L001", b: "L002", verdict: null, winner: null, loser: null, notes: [], signals: [], appeal: null },
      { id: "R1M2", round: 1, a: "L001", b: "L003", verdict: { a: sc(8), b: sc(3), fatal: { a: "none", b: "upheld" }, pick: "a" }, winner: "L001", loser: "L003", notes: [], signals: [], appeal: null },
    ],
    log: [],
  };
  fs.writeFileSync(path.join(dir, "bracket.json"), JSON.stringify(state));
  const match = (id: string, files: Record<string, string>) => {
    const m = path.join(dir, "matches", id);
    fs.mkdirSync(m, { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(m, name), text);
    return m;
  };
  return { cwd, dir, match };
}

const full = {
  "original-a.md": "# A\nfirst\n",
  "original-b.md": "# B\nfirst\n",
  "attacks-on-a.md": ATTACKS,
  "attacks-on-b.md": "ATTACK 1 [MAJOR] Slow\nWhere: x\nProblem: y\n",
  "defence-a.md": DEFENCE,
  "defence-b.md": "ATTACK 1: CONCEDE. Faster now.\n",
  "revised-a.md": "# A\nsecond\n",
  "revised-b.md": "# B\nfirst\n",
  "checks-a.txt": "tsc ok\n",
  "checks-b.txt": "tsc ok\n",
  "verdict.json": "{}",
};

test("parseAttacks / parseAnswers: header forms with leading #, * or spaces; empty and NO OUTPUT are zero; text without a header is null", () => {
  assert.deepEqual(parseAttacks(ATTACKS), { FATAL: 1, MAJOR: 1, MINOR: 1 });
  assert.deepEqual(parseAttacks(""), { FATAL: 0, MAJOR: 0, MINOR: 0 });
  assert.deepEqual(parseAttacks("  \n"), { FATAL: 0, MAJOR: 0, MINOR: 0 });
  assert.deepEqual(parseAttacks("NO OUTPUT\n"), { FATAL: 0, MAJOR: 0, MINOR: 0 });
  assert.equal(parseAttacks("The other side looked fine to me."), null);
  assert.deepEqual(parseAnswers(DEFENCE), { conceded: 2, rebutted: 1 });
  assert.deepEqual(parseAnswers("NO OUTPUT"), { conceded: 0, rebutted: 0 });
  assert.equal(parseAnswers("I fixed everything."), null);
  // CRLF
  assert.deepEqual(parseAttacks(ATTACKS.replace(/\n/g, "\r\n")), { FATAL: 1, MAJOR: 1, MINOR: 1 });
  assert.deepEqual(parseAnswers(DEFENCE.replace(/\n/g, "\r\n")), { conceded: 2, rebutted: 1 });
});

test("readBracket: a full match carries files, counts, revision and file times; a match without a folder has no exchange", () => {
  const p = project();
  p.match("R1M2", full);
  const v = readBracket(p.cwd, "demo")!;
  const x = v.matches.find((m) => m.id === "R1M2")!.exchange!;
  assert.deepEqual(x.a.files, { original: true, attacks: true, defence: true, revised: true, checks: true });
  assert.deepEqual([x.a.attacks, x.a.answers, x.a.revisedDiffers], [{ FATAL: 1, MAJOR: 1, MINOR: 1 }, { conceded: 2, rebutted: 1 }, true]);
  assert.deepEqual([x.b.attacks, x.b.answers, x.b.revisedDiffers], [{ FATAL: 0, MAJOR: 1, MINOR: 0 }, { conceded: 1, rebutted: 0 }, false]);
  for (const k of ["attacks", "defence", "revised"] as const) assert.ok(!Number.isNaN(Date.parse(x.a.fileTimes[k]!)), `${k} has a file time`);
  assert.ok(x.verdictFileTime && !Number.isNaN(Date.parse(x.verdictFileTime)));
  assert.equal(v.matches.find((m) => m.id === "R1M1")!.exchange, undefined);
  assert.ok(!JSON.stringify(v).includes("Drops the lock"), "counts only, never the text");
  assert.equal(readBracket(p.cwd, "demo", [], { exchange: false })!.matches.find((m) => m.id === "R1M2")!.exchange, undefined, "the session list reads no exchange");
});

test("readBracket: an unattacked side of a recorded match counts zero whether its attacks file is missing, empty or NO OUTPUT", () => {
  for (const attacks of [undefined, "", "NO OUTPUT\n"]) {
    const p = project();
    const files: Record<string, string> = { ...full };
    delete files["defence-b.md"];
    if (attacks === undefined) delete files["attacks-on-b.md"];
    else files["attacks-on-b.md"] = attacks;
    p.match("R1M2", files);
    const b = readBracket(p.cwd, "demo")!.matches.find((m) => m.id === "R1M2")!.exchange!.b;
    assert.deepEqual(b.attacks, { FATAL: 0, MAJOR: 0, MINOR: 0 }, String(attacks));
    assert.deepEqual(b.answers, { conceded: 0, rebutted: 0 });
    assert.equal(b.files.attacks, attacks !== undefined);
  }
});

test("readBracket: on an open match a missing file is not yet a zero; unparsable text is null, never a guessed count", () => {
  const p = project();
  p.match("R1M1", { "original-a.md": "x", "original-b.md": "y", "attacks-on-a.md": "It looks fine.\n", "defence-a.md": "Thanks.\n" });
  const x = readBracket(p.cwd, "demo")!.matches.find((m) => m.id === "R1M1")!.exchange!;
  assert.deepEqual([x.a.attacks, x.a.answers], [null, null]);
  assert.deepEqual([x.b.attacks, x.b.answers, x.b.revisedDiffers], [null, null, null]);
  assert.equal(x.verdictFileTime, undefined);
});

test("readBracket: CRLF files parse, and a revision that only changed line ends does not differ", () => {
  const p = project();
  const crlf = Object.fromEntries(Object.entries(full).map(([k, v]) => [k, v.replace(/\n/g, "\r\n")]));
  crlf["revised-b.md"] = full["original-b.md"]; // LF copy of a CRLF original
  p.match("R1M2", crlf);
  const x = readBracket(p.cwd, "demo")!.matches.find((m) => m.id === "R1M2")!.exchange!;
  assert.deepEqual([x.a.attacks, x.a.answers, x.a.revisedDiffers], [{ FATAL: 1, MAJOR: 1, MINOR: 1 }, { conceded: 2, rebutted: 1 }, true]);
  assert.equal(x.b.revisedDiffers, false);
});

test("readBracket: a revised file over the byte bound has no differs answer", () => {
  const p = project();
  p.match("R1M2", { ...full, "revised-a.md": "x".repeat(600 * 1024) });
  const x = readBracket(p.cwd, "demo")!.matches.find((m) => m.id === "R1M2")!.exchange!;
  assert.equal(x.a.revisedDiffers, null);
  assert.equal(x.a.files.revised, true);
});

test("readBracket: a match file that links out of the bracket root is never read", { skip: process.platform === "win32" ? "symlinks need privileges on Windows" : false }, () => {
  const p = project();
  const m = p.match("R1M2", { ...full });
  const outside = path.join(tmp(), "secret.md");
  fs.writeFileSync(outside, "ATTACK 1 [FATAL] outside\n");
  fs.rmSync(path.join(m, "attacks-on-a.md"));
  fs.symlinkSync(outside, path.join(m, "attacks-on-a.md"));
  const a = readBracket(p.cwd, "demo")!.matches.find((x) => x.id === "R1M2")!.exchange!.a;
  assert.equal(a.files.attacks, false);
  assert.notDeepEqual(a.attacks, { FATAL: 1, MAJOR: 0, MINOR: 0 });
  assert.equal(readExchangeFile(p.cwd, "demo", "R1M2", "attacks-on-a.md"), null);
});

test("readExchangeFile: one named file of a match, confined; names outside the fixed set, odd match ids and run escapes read nothing", () => {
  const p = project();
  p.match("R1M2", full);
  assert.equal(readExchangeFile(p.cwd, "demo", "R1M2", "defence-b.md"), "ATTACK 1: CONCEDE. Faster now.\n");
  assert.equal(readExchangeFile(p.cwd, "demo", "R1M2", "seat.json"), null);
  assert.equal(readExchangeFile(p.cwd, "demo", "R1M2", "../bracket.json"), null);
  assert.equal(readExchangeFile(p.cwd, "demo", "../R1M2", "revised-a.md"), null);
  assert.equal(readExchangeFile(p.cwd, "..", "demo", "bracket.json"), null);
  assert.equal(readExchangeFile(p.cwd, "demo", "R1M1", "revised-a.md"), null, "missing");
});

test("recordedExchangeFile (the CLI's --exchange): text only once the match has a recorded verdict; an open match is refused", () => {
  const p = project();
  p.match("R1M2", full);
  p.match("R1M1", { "attacks-on-a.md": ATTACKS });
  assert.deepEqual(recordedExchangeFile(p.cwd, "demo", "R1M2", "attacks-on-a.md"), { ok: true, text: ATTACKS });
  const open = recordedExchangeFile(p.cwd, "demo", "R1M1", "attacks-on-a.md");
  assert.equal(open.ok, false);
  assert.match((open as { error: string }).error, /match still open/);
  assert.match((recordedExchangeFile(p.cwd, "demo", "R1M2", "seat.json") as { error: string }).error, /not an exchange file/);
  assert.match((recordedExchangeFile(p.cwd, "demo", "R9M9", "revised-a.md") as { error: string }).error, /no match R9M9/);
  assert.match((recordedExchangeFile(p.cwd, "..", "R1M2", "revised-a.md") as { error: string }).error, /not a run id/);
  assert.match((recordedExchangeFile(p.cwd, "demo", "R1M2", "../../bracket.json") as { error: string }).error, /not an exchange file/);
  fs.rmSync(path.join(p.dir, "matches", "R1M2", "checks-b.txt"));
  assert.match((recordedExchangeFile(p.cwd, "demo", "R1M2", "checks-b.txt") as { error: string }).error, /no readable/);
});

test("exchangeSpec: RUN/MATCH/NAME, exactly three plain parts", () => {
  assert.deepEqual(exchangeSpec("demo/R1M2/revised-a.md"), { run: "demo", match: "R1M2", name: "revised-a.md" });
  assert.equal(exchangeSpec("demo/R1M2"), null);
  assert.equal(exchangeSpec("demo/R1M2/../x"), null);
  assert.equal(exchangeSpec("demo\\R1M2\\revised-a.md"), null);
});

import { fileURLToPath } from "node:url";
import { RPC_METHODS } from "../src/remote.js";

test("the exchange has no agent door: no MCP tool, no remote rpc method, no app CLI allowlist entry (AC-6)", () => {
  const nx = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const src = (p: string) => fs.readFileSync(path.join(nx, p), "utf8");
  assert.ok(!Object.keys(RPC_METHODS).some((m) => /exchange|workflow|bracket|arena|match/i.test(m)), "remote rpc offers no exchange");
  const reach = /exchange|attacks-on|defence-[ab]|revised-[ab]|recordedExchangeFile|readExchangeFile|bracket/i;
  const link = path.join(nx, "src", "link");
  for (const f of fs.readdirSync(link).filter((n) => n.endsWith(".ts"))) assert.ok(!reach.test(fs.readFileSync(path.join(link, f), "utf8")), `src/link/${f} names no exchange`);
  assert.ok(!reach.test(src("src/remote.ts")), "src/remote.ts names no exchange");
  const allow = JSON.parse(src("gui/src-tauri/cli-allowlist.json")) as { commands?: { args: unknown[] }[] } | { args: unknown[] }[];
  assert.ok(!JSON.stringify(allow).includes("--exchange"), "the app's CLI allowlist never runs --exchange (the app reads by its own command)");
});

const linkable = process.platform === "win32" ? "symlinks need privileges on Windows" : false;

test("H1: a finished match's file linked to an open match's file is never read, by the CLI, the reader or readBracket", { skip: linkable }, () => {
  const p = project();
  const m2 = p.match("R1M2", { ...full });
  const m1 = p.match("R1M1", { "attacks-on-a.md": "ATTACK 1 [FATAL] still secret\n" });
  fs.rmSync(path.join(m2, "attacks-on-a.md"));
  fs.symlinkSync(path.join(m1, "attacks-on-a.md"), path.join(m2, "attacks-on-a.md"));
  const cli = recordedExchangeFile(p.cwd, "demo", "R1M2", "attacks-on-a.md");
  assert.equal(cli.ok, false, "the CLI never prints the open match's text");
  assert.equal(readExchangeFile(p.cwd, "demo", "R1M2", "attacks-on-a.md"), null);
  const a = readBracket(p.cwd, "demo")!.matches.find((x) => x.id === "R1M2")!.exchange!.a;
  assert.equal(a.files.attacks, false, "a link to another match's file is not this match's file");
  // A match folder that is a link to another match folder reads nothing either.
  fs.symlinkSync(m1, path.join(p.dir, "matches", "R1M3"));
  assert.equal(readExchangeFile(p.cwd, "demo", "R1M3", "attacks-on-a.md"), null);
  // A link that stays inside the match's own folder is read.
  fs.rmSync(path.join(m2, "attacks-on-b.md"));
  fs.symlinkSync(path.join(m2, "defence-b.md"), path.join(m2, "attacks-on-b.md"));
  assert.equal(readExchangeFile(p.cwd, "demo", "R1M2", "attacks-on-b.md"), "ATTACK 1: CONCEDE. Faster now.\n");
});

test("M8: the answer rule — leading #*>_- marks, `ATTACK n` then `:` or `.`, optional * or _ marks around CONCEDE|REBUT", () => {
  assert.deepEqual(parseAnswers("ATTACK 1: **REBUT**. The lock is held.\n"), { conceded: 0, rebutted: 1 });
  assert.deepEqual(parseAnswers("ATTACK 2. CONCEDE\n"), { conceded: 1, rebutted: 0 });
  assert.deepEqual(parseAnswers("> **ATTACK 3:** _CONCEDE_ fixed\n## ATTACK 4: REBUT\n"), { conceded: 1, rebutted: 1 });
  assert.equal(parseAnswers("ATTACK 1: REBUTTAL of everything\n"), null, "the token is a word, not a prefix");
  assert.deepEqual(parseAnswers("- ATTACK 1: REBUT\n## **ATTACK 2**: _concede_ fixed\n"), { conceded: 1, rebutted: 1 }, "a list dash and marks closing the attack number count, as on the board");
  assert.equal(parseAnswers("ATTACK 1 - REBUT\n"), null, "only `:` or `.` after the number");
  assert.deepEqual(parseAnswers("ATTACK 1: REBUT\r\nATTACK 2. **CONCEDE**\r\n"), { conceded: 1, rebutted: 1 });
});
