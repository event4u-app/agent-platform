#!/usr/bin/env node
// Prints which product a release tag builds, as GitHub Actions output lines.
//
//   node scripts/release-target.mjs switch-v1.2.3
//
// The tag reaches shell steps through these outputs, so only the exact
// `<prefix><semver>` form is accepted. A product another repository still
// releases (`releasedFrom` in the registry) is refused, and so is a product the
// registry holds back (`notReleased`).
import { PRODUCTS } from "./products.mjs";

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

const tag = process.argv[2] ?? "";
const hit = Object.entries(PRODUCTS).find(([, p]) => tag.startsWith(p.tagPrefix) && SEMVER.test(tag.slice(p.tagPrefix.length)));
if (!hit) {
  const forms = Object.values(PRODUCTS).map((p) => `${p.tagPrefix}X.Y.Z`);
  console.error(`not a release tag: ${JSON.stringify(tag)} (expected ${forms.slice(0, -1).join(", ")}${forms.length > 1 ? " or " : ""}${forms.at(-1)})`);
  process.exit(1);
}
const [module, product] = hit;
if (product.notReleased) {
  console.error(`${tag}: ${module} is not released yet: ${product.notReleased}`);
  process.exit(1);
}
if (product.releasedFrom) {
  console.error(`${tag}: ${module} is released from ${product.releasedFrom}, not from here, until the cutover`);
  process.exit(1);
}
console.log(`tag=${tag}\nmodule=${module}\nproduct=${product.name}\nversion=${tag.slice(product.tagPrefix.length)}`);
