#!/usr/bin/env node
// Spike 0.11 of road-to-one-bar-for-launch-copy-drop-and-shot: on-device text
// recognition from the shell, time per image, and whether the recognized text
// carries a token-shaped string far enough that the clip guard fires.
//
// scripts/ocr-probe.swift is compiled once into a temp folder (timed), draws its own
// synthetic images (fake tokens, nothing from the person's screen), and runs Vision
// VNRecognizeTextRequest. Per image and per level/correction this measures:
//   cold   first recognition in a fresh process (wall time and in-process time)
//   warm   WARM_RUNS repeated recognitions in one process (first one dropped)
//   spawn  the compiled helper started with no work (process cost alone)
//   interp `swift ocr-probe.swift ...` interpreted, once (startup cost)
// The recognized text then goes through checkTexts (the clip guard) from the built dist.
// Prints numbers only, plus the per-image guard verdict. macOS only.
//
//   npm run build && node scripts/measure-ocr.mjs [--warm 10] [--cold 3] [--no-interp]

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SWIFT_SRC = path.join(ROOT, "scripts", "ocr-probe.swift");
/** The run options; a run count is a positive whole number (an empty run list would crash the stats). Exported for tests. */
export function parseOptions(argv) {
  const opt = (name, dflt) => {
    const i = argv.indexOf(name);
    if (i < 0) return dflt;
    const v = argv[i + 1];
    if (v === undefined || !/^[1-9][0-9]{0,5}$/.test(v)) throw new Error(`${name} takes a positive whole number, got ${JSON.stringify(v ?? null)}`);
    return Number(v);
  };
  return { warm: opt("--warm", 10), cold: opt("--cold", 3), interp: !argv.includes("--no-interp") };
}

async function main() {
  let opts;
  try {
    opts = parseOptions(process.argv.slice(2));
  } catch (e) {
    console.error(`measure-ocr: ${e.message}`);
    process.exit(2);
  }
  const { warm: WARM, cold: COLD, interp: INTERP } = opts;

  if (process.platform !== "darwin") {
    console.log("measure-ocr: Vision exists on macOS only; nothing measured on " + process.platform);
    process.exit(0);
  }

  const guardMod = await import(pathToFileURL(path.join(ROOT, "dist", "vendor", "secret-guard", "index.js")).href);
  const clipGuard = await import(pathToFileURL(path.join(ROOT, "dist", "clips", "guard.js")).href);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-ocr-"));
  const bin = path.join(dir, "ocr-probe");
  const ms = (t0) => Number(process.hrtime.bigint() - t0) / 1e6;
  const stats = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const at = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    return `median ${at(0.5).toFixed(0)} · p90 ${at(0.9).toFixed(0)} · max ${s[s.length - 1].toFixed(0)} ms (n=${s.length})`;
  };
  const run = (cmd, args) => {
    const t0 = process.hrtime.bigint();
    const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { wall: ms(t0), status: r.status, out: r.stdout, err: r.stderr };
  };

  // Smallest Hamming distance of `token` against any same-length window of `text`;
  // returns the differing characters as "expected->seen" pairs.
  const confusions = (token, text) => {
    let best = null;
    for (let i = 0; i + token.length <= text.length; i++) {
      const w = text.slice(i, i + token.length);
      const diff = [];
      for (let k = 0; k < token.length; k++) if (w[k] !== token[k]) diff.push(`${token[k]}->${w[k]}`);
      if (!best || diff.length < best.length) best = diff;
      if (best.length === 0) break;
    }
    return best;
  };

  try {
    const load = os.loadavg();
    console.log(`## On-device OCR from the shell (spike 0.11)\n`);
    console.log(`${process.platform}/${process.arch} · ${os.cpus()[0]?.model} · ${os.cpus().length} cores · macOS ${os.release()} · node ${process.versions.node}`);
    console.log(`load average before: ${load.map((x) => x.toFixed(1)).join(" ")}\n`);

    const c = run("swiftc", ["-O", SWIFT_SRC, "-o", bin]);
    if (c.status !== 0) throw new Error("swiftc failed: " + c.err);
    console.log(`swiftc -O compile (once): ${(c.wall / 1000).toFixed(1)} s`);
    const g = run(bin, ["gen", dir]);
    if (g.status !== 0) throw new Error("gen failed: " + g.err);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).images;

    const spawn = Array.from({ length: 10 }, () => run(bin, []).wall);
    console.log(`spawn of the compiled helper, no work: ${stats(spawn)}\n`);

    const configs = [
      ["fast", "off"],
      ["fast", "on"],
      ["accurate", "off"],
      ["accurate", "on"],
    ];
    const probe = (file, level, corr, runs) => {
      const r = run(bin, ["ocr", path.join(dir, file), "--level", level, "--correct", corr, "--runs", String(runs)]);
      if (r.status !== 0) throw new Error(`ocr ${file} failed: ${r.err}`);
      return { wall: r.wall, ...JSON.parse(r.out) };
    };

    const verdicts = [];
    console.log("### Time per image (ms)\n");
    console.log("| image | level | corr | cold wall | cold in-proc | warm (in one process) |");
    console.log("|---|---|---|---|---|---|");
    for (const img of manifest) {
      for (const [level, corr] of configs) {
        const colds = Array.from({ length: COLD }, () => probe(img.file, level, corr, 1));
        const warm = probe(img.file, level, corr, WARM + 1);
        const w = warm.recognizeMs.slice(1);
        console.log(
          `| ${img.file} | ${level} | ${corr} | ${stats(colds.map((x) => x.wall))} | ${stats(colds.map((x) => x.recognizeMs[0]))} | ${stats(w)} |`,
        );
        const text = warm.text;
        const flat = text.replace(/\s+/g, "");
        const tokens = img.tokens.map((t) => {
          const exact = text.includes(t);
          return { t, exact, flat: flat.includes(t), conf: exact ? [] : confusions(t, flat) };
        });
        const check = clipGuard.checkTexts(guardMod.guardWrite, [text]);
        const categories = check.ok ? [] : check.categories;
        // The guard also fires on noise (high-entropy-string); "kind hit" counts only the kind a token's own shape names.
        const kindOf = (t) => (t.startsWith("ghp_") ? "github-pat" : "aws-access-key");
        const kindHits = tokens.filter((x) => categories.includes(kindOf(x.t))).length;
        verdicts.push({ img: img.file, level, corr, tokens, fired: !check.ok, categories, kindHits });
      }
    }

    console.log("\n### Recognition and clip guard (one run per cell)\n");
    console.log("| image | level | corr | tokens exact | tokens mismatched chars | guard fired | categories | own-kind hits |");
    console.log("|---|---|---|---|---|---|---|---|");
    for (const v of verdicts) {
      const ex = v.tokens.length ? `${v.tokens.filter((x) => x.exact).length}/${v.tokens.length}` : "n/a (no token drawn)";
      const mis = v.tokens.filter((x) => !x.exact).map((x) => `[${(x.conf ?? []).join(" ") || "?"}]`).join(" ") || "-";
      console.log(`| ${v.img} | ${v.level} | ${v.corr} | ${ex} | ${mis} | ${v.fired ? "YES" : "no"} | ${v.categories.join(",") || "-"} | ${v.tokens.length ? `${v.kindHits}/${v.tokens.length}` : "-"} |`);
    }

    const drawn = verdicts.filter((v) => v.tokens.length);
    const pct = (n) => `${((100 * n) / drawn.length).toFixed(0)}%`;
    console.log(`\nguard fired on ${drawn.filter((v) => v.fired).length}/${drawn.length} token-bearing cells (${pct(drawn.filter((v) => v.fired).length)}); false fires on the no-text image: ${verdicts.filter((v) => !v.tokens.length && v.fired).length}/${verdicts.filter((v) => !v.tokens.length).length}`);
    for (const [level, corr] of configs) {
      const cells = drawn.filter((v) => v.level === level && v.corr === corr);
      const t = cells.flatMap((v) => v.tokens);
      console.log(`  ${level}/${corr}: tokens exact ${t.filter((x) => x.exact).length}/${t.length}, guard fired ${cells.filter((v) => v.fired).length}/${cells.length}, own-kind hits ${t.length ? cells.reduce((a, v) => a + v.kindHits, 0) : 0}/${t.length}`);
    }

    if (INTERP) {
      console.log("\n### Interpreted: swift ocr-probe.swift ... (once)\n");
      const r = run("swift", [SWIFT_SRC, "ocr", path.join(dir, "crop-400x120.png"), "--level", "fast", "--correct", "off"]);
      const inproc = r.status === 0 ? JSON.parse(r.out).recognizeMs[0] : NaN;
      console.log(`wall ${(r.wall / 1000).toFixed(1)} s (recognition itself ${inproc.toFixed(0)} ms)`);
    }
    console.log(`\nload average after: ${os.loadavg().map((x) => x.toFixed(1)).join(" ")}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
