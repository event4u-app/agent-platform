// The layout inspector of v3-render.mjs / v3-clipcheck.mjs on small fixed pages.
// Needs Playwright's Chromium (npx playwright install chromium); not part of the gui vitest run.
//   node --test scripts/screenshots/inspect.test.mjs      (from gui/)

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { chromium } from "playwright";

import { inspect } from "./v3-render.mjs";

let browser;
before(async () => (browser = await chromium.launch()));
after(async () => browser?.close());

async function findings(body) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.setContent(`<!doctype html><html><body style="margin:0;font:14px sans-serif;background:#222;color:#eee">${body}</body></html>`);
  const out = await page.evaluate(inspect);
  await page.close();
  return out;
}

const para = `<p style="margin:16px;width:760px">Ein Konto überschreitet eine Nutzungsschwelle oder nähert sich seinem Limit, bevor es zurückgesetzt wird.</p>`;

test("a toast laid over page text is a layer, not text over text", async () => {
  const toast = `<div role="status" style="position:fixed;right:8px;top:8px;width:300px;padding:8px;background:#333">Agent Switch ist auch installiert und reicht seine Befehle weiter.</div>`;
  assert.deepEqual((await findings(para + toast)).filter((f) => f.startsWith("overlaps")), []);
});

test("a dialog laid over page text is a layer, not text over text", async () => {
  const drawer = `<div style="position:absolute;right:0;top:0;width:400px;height:200px;z-index:10"><div role="dialog" aria-label="History" style="background:#333;height:100%"><p style="margin:16px 8px">user clicked Update in Tools</p></div></div>`;
  assert.deepEqual((await findings(para + drawer)).filter((f) => f.startsWith("overlaps")), []);
});

test("two labels drawn over each other still count", async () => {
  const both = `<div style="position:relative;margin:16px;height:40px"><span style="position:absolute;left:0">Berater-Modell</span><span style="position:absolute;left:75px">ein zweites Modell</span></div>`;
  assert.equal((await findings(both)).filter((f) => f.startsWith("overlaps")).length, 1);
});

test("text over text inside one dialog still counts", async () => {
  const dlg = `<div role="dialog" style="position:fixed;left:0;top:0;width:400px;height:100px;background:#333"><span style="position:absolute;left:0">Berater-Modell</span><span style="position:absolute;left:75px">ein zweites Modell</span></div>`;
  assert.equal((await findings(dlg)).filter((f) => f.startsWith("overlaps")).length, 1);
});

test("an uppercase field label broken onto a second line is a finding", async () => {
  const label = `<div style="display:flex;width:240px;margin:16px;gap:8px"><span style="text-transform:uppercase;letter-spacing:.12em;font-size:11px">Berater-Modell</span><span style="font-size:11px;flex:1 0 150px">ein zweites Modell, das berät</span></div>`;
  assert.deepEqual((await findings(label)).filter((f) => f.startsWith("label wrapped")), ['label wrapped: <span> "Berater-Modell"']);
});

test("an uppercase field label on one line is fine", async () => {
  const label = `<div style="display:flex;width:400px;margin:16px;gap:8px"><span style="text-transform:uppercase;letter-spacing:.12em;font-size:11px">Modell</span><span style="font-size:11px">ein zweites Modell, das berät</span></div>`;
  assert.deepEqual((await findings(label)).filter((f) => f.startsWith("label wrapped")), []);
});

test("a card's description line under its title may wrap", async () => {
  const card = `<button role="radio" style="display:flex;width:220px;margin:16px;text-align:left"><span><span style="display:block">Dein Terminal</span><span style="display:block;font-size:11px">Ein neues Terminal-Fenster. Agent Nexus zeigt es dir an.</span></span></button>`;
  assert.deepEqual((await findings(card)).filter((f) => f.startsWith("wrapped")), []);
});

test("a button whose own label breaks onto a second line is a finding", async () => {
  const button = `<button style="width:80px;margin:16px">Jetzt übernehmen</button>`;
  assert.deepEqual((await findings(button)).filter((f) => f.startsWith("wrapped")), ['wrapped: <button> "Jetzt übernehmen"']);
});

test("with paths on, a finding names where it is, the same in every language", async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const at = async (text) => {
    await page.setContent(`<!doctype html><html><body style="margin:0"><main><div><button style="width:60px">${text}</button></div></main></body></html>`);
    return page.evaluate(inspect, { paths: true });
  };
  const de = await at("Jetzt übernehmen");
  const en = await at("Apply right now");
  await page.close();
  assert.equal(de.length, 1);
  assert.match(de[0], /^wrapped: <button> "Jetzt übernehmen" @ /);
  assert.equal(de[0].split(" @ ")[1], en[0].split(" @ ")[1]);
});

test("a page that scrolls names the way it scrolls", async () => {
  const out = await findings(`<div style="width:1200px;height:10px"></div>`);
  assert.deepEqual(out.filter((f) => f.startsWith("page scrolls")), ["page scrolls sideways: 1200"]);
});
