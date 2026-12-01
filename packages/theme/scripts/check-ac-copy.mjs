#!/usr/bin/env node
// Until the agent-config cutover (roadmap 6.2) agent-config's repository writes
// the token source; tokens/event4u-agent-tokens.json here is a byte copy of its
// tokens/event4u-agent-tokens.json. Once agent-config lives in this repository
// at apps/agent-config/, this compares the two files byte for byte, line endings
// aside (a Windows checkout may write either copy with CRLF).
//
//   node scripts/check-ac-copy.mjs [--root DIR]
//
// exit 0: equal, or "not checked" (agent-config is not in this checkout)
// exit 1: the copies differ
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TOKENS_FILE } from "../src/tokens.mjs";

export function compareAcCopy(root) {
  const writer = path.join(root, "apps", "agent-config", "tokens", "event4u-agent-tokens.json");
  if (!fs.existsSync(writer)) return { status: "not checked", writer };
  // agent-config's copy carries no eol attribute, so a Windows checkout with
  // autocrlf writes it with CRLF; git stores both with LF.
  const lf = (file) => Buffer.from(fs.readFileSync(file, "latin1").replace(/\r\n/g, "\n"), "latin1");
  const same = lf(writer).equals(lf(TOKENS_FILE));
  return { status: same ? "equal" : "differs", writer };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const at = process.argv.indexOf("--root");
  const root = at >= 0 ? path.resolve(process.argv[at + 1]) : path.resolve(path.dirname(TOKENS_FILE), "..", "..", "..");
  const { status, writer } = compareAcCopy(root);
  const rel = path.relative(root, writer);
  if (status === "not checked") console.log(`not checked: ${rel} does not exist in this checkout`);
  else if (status === "equal") console.log(`OK: tokens/event4u-agent-tokens.json equals ${rel}`);
  else console.error(`DRIFT: tokens/event4u-agent-tokens.json differs from ${rel}, the writer until the cutover — copy it over, never edit this copy alone.`);
  process.exitCode = status === "differs" ? 1 : 0;
}
