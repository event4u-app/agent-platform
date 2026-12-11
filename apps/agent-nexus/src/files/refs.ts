/**
 * Find usages (road-to-a-project-tree-that-keeps-its-references 3.1) and what safe delete
 * shows before the trash (3.2): the built-in text-and-manifest engine of R8. No model, no
 * index, no write: each call lists the roots once (the same listing as search — .gitignore
 * respected, vendor and build folders skipped, links not followed), reads each text file
 * once, bounded by a deadline and a limit, and says what it could not resolve.
 *
 * Classes: `exact` is proven by the language's own rules (PSR-4 + PHP name resolution, an
 * import specifier that resolves to the target); `persisted` lives in data (a morph map);
 * `loose` is a candidate (a class name in a string or doc, a path in any text, an import of
 * a barrel); `unresolved` names what was not looked at or cannot be decided statically.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { FileRefused, isInside, isSecretName, relOf, resolveIn } from "./paths.js";
import { looksText, openRead } from "./read.js";
import { candidates, dirIsReal, MAX_FILE_BYTES, previewOf, type SearchResult } from "./search.js";
import { fqcnText, phpDeclarations, psr4Of, scanPhp } from "./refs-php.js";
import { parseJsonc, pathsMatches, probes, SCRIPT_FILE, specifiersOf, TS_SOURCE, type Spec } from "./refs-ts.js";
import type { Ref, RefClass, UsagesResult } from "./refs-types.js";

export const USAGES_LIMIT = 2000;
export const USAGES_LIMIT_MAX = 10_000;
export const USAGES_DEADLINE_MS = 20_000;
/** Files of a folder target taken as targets; the rest is reported as `limit`. */
export const TARGET_FILES_MAX = 1000;
const MAX_LINE = 4096;
const COMPOSER_DEPTH = 3;

export interface UsagesOptions {
  /** Refs returned (default 2000, max 10000); the rest is counted in `truncated`. */
  limit?: number;
  /** Stop looking after this many ms (default 20 s); what was found stays, `complete` turns false. */
  deadlineMs?: number;
  now?: () => number;
  /** Roots the caller could not open (a project member that is gone): reported, never searched. */
  unreadable?: { root: string; reason: string }[];
  maxTargetFiles?: number;
  /** Test seam: called with each file's path just before it is opened. */
  beforeRead?: (abs: string) => void;
  /** Test seam: `held` is set to the most refs held at once during the scan. */
  stats?: { held: number };
  /** Filled with the target files searched for (below the first root), for the move preview (./move-plan.ts). */
  targets?: string[];
}

interface FileRec {
  root: string;
  rel: string;
  abs: string;
  /** Where its content is read when that is not `abs` (a target reached through a link). */
  read?: string;
}

interface TsConfig {
  dir: string;
  baseUrl: string | null;
  paths: { pattern: string; subs: string[] }[] | null;
  pathsBase: string | null;
}

interface ImportRec {
  root: string;
  rel: string;
  line: number;
  column: number;
  preview: string;
  spec: Spec;
  resolved: string;
}

/**
 * Up to `n` bytes of `abs`, a file below `root`, never through a link: a credentials name is
 * refused before anything is opened; the open does not follow a last-component link; after
 * the open the folder must still resolve to itself inside the root and the path must still
 * name the very file that was opened — a folder swapped for a link between the listing and
 * the read (or swapped and back) is caught by the file's identity, not by a cached check.
 */
export function confinedRead(root: string, abs: string, n: number, before?: (abs: string) => void): ReturnType<typeof openRead> {
  if (isSecretName(path.basename(abs))) throw new FileRefused("secret", `${relOf(root, abs)} holds credentials and is never read`);
  before?.(abs);
  const h = openRead(abs, n);
  const dir = path.dirname(abs);
  let same = false;
  try {
    const l = fs.lstatSync(abs);
    same = isInside(root, dir) && fs.realpathSync.native(dir) === dir && l.dev === h.dev && l.ino === h.ino;
  } catch {
    same = false;
  }
  if (!same) throw new FileRefused("outside", `${relOf(root, abs)} turned into a link, or a folder above it did, while it was read`);
  return h;
}

/** A text field that carries file content (`text`, `reason`): masked when it holds a credential, else cut to 400 characters. */
const clean = (s: string, rel: string) => previewOf(s, rel);

/** The refs of one class: every one counted, at most about twice the limit held (then sorted and cut back to the limit). */
class Bucket {
  items: Ref[] = [];
  total = 0;
  constructor(
    private readonly keep: number,
    private readonly order: (a: Ref, b: Ref) => number,
  ) {}
  add(r: Ref): void {
    this.total++;
    this.items.push(r);
    if (this.items.length >= this.keep * 2 + 32) this.trim();
  }
  trim(): Ref[] {
    this.items.sort(this.order);
    if (this.items.length > this.keep) this.items.length = this.keep;
    return this.items;
  }
}

const isPhp = (rel: string) => /\.php$/i.test(rel) && !/\.blade\.php$/i.test(rel);
const stripExt = (rel: string) => rel.replace(/(\.d)?\.[A-Za-z0-9]+$/, "");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function lineStarts(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) continue;
    if (c === 10 || c === 13) out.push(i + 1);
  }
  return out;
}

function posOf(starts: readonly number[], at: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: at - starts[lo] + 1 };
}

/** Where every file the roots hold resolves to, for "does this specifier land on a file?" without touching the disk again. */
class Known {
  readonly files = new Set<string>();
  has(p: string): boolean {
    return this.files.has(p);
  }
}

/** Search `roots` (real paths; the first holds `targetPath`) for what refers to the target file or folder. */
export function usages(roots: readonly string[], targetPath: string, opts: UsagesOptions = {}): UsagesResult {
  const now = opts.now ?? Date.now;
  const deadline = now() + Math.max(1, opts.deadlineMs ?? USAGES_DEADLINE_MS);
  const limit = Math.max(1, Math.min(opts.limit ?? USAGES_LIMIT, USAGES_LIMIT_MAX));
  const maxTargets = Math.max(1, opts.maxTargetFiles ?? TARGET_FILES_MAX);
  const leftMs = () => Math.max(1, deadline - now());
  const uniq: string[] = [];
  for (const r of roots) if (!uniq.includes(r)) uniq.push(r);
  const top = uniq[0];
  if (!top) throw new FileRefused("bad-root", "find usages needs a root");

  const res = resolveIn(top, targetPath, { mustExist: true });
  const realTarget = res.real;
  if (!isInside(top, realTarget)) throw new FileRefused("outside", `${res.rel} is outside its root`);
  // A link that leads to the root itself would make the whole checkout the target (R4: never a source or target).
  if (realTarget === top) throw new FileRefused("root", `${res.rel} leads to the checkout root, which is never a source or target`);
  // A link is searched under its own path: deleting or moving it breaks what names the link, not what names the file it leads to.
  const isLink = !!res.lst?.isSymbolicLink();
  const targetRel = isLink ? res.rel : relOf(top, realTarget);
  const targetAbs = isLink ? res.abs : realTarget;
  const isDir = fs.statSync(realTarget).isDirectory();

  const out: UsagesResult = {
    schema: 1,
    target: { root: top, path: targetRel, kind: isDir ? "dir" : "file", files: 0, fqcns: [] },
    roots: uniq.map((root) => ({ root, state: "searched" as const })),
    refs: [],
    unresolved: [],
    counts: { exact: 0, loose: 0, persisted: 0, unresolved: 0 },
    truncated: 0,
    complete: true,
    timedOut: false,
    scannedFiles: 0,
  };
  let atRoot = 0;
  const stop = () => {
    if (now() > deadline) {
      if (!out.timedOut) for (let k = atRoot; k < out.roots.length; k++) if (out.roots[k].state === "searched") out.roots[k].state = "partial";
      out.timedOut = true;
      out.complete = false;
      return true;
    }
    return false;
  };
  const skipped: SearchResult["skipped"] = { secret: 0, binary: 0, large: 0, dirs: 0 };

  // One listing per root; a file listed by an earlier root (a member inside another) belongs to that one.
  const known = new Known();
  const perRoot: FileRec[][] = [];
  const listFailed: { root: string; reason: string }[] = [];
  for (let r = 0; r < uniq.length; r++) {
    atRoot = r;
    const root = uniq[r];
    const realDirs = new Map<string, boolean>();
    const list: FileRec[] = [];
    perRoot.push(list);
    if (stop()) continue;
    try {
      for (const rel of candidates(root, root, false, skipped, stop, leftMs)) {
        if (stop()) break;
        const abs = path.join(root, ...rel.split("/"));
        if (known.has(abs) || !dirIsReal(realDirs, root, path.dirname(abs))) continue;
        known.files.add(abs);
        list.push({ root, rel, abs });
      }
    } catch (e) {
      out.roots[r] = { root, state: "unreadable", reason: (e as Error).message };
      listFailed.push({ root, reason: (e as Error).message });
    }
  }
  for (const u of opts.unreadable ?? []) out.roots.push({ root: u.root, state: "unreadable", reason: u.reason });

  const rank: Record<RefClass, number> = { exact: 0, persisted: 1, loose: 2, unresolved: 3 };
  const rootIdx = (r: string) => (r === "" ? -1 : out.roots.findIndex((x) => x.root === r));
  const order = (a: Ref, b: Ref) => rank[a.class] - rank[b.class] || rootIdx(a.root) - rootIdx(b.root) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0);
  const buckets: Record<RefClass, Bucket> = { exact: new Bucket(limit, order), persisted: new Bucket(limit, order), loose: new Bucket(limit, order), unresolved: new Bucket(limit, order) };
  /** Every ref goes through here: its content-carrying text is cleaned, then it is counted and (within the bound) held. */
  const put = (r: Ref) => {
    if (r.text !== undefined) r.text = clean(r.text, r.path);
    if (r.reason !== undefined) r.reason = clean(r.reason, r.path);
    buckets[r.class].add(r);
    if (opts.stats) opts.stats.held = Math.max(opts.stats.held, buckets.exact.items.length + buckets.persisted.items.length + buckets.loose.items.length + buckets.unresolved.items.length);
  };
  for (const u of [...listFailed, ...(opts.unreadable ?? [])]) put({ class: "unresolved", kind: "root-unreadable", root: u.root, path: "", needsEdit: false, reason: u.reason });

  // The target's files: the file, or every listed file below the folder (bounded). A link's files are read through it, named under it.
  let targetFiles: FileRec[];
  if (!isDir) targetFiles = [{ root: top, rel: targetRel, abs: targetAbs, read: realTarget }];
  else {
    const realRel = relOf(top, realTarget);
    targetFiles = perRoot[0]
      .filter((f) => f.rel.startsWith(`${realRel}/`))
      .map((f) => (isLink ? { root: top, rel: `${targetRel}${f.rel.slice(realRel.length)}`, abs: path.join(targetAbs, ...f.rel.slice(realRel.length + 1).split("/")), read: f.abs } : f));
  }
  if (targetFiles.length > maxTargets) {
    put({ class: "unresolved", kind: "limit", root: top, path: targetRel, needsEdit: false, reason: `the folder holds ${targetFiles.length} files; only the first ${maxTargets} were searched for` });
    targetFiles = targetFiles.slice(0, maxTargets);
  }
  for (const f of targetFiles) known.files.add(f.abs);
  out.target.files = targetFiles.length;
  opts.targets?.push(...targetFiles.map((f) => f.rel));
  const targetByAbs = new Map(targetFiles.map((f) => [f.abs, f.rel]));
  const inTarget = (f: FileRec) => f.root === top && (f.rel === targetRel || f.rel.startsWith(`${targetRel}/`));
  const readText = (root: string, abs: string): string | null => {
    try {
      const h = confinedRead(root, abs, MAX_FILE_BYTES + 1);
      return h.size > MAX_FILE_BYTES ? null : h.buf.toString("utf8");
    } catch {
      return null;
    }
  };

  // PHP: each target class's FQCN, its declaration first, else the PSR-4 mapping (composer.json at the root and up to 3 folders below).
  const psr4 = perRoot[0]
    .filter((f) => path.basename(f.rel) === "composer.json" && f.rel.split("/").length <= COMPOSER_DEPTH + 1)
    .flatMap((f) => psr4Of(readText(top, f.abs) ?? "").map((m) => ({ prefix: m.prefix, dir: path.resolve(path.dirname(f.abs), m.dir) })));
  const phpTargets = new Map<string, string>();
  for (const f of targetFiles) {
    const src = f.read ?? f.abs;
    if (!isPhp(f.rel) || isSecretName(path.basename(f.abs)) || isSecretName(path.basename(src))) continue;
    const decl = phpDeclarations(readText(top, src) ?? "");
    const fq = decl.length ? decl : fromPsr4(psr4, src);
    for (const c of fq) {
      if (!phpTargets.has(c.toLowerCase())) out.target.fqcns.push(c);
      phpTargets.set(c.toLowerCase(), f.rel);
    }
  }
  const phpSet = new Set(phpTargets.keys());
  const fqText = fqcnText(out.target.fqcns);
  // A file is only tokenized when it names a target's short name, the last segment of its namespace, or any
  // namespace prefix of it (`'App\\' . $name` builds a class name from the root namespace). Bounded by the segments.
  const needles = [
    ...new Set(
      out.target.fqcns.flatMap((f) => {
        const parts = f.toLowerCase().split("\\");
        return [...parts.slice(-2), ...parts.slice(0, -1).map((_, k) => `${parts.slice(0, k + 1).join("\\")}\\`)];
      }),
    ),
  ];

  // Path strings: the target's path below its root (with and without its extension when that still holds a "/").
  const variants = new Set<string>([targetRel]);
  if (!isDir && targetRel.includes("/") && stripExt(targetRel) !== targetRel) variants.add(stripExt(targetRel));
  const pathNeedle = [...variants].sort((a, b) => a.length - b.length)[0];
  // A line cut at MAX_LINE is searched past the cut for the target's name without extension (bounded like a path
  // segment) or a namespace part — one regex, one pass per cut line however many classes a folder holds. The window
  // starts `cutOverlap` characters before the cut so a name straddling it is seen.
  const cutTerms = [path.posix.basename(stripExt(targetRel)).toLowerCase(), ...needles].filter(Boolean);
  const cutOverlap = Math.max(0, ...cutTerms.map((t) => t.length - 1));
  const cutRe = new RegExp(`(?<![\\w-])${esc(cutTerms[0] ?? "")}(?![\\w-])${cutTerms.slice(1).map((t) => `|${esc(t)}`).join("")}`, "g");
  // A file's name as a whole string literal ("old_name.ts" in path.join(…)) or a whole config value (`id: old_name`
  // where code builds the path from it): only for a distinctive name (an `_`, `-` or `.`, a digit or an inner capital,
  // at least 4 characters), so `kind: post` never floods the result. Never exact; checked in the path-string pass.
  const stem = path.posix.basename(stripExt(targetRel));
  const nameNeedle = !isDir && stem.length >= 4 && /[_.\-]|\d|[a-z][A-Z]/.test(stem) ? stem : null;
  const nameAlt = nameNeedle ? [...new Set([path.posix.basename(targetRel), stem])].sort((a, b) => b.length - a.length).map(esc).join("|") : "";
  const nameRe = nameNeedle ? new RegExp(`(["'\`])(${nameAlt})\\1|[\\w"'\\]][ \\t]*[:=][ \\t]*(${nameAlt})[ \\t]*(?:[,#]|$)`, "g") : null;
  const pathRe = new RegExp(`(?<![\\w.-])(?:${[...variants].sort((a, b) => b.length - a.length).map(esc).join("|")})(?![\\w-]|\\.\\w)`, "g");

  const configs = new Map<string, TsConfig | null>();
  const configOf = (root: string, dir: string): TsConfig | null => {
    for (let d = dir; isInside(root, d); d = path.dirname(d)) {
      for (const name of ["tsconfig.json", "jsconfig.json"]) {
        const p = path.join(d, name);
        if (known.has(p)) return loadConfig(root, p, configs, known, readText);
      }
      if (d === root) break;
    }
    return null;
  };
  const resolveSpec = (root: string, importer: string, spec: string): string | null | "mapped-miss" => {
    const fromTs = TS_SOURCE.test(importer);
    const pick = (base: string) => probes(base, path.join, fromTs).find((p) => known.has(p)) ?? null;
    if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") return pick(path.resolve(path.dirname(importer), spec));
    if (spec.startsWith("/") || /^[a-z]+:/i.test(spec)) return null;
    const cfg = configOf(root, path.dirname(importer));
    if (!cfg) return null;
    if (cfg.paths && cfg.pathsBase) {
      const hits = pathsMatches(cfg.paths, spec);
      if (hits.length) {
        for (const s of hits[0].p.subs) {
          const r = pick(path.resolve(cfg.pathsBase, s.replace("*", hits[0].star)));
          if (r) return r;
        }
        return "mapped-miss";
      }
    }
    if (cfg.baseUrl) return pick(path.resolve(cfg.baseUrl, spec));
    return null;
  };

  // Imports that land on a target are exact at once; the others are kept (no ref) for the barrel pass below.
  const others: ImportRec[] = [];
  const barrels = new Map<string, { root: string; rel: string }>();
  const firmImportLines = new Set<string>();

  scan: for (let r = 0; r < uniq.length; r++) {
    atRoot = r;
    if (out.roots[r].state === "unreadable") continue;
    for (const f of perRoot[r]) {
      if (stop()) break scan;
      if (inTarget(f)) continue;
      const name = path.basename(f.abs);
      if (isSecretName(name)) {
        put({ class: "unresolved", kind: "file-skipped", root: f.root, path: f.rel, needsEdit: false, reason: "a credentials file is never read" });
        continue;
      }
      let h: ReturnType<typeof openRead>;
      try {
        h = confinedRead(f.root, f.abs, MAX_FILE_BYTES + 1, opts.beforeRead);
      } catch (e) {
        const moved = e instanceof FileRefused && e.code === "outside";
        put({ class: "unresolved", kind: "file-skipped", root: f.root, path: f.rel, needsEdit: false, reason: moved ? "it, or a folder above it, turned into a link while it was read; it was not looked at" : "it could not be read" });
        continue;
      }
      if (h.size > MAX_FILE_BYTES || h.buf.length > MAX_FILE_BYTES) {
        put({ class: "unresolved", kind: "file-skipped", root: f.root, path: f.rel, needsEdit: false, reason: "it is larger than 2 MiB and was not looked at" });
        continue;
      }
      if (!looksText(h.buf.subarray(0, 8192), h.buf.length > 8192)) continue;
      out.scannedFiles++;
      const text = h.buf.toString("utf8");
      const cut: { line: number; window: string }[] = [];
      const lines = text.split(/\r\n|\r|\n/).map((l, k) => {
        if (l.length <= MAX_LINE) return l;
        cut.push({ line: k + 1, window: l.slice(MAX_LINE - cutOverlap).toLowerCase() });
        return l.slice(0, MAX_LINE);
      });
      const preview = (line: number) => previewOf(lines[line - 1] ?? "", f.rel);
      const lowText = needles.length ? text.toLowerCase() : "";
      const mentions = needles.some((s) => lowText.includes(s));
      // This file's loose refs wait for its firm ones: a line holding an exact or persisted ref is not repeated as loose; one loose ref per line and kind (a file name: per occurrence).
      const firm = new Set<number>();
      const looseHere: Ref[] = [];
      const add = (ref: Ref) => {
        if (ref.class === "loose") return void looseHere.push(ref);
        if (ref.class !== "unresolved" && ref.line) firm.add(ref.line);
        put(ref);
      };

      if (phpSet.size && isPhp(f.rel) && mentions) {
        for (const hit of scanPhp(text, phpSet)) {
          add({ class: hit.cls, kind: hit.kind, root: f.root, path: f.rel, line: hit.line, column: hit.column, preview: preview(hit.line), text: hit.text, target: phpTargets.get(hit.fqcn), needsEdit: hit.needsEdit, ...(hit.reason ? { reason: hit.reason } : {}) });
        }
      } else if (fqText && !isPhp(f.rel) && mentions) {
        lines.forEach((l, k) => {
          for (const m of l.matchAll(fqText)) {
            const fq = m[0].replace(/\\\\/g, "\\").replace(/^\\/, "").toLowerCase();
            add({ class: "loose", kind: "php-class-string", root: f.root, path: f.rel, line: k + 1, column: m.index! + 1, preview: preview(k + 1), text: m[0], target: phpTargets.get(fq), needsEdit: false });
          }
        });
      }

      if (SCRIPT_FILE.test(f.rel)) {
        const starts = lineStarts(text);
        for (const s of specifiersOf(text)) {
          const pos = posOf(starts, s.at);
          if (s.dynamic) {
            if (!s.spec.startsWith(".")) continue;
            const prefix = path.join(path.dirname(f.abs), s.spec);
            const reach = [...targetByAbs.keys()].find((t) => t.startsWith(prefix));
            if (reach) add({ class: "unresolved", kind: "ts-unresolved-import", root: f.root, path: f.rel, ...pos, preview: preview(pos.line), text: s.spec, target: targetByAbs.get(reach), needsEdit: false, reason: "an import whose path is put together at run time; it may load the target" });
            continue;
          }
          const to = resolveSpec(f.root, f.abs, s.spec);
          if (typeof to === "string") {
            const t = targetByAbs.get(to);
            if (t !== undefined) {
              add({ class: "exact", kind: s.kind, root: f.root, path: f.rel, ...pos, preview: preview(pos.line), text: s.spec, target: t, needsEdit: true });
              firmImportLines.add(`${f.root}\0${f.rel}\0${pos.line}`);
              if (s.kind === "ts-reexport") barrels.set(f.abs, { root: f.root, rel: f.rel });
            } else if (s.kind !== "ts-reexport") others.push({ root: f.root, rel: f.rel, ...pos, preview: preview(pos.line), spec: s, resolved: to });
          } else if ((to === "mapped-miss" || s.spec.startsWith(".")) && !isDir) {
            const last = stripExt(s.spec.slice(s.spec.lastIndexOf("/") + 1));
            if (last && stripExt(path.basename(targetRel)) === last) add({ class: "unresolved", kind: "ts-unresolved-import", root: f.root, path: f.rel, ...pos, preview: preview(pos.line), text: s.spec, target: targetRel, needsEdit: false, reason: "the specifier resolves to no file that was looked at; it may mean the target" });
          }
        }
      }

      lines.forEach((l, k) => {
        if (nameRe && l.includes(nameNeedle!)) {
          // Every occurrence on the line: each is its own edit in the move preview.
          for (const m of l.matchAll(nameRe)) {
            const name = m[2] ?? m[3];
            add({ class: "loose", kind: "file-name", root: f.root, path: f.rel, line: k + 1, column: m.index + m[0].lastIndexOf(name) + 1, preview: preview(k + 1), text: name, target: targetRel, needsEdit: false });
          }
        }
        if (!l.includes(pathNeedle)) return;
        pathRe.lastIndex = 0;
        const m = pathRe.exec(l);
        if (m) add({ class: "loose", kind: "path-string", root: f.root, path: f.rel, line: k + 1, column: m.index + 1, preview: preview(k + 1), text: m[0], target: targetByAbs.get(path.join(top, ...m[0].split("/"))) ?? targetRel, needsEdit: false });
      });
      const seenLoose = new Set<string>();
      for (const l of looseHere) {
        const k = `${l.line}\0${l.kind}${l.kind === "file-name" ? `\0${l.column}` : ""}`;
        if (firm.has(l.line ?? 0) || seenLoose.has(k)) continue;
        seenLoose.add(k);
        put(l);
      }
      // A cut line already holding a ref was looked at where it matters; any other whose part past the cut names the
      // target is named, never dropped.
      for (const c of cut) {
        if (firm.has(c.line) || looseHere.some((l) => l.line === c.line)) continue;
        if ([...c.window.matchAll(cutRe)].some((m) => m.index! + m[0].length > cutOverlap))
          put({ class: "unresolved", kind: "file-skipped", root: f.root, path: f.rel, line: c.line, needsEdit: false, reason: `line ${c.line} is longer than ${MAX_LINE} characters and names the target past the cut; that part was not looked at` });
      }
    }
  }
  // The last file may have been read past the deadline, and no later file's turn would notice.
  stop();

  // An import of a barrel that re-exports a target is loose (one level), unless its line already holds an exact import.
  const seenBarrel = new Set<string>();
  for (const im of others) {
    if (stop()) break;
    const b = barrels.get(im.resolved);
    if (!b) continue;
    const k = `${im.root}\0${im.rel}\0${im.line}`;
    if (firmImportLines.has(k) || seenBarrel.has(k)) continue;
    seenBarrel.add(k);
    put({ class: "loose", kind: "ts-barrel", root: im.root, path: im.rel, line: im.line, column: im.column, preview: im.preview, text: im.spec.spec, via: b.rel, needsEdit: false });
  }

  if (out.timedOut) put({ class: "unresolved", kind: "deadline", root: "", path: "", needsEdit: false, reason: `stopped at the deadline (${opts.deadlineMs ?? USAGES_DEADLINE_MS} ms); not every file was looked at` });
  for (const r of out.roots) if (r.state === "unreadable") out.complete = false;

  out.refs = [...buckets.exact.trim(), ...buckets.persisted.trim(), ...buckets.loose.trim()].slice(0, limit);
  out.unresolved = buckets.unresolved.trim().slice(0, limit);
  out.counts = { exact: buckets.exact.total, loose: buckets.loose.total, persisted: buckets.persisted.total, unresolved: buckets.unresolved.total };
  out.truncated = out.counts.exact + out.counts.persisted + out.counts.loose - out.refs.length + (out.counts.unresolved - out.unresolved.length);
  if (out.truncated > 0) {
    out.unresolved.push({ class: "unresolved", kind: "limit", root: "", path: "", needsEdit: false, reason: `${out.truncated} more found beyond the limit of ${limit} are not listed` });
    out.counts.unresolved++;
  }
  return out;
}

export function fromPsr4(map: readonly { prefix: string; dir: string }[], abs: string): string[] {
  const best = map.filter((m) => isInside(m.dir, abs) && m.dir !== abs).sort((a, b) => b.dir.length - a.dir.length)[0];
  if (!best) return [];
  const rest = path.relative(best.dir, abs).replace(/\.php$/i, "").split(path.sep).join("\\");
  return [`${best.prefix.replace(/\\$/, "")}${best.prefix ? "\\" : ""}${rest}`.replace(/^\\/, "")];
}

/**
 * A tsconfig/jsconfig and its local `extends` chain; `baseUrl` and `paths` resolved against the file that set
 * them. Only listed files of the importing `root` are read — never a credentials name, never one in another
 * root — and every read is confined (`confinedRead`, through `read`).
 */
function loadConfig(root: string, file: string, cache: Map<string, TsConfig | null>, known: Known, read: (root: string, abs: string) => string | null, seen = new Set<string>()): TsConfig | null {
  if (cache.has(file)) return cache.get(file)!;
  if (seen.has(file) || seen.size > 8) return null;
  seen.add(file);
  const j = parseJsonc(read(root, file) ?? "") as { extends?: unknown; compilerOptions?: { baseUrl?: unknown; paths?: unknown } } | null;
  const dir = path.dirname(file);
  let base: TsConfig | null = null;
  const readable = (p: string) => known.has(p) && isInside(root, p) && !isSecretName(path.basename(p));
  for (const ext of (Array.isArray(j?.extends) ? j!.extends : [j?.extends]).filter((x): x is string => typeof x === "string" && x.startsWith("."))) {
    const p = path.resolve(dir, ext);
    const at = readable(p) ? p : readable(`${p}.json`) ? `${p}.json` : null;
    if (at) base = loadConfig(root, at, cache, known, read, seen) ?? base;
  }
  const co = j?.compilerOptions ?? {};
  const baseUrl = typeof co.baseUrl === "string" ? path.resolve(dir, co.baseUrl) : (base?.baseUrl ?? null);
  let paths = base?.paths ?? null;
  let pathsDir = base?.pathsBase ?? null;
  if (co.paths && typeof co.paths === "object") {
    paths = Object.entries(co.paths as Record<string, unknown>).map(([pattern, subs]) => ({ pattern, subs: (Array.isArray(subs) ? subs : []).filter((s): s is string => typeof s === "string") }));
    pathsDir = dir;
  }
  const cfg: TsConfig = { dir, baseUrl, paths, pathsBase: baseUrl ?? pathsDir };
  cache.set(file, cfg);
  return cfg;
}
