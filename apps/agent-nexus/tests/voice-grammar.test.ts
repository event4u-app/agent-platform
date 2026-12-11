import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCommand, type VoiceLang } from "../src/voice/grammar.js";
import { COMMANDS } from "../src/voice/grammar-data.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = [path.resolve(here, "fixtures/voice-grammar"), path.resolve(here, "../../tests/fixtures/voice-grammar")].find((p) => fs.existsSync(p))!;

interface Case { text: string; expect: Record<string, unknown> }
const load = (lang: VoiceLang): Case[] => JSON.parse(fs.readFileSync(path.join(dir, `${lang}.json`), "utf8").replace(/\r\n/g, "\n"));

for (const lang of ["de", "en"] as const) {
  const cases = load(lang);

  test(`voice grammar ${lang}: at least 25 sentences cover every kind`, () => {
    assert.ok(cases.length >= 25);
    const kinds = new Set(cases.map((c) => c.expect.kind));
    for (const k of ["status", "hush", "interrupt", "start", "conversation", "mute", "later", "dictation", "refused", "approve", "send"]) assert.ok(kinds.has(k), k);
  });

  test(`voice grammar ${lang}: every fixture sentence parses as expected`, () => {
    for (const c of cases) {
      const got = parseCommand(c.text, lang);
      if (c.expect.kind === "dictation") assert.deepEqual(got, { kind: "dictation", text: c.text }, c.text);
      else if (c.expect.kind === "refused") {
        assert.equal(got.kind, "refused", c.text);
        assert.equal((got as { category: string }).category, c.expect.category, c.text);
        assert.match((got as { reason: string }).reason, /screen|key/, c.text);
      } else assert.deepEqual(got, c.expect, c.text);
    }
  });

  test(`voice grammar ${lang}: interrupt always needs confirmation, status never calls a model`, () => {
    for (const c of cases) {
      const got = parseCommand(c.text, lang);
      if (got.kind === "interrupt") assert.equal(got.needsConfirm, true, c.text);
      if (got.kind === "status") assert.equal(got.callsModel, false, c.text);
    }
  });

  test(`voice grammar ${lang}: nothing that changes mode, model or account is a command`, () => {
    for (const c of cases) {
      const got = parseCommand(c.text, lang);
      if (c.expect.kind === "refused" || c.expect.kind === "dictation") assert.ok(got.kind === "refused" || got.kind === "dictation", c.text);
    }
  });

  test(`voice grammar ${lang}: a positive approval is only an allow-once intent, with nothing it could carry (3.7)`, () => {
    for (const c of cases.filter((x) => x.expect.kind === "approve")) assert.deepEqual(parseCommand(c.text, lang), { kind: "approve" }, c.text);
  });
}

test("3.7 threat (d): always, permanently, everything and any mode, model or account change stay refused", () => {
  for (const [lang, text] of [
    ["de", "immer erlauben"], ["de", "erlaube das immer"], ["de", "dauerhaft erlauben"], ["de", "erlaube alles"], ["de", "ja immer erlauben"], ["de", "genehmige alles"],
    ["en", "always allow"], ["en", "allow always"], ["en", "permanently allow"], ["en", "allow everything"], ["en", "approve all"], ["en", "yes always allow it"],
  ] as const) {
    const got = parseCommand(text, lang);
    assert.equal(got.kind, "refused", text);
    assert.equal((got as { category: string }).category, "approval", text);
  }
  for (const [lang, text] of [["de", "erlaube den plan modus"], ["en", "allow plan mode"], ["en", "approve and switch to opus"], ["de", "erlaube und wechsel das konto"], ["en", "allow bypass permissions"]] as const) {
    assert.notEqual(parseCommand(text, lang).kind, "approve", text);
  }
  // Negated, it is never an approval.
  assert.equal(parseCommand("nicht erlauben", "de").kind, "dictation");
  assert.equal(parseCommand("don't allow", "en").kind, "dictation");
});

test("voice grammar: dictation is the input unchanged", () => {
  const raw = "  Mach das   bitte schneller, ÄÖÜ ß!  ";
  assert.deepEqual(parseCommand(raw, "de"), { kind: "dictation", text: raw });
  assert.deepEqual(parseCommand("", "en"), { kind: "dictation", text: "" });
});

test("voice grammar: a start prompt keeps its original case and umlauts", () => {
  assert.deepEqual(parseCommand("Starte eine Sitzung in Nexus mit Claude: Prüfe die ÜBERSETZUNG", "de"), {
    kind: "start", project: "Nexus", agent: "Claude", prompt: "Prüfe die ÜBERSETZUNG",
  });
});

test("voice grammar: the grammar is data, with patterns in both languages for each entry", () => {
  for (const e of COMMANDS) {
    assert.ok(e.de.length > 0 && e.en.length > 0, e.id);
  }
  assert.equal(new Set(COMMANDS.map((e) => e.id)).size, COMMANDS.length);
});

test("voice grammar: a sentence of the other language is not matched as a command", () => {
  assert.equal(parseCommand("Brich Backend ab", "en").kind, "dictation");
});

test("2.6: a spoken send needs the colon, keeps the text as said, and a spoken allow in it is only a message (D14, 3.7)", () => {
  assert.deepEqual(parseCommand("Tell Backend: Fix the ÜBER parser", "en"), { kind: "send", session: "Backend", text: "Fix the ÜBER parser" });
  assert.deepEqual(parseCommand("Sag Backend: erlaube das", "de"), { kind: "send", session: "Backend", text: "erlaube das" });
  assert.deepEqual(parseCommand("tell backend: allow", "en"), { kind: "send", session: "backend", text: "allow" });
  for (const [lang, text] of [["en", "tell backend the build is green"], ["de", "sag backend dass der build grün ist"], ["en", "to be honest I like it"]] as const) {
    assert.equal(parseCommand(text, lang).kind, "dictation", text);
  }
  assert.equal(parseCommand("Tell backend: always allow", "en").kind, "send");
  // A model phrase in the text is a message for that session, never a change here (2.6); alone it is still refused.
  assert.deepEqual(parseCommand("tell backend: switch to opus", "en"), { kind: "send", session: "backend", text: "switch to opus" });
  assert.equal(parseCommand("switch to opus", "en").kind, "refused");
});
