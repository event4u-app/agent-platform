// Agent Nexus and Agent Switch carry the same store guard module and its test;
// they may differ only in the product name the person sees (privacy 2.2, 2.3).
// The guard's file access (store-guard-io.ts) may differ only in that name and in
// the comment block above its first import; privacy-status.ts not at all
// (road-to-one-platform-repo 6.4).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
/** CRLF-safe: a Windows checkout may carry CRLF. */
const text = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const productLine = (t) => t.replace(/^const PRODUCT = "agent-(nexus|switch)";$/m, 'const PRODUCT = "<product>";');
const norm = (file) => productLine(text(file)).replace(/The same file is in Agent (Switch|Nexus); keep the two equal\./, "");

/** The leading run of `//` lines (and blank lines) above the first import, and nothing below it. */
export const withoutHeader = (t) => {
  const lines = t.split("\n");
  let i = 0;
  while (i < lines.length && (lines[i].startsWith("//") || lines[i].trim() === "")) i++;
  if (!/^import\b/.test(lines[i] ?? "")) throw new Error("no import below the leading comment block");
  return lines.slice(i).join("\n");
};

test("both products carry the same store guard and the same test", () => {
  for (const f of ["src/store-guard.ts", "tests/store-guard.test.ts"]) assert.equal(norm(`apps/agent-nexus/${f}`), norm(`apps/agent-switch/${f}`), f);
});

test("both products' store-guard-io.ts differ only in PRODUCT and the comment block above the first import", () => {
  const f = "src/store-guard-io.ts";
  assert.equal(withoutHeader(productLine(text(`apps/agent-nexus/${f}`))), withoutHeader(productLine(text(`apps/agent-switch/${f}`))), f);
});

test("both products' privacy-status.ts are the same byte for byte", () => {
  const f = "src/privacy-status.ts";
  assert.equal(text(`apps/agent-nexus/${f}`), text(`apps/agent-switch/${f}`), f);
});

test("only the leading comment block is set aside: a comment below the first import still counts", () => {
  assert.equal(withoutHeader("// a\n// b\nimport x from 'y';\n// c\n"), "import x from 'y';\n// c\n");
  assert.notEqual(withoutHeader("// a\nimport x from 'y';\n// c\n"), withoutHeader("// b\nimport x from 'y';\n// d\n"));
});
