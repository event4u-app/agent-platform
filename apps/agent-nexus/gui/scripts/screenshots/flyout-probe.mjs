#!/usr/bin/env node
/**
 * Probe: open the v3 window on this machine's real state (read-only CLI calls
 * only), click every account the window offers and record what opens, what the
 * click hit, and which page errors fire. Writes screenshots to FLYOUT_OUT.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import * as fx from "./fixtures.mjs";
import { installTauriShim } from "./tauri-shim.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUI = path.resolve(HERE, "../..");
const CLI = path.join(GUI, "..", "dist", "index.js");
const OUT = process.env.FLYOUT_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "flyout-probe-"));
const MAIN = JSON.parse(fs.readFileSync(path.join(GUI, "src-tauri", "tauri.conf.json"), "utf8")).app.windows[0];
const READ_ONLY = [
  (a) => a[0] === "status",
  (a) => a[0] === "sessions" && (a[1] === "--recent" || a[1] === "library"),
  (a) => a[0] === "notifications" && a[1] === "--json",
  (a) => ["tooling", "remote", "open-targets", "needs", "mappings", "list", "doctor", "desktop", "auth-status", "apps", "agents", "protection", "beside-switch", "usage"].includes(a[0]) && a.slice(1).every((x) => x.startsWith("--")),
  (a) => ["providers status", "pool list", "launcher list", "host list", "engine status", "browser list", "accounts check", "mail status"].includes(`${a[0]} ${a[1]}`),
  (a) => (a[0] === "gui-settings" || a[0] === "guard") && a.slice(1).every((x) => x === "--json"),
  (a) => a[0] === "activity" && a[1] === "--limit",
  (a) => a[0] === "timeline",
];
const calls = [];
const host = async ({ program, args = [], options }) => {
  const ok = program === "agent-nexus" && READ_ONLY.some((f) => f(args));
  calls.push(`${ok ? "run" : "BLOCKED"} ${program} ${args.join(" ")}`);
  if (!ok) return { code: 0, signal: null, stdout: "", stderr: "" };
  const out = await new Promise((resolve) =>
    execFile(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: options?.cwd || os.homedir(), timeout: 30_000, maxBuffer: 64 << 20 }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, signal: null, stdout: stdout ?? "", stderr: stderr ?? "" }),
    ),
  );
  // FLYOUT_RUNS_AS=name=email: show that account as running under another login, in the answer only.
  if (process.env.FLYOUT_RUNS_AS && args[0] === "list" && out.code === 0) {
    const [who, email] = process.env.FLYOUT_RUNS_AS.split("=");
    out.stdout = JSON.stringify(JSON.parse(out.stdout).map((r) => (r.name === who ? { ...r, runsAs: email } : r)));
  }
  return out;
};

const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

const port = await freePort();
const vite = await createServer({ root: GUI, configFile: path.join(GUI, "vite.config.ts"), logLevel: "warn", clearScreen: false, server: { port, strictPort: true, host: "127.0.0.1", hmr: false } });
await vite.listen();
const browser = await chromium.launch();
try {
  const statics = fx.invokeStatic(Date.now());
  delete statics._now;
  const context = await browser.newContext({ viewport: { width: Number(process.env.W || MAIN.width), height: Number(process.env.H || MAIN.height) }, locale: "de-DE" });
  await context.route(/^(?!http:\/\/127\.0\.0\.1).*/, (r) => (r.request().url().startsWith("data:") ? r.continue() : r.abort()));
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.stack || e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(`[console] ${m.text().slice(0, 400)}`));
  await page.exposeFunction("__asHost", host);
  await page.exposeFunction("__asLog", (m) => calls.push(`unknown-invoke ${JSON.stringify(m).slice(0, 200)}`));
  await page.addInitScript(installTauriShim, { statics, windowLabel: "main", storage: { "agent-switch-ui-window": "v3" } });
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await page.waitForSelector('[aria-label="Sessions window"][data-loaded="true"]', { timeout: 60_000 }).catch(() => errors.push("never loaded"));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(OUT, "0-home.png") });
  // What opened by itself after the first read (a limit's decision sheet does).
  const opened = await page.locator("[role=dialog]").evaluateAll((ds) => ds.map((d) => (d.textContent || "").replace(/\s+/g, " ").slice(0, 160)));
  console.log(`== dialogs open after load: ${opened.length ? opened.join(" ;; ") : "(none)"}`);

  const names = (process.env.ACCOUNTS || "MBerg,MatzeB").split(",");
  for (const name of names) {
    const cands = page.locator(`button:has-text("${name}"), [role=button]:has-text("${name}")`);
    const n = await cands.count();
    console.log(`\n== ${name}: ${n} clickable candidate(s)`);
    for (let i = 0; i < n; i++) {
      const c = cands.nth(i);
      if (!(await c.isVisible())) continue;
      const box = await c.boundingBox();
      const desc = (await c.getAttribute("aria-label")) || (await c.innerText()).replace(/\s+/g, " ").slice(0, 60);
      const hit = await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el ? `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)} "${(el.textContent || "").trim().slice(0, 40)}"` : "none"; }, [box.x + box.width / 2, box.y + box.height / 2]);
      const before = await page.locator('[role=dialog]').count();
      await c.click({ timeout: 3000 }).catch((e) => console.log("   click failed:", e.message.split("\n")[0]));
      await page.waitForTimeout(700);
      const dialogs = await page.locator('[role=dialog]').evaluateAll((ds) => ds.map((d) => `${d.getAttribute("aria-label")} inputs=${d.querySelectorAll("input:not([disabled]),select:not([disabled]),textarea:not([disabled])").length} disabledInputs=${d.querySelectorAll("input[disabled],button[disabled]").length} buttons=${[...d.querySelectorAll("button")].map((b) => (b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 18)).join("|").slice(0, 300)}`));
      console.log(`  [${i}] "${desc}" at ${Math.round(box.x)},${Math.round(box.y)} hit=${hit}\n     dialogs ${before}->${dialogs.length}: ${dialogs.join(" ;; ")}`);
      await page.screenshot({ path: path.join(OUT, `${name}-${i}.png`) });
      // The account-wide move from its limits popover: which sessions does the sheet offer?
      const moveAll = page.locator("[role=dialog]").getByRole("button", { name: /^Move (its|their) session/ });
      if (await moveAll.count()) {
        await moveAll.first().click();
        await page.waitForTimeout(700);
        const rows = await page.locator("[role=dialog]").evaluateAll((ds) => ds.map((d) => `${(d.querySelector("h2,[data-title]")?.textContent || d.getAttribute("aria-label") || "").trim()} | sub: ${(d.textContent || "").match(/Resets in[^.]*\.[^.]*\./)?.[0] ?? "-"} | rows: ${[...d.querySelectorAll('input[type=checkbox]')].length}`));
        console.log(`     account-wide move: ${rows.join(" ;; ") || "(no sheet)"}`);
        await page.screenshot({ path: path.join(OUT, `${name}-${i}-move.png`) });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }
  }
  // The Accounts page: every account row, clicked, and what the sheet offers.
  await page.locator('[role=dialog]').first().waitFor({ state: "detached", timeout: 1000 }).catch(() => {});
  const rail = page.getByRole("button", { name: /^(Accounts|Konten)$/ }).first();
  console.log("\n== Accounts page via rail:", await rail.count());
  if (await rail.count()) {
    await rail.click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT, "accounts-page.png") });
    const more = page.getByRole("button", { name: "More", exact: true });
    const mc = await more.count();
    let reachable = 0;
    for (let i = 0; i < mc; i++) {
      const b = more.nth(i);
      await b.evaluate((el) => el.closest("[data-account-actions]")?.parentElement?.scrollIntoView({ block: "center", inline: "nearest" }));
      const label = await b.evaluate((el) => el.closest("[data-account-actions]")?.parentElement?.querySelector(".truncate")?.textContent ?? "?");
      const box = await b.boundingBox();
      const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.getAttribute("aria-label") ?? "none", [box.x + box.width / 2, box.y + box.height / 2]);
      const ok = top === "More";
      if (ok) reachable++;
      console.log(`  More ${label.padEnd(10)} at x=${Math.round(box.x)} topmost=${top} ${ok ? "OK" : "BLOCKED"}`);
    }
    console.log(`-- reachable ${reachable}/${mc}`);
    const mberg = page.locator("[data-account-actions]").filter({ has: page.getByRole("button", { name: "New session on MBerg" }) }).getByRole("button", { name: "More", exact: true });
    if (await mberg.count()) {
      await mberg.click({ timeout: 3000 }).catch((e) => console.log("   MBerg More click failed:", e.message.split("\n")[0]));
      await page.waitForTimeout(800);
      const d = await page.locator("[role=dialog]").evaluateAll((ds) => ds.map((x) => `"${x.getAttribute("aria-label")}" text="${(x.textContent || "").replace(/\s+/g, " ").slice(0, 120)}" enabledInputs=${x.querySelectorAll("input:not([disabled])").length}`));
      console.log(`-- MBerg More (normal click): ${d.join(" ;; ") || "(no dialog)"}`);
      await page.screenshot({ path: path.join(OUT, `more-click-${process.env.W || "default"}.png`) });
      await page.keyboard.press("Escape");
    }
    for (const name of names) {
      const rows = page.locator(`main :is(button,[role=button],[role=row],li):has-text("${name}")`);
      const n = await rows.count();
      console.log(`-- ${name}: ${n} candidate(s) on the page`);
      for (let i = 0; i < Math.min(n, 6); i++) {
        const r = rows.nth(i);
        if (!(await r.isVisible())) continue;
        const box = await r.boundingBox();
        const desc = ((await r.getAttribute("aria-label")) || (await r.innerText())).replace(/\s+/g, " ").slice(0, 70);
        const hit = await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el ? `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40)}"` : "none"; }, [box.x + 20, box.y + box.height / 2]);
        await r.click({ position: { x: 20, y: box.height / 2 }, timeout: 3000 }).catch((e) => console.log("   click failed:", e.message.split("\n")[0]));
        await page.waitForTimeout(800);
        const dialogs = await page.locator('[role=dialog]').evaluateAll((ds) => ds.map((d) => `${d.getAttribute("aria-label")} enabledInputs=${d.querySelectorAll("input:not([disabled])").length} disabledInputs=${d.querySelectorAll("input[disabled]").length} disabledButtons=${[...d.querySelectorAll("button[disabled]")].map((b) => (b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 16)).join("|")}`));
        console.log(`  [${i}] "${desc}" hit=${hit}\n     dialogs: ${dialogs.join(" ;; ") || "(none)"}`);
        await page.screenshot({ path: path.join(OUT, `accounts-${name}-${i}.png`) });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(400);
      }
    }
  }
  console.log("\n== errors:\n" + (errors.join("\n") || "(none)"));
  console.log("\n== blocked/unknown calls:\n" + [...new Set(calls.filter((c) => !c.startsWith("run")))].join("\n"));
  console.log("\nscreenshots:", OUT);
} finally {
  await browser.close();
  await vite.close();
}
