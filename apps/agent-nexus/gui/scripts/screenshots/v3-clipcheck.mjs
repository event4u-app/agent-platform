#!/usr/bin/env node
/**
 * Clipped-text check for the v3 window in every language (road-to-a-v3-window-in-two-languages 3.1):
 *
 *   npm --prefix gui run v3-clipcheck     (runs from gui/, where Tailwind finds its config)
 *
 * German runs longer than English, so a label that fits in English can be cut, wrapped
 * or pushed out of the window in German. This walks every v3 view the seeded demo home
 * reaches — the session view, each right tool window, each left stripe page, every
 * Settings section, the search palette, the New-session dialog, History, Notifications
 * and the tray — in each language, at the window's minimum and default size from
 * tauri.conf.json, and runs `inspect()` from v3-render.mjs on every frame: page scroll,
 * text clipped without an ellipsis, text running past a clipping edge, a button, tab or
 * menu entry wrapped onto a second line, anything outside the window, text over text.
 *
 * Controls are found by position or by their name in the frame's own language (read
 * from the real tables in gui/src/i18n through the dev server), never by English text,
 * so the same walk runs in every language.
 *
 * Each language is judged against English (CLIP_BASE) at the same place in the same
 * frame: a finding English has there too is a layout matter of the window and is reported
 * as shared; a finding only the other language has fails the run, and so does a control
 * the walk cannot find or a page error. CLIP_STRICT=1 fails on shared findings too.
 *
 * Findings and PNGs go to CLIP_OUT (default: a temp dir) with report.json and
 * verdict.json. CLIP_LANGS=de,en, CLIP_SIZES=640x480,1440x900, CLIP_TRAY=0 (skip the
 * tray), CLIP_THEME=darcula. The PNGs show the seeded temp home's paths and are not for
 * publishing. Nothing real runs: every CLI call goes to the seeded temp home or the
 * fixtures, under the same allowlist as v3-render.mjs.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";
import { createServer } from "vite";

import * as fx from "./fixtures.mjs";
import { seedHome } from "./seed.mjs";
import { installTauriShim } from "./tauri-shim.mjs";
import { bridge, freePort, inspect } from "./v3-render.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUI = path.resolve(HERE, "../..");
const ROOT = path.resolve(GUI, "..");
const CLI = path.join(ROOT, "dist", "index.js");
let OUT = "";
const MAIN_WINDOW = JSON.parse(fs.readFileSync(path.join(GUI, "src-tauri", "tauri.conf.json"), "utf8")).app.windows[0];
/** The window's two sizes that matter: the smallest it can be made, and the size it opens with. */
const SIZES = (process.env.CLIP_SIZES ?? `${MAIN_WINDOW.minWidth}x${MAIN_WINDOW.minHeight},${MAIN_WINDOW.width}x${MAIN_WINDOW.height}`)
  .split(",")
  .map((s) => s.split("x").map(Number));
const LANGS = (process.env.CLIP_LANGS ?? "de,en").split(",");
const LOCALES = { de: "de-DE", en: "en-US" };
const THEME = process.env.CLIP_THEME ?? "darcula";
const TRAY = process.env.CLIP_TRAY !== "0";
const TRAY_W = 360;
const BASE = process.env.CLIP_BASE ?? "en";
const STRICT = process.env.CLIP_STRICT === "1";
const log = (...a) => console.log("[v3-clipcheck]", ...a);

/** Accessible names hold a doubled space before a shortcut ("Settings  ⌘,"); the browser collapses it. */
const exact = (s) => new RegExp(`^${s.replace(/\s+/g, " ").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

/** What the walk could not do since the last frame; it lands in the next frame, so a missed click never reads as clean. */
let missed = [];

/** Clicks like a person; a control that cannot be clicked is a finding, not a silent skip. */
async function click(locator, what) {
  await locator.click({ timeout: 5000 }).catch(() => missed.push(`click failed: ${what}`));
}

async function frame(page, report, name, settle = 600) {
  await page.waitForTimeout(settle);
  const findings = [...missed, ...(await page.evaluate(inspect, { paths: true }))];
  missed = [];
  report[name] = findings;
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  log(`${name}: ${findings.length ? findings.length + " finding(s)" : "clean"}`);
  return findings.length;
}

/** Close whatever overlay is open, the way a person would. */
async function escape(page) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
}

async function walkWindow(page, T, prefix, report) {
  let n = 0;
  // A session open: the view a person spends most time in.
  const row = page.locator('[aria-label="' + T["sessionList.zone"] + '"] [role="button"]').first();
  if (await row.count().catch(() => 0)) await click(row, "session row");
  else {
    // A narrow window starts with the Sessions window shut: open it from the stripe, pick, shut it again.
    const sessions = page.locator("nav").first().locator("button").first();
    await click(sessions, "sessions stripe");
    await click(row, "session row");
    await page.waitForTimeout(300);
    if (await row.isVisible().catch(() => false)) await click(sessions, "sessions stripe (close)");
  }
  n += await frame(page, report, `${prefix}-session`, 1200);

  // Right tool windows: each opened, checked, closed again.
  const right = page.locator("nav").filter({ has: page.locator("button[aria-pressed]") }).last();
  const rightCount = await right.locator("button").count();
  for (let i = 0; i < rightCount; i++) {
    const b = right.locator("button").nth(i);
    if ((await b.getAttribute("aria-disabled")) === "true") continue;
    await click(b, `right tool ${i}`);
    n += await frame(page, report, `${prefix}-right${i}`);
    await click(b, `right tool ${i} (close)`);
  }

  // Left stripe: tool windows and page tabs, in stripe order.
  const left = page.locator("nav").first();
  const leftCount = await left.locator("button").count();
  for (let i = 1; i < leftCount; i++) {
    await click(left.locator("button").nth(i), `left stripe \${i}`);
    n += await frame(page, report, `${prefix}-left${i}`);
  }

  // Settings and every section of it.
  await click(page.getByRole("button", { name: exact(T["frame.settings"]) }).first(), "settings");
  n += await frame(page, report, `${prefix}-settings`);
  const sections = page.getByRole("navigation", { name: exact(T["settings.v3.nav.label"]) }).locator("button");
  const sectionCount = await sections.count();
  if (sectionCount < 2) missed.push("control not found: settings sections");
  for (let i = 1; i < sectionCount; i++) {
    await click(sections.nth(i), `settings section \${i}`);
    n += await frame(page, report, `${prefix}-settings${i}`);
  }

  // Overlays: the search palette, the New-session dialog, History, Notifications.
  const overlays = [
    ["palette", () => page.getByRole("button", { name: exact(T["frame.search"] + " ⌘K") }).first()],
    ["new", () => page.getByRole("button", { name: exact(T["frame.startSession"]) }).first()],
    ["history", () => page.getByRole("button", { name: exact(T["frame.history"]) }).first()],
    ["notifications", () => page.getByRole("button", { name: exact(T["frame.notifications"]) }).first()],
  ];
  for (const [name, find] of overlays) {
    const b = find();
    if (!(await b.count())) {
      report[`${prefix}-${name}`] = [`control not found: ${name}`];
      n++;
      continue;
    }
    await click(b, name);
    n += await frame(page, report, `${prefix}-${name}`);
    await escape(page);
  }
  return n;
}

/** Not a layout finding: the walk itself went wrong, so it fails in every language. */
const ALWAYS = /^(control not found|click failed|frame missing|page error|the window never|window renders)/;
/** Frames that exist only when something went wrong; their absence in one language is no gap. */
const ONLY_ON_TROUBLE = /-(load|errors)$/;
/** Kind and text without the place: data (names, percentages) reads the same in both languages, wherever it sits. */
const kindText = (finding) => { const at = finding.lastIndexOf(" @ "); return at < 0 ? finding : finding.slice(0, at); };
const kindAt = (finding) => {
  const at = finding.lastIndexOf(" @ ");
  return `${finding.slice(0, finding.indexOf(":"))}${at < 0 ? "" : finding.slice(at)}`;
};

/**
 * Splits the report into what fails and what both languages share. A frame is named
 * `<lang>-<size>-<view>`; its baseline is the same name under `base`. Pure.
 */
export function judge(report, base, strict = false) {
  const failing = {};
  const shared = {};
  for (const [name, findings] of Object.entries(report)) {
    if (!findings.length) continue;
    const dash = name.indexOf("-");
    const lang = name.slice(0, dash);
    const twin = report[`${base}${name.slice(dash)}`];
    const there = new Set(lang !== base && twin ? [...twin.map(kindAt), ...twin.map(kindText)] : []);
    for (const f of findings) {
      const mine = !ALWAYS.test(f) && (lang === base ? !!twin : there.has(kindAt(f)) || there.has(kindText(f)));
      if (mine) (shared[name] ??= []).push(f);
      if (!mine || strict) (failing[name] ??= []).push(f);
    }
  }
  // A view one language reached and the other did not is a gap in the walk, not a clean frame.
  const names = Object.keys(report);
  const langs = new Set(names.map((n) => n.slice(0, n.indexOf("-"))));
  if (langs.has(base))
    for (const name of names) {
      if (ONLY_ON_TROUBLE.test(name)) continue;
      const dash = name.indexOf("-");
      const lang = name.slice(0, dash);
      const rest = name.slice(dash);
      if (lang !== base && !(`${base}${rest}` in report)) (failing[name] ??= []).push(`frame missing: ${lang} has it, ${base} does not`);
      if (lang === base)
        for (const other of langs)
          if (other !== base && !(`${other}${rest}` in report)) (failing[`${other}${rest}`] ??= []).push(`frame missing: ${base} has it, ${other} does not`);
    }
  return { failing, shared };
}

async function main() {
  if (!fs.existsSync(CLI)) throw new Error("dist/index.js missing — npm run build first");
  OUT = process.env.CLIP_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "as-v3-clipcheck-"));
  fs.mkdirSync(OUT, { recursive: true });
  const port = await freePort();
  const vite = await createServer({ root: GUI, configFile: path.join(GUI, "vite.config.ts"), logLevel: "warn", clearScreen: false, server: { port, strictPort: true, host: "127.0.0.1", hmr: false } });
  await vite.listen();
  // Set up inside the try below, so a missing browser or language table still closes Vite.
  const tables = {};
  let browser;
  let seed;
  let handle;
  const statics = fx.invokeStatic(Date.now());
  delete statics._now;
  const appearance = JSON.stringify({ mode: "dark", dark: THEME, light: "github-light", accent: "theme", terminalFollows: true });
  const report = {};
  let failed = 0;
  const open = async (lang, viewport, tray) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: "dark", locale: LOCALES[lang] ?? lang, timezoneId: "Europe/Berlin" });
    await context.route(/^(?!http:\/\/127\.0\.0\.1).*/, (route) => (route.request().url().startsWith("data:") ? route.continue() : route.abort()));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.exposeFunction("__asHost", handle);
    await page.exposeFunction("__asLog", () => {});
    await page.addInitScript(installTauriShim, { statics, windowLabel: tray ? "tray" : "main", storage: { "agent-switch-ui-window": "v3", "agent-switch-appearance": appearance, "agent-switch-language": lang } });
    await page.goto(`http://127.0.0.1:${port}/${tray ? "tray.html" : "index.html"}`);
    return { context, page, errors };
  };
  try {
    for (const lang of LANGS) tables[lang] = (await vite.ssrLoadModule(`/src/i18n/${lang}/index.ts`))[lang];
    browser = await chromium.launch();
    seed = seedHome(CLI, Date.now());
    handle = bridge(seed, "seeded");
    for (const lang of LANGS) {
      const T = tables[lang];
      for (const [w, h] of SIZES) {
        const prefix = `${lang}-${w}x${h}`;
        const { context, page, errors } = await open(lang, { width: w, height: h }, false);
        // The Sessions window carries the first-read mark; a narrow window starts with it hidden,
        // so there the title bar standing and a settle time stand in for it.
        const loaded =
          (await page.waitForSelector('[data-loaded="true"]', { timeout: 20_000 }).then(() => true, () => false)) ||
          (await page.waitForSelector("header", { timeout: 20_000 }).then(() => page.waitForTimeout(4000)).then(() => true, () => false));
        const lang0 = await page.evaluate(() => document.documentElement.lang);
        if (!loaded) report[`${prefix}-load`] = ["the window never drew its title bar"];
        if (lang0 !== lang) report[`${prefix}-load`] = [...(report[`${prefix}-load`] ?? []), `window renders ${lang0}, not ${lang}`];
        failed += report[`${prefix}-load`]?.length ?? 0;
        if (loaded) failed += await walkWindow(page, T, prefix, report);
        if (errors.length) (report[`${prefix}-errors`] = errors.map((e) => `page error: ${e}`)), (failed += errors.length);
        await context.close();
      }
      if (TRAY) {
        const { context, page, errors } = await open(lang, { width: TRAY_W, height: 720 }, true);
        failed += await frame(page, report, `${lang}-tray${TRAY_W}`, 6000);
        const trayLang = await page.evaluate(() => document.documentElement.lang);
        const trayText = await page.evaluate(() => document.body.innerText.trim().length);
        const trouble = [...errors.map((e) => `page error: ${e}`), ...(trayLang !== lang ? [`window renders ${trayLang}, not ${lang}`] : []), ...(trayText ? [] : ["the window never drew: the tray is empty"])];
        if (trouble.length) (report[`${lang}-tray${TRAY_W}-load`] = trouble), (failed += trouble.length);
        await context.close();
      }
    }
  } finally {
    await browser?.close();
    await vite.close();
    seed?.cleanup?.();
  }
  const verdict = judge(report, BASE, STRICT);
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2) + "\n");
  fs.writeFileSync(path.join(OUT, "verdict.json"), JSON.stringify(verdict, null, 2) + "\n");
  const count = (o) => Object.values(o).reduce((n, v) => n + v.length, 0);
  log(`${failed} finding(s) in all; ${count(verdict.shared)} shared with ${BASE}, ${count(verdict.failing)} failing; wrote ${OUT}`);
  if (count(verdict.failing)) {
    for (const [k, v] of Object.entries(verdict.failing)) for (const f of v) console.log(`  ${k}: ${f}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
