// The read half of the file service: list, stat, read, search (roadmap 1.1, 1.4).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { list, looksText, naturalOrder, parseMarks, read, stat } from "../src/files/read.js";
import { previewOf, search } from "../src/files/search.js";
import { gitRepo, tmp, world } from "./files-helpers.js";

test("list: folders first, natural order, bounded with the rest counted", () => {
  const w = world();
  for (const n of ["file10.txt", "file2.txt", "File1.txt"]) fs.writeFileSync(path.join(w.root, n), "x");
  const r = list(w.root, "");
  assert.deepEqual(r.entries.map((e) => e.name), ["dest", "src", "a.txt", "File1.txt", "file2.txt", "file10.txt"]);
  assert.equal(r.total, 6);
  const cut = list(w.root, "", { limit: 2 });
  assert.equal(cut.entries.length, 2);
  assert.equal(cut.truncated, 4);
  assert.equal(list(w.root, "src").entries.map((e) => e.path).join(","), "src/lib,src/b.ts");
  assert.ok(naturalOrder({ name: "a", kind: "dir" }, { name: "0", kind: "file" }) < 0);
});

test("list --git: marks from one scoped git status (modified, untracked, ignored, a folder with changes)", () => {
  const w = world();
  const g = gitRepo(w.root);
  fs.writeFileSync(path.join(w.root, ".gitignore"), "dest/\n");
  g("add", ".");
  g("commit", "-qm", "init");
  fs.writeFileSync(path.join(w.root, "a.txt"), "changed\n");
  fs.writeFileSync(path.join(w.root, "new.txt"), "n\n");
  fs.writeFileSync(path.join(w.root, "src", "lib", "c.ts"), "changed\n");
  const r = list(w.root, "", { git: true });
  assert.equal(r.git, true);
  const by = Object.fromEntries(r.entries.map((e) => [e.name, e]));
  assert.equal(by["a.txt"].git, "modified");
  assert.equal(by["new.txt"].git, "untracked");
  assert.equal(by["src"].changes, true);
  assert.equal(by["dest"].ignored, true);
  assert.equal(list(tmp("asw-plain-"), "", { git: true }).git, false);
  // Pure parse: a rename's old name is skipped, a prefix limits to the folder.
  const m = parseMarks("R  src/new.ts\0src/old.ts\0 M other/x\0?? src/u.ts\0", "src/");
  assert.equal(m.get("new.ts")?.git, "renamed");
  assert.equal(m.get("u.ts")?.git, "untracked");
  assert.equal(m.has("x"), false);
});

test("stat and read: text as utf8, binary as base64, bounded, HTML stays text", () => {
  const w = world();
  fs.writeFileSync(path.join(w.root, "page.html"), "<script>alert(1)</script>\n");
  fs.writeFileSync(path.join(w.root, "img.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  fs.writeFileSync(path.join(w.root, "big.txt"), "x".repeat(5000));
  const h = read(w.root, "page.html");
  assert.equal(h.encoding, "utf8");
  assert.equal(h.content, "<script>alert(1)</script>\n");
  const b = read(w.root, "img.bin");
  assert.equal(b.encoding, "base64");
  assert.equal(b.binary, true);
  assert.deepEqual(Buffer.from(b.content!, "base64"), fs.readFileSync(path.join(w.root, "img.bin")));
  const t = read(w.root, "big.txt", { maxBytes: 100 });
  assert.equal(t.content!.length, 100);
  assert.equal(t.truncated, true);
  assert.equal(stat(w.root, "a.txt").text, true);
  assert.equal(stat(w.root, "img.bin").text, false);
  assert.equal(stat(w.root, "src").kind, "dir");
  assert.equal(looksText(Buffer.from("ü", "utf8").subarray(0, 1), true), true, "a cut character at the end of a partial read is still text");
});

test("search: name, text and regex across several roots; vendor and ignored folders skipped unless asked", () => {
  const w = world();
  const other = path.join(w.base, "other");
  fs.mkdirSync(path.join(other, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(other, "main.ts"), "import { b } from './b';\nconst total = b + 1;\n");
  fs.writeFileSync(path.join(other, "node_modules", "pkg", "index.js"), "const total = 0;\n");
  const roots = [w.root, fs.realpathSync.native(other)];
  const name = search(roots, "b.ts", { mode: "name" });
  assert.deepEqual(name.hits.map((h) => h.path), ["src/b.ts"]);
  const text = search(roots, "total");
  assert.deepEqual(text.hits.map((h) => `${path.basename(h.root)}:${h.path}:${h.line}:${h.column}`), ["other:main.ts:2:7"]);
  assert.ok(text.skipped.dirs >= 1);
  assert.equal(search(roots, "total", { includeIgnored: true }).hits.length, 2);
  const re = search(roots, "export const [bc] = \\d", { mode: "regex" });
  assert.deepEqual(re.hits.map((h) => h.path).sort(), ["src/b.ts", "src/lib/c.ts"]);
  assert.equal(search(roots, "EXPORT", { caseSensitive: true }).hits.length, 0);
  assert.throws(() => search(roots, "(", { mode: "regex" }), /not a regular expression/);
  // Inside a git repository: .gitignore decides.
  const g = gitRepo(w.root);
  fs.writeFileSync(path.join(w.root, ".gitignore"), "dest/\n");
  fs.writeFileSync(path.join(w.root, "dest", "hidden.ts"), "export const b = 9;\n");
  g("add", ".");
  assert.equal(search([w.root], "export const b", {}).hits.some((h) => h.path.startsWith("dest/")), false);
  assert.equal(search([w.root], "export const b", { includeIgnored: true }).hits.some((h) => h.path.startsWith("dest/")), true);
});

test("search on a 10k fixture: capped, with a truncation count; a deadline stops it and says so", () => {
  const base = tmp("asw-10k-");
  for (let d = 0; d < 10; d++) {
    const dir = path.join(base, `d${d}`);
    fs.mkdirSync(dir);
    for (let i = 0; i < 1000; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), `needle ${d}-${i}\n`);
  }
  const r = search([base], "needle", { limit: 50 });
  assert.equal(r.hits.length, 50);
  assert.equal(r.truncated, 10_000 - 50);
  assert.equal(r.complete, true);
  assert.equal(r.scannedFiles, 10_000);
  let t = 0;
  const cut = search([base], "needle", { limit: 50, deadlineMs: 5, now: () => (t += 1) });
  assert.equal(cut.timedOut, true);
  assert.equal(cut.complete, false);
  assert.ok(cut.scannedFiles < 10_000);
});

test("search: a hit line holding a credential is masked; binary and large files are skipped and counted", () => {
  const w = world();
  const token = ["gh", "p_", "a".repeat(4), "B1c2D3e4F5g6H7i8J9k0L1m2N3o4P5q6R7s8"].join("");
  fs.writeFileSync(path.join(w.root, "config.ts"), `const token = "${token}"; // findme\n`);
  fs.writeFileSync(path.join(w.root, "blob.bin"), Buffer.concat([Buffer.from("findme"), Buffer.alloc(10)]));
  fs.writeFileSync(path.join(w.root, "huge.txt"), "findme\n" + "x".repeat(3 * 1024 * 1024));
  const r = search([w.root], "findme", { includeIgnored: true });
  assert.equal(r.hits.length, 1);
  assert.ok(!r.hits[0].preview!.includes(token));
  assert.equal(r.skipped.binary, 1);
  assert.equal(r.skipped.large, 1);
  assert.equal(previewOf("plain line", "x.ts"), "plain line");
});
