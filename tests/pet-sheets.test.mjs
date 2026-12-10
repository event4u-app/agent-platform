// The pet sheets Agent Nexus ships (road-to-boards-that-show-what-the-run-recorded 1.4, AC-9):
// the app draws a 1x copy (48x52 frames), the 192x208 export stays the published pack contract.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PETS = join(ROOT, "apps", "agent-nexus", "gui", "public", "pets");
const SCRIPT = join(ROOT, "apps", "agent-nexus", "scripts", "pets", "sheet-1x.mjs");
const FRAME = [192, 208];
const ONE_X = [48, 52];
// The pack contract's rows (gui/public/pets/README.md): frames per row.
const ROW_FRAMES = [6, 8, 8, 4, 5, 8, 6, 6, 6];
const SIZE_FACTORS = [0.35, 0.5, 1];

// sha256 of the published sheets. A deliberate art change updates these on purpose.
const PUBLISHED_SHA256 = {
  "agent-config-warden": "36e7c4fc22d6c8e65aed50c0822684948abc6606465b6228e766673562032c38",
  "agent-switch-scout": "db533bcea1dbbd1509db04930902bed81577ffdf4113757ac3d8faa0ae608cd6",
  "agent-switch": "86f24df7effe0e57e14f0d37d13da9821c04729c9ada8296396638e66eee54f4",
  "dev-bot": "e9856b3f82fde4ef989466e6fdb5adfe3b55e46f2f44a44304a5916ab42f519d",
  "event4u-bard": "6bb9351ae7a45be57014afba8a4c48b1127f1f773b9baa72020d44829371a53f",
  "event4u-raver": "0bdac072296eb8da82973b6db69ae1fcd0aa6d48a511b32d2f5134b136dc267e",
  "event4u-stage-crew": "e81958069a0c93faff7dffa29b5a38b22c065d348d4bf8faa3951a4a7886883e",
  "the-ceo": "53e93cfb7640afddc357511a61447cfbba8b694cfd6fb70831afe33c72de5253",
};
const PET_IDS = readdirSync(PETS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

/** Pixel size from a WebP header (VP8L, VP8X or VP8), no decoding. */
function webpSize(file) {
  const b = readFileSync(file);
  assert.equal(b.toString("ascii", 0, 4), "RIFF");
  assert.equal(b.toString("ascii", 8, 12), "WEBP");
  const kind = b.toString("ascii", 12, 16);
  if (kind === "VP8L") {
    const v = b.readUInt32LE(21);
    return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1];
  }
  if (kind === "VP8X") return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}

test("every shipped pet has a 1x copy that decodes to at most 0.75 MB", () => {
  assert.deepEqual(PET_IDS, Object.keys(PUBLISHED_SHA256).sort());
  for (const id of PET_IDS) {
    const file = join(PETS, id, "spritesheet-1x.webp");
    assert.ok(existsSync(file), id);
    const [w, h] = webpSize(file);
    assert.deepEqual([w, h], [ONE_X[0] * 8, ONE_X[1] * 9], id);
    assert.ok(w * h * 4 <= 0.75 * 1024 * 1024, id);
  }
});

test("the published 192x208 export stays byte-identical", () => {
  for (const id of PET_IDS) {
    const file = join(PETS, id, "spritesheet.webp");
    assert.deepEqual(webpSize(file), [FRAME[0] * 8, FRAME[1] * 9], id);
    assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), PUBLISHED_SHA256[id], id);
  }
});

const mod = await import(pathToFileURL(SCRIPT).href).catch(() => null);
let sharp = null;
try {
  sharp = mod?.loadSharp() ?? null;
} catch {
  sharp = null;
}

test("each 1x copy upscaled 4x nearest equals the published sheet", { skip: !sharp && "sharp not installed" }, async () => {
  for (const id of PET_IDS) assert.equal(await mod.isExact(sharp, join(PETS, id, "spritesheet.webp"), join(PETS, id, "spritesheet-1x.webp")), true, id);
});

test("the nine reactions show identical pixels at the three sizes (first and last frame)", { skip: !sharp && "sharp not installed", timeout: 120_000 }, async () => {
  const raw = async (p) => {
    const r = await sharp(p).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { d: r.data, w: r.info.width };
  };
  // Nearest sampling the way a pixelated background draws: displayed pixel centre → source pixel.
  // RGB under alpha 0 is invisible and not compared.
  const sample = (img, [fw, fh], col, row, f) => {
    const dispW = Math.round(FRAME[0] * f);
    const dispH = Math.round(FRAME[1] * f);
    const out = [];
    for (let y = 0; y < dispH; y++)
      for (let x = 0; x < dispW; x++) {
        const sx = col * fw + Math.floor(((x + 0.5) / (FRAME[0] * f)) * fw);
        const sy = row * fh + Math.floor(((y + 0.5) / (FRAME[1] * f)) * fh);
        const o = (sy * img.w + sx) * 4;
        const a = img.d[o + 3];
        out.push(a === 0 ? 0 : (img.d[o] << 24) ^ (img.d[o + 1] << 16) ^ (img.d[o + 2] << 8) ^ a);
      }
    return out;
  };
  for (const id of PET_IDS) {
    const pub = await raw(join(PETS, id, "spritesheet.webp"));
    const one = await raw(join(PETS, id, "spritesheet-1x.webp"));
    for (const f of SIZE_FACTORS)
      ROW_FRAMES.forEach((frames, row) => {
        for (const col of [0, frames - 1]) assert.deepEqual(sample(one, ONE_X, col, row, f), sample(pub, FRAME, col, row, f), `${id} ${f} row ${row} col ${col}`);
      });
  }
});
