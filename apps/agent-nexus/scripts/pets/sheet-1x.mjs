#!/usr/bin/env node
// Writes the in-app 1x copy (spritesheet-1x.webp, 384x468, 48x52 frames) beside
// each published pet sheet in gui/public/pets/*. The 192x208 export stays the
// pack contract and is never touched. A pet whose export is not exactly 4x
// nearest art (pixels under alpha 0 are ignored) gets no 1x copy (the app then draws the export).
// Needs `sharp`: resolved from this app, the repo root, or the root pnpm store.
// Usage: node scripts/pets/sheet-1x.mjs [--check]
import { createRequire } from "node:module";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const PETS_DIR = join(here, "..", "..", "gui", "public", "pets");
export const SCALE = 4;
export const ONE_X = "spritesheet-1x.webp";

export function loadSharp() {
  const roots = [join(here, "..", ".."), join(here, "..", "..", "..", "..")];
  for (const root of roots) {
    const req = createRequire(join(root, "package.json"));
    try { return req("sharp"); } catch { /* next */ }
    const pnpm = join(root, "node_modules", ".pnpm");
    if (existsSync(pnpm)) {
      for (const d of readdirSync(pnpm).filter((n) => n.startsWith("sharp@"))) {
        try { return req(join(pnpm, d, "node_modules", "sharp")); } catch { /* next */ }
      }
    }
  }
  throw new Error("sharp not found (install it or run pnpm install at the repo root)");
}

/** Pixel equality where RGB under alpha 0 is irrelevant (WebP may store anything there). */
export function samePixels(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i + 3] !== b[i + 3]) return false;
    if (a[i + 3] === 0) continue;
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) return false;
  }
  return true;
}

async function raw(sharp, input) {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

/** Take the top-left pixel of every 4x4 block (no resampling, so no alpha maths). */
function pick(data, w, h) {
  const sw = w / SCALE, sh = h / SCALE;
  const out = Buffer.alloc(sw * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) data.copy(out, (y * sw + x) * 4, (y * SCALE * w + x * SCALE) * 4, (y * SCALE * w + x * SCALE) * 4 + 4);
  }
  return out;
}

/** Repeat every pixel 4x4. */
function expand(data, w, h) {
  const W = w * SCALE;
  const out = Buffer.alloc(W * h * SCALE * 4);
  for (let y = 0; y < h * SCALE; y++) {
    for (let x = 0; x < W; x++) data.copy(out, (y * W + x) * 4, (Math.floor(y / SCALE) * w + Math.floor(x / SCALE)) * 4, (Math.floor(y / SCALE) * w + Math.floor(x / SCALE)) * 4 + 4);
  }
  return out;
}

const encode = (sharp, small, w, h) =>
  sharp(small, { raw: { width: w, height: h, channels: 4 } }).webp({ lossless: true, effort: 6 }).toBuffer();

/** 1x buffer for a published sheet, or null when 4x nearest does not reproduce it. */
export async function makeOneX(sharp, publishedPath) {
  const pub = await raw(sharp, publishedPath);
  if (pub.w % SCALE || pub.h % SCALE) return null;
  const small = pick(pub.data, pub.w, pub.h);
  if (!samePixels(expand(small, pub.w / SCALE, pub.h / SCALE), pub.data)) return null;
  return encode(sharp, small, pub.w / SCALE, pub.h / SCALE);
}

/** True when `oneXPath` upscaled 4x nearest equals the published sheet pixels. */
export async function isExact(sharp, publishedPath, oneXPath) {
  const pub = await raw(sharp, publishedPath);
  const one = await raw(sharp, oneXPath);
  if (one.w * SCALE !== pub.w || one.h * SCALE !== pub.h) return false;
  return samePixels(expand(one.data, one.w, one.h), pub.data);
}

async function main() {
  const sharp = loadSharp();
  for (const id of readdirSync(PETS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
    const pub = join(PETS_DIR, id, "spritesheet.webp");
    if (!existsSync(pub)) continue;
    const out = join(PETS_DIR, id, ONE_X);
    const buf = await makeOneX(sharp, pub);
    if (!buf) {
      rmSync(out, { force: true });
      console.log(`${id}: not exact 4x nearest art, no 1x copy (app keeps the export)`);
      continue;
    }
    writeFileSync(out, buf);
    if (!(await isExact(sharp, pub, out))) throw new Error(`${id}: 1x copy does not reproduce the export`);
    console.log(`${id}: ${ONE_X} written (${buf.length} B), exact`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
