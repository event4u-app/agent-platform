import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { TRANSFORMS, applyTransform } from "../src/clips/transforms.js";

const ok = (id: string, text: string, opts?: { separator?: string }) => {
  const r = applyTransform(id, text, opts);
  assert.equal(r.ok, true, `${id} should succeed on ${JSON.stringify(text)}`);
  return r.ok ? r.text : "";
};
const fail = (id: string, text: string) => {
  const r = applyTransform(id, text);
  assert.equal(r.ok, false);
  return r.ok ? "" : r.reason;
};

test("TRANSFORMS lists every id with an English label", () => {
  const ids: string[] = TRANSFORMS.map((t) => t.id);
  for (const id of ["plain", "trim", "join", "split", "upper", "lower", "title", "snake", "kebab", "camel", "json-pretty", "json-compact", "url-clean", "shell-quote", "path-to-at", "at-to-path"]) assert.ok(ids.includes(id), id);
  assert.equal(new Set(ids).size, ids.length);
  for (const t of TRANSFORMS) assert.ok(t.label.length > 0);
});

test("an unknown id fails with a reason", () => {
  const r = applyTransform("nope", "x");
  assert.deepEqual(r, { ok: false, reason: "unknown-transform" });
});

test("plain, trim, case", () => {
  assert.equal(ok("plain", " a\tb "), " a\tb ");
  assert.equal(ok("trim", "  \n a b \r\n"), "a b");
  assert.equal(ok("upper", "straße ünï"), "STRASSE ÜNÏ");
  assert.equal(ok("lower", "ABC Ä"), "abc ä");
  assert.equal(ok("title", "hello wORLD-foo bar"), "Hello World-Foo Bar");
});

test("join and split", () => {
  assert.equal(ok("join", "a\nb\r\nc"), "a b c");
  assert.equal(ok("join", "a\nb", { separator: ", " }), "a, b");
  assert.equal(ok("split", "a, b ,c"), "a\nb\nc");
  assert.equal(ok("split", "a;b", { separator: ";" }), "a\nb");
});

test("identifier cases", () => {
  assert.equal(ok("snake", "Hello World-fooBar"), "hello_world_foo_bar");
  assert.equal(ok("kebab", "Hello World_fooBar"), "hello-world-foo-bar");
  assert.equal(ok("camel", "hello world_foo-bar"), "helloWorldFooBar");
  assert.equal(ok("snake", "Ünï Çode"), "ünï_çode");
});

test("json", () => {
  assert.equal(ok("json-pretty", '{"a":[1,2]}'), '{\n  "a": [\n    1,\n    2\n  ]\n}');
  assert.equal(ok("json-compact", '{\n "a": [ 1, 2 ]\n}'), '{"a":[1,2]}');
  assert.equal(fail("json-pretty", "{nope"), "not-json");
  assert.equal(fail("json-compact", ""), "not-json");
});

test("url-clean removes tracking parameters only", () => {
  assert.equal(ok("url-clean", "https://ex.com/p?utm_source=a&id=3&fbclid=x&gclid=y&mc_cid=1&mc_eid=2&igshid=3&ref_src=t&utm_x=1#h"), "https://ex.com/p?id=3#h");
  assert.equal(ok("url-clean", "https://ex.com/p?utm_source=a"), "https://ex.com/p");
  assert.equal(ok("url-clean", "  https://ex.com/ä?q=1 "), "https://ex.com/%C3%A4?q=1");
  assert.equal(applyTransform("url-clean", "not a url").ok, false);
  assert.equal(applyTransform("url-clean", "").ok, false);
});

test("shell-quote handles quotes and newlines", () => {
  assert.equal(ok("shell-quote", "it's"), "'it'\\''s'");
  assert.equal(ok("shell-quote", ""), "''");
  assert.equal(ok("shell-quote", "a\nb"), "'a\nb'");
});

test("shell-quote round-trips through sh for random strings", { skip: process.platform === "win32" }, () => {
  const alphabet = ["a", "Z", "0", " ", "'", '"', "\\", "$", "`", "\n", "*", "ä", "€", "!", ";", "&", "\t"];
  let seed = 12345;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  for (let i = 0; i < 40; i++) {
    const s = Array.from({ length: rnd(30) }, () => alphabet[rnd(alphabet.length)]).join("");
    const q = ok("shell-quote", s);
    const r = spawnSync("sh", ["-c", `printf %s ${q}`], { encoding: "utf8" });
    assert.equal(r.stdout, s, JSON.stringify(s));
  }
});

test("path-to-at and at-to-path", () => {
  assert.equal(ok("path-to-at", "src/a.ts"), "@src/a.ts");
  assert.equal(ok("path-to-at", " /abs/a.ts\n"), "@/abs/a.ts");
  assert.equal(ok("path-to-at", "/my dir/a.ts"), '@"/my dir/a.ts"');
  assert.equal(ok("path-to-at", "@src/a.ts"), "@src/a.ts");
  assert.equal(ok("at-to-path", "@src/a.ts"), "src/a.ts");
  assert.equal(ok("at-to-path", '@"/my dir/a.ts"'), "/my dir/a.ts");
  assert.equal(ok("at-to-path", "src/a.ts"), "src/a.ts");
});

test("empty, CRLF, Unicode and very long input", () => {
  for (const t of TRANSFORMS) {
    const r = applyTransform(t.id, "");
    if (r.ok) assert.equal(typeof r.text, "string");
  }
  assert.equal(ok("split", "a,b\r\n", {}), "a\nb");
  assert.equal(ok("trim", "\r\n\r\n"), "");
  const long = "word ".repeat(200_000);
  assert.equal(ok("upper", long).length, long.length);
  assert.equal(ok("shell-quote", long).length, long.length + 2);
  assert.equal(ok("kebab", long).split("-").length, 200_000);
});
