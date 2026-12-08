import { test } from "node:test";
import assert from "node:assert/strict";
import { spoken } from "../src/voice/speech-filter.js";
import { scanText } from "../src/vendor/secret-guard/index.js";
import { parseQuietHours } from "../src/quiet-hours.js";

const noon = new Date(2026, 11, 8, 12, 0);
const night = new Date(2026, 11, 8, 23, 30);
const quiet = parseQuietHours("22:00-07:00");
const speaker = { quiet, now: noon, output: "speaker" as const, lang: "en" as const };

// Assembled at run time so no credential-shaped literal sits in the repository.
const awsKey = "AKIA" + "IOSFODNN7EXAMPLE";
const ghToken = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

test("silent during quiet hours, in both outputs", () => {
  for (const output of ["speaker", "headphones"] as const) {
    assert.deepEqual(spoken("Build finished. Two tests failed.", { quiet, now: night, output, lang: "en" }), []);
  }
  assert.deepEqual(spoken("Build finished.", { quiet, now: noon, output: "speaker", lang: "en" }), ["Build finished."]);
  assert.deepEqual(spoken("Hello there.", { quiet: null, now: night, output: "speaker", lang: "en" }), ["Hello there."]);
});

test("splits into sentences, one per line of a list too", () => {
  assert.deepEqual(spoken("First thing. Second thing! Third?", speaker), ["First thing.", "Second thing!", "Third?"]);
  assert.deepEqual(spoken("Pick one:\n1. Alpha\n2. Beta", speaker), ["Pick one:", "1: Alpha", "2: Beta"]);
  assert.deepEqual(spoken("", speaker), []);
});

test("a code block is never read out, on a speaker or with headphones", () => {
  const text = "Run this:\n```sh\nrm -rf build && make\n```\nThen wait.";
  for (const output of ["speaker", "headphones"] as const) {
    const out = spoken(text, { ...speaker, output });
    assert.ok(!out.join(" ").includes("rm -rf"), output);
    assert.ok(out.includes("code omitted"), output);
    assert.ok(out.includes("Then wait."), output);
  }
  assert.ok(spoken("```\nunterminated code", speaker).every((s) => !s.includes("unterminated")));
});

test("the placeholder follows the language", () => {
  const out = spoken("```\nx\n```", { ...speaker, lang: "de" });
  assert.deepEqual(out, ["Code ausgelassen"]);
});

test("inline code, paths and urls are replaced on a speaker, kept for headphones", () => {
  const text = "Edit `src/a.ts` in /Users/me/project/src/a.ts and read https://example.com/docs/x now.";
  const s = spoken(text, speaker).join(" ");
  assert.ok(!s.includes("src/a.ts") && !s.includes("/Users") && !s.includes("https://"), s);
  assert.match(s, /code omitted/);
  assert.match(s, /path omitted/);
  assert.match(s, /link omitted/);
  const h = spoken(text, { ...speaker, output: "headphones" }).join(" ");
  assert.ok(h.includes("https://example.com/docs/x"));
  assert.ok(!h.includes("`"));
});

test("and/or style words are not taken for paths", () => {
  assert.deepEqual(spoken("Use yes and/or no.", speaker), ["Use yes and/or no."]);
});

test("no secret hit is spoken, in either output", () => {
  const samples = [
    `The key is ${awsKey} for the bucket.`,
    `Token ${ghToken} was found.`,
    "api_key = abcDEF123456ghiJKL",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234567890abcdef\n-----END RSA PRIVATE KEY-----",
    "hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 done",
  ];
  for (const output of ["speaker", "headphones"] as const) {
    for (const sample of samples) {
      const out = spoken(sample, { ...speaker, output });
      const joined = out.join("\n");
      assert.deepEqual(scanText(joined), [], `${output}: ${joined}`);
      for (const needle of [awsKey, ghToken, "abcDEF123456ghiJKL", "MIIEow", "9f86d081884c"]) {
        assert.ok(!joined.includes(needle), `${output}: ${needle} in ${joined}`);
      }
    }
  }
  assert.ok(spoken(`key ${awsKey}`, speaker).join(" ").includes("secret omitted"));
});

test("long words and ordinary numbers survive", () => {
  assert.deepEqual(spoken("Donaudampfschifffahrtsgesellschaft has 3 tests.", speaker), ["Donaudampfschifffahrtsgesellschaft has 3 tests."]);
});

test("markdown decoration is not read out", () => {
  assert.deepEqual(spoken("## Title\n**Bold** and _fine_.\n- item one", speaker), ["Title", "Bold and fine.", "item one"]);
});
