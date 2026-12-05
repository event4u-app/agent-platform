// What no product can protect is written down, not implied (privacy roadmap
// D5): every product with a documentation site states the same four limits on
// its security page.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { PRODUCTS, presentProducts } from "../scripts/products.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = "starlight/src/content/docs/trust/security-and-privacy.mdx";

/** One phrase per limit; a page that drops or softens one fails. */
const LIMITS = {
  "same OS account": /same (operating-system|OS) account/i,
  "passwords without a format": /without a recognisable format/i,
  "pushed means rotated": /rotate it/i,
  "push protection is a second net": /push protection/i,
};

test("every product's security page states the four limits under one heading", () => {
  const { present } = presentProducts(PRODUCTS, ROOT);
  const pages = Object.values(present)
    .map((p) => path.join(ROOT, p.dir, PAGE))
    .filter((f) => fs.existsSync(f));
  assert.ok(pages.length >= 2, pages.join(" "));
  for (const page of pages) {
    const text = fs.readFileSync(page, "utf8");
    const from = text.indexOf("## What no tool can protect");
    assert.ok(from >= 0, `${path.relative(ROOT, page)} has no "What no tool can protect" section`);
    const section = text.slice(from, text.indexOf("\n## ", from + 3));
    for (const [name, re] of Object.entries(LIMITS)) assert.match(section, re, `${path.relative(ROOT, page)}: ${name}`);
  }
});
