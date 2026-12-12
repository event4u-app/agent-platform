import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { broadRule, type BroadKind } from "../src/broad-rule.js";

/** Rules that allow every use of their tool, and what each one allows. */
const BROAD: [string, BroadKind][] = [
  ["Bash", "shell"],
  ["Bash(*)", "shell"],
  ["Bash( * )", "shell"],
  ["Bash(:*)", "shell"],
  ["Bash(**)", "shell"],
  ["PowerShell", "shell"],
  ["PowerShell(*)", "shell"],
  // A file tool is "any file" only bare or anchored at the filesystem root (`//`).
  ["Edit", "write"],
  ["Edit(//**)", "write"],
  ["Write(//**)", "write"],
  ["MultiEdit(//*)", "write"],
  ["NotebookEdit", "write"],
  ["Read", "read"],
  ["Read(//**)", "read"],
  ["Glob", "read"],
  ["WebFetch", "web"],
  ["WebFetch(domain:*)", "web"],
  ["WebSearch", "search"],
  // `mcp__server` and `mcp__server__*` are every tool of that server.
  ["mcp__github", "any"],
  ["mcp__github__*", "any"],
  ["Task(*)", "any"],
  // Names that are also inherited Object properties are tools like any other.
  ["constructor", "any"],
  ["toString", "any"],
  ["__proto__", "any"],
  ["hasOwnProperty", "any"],
  ["valueOf(*)", "any"],
];

/** Rules scoped to part of a tool: never a warning. */
const NARROW = [
  "Bash(git *)",
  "Bash(make *)",
  "Bash(npm run test:*)",
  "Bash(./*)",
  "Bash(pwd)",
  "PowerShell(Get-ChildItem *)",
  // Anchored at home, the settings file or the current directory: one directory, not every file.
  "Read(~/**)",
  "Read(**)",
  "Edit(**)",
  "Edit(./**)",
  "Edit(/**)",
  "MultiEdit(./**)",
  "Grep(*)",
  "Edit(src/**)",
  "Read(~/projects/**)",
  "Read(//etc/hosts)",
  "Read(//etc/**)",
  "WebFetch(domain:example.com)",
  "mcp__github__get_issue",
  // A specifier on an MCP name matches no calls.
  "mcp__github(*)",
  "mcp__github__*(x)",
  "mcp__*",
  "Bash*",
  "not a rule",
  "",
  "Bash(",
];

test("broadRule names what a rule allows when it covers every use of its tool", () => {
  for (const [rule, kind] of BROAD) {
    const b = broadRule(rule);
    assert.ok(b, `${rule} should be broad`);
    assert.equal(b.kind, kind, rule);
    assert.equal(b.rule, rule.trim(), rule);
  }
  assert.equal(broadRule("mcp__github")?.tool, "mcp__github");
  assert.equal(broadRule("mcp__github__*")?.tool, "mcp__github");
  assert.equal(broadRule("constructor")?.tool, "constructor");
  assert.equal(broadRule("  Bash(*)  ")?.rule, "Bash(*)");
});

test("broadRule leaves rules scoped to part of a tool alone", () => {
  for (const rule of NARROW) assert.equal(broadRule(rule), null, rule);
});

// ---------- the mirror contract ----------
//
// `src/broad-rule.ts` and `gui/src/broad-rule.ts` are the same module twice:
// the GUI tsconfig includes only `gui/src` and cannot import across that
// boundary. The CLI warns from one, the settings screen from the other.

function repoFile(rel: string): string {
  // The suite compiles into `dist-test/` and runs from there: walk up.
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, rel);
    if (fs.existsSync(candidate)) return candidate;
    dir = path.dirname(dir);
  }
  throw new Error(`not found walking up from ${fileURLToPath(import.meta.url)}: ${rel}`);
}

/** Everything after the leading block comment; CRLF-safe for a Windows checkout. */
function bodyAfterHeader(source: string): string {
  const text = source.replace(/\r\n/g, "\n");
  const end = text.indexOf("*/");
  return end === -1 ? text : text.slice(end + 2).trim();
}

test("the two broad-rule mirrors are byte-identical below their header", () => {
  const cli = fs.readFileSync(repoFile(path.join("src", "broad-rule.ts")), "utf8");
  const gui = fs.readFileSync(repoFile(path.join("gui", "src", "broad-rule.ts")), "utf8");
  assert.equal(bodyAfterHeader(gui), bodyAfterHeader(cli), "gui/src/broad-rule.ts drifted from src/broad-rule.ts");
});
