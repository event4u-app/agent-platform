/**
 * Find in folder / repository / project (road-to-a-project-tree-that-keeps-its-references 1.4):
 * by file name, literal text or a regular expression, across the roots the caller
 * names. No index is kept: each search walks the roots once, bounded by a hit
 * limit and a deadline, and counts what it left out. Ignored, vendor and generated
 * folders are skipped unless asked for; secret files (./paths.ts isSecretName) are
 * never scanned nor returned, and a hit line that holds a credential is masked.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";

import { scanText } from "../vendor/secret-guard/index.js";
import { FileRefused, holdsCheckout, isInside, isSecretName, relOf, resolveIn } from "./paths.js";
import { gitEnv, looksText, openRead } from "./read.js";

export type SearchMode = "name" | "text" | "regex";

/** Folders a search skips unless `includeIgnored`: dependencies, build output, caches. */
export const SKIPPED_DIRS = new Set([
  "node_modules", "vendor", "dist", "dist-test", "build", "out", "target", "coverage", ".next", ".nuxt", ".turbo",
  ".cache", ".parcel-cache", ".svelte-kit", ".venv", "venv", "__pycache__", ".gradle", ".idea", ".worktrees",
]);

export interface Hit {
  root: string;
  path: string;
  /** 1-based; absent for a name hit. */
  line?: number;
  column?: number;
  /** The line, cut to 400 characters; a credential in it is masked. */
  preview?: string;
}

export interface SearchResult {
  schema: 1;
  mode: SearchMode;
  query: string;
  hits: Hit[];
  /** Matches found but not returned (the limit). A lower bound when `complete` is false. */
  truncated: number;
  /** Every file was looked at before the deadline. */
  complete: boolean;
  timedOut: boolean;
  scannedFiles: number;
  skipped: { secret: number; binary: number; large: number; dirs: number };
}

export interface SearchOptions {
  mode?: SearchMode;
  /** Below each root; "" is the whole root. */
  path?: string;
  includeIgnored?: boolean;
  caseSensitive?: boolean;
  limit?: number;
  /** Stop looking after this many ms; what was found stays, `complete` turns false. */
  deadlineMs?: number;
  /** Hits per file, for text and regex. */
  perFile?: number;
  now?: () => number;
}

export const SEARCH_LIMIT = 500;
export const SEARCH_LIMIT_MAX = 5000;
export const SEARCH_DEADLINE_MS = 10_000;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LINE = 4096;

/** The files under `dir`, relative to `root`, from git when it can answer (respects .gitignore), else a walk. Also find usages' listing (./refs.ts). */
export function candidates(root: string, dir: string, includeIgnored: boolean, skipped: SearchResult["skipped"], stop: () => boolean, leftMs: () => number): Iterable<string> {
  if (!includeIgnored) {
    const env = gitEnv();
    const top = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: Math.min(3000, leftMs()), env });
    const r = top.status === 0 ? spawnSync("git", ["--no-optional-locks", "-C", dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--full-name", "--", "."], { encoding: "utf8", timeout: Math.min(10_000, leftMs()), maxBuffer: 256 * 1024 * 1024, env }) : top;
    if (r.status === 0 && top.status === 0) {
      let topReal: string;
      try {
        topReal = fs.realpathSync.native(top.stdout.trim());
      } catch {
        topReal = top.stdout.trim();
      }
      return (function* () {
        for (const f of r.stdout.split("\0")) {
          if (!f) continue;
          const abs = path.join(topReal, ...f.split("/"));
          const rel = relOf(root, abs);
          if (rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) continue;
          if (rel.split("/").some((s) => SKIPPED_DIRS.has(s))) {
            skipped.dirs++;
            continue;
          }
          yield rel;
        }
      })();
    }
  }
  return walk(root, dir, includeIgnored, skipped, stop);
}

function* walk(root: string, dir: string, includeIgnored: boolean, skipped: SearchResult["skipped"], stop: () => boolean): Generator<string> {
  const stack = [dir];
  while (stack.length) {
    if (stop()) return;
    const d = stack.pop()!;
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    names.sort((a, b) => (a.name < b.name ? 1 : -1));
    for (const e of names) {
      if (e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if ((!includeIgnored && SKIPPED_DIRS.has(e.name)) || holdsCheckout(p)) {
          skipped.dirs++;
          continue;
        }
        stack.push(p);
      } else if (e.isFile()) {
        yield relOf(root, p);
      }
      // links are not followed: a link out of the root would leak (A1)
    }
  }
}

/** Which lines match, as [line index, column] pairs, at most `cap` of them plus a count of the rest. */
type LineScan = (lines: readonly string[], cap: number, leftMs: number) => { hits: [number, number][]; more: number };

function scannerFor(mode: SearchMode, query: string, caseSensitive: boolean): { name: (s: string) => boolean; lines: LineScan } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const name = (s: string) => {
    const low = s.toLowerCase();
    return words.length > 0 && words.every((w) => low.includes(w));
  };
  if (mode === "regex") {
    try {
      new RegExp(query, caseSensitive ? "u" : "iu");
    } catch (e) {
      throw new FileRefused("bad-regex", `not a regular expression: ${(e as Error).message}`);
    }
    // A regular expression runs inside a vm context with a timeout, so a catastrophic
    // pattern stops at the deadline instead of blocking past it (V8 interrupts the match).
    const ctx = vm.createContext({ SRC: query, FLAGS: caseSensitive ? "u" : "iu", lines: [] as readonly string[], cap: 0, out: null as unknown });
    vm.runInContext("var scan = function () { var re = new RegExp(SRC, FLAGS); var hits = []; var more = 0; for (var i = 0; i < lines.length; i++) { var c = lines[i].search(re); if (c < 0) continue; if (hits.length < cap) hits.push([i, c]); else more++; } return { hits: hits, more: more }; };", ctx);
    const script = new vm.Script("out = scan();");
    return {
      name,
      lines: (lines, cap, leftMs) => {
        ctx.lines = lines;
        ctx.cap = cap;
        script.runInContext(ctx, { timeout: Math.max(1, Math.floor(leftMs)) });
        const o = ctx.out as { hits: [number, number][]; more: number };
        return { hits: o.hits.map((h) => [h[0], h[1]] as [number, number]), more: o.more };
      },
    };
  }
  const q = caseSensitive ? query : query.toLowerCase();
  return {
    name,
    lines: (lines, cap) => {
      const hits: [number, number][] = [];
      let more = 0;
      for (let i = 0; i < lines.length; i++) {
        const c = (caseSensitive ? lines[i] : lines[i].toLowerCase()).indexOf(q);
        if (c < 0) continue;
        if (hits.length < cap) hits.push([i, c]);
        else more++;
      }
      return { hits, more };
    },
  };
}

/** A hit line for the reply: masked when the whole line holds a credential (scanned before it is cut), else cut to 400 characters. Pure. */
export function previewOf(line: string, rel: string): string {
  if (scanText(line, { path: rel }).length > 0) return "[a credential on this line is not shown]";
  return line.length > 400 ? `${line.slice(0, 400)}…` : line;
}

/** Search `roots` (real paths). */
export function search(roots: readonly string[], query: string, opts: SearchOptions = {}): SearchResult {
  const mode = opts.mode ?? "text";
  if (!query) throw new FileRefused("bad-path", "a search needs a query");
  const now = opts.now ?? Date.now;
  const deadline = now() + Math.max(1, opts.deadlineMs ?? SEARCH_DEADLINE_MS);
  const limit = Math.max(1, Math.min(opts.limit ?? SEARCH_LIMIT, SEARCH_LIMIT_MAX));
  const perFile = Math.max(1, opts.perFile ?? 20);
  const scan = scannerFor(mode, query, !!opts.caseSensitive);
  const out: SearchResult = { schema: 1, mode, query, hits: [], truncated: 0, complete: true, timedOut: false, scannedFiles: 0, skipped: { secret: 0, binary: 0, large: 0, dirs: 0 } };
  const leftMs = () => Math.max(1, deadline - now());
  const realDirs = new Map<string, boolean>();
  const stop = () => {
    if (now() > deadline) {
      out.timedOut = true;
      out.complete = false;
      return true;
    }
    return false;
  };
  const add = (h: Hit) => {
    if (out.hits.length < limit) out.hits.push(h);
    else out.truncated++;
  };
  for (const root of roots) {
    const start = resolveIn(root, opts.path ?? "", { allowRoot: true, mustExist: true });
    if (!fs.statSync(start.real).isDirectory()) throw new FileRefused("not-dir", `${start.rel || "."} is not a folder`);
    const files = candidates(root, start.real, !!opts.includeIgnored, out.skipped, stop, leftMs);
    for (const rel of files) {
      if (stop()) break;
      const name = rel.slice(rel.lastIndexOf("/") + 1);
      if (isSecretName(name)) {
        out.skipped.secret++;
        continue;
      }
      const abs = path.join(root, ...rel.split("/"));
      // A folder on the way that is a link now (git lists from its index, a walk raced) is not followed (A1).
      if (!dirIsReal(realDirs, root, path.dirname(abs))) continue;
      if (mode === "name") {
        out.scannedFiles++;
        if (scan.name(rel)) add({ root, path: rel });
        continue;
      }
      let h: ReturnType<typeof openRead>;
      try {
        h = openRead(abs, MAX_FILE_BYTES + 1);
      } catch {
        continue; // not a regular file, a link, gone
      }
      if (h.size > MAX_FILE_BYTES || h.buf.length > MAX_FILE_BYTES) {
        out.skipped.large++;
        continue;
      }
      if (!looksText(h.buf.subarray(0, 8192), h.buf.length > 8192)) {
        out.skipped.binary++;
        continue;
      }
      out.scannedFiles++;
      const lines = h.buf.toString("utf8").split(/\r\n|\r|\n/).map((l) => (l.length > MAX_LINE ? l.slice(0, MAX_LINE) : l));
      let found: { hits: [number, number][]; more: number };
      try {
        found = scan.lines(lines, perFile, leftMs());
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
          out.timedOut = true;
          out.complete = false;
          break;
        }
        throw e;
      }
      out.truncated += found.more;
      for (const [i, col] of found.hits) add({ root, path: rel, line: i + 1, column: col + 1, preview: previewOf(lines[i], rel) });
    }
    if (out.timedOut) break;
  }
  return out;
}

/** `dir` resolves to itself (no link on the way) and stays inside `root`. Cached for one search. */
export function dirIsReal(realDirs: Map<string, boolean>, root: string, dir: string): boolean {
  const k = `${root}\0${dir}`;
  let ok = realDirs.get(k);
  if (ok === undefined) {
    try {
      ok = fs.realpathSync.native(dir) === dir && isInside(root, dir);
    } catch {
      ok = false;
    }
    realDirs.set(k, ok);
  }
  return ok;
}
