#!/usr/bin/env node
// The theme package's command line.
//
//   node bin/theme.mjs shadcn [--out FILE]   the shadcn token block (stdout without --out)
//   node bin/theme.mjs ac [--out FILE]       agent-config's src/ui/tokens.css
//   node bin/theme.mjs check                 contrast, theme contract, agent-config copy
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compareAcCopy } from "../scripts/check-ac-copy.mjs";
import { contrastChecks, loadTokens, renderAc, renderShadcn, themeProblems, themesFromTokens } from "../src/index.mjs";

function out(text) {
  const i = process.argv.indexOf("--out");
  if (i === -1) return void process.stdout.write(text);
  const file = process.argv[i + 1];
  if (!file || file.startsWith("--")) throw new Error("--out needs a path");
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
  console.log(`Wrote ${file}`);
}

function check() {
  const doc = loadTokens();
  let failed = 0;
  for (const c of contrastChecks(doc)) {
    const tag = c.ok ? "ok   " : c.gated ? "FAIL " : "note ";
    if (c.gated && !c.ok) failed += 1;
    console.log(`${tag} ${c.label}: ${c.ratio} (need ${c.floor}${c.gated ? "" : ", informational"})`);
  }
  // themesFromTokens throws on a theme that breaks the role contract. The
  // text-role x surface-role matrix and its known exceptions are in test/themes.test.mjs.
  for (const t of themesFromTokens(doc)) for (const p of themeProblems(t)) (failed += 1), console.error(`FAIL  ${p}`);
  const ac = compareAcCopy(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", ".."));
  console.log(`agent-config copy: ${ac.status}`);
  if (ac.status === "differs") failed += 1;
  if (failed) console.error(`\n${failed} failure(s).`);
  else console.log("\nAll theme checks pass.");
  return failed ? 1 : 0;
}

try {
  const [cmd] = process.argv.slice(2);
  if (cmd === "shadcn") out(renderShadcn(loadTokens()));
  else if (cmd === "ac") out(renderAc(loadTokens()));
  else if (cmd === "check") process.exitCode = check();
  else {
    console.error("usage: theme.mjs shadcn|ac [--out FILE] | check");
    process.exitCode = 2;
  }
} catch (e) {
  console.error(`theme: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 2;
}
