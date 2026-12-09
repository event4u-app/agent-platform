#!/usr/bin/env node
// The first job of every dispatch-only agent-config workflow (4.5): a real run
// (dry_run false) is refused while the registry names another repository as
// the product's publisher (`releasedFrom`, removed at the cutover, 6.3). A dry
// run passes here and runs no job after it.
//
//   DRY_RUN=true|false node scripts/release-gate.mjs <product>
import { PRODUCTS } from "./products.mjs";

const name = process.argv[2] ?? "";
const product = PRODUCTS[name];
if (!product) {
  console.error(`unknown product ${JSON.stringify(name)} (known: ${Object.keys(PRODUCTS).join(", ")})`);
  process.exit(1);
}
const dry = process.env.DRY_RUN !== "false";
if (dry) {
  console.log(`${name}: dry run, no job runs`);
} else if (product.notReleased) {
  console.error(`${name} is not released yet: ${product.notReleased}`);
  process.exit(1);
} else if (product.releasedFrom) {
  console.error(`${name} is released from ${product.releasedFrom}, not from here, until the cutover: dispatch with dry_run only`);
  process.exit(1);
} else {
  console.log(`${name}: released from here, the jobs run`);
}
