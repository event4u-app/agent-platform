// Text recognition for pictures, the host side (clips contract § "Text in pictures"; roadmap step
// 7.5, spike 0.11). src/clips/ gets it as a plain function through clips-host.ts. On macOS a
// precompiled helper (scripts/nexus-ocr.swift, built at release, never compiled here) reads the
// picture from stdin with Vision and prints the lines as one JSON line. Anywhere else, with no
// helper, or when it fails, times out or says too much, the answer is null: "not checked".
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { MAX_OCR_LINE, MAX_OCR_LINES } from "./clips/guard.js";
import type { Recognizer } from "./clips/store.js";

/** An absolute path to the helper, or `off` for none. Unset: `nexus-ocr` beside this file in dist/ (the package ships dist/). */
export const OCR_HELPER_ENV = "AGENT_NEXUS_OCR_HELPER";
/** A first call in a fresh process measured 0.3 to 4 s on a loaded machine (spike 0.11); past this it is "not checked". */
export const OCR_TIMEOUT_MS = 20_000;
/** More output than this is a broken or hostile helper: "not checked". */
export const OCR_OUTPUT_CAP = 1 << 20;

export interface OcrHostOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Where the helper sits when the env does not name one. */
  bundled?: string;
  timeoutMs?: number;
}

/** `dist/nexus-ocr`, beside the compiled dist/clips-ocr.js; a release build puts the helper there. */
export const bundledHelper = (): string => path.join(path.dirname(fileURLToPath(import.meta.url)), "nexus-ocr");

/** The helper to run: an absolute path to an executable regular file, or null. Never searched on PATH. */
export function ocrHelperPath(o: OcrHostOptions = {}): string | null {
  if ((o.platform ?? process.platform) !== "darwin") return null;
  const named = (o.env ?? process.env)[OCR_HELPER_ENV];
  if (named === "off") return null;
  const file = named ? named : (o.bundled ?? bundledHelper());
  if (!path.isAbsolute(file)) return null;
  try {
    if (!fs.statSync(file).isFile()) return null;
    fs.accessSync(file, fs.constants.X_OK);
    return file;
  } catch {
    return null;
  }
}

/**
 * The helper's answer: the last line `{"v":1,"lines":[...strings]}`. More lines or a longer line than the guard
 * checks is null, never cut to fit: a token past the cut would pass as checked. Anything else is null too.
 */
export function parseOcrOutput(stdout: string): string[] | null {
  const last = stdout.split(/\r?\n/).filter((l) => l.trim()).at(-1);
  if (!last) return null;
  let j: unknown;
  try {
    j = JSON.parse(last);
  } catch {
    return null;
  }
  const o = j as { v?: unknown; lines?: unknown };
  if (!o || typeof o !== "object" || o.v !== 1 || !Array.isArray(o.lines) || o.lines.length > MAX_OCR_LINES) return null;
  if (!o.lines.every((l) => typeof l === "string" && l.length <= MAX_OCR_LINE)) return null;
  return [...(o.lines as string[])];
}

/**
 * The recognizer for this machine, or null when there is none. The picture goes to the helper on stdin,
 * so it never lands in a temp file; no shell, a fixed argument, a small environment, a hard timeout
 * (SIGKILL) and an output cap. The helper is looked up on every call: one removed meanwhile is null.
 */
export function hostRecognizer(o: OcrHostOptions = {}): Recognizer | null {
  if (!ocrHelperPath(o)) return null;
  return (bytes) => {
    const helper = ocrHelperPath(o);
    if (!helper) return null;
    const r = spawnSync(helper, ["recognize"], {
      input: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      timeout: o.timeoutMs ?? OCR_TIMEOUT_MS,
      killSignal: "SIGKILL",
      maxBuffer: OCR_OUTPUT_CAP,
      windowsHide: true,
      env: { PATH: "/usr/bin:/bin", HOME: (o.env ?? process.env).HOME ?? os.homedir(), TMPDIR: os.tmpdir() },
    });
    if (r.error || r.status !== 0 || r.signal) return null;
    return parseOcrOutput(r.stdout.toString("utf8"));
  };
}
