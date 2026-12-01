// Monorepo rule (AGENTS.md § Languages): every app with a GUI ships it translated.
// Each one has English and German tables, and a translation lint that covers the
// whole GUI with a pending list rather than a narrow folder glob.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const APPS = fs.readdirSync(path.join(ROOT, "apps")).filter((a) => fs.existsSync(path.join(ROOT, "apps", a, "gui", "src")));

test("there is at least one app with a GUI to check", () => {
  assert.ok(APPS.length > 0);
});

for (const app of APPS) {
  const i18n = path.join(ROOT, "apps", app, "gui", "src", "i18n");

  test(`${app}: the GUI has English and German tables`, () => {
    for (const lang of ["en", "de"]) assert.ok(fs.existsSync(path.join(i18n, lang, "index.ts")), `${app} has no ${lang} table`);
  });

  test(`${app}: the translation lint reads every .tsx file of the GUI, with a pending list`, () => {
    const lint = path.join(i18n, "lint.test.ts");
    assert.ok(fs.existsSync(lint), `${app} has no gui/src/i18n/lint.test.ts`);
    const src = fs.readFileSync(lint, "utf8");
    assert.match(src, /import\.meta\.glob\(\["\.\.\/\*\*\/\*\.tsx", "!\.\.\/\*\*\/\*\.test\.tsx"\]/, "the lint must glob all of src/, not some folders");
    assert.match(src, /from "\.\/lint-pending\.js"/, "the lint must read its pending list");
    assert.ok(fs.existsSync(path.join(i18n, "lint-pending.ts")), `${app} has no lint-pending.ts`);
  });
}
