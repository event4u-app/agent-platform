// Review round 2, findings 1, 5 and 10: a visit is one self-contained test that cannot change how the
// browser is launched, cannot add tests or retries, and cannot reach code the recorded sha-256 does not cover.
// Pure string checks; nothing here opens a socket or a file.
import { test } from "node:test";
import assert from "node:assert/strict";

import { checkVisit } from "../src/crowd-visit.js";

const GOOD = `import { test, expect } from "@playwright/test";

test("shop", async ({ page }) => {
  await test.step("home", async () => {
    const res = await page.goto("/shop");
    expect(res?.status()).toBe(200);
  });
  await page.getByRole("link", { name: "Cart" }).click();
  const items = ["a", "b"];
  expect(items.length).toBe(2);
});
`;

const refusal = (src: string): string => {
  const r = checkVisit(src);
  assert.ok("refused" in r, `expected a refusal for:\n${src}`);
  return r.refused;
};

test("visit: a plain single test importing only @playwright/test (or playwright/test) passes", () => {
  assert.deepEqual(checkVisit(GOOD), { ok: true });
  assert.deepEqual(checkVisit(GOOD.replace('"@playwright/test"', "'playwright/test'")), { ok: true });
  assert.deepEqual(checkVisit(GOOD.replace(/\n/g, "\r\n")), { ok: true });
  assert.deepEqual(checkVisit(`import { test } from "@playwright/test";\ntest("x", async ({ page }) => { await page.goto("/"); });\n`), { ok: true });
});

test("visit: test.use and every launch, proxy or connection knob is refused (finding 1)", () => {
  const body = (line: string) => GOOD.replace('  await page.getByRole', `  ${line}\n  await page.getByRole`);
  for (const line of [
    `test.use({ launchOptions: { args: [] } });`,
    `test.use({ proxy: { server: "x" } });`,
    `test.use({ connectOptions: { wsEndpoint: "x" } });`,
    `const b = await chromium.launch();`,
    `const b = await firefox.launch();`,
    `const b = await webkit.launch();`,
    `const t = browser.browserType();`,
    `const c = await browser.newContext({});`,
    `const r = await page.request.get("/x");`,
    `const r = await (await playwright.request.newContext()).get("/x");`,
    `const r = new APIRequest();`,
  ]) {
    assert.ok(refusal(body(line)), line);
  }
  // test.use outside the test, at the top level, the usual place.
  assert.match(refusal(GOOD.replace("\ntest(", '\ntest.use({ launchOptions: {} });\ntest(')), /test\.use|launchOptions/);
});

test("visit: more than one test, a describe block, retries or a configure are refused (finding 5)", () => {
  assert.match(refusal(GOOD + `test("again", async () => {});\n`), /one test/);
  assert.match(refusal(`import { test } from "@playwright/test";\n`), /one test/);
  assert.match(refusal(GOOD.replace("\ntest(", "\ntest.describe.configure({ retries: 3 });\ntest(")), /describe|retries|configure/);
  assert.match(refusal(GOOD.replace("\ntest(", '\ntest.describe("g", () => {});\ntest(')), /describe/);
  assert.match(refusal(GOOD.replace("test(\"shop\"", "test.only(\"shop\"")), /test\./);
  for (const alias of [`const t = test;`, `const x = test.extend({});`, `test.beforeEach(async () => {});`, `test.skip();`]) {
    assert.ok(refusal(GOOD.replace("\ntest(", `\n${alias}\ntest(`)), alias);
  }
});

test("visit: any import other than @playwright/test, require, dynamic import and re-exports are refused (finding 10)", () => {
  for (const imp of [`import { login } from "./helpers";`, `import * as fs from "node:fs";`, `import "./side-effect.js";`, `import pw from "@playwright/test";`, `import * as pw from "@playwright/test";`, `import { test as t } from "@playwright/test";`, `export * from "./helpers";`, `export { x } from "./helpers";`]) {
    assert.ok(refusal(`${imp}\n${GOOD}`), imp);
  }
  for (const line of [`const m = await import("./helpers.js");`, `const fs = require("fs");`, `console.log(import.meta.url);`, `const cp = "child_process";`, `const u = "node:fs";`]) {
    assert.ok(refusal(GOOD.replace('  await page.getByRole', `  ${line}\n  await page.getByRole`)), line);
  }
});

test("visit: Node reach and indirection are refused: fetch, process, globals, computed members, escapes", () => {
  const body = (line: string) => GOOD.replace('  await page.getByRole', `  ${line}\n  await page.getByRole`);
  for (const line of [
    `await fetch("http://elsewhere.test/");`,
    `process.exit(0);`,
    `globalThis.fetch("x");`,
    `const ws = new WebSocket("ws://x");`,
    `const p = page["req" + "uest"];`,
    `const p = page?.["request"];`,
    `const f = (0, eval)("1");`,
    `const F = Function("return 1");`,
    `const c = ({}).constructor;`,
    `const s = "\\u0070roxy";`,
    `const s = "\\x70roxy";`,
    `const r = Reflect.get(page, "request");`,
  ]) {
    assert.ok(refusal(body(line)), line);
  }
});

test("visit: comments and strings get no pass; the scan errs towards refusing", () => {
  assert.ok(refusal(GOOD.replace("\ntest(", "\n// we never call test.use here\ntest(")));
  assert.ok(refusal(GOOD.replace('"/shop"', '"/proxy"')));
});

test("visit: a non-string, an empty or an oversized source is refused", () => {
  assert.ok("refused" in checkVisit(""));
  assert.ok("refused" in checkVisit(undefined as unknown as string));
  assert.ok("refused" in checkVisit(GOOD + " ".repeat(70_000)));
});

// Review round 3, finding 8: a loop or a callback around the one test() call would register many tests. The call
// must sit at the top level, and loop words are refused.
test("visit: test() inside a loop, a callback or a function is refused (finding 8)", () => {
  const inner = `test("shop", async ({ page }) => { await page.goto("/"); });`;
  const imp = `import { test } from "@playwright/test";\n`;
  for (const wrap of [
    `for (let i = 0; i < 50; i++) ${inner}`,
    `for (let i = 0; i < 50; i++) { ${inner} }`,
    `let i = 0; while (i++ < 50) ${inner}`,
    `do { ${inner} } while (false);`,
    `Array.from({ length: 50 }).forEach(() => ${inner});`,
    `Array.from({ length: 50 }).map(() => ${inner});`,
    `Array.from({ length: 50 }, () => ${inner.replace(/;$/, "")});`,
    `[1, 2, 3].reduce((a) => (${inner.replace(/;$/, "")}, a), 0);`,
    `function f() { ${inner} }\nf(); f();`,
    `const f = () => ${inner.replace(/;$/, "")};\nf(); f();`,
    `if (true) { ${inner} }`,
    `const g = () => void ${inner}\ng(); g();`,
    `const g = (x) => x ? 0 : ${inner}\ng(1); g(0);`,
    `0, ${inner}`,
  ]) {
    assert.ok(refusal(imp + wrap + "\n"), wrap);
  }
});

test("visit: brackets inside strings, templates and comments do not fake the top level (finding 8)", () => {
  const imp = `import { test } from "@playwright/test";\n`;
  for (const src of [
    `[1, 2].some(() => ")" + test("x", async () => {}));`,
    `[1, 2].some(() => ')' + test("x", async () => {}));`,
    "[1, 2].some(() => `)` + test(\"x\", async () => {}));",
    "[1, 2].some(() => `${')'}` + test(\"x\", async () => {}));",
    `[1, 2].some(() => /* ) */ test("x", async () => {}));`,
    `[1, 2].some(() => // )\n test("x", async () => {}));`,
    `[1, 2].some(() => 1 / 1 + test("x", async () => {}));`,
    `[1, 2].some((a) => /\\)/ && test("x", async () => {}));`,
  ]) {
    assert.ok(refusal(imp + src + "\n"), src);
  }
  // The good visit, with a template and a comment of its own, still passes.
  const good = `import { test, expect } from "@playwright/test";\n// one visit (a short one)\ntest("shop", async ({ page }) => {\n  const p = \`/sh\${"op"}\`;\n  await page.goto(p);\n  expect(1).toBe(1);\n});\n`;
  assert.deepEqual(checkVisit(good), { ok: true });
});
