// The DTCG token source and its loader.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TOKENS_FILE = path.join(PACKAGE_ROOT, "tokens", "event4u-agent-tokens.json");

/** Parse and lightly validate a token document. */
export function parseTokens(text, label = "tokens") {
  const doc = JSON.parse(text);
  if (typeof doc._version !== "number") throw new Error(`${label}: no numeric _version`);
  for (const theme of ["dark", "light"]) {
    if (!doc.color?.[theme]) throw new Error(`${label}: no color.${theme}`);
  }
  if (!doc.radius) throw new Error(`${label}: no radius`);
  return doc;
}

export function loadTokens(file = TOKENS_FILE) {
  return parseTokens(fs.readFileSync(file, "utf8"), file);
}

/** A DTCG group → { name: $value }, `$`-keys dropped. */
export function flatten(group) {
  const out = {};
  for (const [name, token] of Object.entries(group ?? {})) {
    if (!name.startsWith("$")) out[name] = token.$value;
  }
  return out;
}
