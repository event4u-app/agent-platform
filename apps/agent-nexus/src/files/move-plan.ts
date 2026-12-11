/**
 * The move preview (road-to-a-project-tree-that-keeps-its-references 4.1, preview half): what a
 * move of a file or folder would have to change, as edits with the exact text there now
 * (`before`) and what it becomes (`after`), grouped by repository with its HEAD, and a
 * binding over the touched files and the HEADs (R12) that refuses a stale plan (AC4).
 *
 * Read-only and no model: find usages (./refs.ts) finds, this turns each ref into an edit
 * deterministically or names it `unresolved` with the reason. Nothing here writes; the plan
 * carries R9's gate (./apply-gate.ts) that `files move-apply` (./move-apply.ts) obeys.
 * Contract: docs/contracts/files.md "Move preview".
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { scanText } from "../vendor/secret-guard/index.js";
import { type FileSettings, gateFor } from "./apply-gate.js";
import type { MoveBinding, MoveEdit, MoveEditKind, MoveGroup, MovePlan } from "./move-plan-types.js";
import { caseOnly, caseOnlyTarget, destination, source } from "./ops.js";
import { checkName, FileRefused, isInside, isSecretName, relOf, resolveIn, segments } from "./paths.js";
import { gitEnv, looksText } from "./read.js";
import { confinedRead, fromPsr4, usages, type UsagesOptions } from "./refs.js";
import { phpDeclarations, psr4Of, scanPhp } from "./refs-php.js";
import type { Ref, RefKind } from "./refs-types.js";
import { parseJsonc, pathsMatches, probes, SCRIPT_FILE, specifiersOf, TS_SOURCE } from "./refs-ts.js";
import { MAX_FILE_BYTES, previewOf } from "./search.js";

export interface MovePlanOptions extends Pick<UsagesOptions, "limit" | "deadlineMs" | "now" | "unreadable"> {
  /** The root `to` is below (a real path); the first root when absent. Searched too. */
  toRoot?: string;
  /** A `binding.token` (or `binding.hash`) from an earlier preview: refused with `stale-plan` when anything changed. */
  binding?: string;
  /** The apply settings the gate is read against; absent: all off. */
  settings?: FileSettings;
}

const COMPOSER_DEPTH = 3;
const TAG = 6;
const WALK_MAX = 100_000;
const MANIFEST = /^(composer|tsconfig[\w.-]*|jsconfig[\w.-]*)\.json$/i;
const TOKEN = /^[0-9a-f]{64}(?:\.(?:[fdh][0-9a-f]{12})+)?$/;

interface FileText {
  root: string;
  rel: string;
  abs: string;
  buf: Buffer;
  text: string;
  lines: string[];
  eol: string;
  /** The whole buffer round-trips as UTF-8: only then is the file ever rewritten. */
  utf8: boolean;
}

interface ClassInfo {
  old: string;
  new: string | null;
  reason?: string;
  /** The file that declares it, below the from root. */
  file: string;
}

const isPhp = (rel: string) => /\.php$/i.test(rel) && !/\.blade\.php$/i.test(rel);
const stripExt = (p: string) => p.replace(/(\.d)?\.[A-Za-z0-9]+$/, "");
const nsOf = (fq: string) => (fq.includes("\\") ? fq.slice(0, fq.lastIndexOf("\\")) : "");
const shortOf = (fq: string) => fq.slice(fq.lastIndexOf("\\") + 1);
const low = (s: string) => s.toLowerCase();
const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");
const keyOf = (root: string, rel: string) => `${root}\0${rel}`;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The commit HEAD names in the checkout `root` is in; null when it is no repository or has no commit. */
export function headOf(root: string): string | null {
  const r = spawnSync("git", ["-C", root, "rev-parse", "--verify", "-q", "HEAD"], { encoding: "utf8", timeout: 3000, env: gitEnv() });
  const out = r.status === 0 ? r.stdout.trim() : "";
  return /^[0-9a-f]{40,64}$/.test(out) ? out : null;
}

/**
 * The plan for moving `from` (below `roots[0]`) to `to` (below `opts.toRoot`, else the same
 * root). `from` and `to` are checked resolved (R4); `to` must not exist (R6).
 */
export function movePlan(roots: readonly string[], from: string, to: string, opts: MovePlanOptions = {}): MovePlan {
  const fromRoot = roots[0];
  if (!fromRoot) throw new FileRefused("bad-root", "a move preview needs a root");
  const toRoot = opts.toRoot ?? fromRoot;
  const all: string[] = [];
  for (const r of [...roots, toRoot]) if (!all.includes(r)) all.push(r);

  // The same checks the move and rename themselves run (./ops.ts): a folder holding another checkout is refused,
  // a case-only new spelling in the same folder is accepted where the volume reports the old entry under it.
  const src = source(fromRoot, from);
  const toParts = segments(to);
  const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
  const toNorm = toParts.join("/");
  const dst =
    toParts.length === 0
      ? resolveIn(toRoot, to, { mustBeAbsent: true })
      : toRoot === fromRoot && parentOf(toNorm) === parentOf(src.rel) && caseOnly(path.basename(src.abs), toParts[toParts.length - 1])
        ? (checkName(toParts[toParts.length - 1]), caseOnlyTarget(toRoot, src, toNorm))
        : destination(toRoot, to);
  if (fs.statSync(src.real).isDirectory()) {
    let parent: string;
    try {
      parent = fs.realpathSync.native(path.dirname(dst.abs));
    } catch {
      throw new FileRefused("missing", `no folder for ${dst.rel}`, { path: dst.rel });
    }
    if (isInside(src.real, parent)) throw new FileRefused("bad-path", `${src.rel} cannot move into itself`);
  }

  if (opts.binding !== undefined && !TOKEN.test(opts.binding)) throw new FileRefused("bad-binding", "--binding is a binding.token or binding.hash from a preview (64 hex characters, then optional tags)");

  const targetList: string[] = [];
  // Every file find usages read: what a dropped item of an old token is named by, and the manifests among them.
  const scanned: { root: string; rel: string }[] = [];
  const manifests = new Map<string, { root: string; rel: string }>();
  const rootFor = (abs: string) => [...all].sort((a, b) => b.length - a.length).find((r) => isInside(r, abs));
  const saw = (abs: string) => {
    const r = rootFor(abs);
    if (!r) return;
    const rel = relOf(r, abs);
    scanned.push({ root: r, rel });
    if (MANIFEST.test(path.basename(abs))) manifests.set(keyOf(r, rel), { root: r, rel });
  };
  const u = usages(all, from, { limit: opts.limit, deadlineMs: opts.deadlineMs, now: opts.now, unreadable: opts.unreadable, targets: targetList, beforeRead: saw });
  const fromRel = u.target.path;
  const toRel = dst.rel;
  const isDir = u.target.kind === "dir";

  /** Where a file is after the move; null when it does not move. */
  const moved = (root: string, rel: string): { root: string; rel: string } | null =>
    root === fromRoot && (rel === fromRel || rel.startsWith(`${fromRel}/`)) ? { root: toRoot, rel: `${toRel}${rel.slice(fromRel.length)}` } : null;
  const absOf = (root: string, rel: string) => (rel ? path.join(root, ...rel.split("/")) : root);

  // Every file read once, confined; never a credentials name.
  const cache = new Map<string, FileText | null>();
  const fileOf = (root: string, rel: string): FileText | null => {
    const k = keyOf(root, rel);
    if (cache.has(k)) return cache.get(k)!;
    let f: FileText | null = null;
    const abs = absOf(root, rel);
    if (!isSecretName(path.basename(abs))) {
      try {
        const h = confinedRead(root, abs, MAX_FILE_BYTES + 1);
        if (h.size <= MAX_FILE_BYTES && h.buf.length <= MAX_FILE_BYTES && looksText(h.buf.subarray(0, 8192), h.buf.length > 8192)) {
          const text = h.buf.toString("utf8");
          const utf8 = Buffer.from(text, "utf8").equals(h.buf);
          f = { root, rel, abs, buf: h.buf, text, lines: text.split(/\r\n|\r|\n/), eol: text.includes("\r\n") ? "\r\n" : "\n", utf8 };
        }
      } catch {
        f = null;
      }
    }
    cache.set(k, f);
    if (f && MANIFEST.test(path.basename(abs))) manifests.set(k, { root, rel });
    return f;
  };
  const exists = (root: string, abs: string) => {
    if (!isInside(root, abs)) return false;
    try {
      return fs.lstatSync(abs).isFile();
    } catch {
      return false;
    }
  };

  const edits: MoveEdit[] = [];
  const unresolved: Ref[] = [...u.unresolved];
  const seen = new Set<string>();
  const unres = (r: { kind: RefKind | MoveEditKind; root: string; path: string; line?: number; column?: number; text?: string; target?: string }, reason: string) => {
    unresolved.push({ class: "unresolved", kind: r.kind as RefKind, root: r.root, path: r.path, ...(r.line ? { line: r.line, column: r.column } : {}), ...(r.text !== undefined ? { text: previewOf(r.text, r.path) } : {}), ...(r.target ? { target: r.target } : {}), needsEdit: false, reason });
  };
  const edit = (f: FileText, e: Omit<MoveEdit, "id" | "root" | "path" | "preview" | "selected" | "locked" | "newPath">) => {
    if (e.after === e.before && !e.insert) return;
    const k = `${keyOf(f.root, f.rel)}\0${e.line}\0${e.column}\0${e.insert ? 1 : 0}`;
    if (seen.has(k)) return;
    seen.add(k);
    if (scanText(`${e.before}\n${e.after ?? ""}`, { path: f.rel }).length > 0) return unres({ ...e, root: f.root, path: f.rel, text: undefined }, "the text there holds a credential; it is not shown or edited");
    // A file whose bytes are not all UTF-8 would be rewritten with replacement characters: never edited.
    if (!f.utf8) return unres({ ...e, root: f.root, path: f.rel, text: e.before }, "the file is not UTF-8 text; edit it by hand");
    if (e.after !== null && !e.insert && !e.kind.startsWith("php-")) {
      const why = unwritable(f.lines[e.line - 1] ?? "", e.column, e.before, e.after);
      if (why) return unres({ ...e, root: f.root, path: f.rel, text: e.before }, `the new text cannot be written inside this ${why}; edit it by hand`);
    }
    const mv = moved(f.root, f.rel);
    edits.push({
      id: -1,
      class: e.class,
      kind: e.kind,
      root: f.root,
      path: f.rel,
      ...(mv ? { newPath: mv.rel } : {}),
      line: e.line,
      column: e.column,
      before: e.before,
      after: e.after,
      selected: e.class === "exact",
      locked: e.class === "persisted",
      ...(e.insert ? { insert: true as const } : {}),
      preview: previewOf(f.lines[e.line - 1] ?? "", f.rel),
      ...(e.target ? { target: e.target } : {}),
      ...(e.via ? { via: e.via } : {}),
      ...(e.reason ? { reason: e.reason } : {}),
    });
  };
  /** Where `text` stands on `line` at `column`, or further right (a string's content after its quote); as written, also with doubled backslashes. */
  const locate = (f: FileText, line: number, column: number, text: string): { column: number; raw: string } | null => {
    const l = f.lines[line - 1];
    if (l === undefined) return null;
    for (const raw of text.includes("\\") ? [text, text.replace(/\\/g, "\\\\")] : [text]) {
      if (l.startsWith(raw, column - 1)) return { column, raw };
      const i = l.indexOf(raw, column - 1);
      if (i >= 0) return { column: i + 1, raw };
    }
    return null;
  };

  // ---- PHP: each moved class's name now and after (PSR-4 from composer.json, the declaration first) ----
  const psr4Cache = new Map<string, { prefix: string; dir: string }[]>();
  const psr4At = (root: string, relDir: string) => {
    const k = keyOf(root, relDir);
    if (psr4Cache.has(k)) return psr4Cache.get(k)!;
    const segs = relDir ? relDir.split("/") : [];
    const out: { prefix: string; dir: string }[] = [];
    for (let n = 0; n <= Math.min(COMPOSER_DEPTH, segs.length); n++) {
      const dirRel = segs.slice(0, n).join("/");
      const f = exists(root, path.join(absOf(root, dirRel), "composer.json")) ? fileOf(root, dirRel ? `${dirRel}/composer.json` : "composer.json") : null;
      if (f) for (const m of psr4Of(f.text)) out.push({ prefix: m.prefix, dir: path.resolve(path.dirname(f.abs), m.dir) });
    }
    psr4Cache.set(k, out);
    return out;
  };
  const dirRelOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
  const classes = new Map<string, ClassInfo>();
  const classesOfFile = new Map<string, ClassInfo[]>();
  const fqcnsOut: MovePlan["fqcns"] = [];
  for (const rel of targetList) {
    if (!isPhp(rel)) continue;
    const f = fileOf(fromRoot, rel);
    if (!f) continue;
    const decl = phpDeclarations(f.text);
    if (!decl.length) continue;
    const mv = moved(fromRoot, rel)!;
    const oldName = fromPsr4(psr4At(fromRoot, dirRelOf(rel)), f.abs)[0];
    const newName = fromPsr4(psr4At(mv.root, dirRelOf(mv.rel)), absOf(mv.root, mv.rel))[0];
    const infos = decl.map((d): ClassInfo => {
      let reason: string | undefined;
      if (decl.length > 1) reason = `${rel} declares ${decl.length} classes; PSR-4 names one per file`;
      else if (!oldName || low(oldName) !== low(d)) reason = `${d} does not follow PSR-4 at ${rel}`;
      else if (!newName) reason = `${mv.rel} is outside every PSR-4 prefix of composer.json`;
      return { old: d, new: reason ? null : newName!, ...(reason ? { reason } : {}), file: rel };
    });
    classesOfFile.set(rel, infos);
    for (const c of infos) {
      classes.set(low(c.old), c);
      fqcnsOut.push({ from: c.old, to: c.new, ...(c.reason ? { reason: c.reason } : {}) });
    }
  }
  /** A file's namespace after the move: its class's new namespace when it moves, else the one given. */
  const fileNs = (root: string, rel: string, now: string): string | null => {
    if (!moved(root, rel)) return now;
    const c = classesOfFile.get(rel)?.[0];
    return c?.new ? nsOf(c.new) : null;
  };

  const inserts = new Map<string, { f: FileText; fqs: Set<string>; ref: { kind: RefKind; line?: number; column?: number } }>();
  const wantUse = (f: FileText, fq: string, at: { kind: RefKind; line?: number; column?: number }) => {
    const k = keyOf(f.root, f.rel);
    const cur = inserts.get(k) ?? { f, fqs: new Set<string>(), ref: at };
    cur.fqs.add(fq);
    inserts.set(k, cur);
  };

  interface PhpIn {
    f: FileText;
    kind: RefKind;
    cls: "exact" | "loose" | "persisted";
    line: number;
    column: number;
    text: string;
    needsEdit: boolean;
    c: ClassInfo;
    target?: string;
  }
  const phpEdit = (r: PhpIn) => {
    const base = { root: r.f.root, path: r.f.rel, line: r.line, column: r.column, kind: r.kind, text: r.text, target: r.target };
    const at = locate(r.f, r.line, r.column, r.text);
    if (!at) return unres(base, "the line changed since it was read");
    const put = (after: string | null, cls = r.cls, extra: Partial<MoveEdit> = {}) => edit(r.f, { class: cls, kind: r.kind, line: r.line, column: at.column, before: at.raw, after, ...(r.target ? { target: r.target } : {}), ...extra });
    if (r.cls === "persisted") return put(null, "persisted", { reason: "stored in data (a morph map): shown, never edited" });
    const c = r.c;
    if (c.new === null) return unres(base, c.reason ?? "the class's new name cannot be derived");
    const N = c.new;
    const shortChanged = shortOf(N) !== shortOf(c.old);
    const raw = at.raw;
    const lead = /^\\+/.exec(raw)?.[0] ?? "";
    const bare = raw.slice(lead.length);
    if (r.kind === "php-class-string") {
      const sep = raw.includes("\\\\") ? "\\\\" : "\\";
      return put(lead + N.split("\\").join(sep));
    }
    const full = low(bare) === low(c.old);
    if (r.kind === "php-use") {
      if (full) return put(lead + N);
      return groupUse(r, at);
    }
    if (bare.includes("\\")) return put(full && !lead ? N : `\\${N}`);
    if (r.kind === "php-fqcn" || (r.kind === "php-name" && r.needsEdit)) return put(`\\${N}`);
    // A short name.
    const viaImport = r.kind === "php-name" || (r.kind === "php-phpdoc" && !r.needsEdit);
    // An explicit `as` keeps its alias (`use …\Entry as Post;`), so the names written through it stay as they are.
    if (viaImport) return shortChanged && low(raw) === low(shortOf(c.old)) && !explicitAlias(r.f, c.old) ? put(shortOf(N)) : undefined;
    // Same namespace, no import: after the move the file's namespace must hold the class, or a `use` is added.
    const ns = fileNs(r.f.root, r.f.rel, nsOf(c.old));
    if (ns === null) return unres(base, "this file moves too and its own namespace after the move cannot be derived");
    const span = shortChanged ? shortOf(N) : raw;
    if (low(ns) !== low(nsOf(N))) wantUse(r.f, N, { kind: r.kind, line: r.line, column: at.column });
    if (span !== raw) put(span);
  };
  /** The file imports `fq` with an explicit `as` (a single, comma-separated or grouped `use`). */
  const explicitAlias = (f: FileText, fq: string): boolean => {
    for (const l of f.lines) {
      const m = /^\s*use\s+(?!function\b|const\b)([^;]*);/i.exec(l);
      if (!m) continue;
      const g = /^(\\?[\w\\]*?)\\\s*\{([^}]*)\}\s*$/.exec(m[1].trim());
      const items = g ? g[2].split(",").map((x) => `${g[1].replace(/^\\/, "")}\\${x.trim()}`) : m[1].split(",").map((x) => x.trim().replace(/^\\/, ""));
      for (const it of items) {
        const a = /^([\w\\]+)\s+as\s+\w+$/i.exec(it);
        if (a && low(a[1]) === low(fq)) return true;
      }
    }
    return false;
  };
  const GROUP = /^(\s*use\s+)(\\?[A-Za-z_][\w\\]*?)\\\s*\{([^}]*)\}/i;
  const groupUse = (r: PhpIn, at: { column: number; raw: string }) => {
    const base = { root: r.f.root, path: r.f.rel, line: r.line, column: at.column, kind: r.kind, text: r.text, target: r.target };
    const l = r.f.lines[r.line - 1] ?? "";
    const m = GROUP.exec(l);
    if (!m || at.column - 1 < m[1].length + m[2].length) return unres(base, "an import of this class in a form the engine does not rewrite");
    const prefix = m[2].replace(/^\\/, "");
    const N = r.c.new!;
    if (low(nsOf(N)) === low(prefix)) return edit(r.f, { class: "exact", kind: r.kind, line: r.line, column: at.column, before: at.raw, after: N.slice(prefix.length + 1), ...(r.target ? { target: r.target } : {}) });
    // The whole group moves along when every member is a moved class whose new names share one new prefix.
    let newPrefix: string | null = null;
    for (const item of m[3].split(",").map((x) => x.trim()).filter(Boolean)) {
      const name = item.replace(/\s+as\s+\w+$/i, "").trim();
      const c = classes.get(low(`${prefix}\\${name}`));
      if (!c?.new || /\s/.test(name) || !low(c.new).endsWith(low(`\\${name}`))) return unres(base, "a grouped use; the class leaves the group's namespace and the other names in the group stay");
      const p = c.new.slice(0, c.new.length - name.length - 1);
      if (newPrefix !== null && newPrefix !== p) return unres(base, "a grouped use whose classes move to different namespaces");
      newPrefix = p;
    }
    if (newPrefix === null) return unres(base, "an import of this class in a form the engine does not rewrite");
    edit(r.f, { class: "exact", kind: r.kind, line: r.line, column: m[1].length + 1, before: m[2], after: (m[2].startsWith("\\") ? "\\" : "") + newPrefix });
  };

  // ---- TS/JS: specifiers recomputed from the importer's place after the move to the target's ----
  interface Cfg {
    file: string;
    baseUrl: string | null;
    paths: { pattern: string; subs: string[] }[] | null;
    pathsBase: string | null;
  }
  const cfgCache = new Map<string, Cfg | null>();
  const cfgRoots = new Set(all);
  const loadCfg = (root: string, abs: string, depth = 0): Cfg | null => {
    if (cfgCache.has(abs)) return cfgCache.get(abs)!;
    if (depth > 8) return null;
    const f = fileOf(root, relOf(root, abs));
    const j = parseJsonc(f?.text ?? "") as { extends?: unknown; compilerOptions?: { baseUrl?: unknown; paths?: unknown } } | null;
    const dir = path.dirname(abs);
    let base: Cfg | null = null;
    for (const ext of (Array.isArray(j?.extends) ? j!.extends : [j?.extends]).filter((x): x is string => typeof x === "string" && x.startsWith("."))) {
      const p = path.resolve(dir, ext);
      const at = exists(root, p) ? p : exists(root, `${p}.json`) ? `${p}.json` : null;
      if (at && !isSecretName(path.basename(at))) base = loadCfg(root, at, depth + 1) ?? base;
    }
    const co = j?.compilerOptions ?? {};
    const baseUrl = typeof co.baseUrl === "string" ? path.resolve(dir, co.baseUrl) : (base?.baseUrl ?? null);
    let paths = base?.paths ?? null;
    let pathsDir = base?.pathsBase ?? null;
    if (co.paths && typeof co.paths === "object") {
      paths = Object.entries(co.paths as Record<string, unknown>).map(([pattern, subs]) => ({ pattern, subs: (Array.isArray(subs) ? subs : []).filter((s): s is string => typeof s === "string") }));
      pathsDir = dir;
    }
    const cfg: Cfg = { file: abs, baseUrl, paths, pathsBase: baseUrl ?? pathsDir };
    cfgCache.set(abs, cfg);
    return cfg;
  };
  const cfgOf = (root: string, dir: string): Cfg | null => {
    for (let d = dir; isInside(root, d); d = path.dirname(d)) {
      for (const name of ["tsconfig.json", "jsconfig.json"]) {
        const p = path.join(d, name);
        if (exists(root, p)) return loadCfg(root, p);
      }
      if (d === root) break;
    }
    return null;
  };
  /** The base a specifier names (relative, or through `paths`/`baseUrl`), the way it was resolved now. */
  const oldBase = (root: string, importer: string, spec: string): { base: string; cfg: Cfg | null; pattern: string | null } | null => {
    if (spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../")) return { base: path.resolve(path.dirname(importer), spec), cfg: null, pattern: null };
    const cfg = cfgOf(root, path.dirname(importer));
    if (!cfg) return null;
    const fromTs = TS_SOURCE.test(importer);
    if (cfg.paths && cfg.pathsBase) {
      const hits = pathsMatches(cfg.paths, spec);
      if (hits.length) {
        for (const s of hits[0].p.subs) {
          const b = path.resolve(cfg.pathsBase, s.replace("*", hits[0].star));
          if (probes(b, path.join, fromTs).some((p) => exists(root, p) || [...cfgRoots].some((r) => exists(r, p)))) return { base: b, cfg, pattern: hits[0].p.pattern };
        }
        return null;
      }
    }
    if (cfg.baseUrl) return { base: path.resolve(cfg.baseUrl, spec), cfg, pattern: null };
    return null;
  };
  /** The base after the move, written in the same form (extension, `.js` for `.ts`, none, a folder's index). */
  const rebase = (base: string, oldT: string, newT: string): string | null => {
    if (base === oldT) return newT;
    if (base === stripExt(oldT)) return stripExt(newT);
    const ext = /\.[cm]?jsx?$/i.exec(base)?.[0];
    if (ext && base.slice(0, -ext.length) === stripExt(oldT)) return stripExt(newT) + ext;
    if (/^index\./i.test(path.basename(oldT)) && base === path.dirname(oldT)) return /^index\./i.test(path.basename(newT)) ? path.dirname(newT) : stripExt(newT);
    return null;
  };
  const relSpec = (fromDir: string, to: string) => {
    const r = path.relative(fromDir, to).split(path.sep).join("/");
    return r === "" ? "." : r === ".." || r.startsWith("../") ? r : `./${r}`;
  };
  // What exists after the move: the moved files at their new place, nothing at the old one, the rest as it is now.
  const fromAbs = absOf(fromRoot, fromRel);
  const toAbs = absOf(toRoot, toRel);
  const under = (base: string, p: string) => p === base || p.startsWith(base + path.sep);
  const postExists = (p: string): boolean => {
    if (under(toAbs, p)) return exists(fromRoot, fromAbs + p.slice(toAbs.length));
    if (under(fromAbs, p)) return false;
    return all.some((r) => exists(r, p));
  };
  const nameOf = (p: string) => {
    if (under(toAbs, p)) return relOf(toRoot, p);
    const r = [...all].sort((a, b) => b.length - a.length).find((x) => isInside(x, p));
    return r ? relOf(r, p) : p;
  };
  /** The file `spec` lands on from `importer` after the move, in TypeScript's order (relative, `paths`, `baseUrl`). */
  const landing = (importerRoot: string, importer: string, spec: string): string | null => {
    const fromTs = TS_SOURCE.test(importer);
    let bases: string[] = [];
    if (spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../")) bases = [path.resolve(path.dirname(importer), spec)];
    else {
      const cfg = cfgOf(importerRoot, path.dirname(importer));
      const hits = cfg?.paths && cfg.pathsBase ? pathsMatches(cfg.paths, spec) : [];
      if (hits.length) bases = hits[0].p.subs.map((x) => path.resolve(cfg!.pathsBase!, x.replace("*", hits[0].star)));
      else if (cfg?.baseUrl) bases = [path.resolve(cfg.baseUrl, spec)];
    }
    for (const b of bases) {
      const hit = probes(b, path.join, fromTs).find(postExists);
      if (hit) return hit;
    }
    return null;
  };
  /** The specifier after the move, or the reason it cannot be written; never one that would land on another file first. */
  const tsAfter = (root: string, importer: string, newImporter: string, newImporterRoot: string, spec: string, oldT: string, newT: string, newTRoot: string): { after: string } | { reason: string } => {
    const r = tsAfterForm(root, importer, newImporter, newImporterRoot, spec, oldT, newT, newTRoot);
    if ("reason" in r) return r;
    const hit = landing(newImporterRoot, newImporter, r.after);
    if (hit !== newT) return { reason: `after the move ${r.after} resolves to ${hit ? nameOf(hit) : "no file"} first, not to ${nameOf(newT)}` };
    return r;
  };
  const tsAfterForm = (root: string, importer: string, newImporter: string, newImporterRoot: string, spec: string, oldT: string, newT: string, newTRoot: string): { after: string } | { reason: string } => {
    const ob = oldBase(root, importer, spec);
    if (!ob) return { reason: "the specifier resolves in a way the engine does not rewrite" };
    const nb = rebase(ob.base, oldT, newT);
    if (nb === null) return { reason: "the specifier's form is not one the engine rewrites" };
    if (!ob.cfg) {
      if (newImporterRoot !== newTRoot) return { reason: "after the move the import would cross into another repository; a relative import across repositories is not written" };
      return { after: relSpec(path.dirname(newImporter), nb) };
    }
    const cfg = cfgOf(newImporterRoot, path.dirname(newImporter));
    if (!cfg || cfg.file !== ob.cfg.file) return { reason: "after the move another tsconfig applies to this file" };
    if (cfg.paths && cfg.pathsBase && ob.pattern !== null) {
      const order = [...cfg.paths].sort((a, b) => Number(b.pattern === ob.pattern) - Number(a.pattern === ob.pattern));
      for (const p of order) {
        for (let si = 0; si < p.subs.length; si++) {
          const s = p.subs[si];
          const star = s.indexOf("*");
          let cand: string | null = null;
          let starText = "";
          if (star < 0) {
            if (path.resolve(cfg.pathsBase, s) === nb && !p.pattern.includes("*")) cand = p.pattern;
          } else {
            const pre = path.resolve(cfg.pathsBase, s.slice(0, star) || ".");
            const post = s.slice(star + 1);
            const preSep = s.slice(0, star).endsWith("/") || s.slice(0, star) === "" ? pre + path.sep : pre;
            if (nb.startsWith(preSep) && nb.endsWith(post) && p.pattern.includes("*")) {
              starText = nb.slice(preSep.length, nb.length - post.length).split(path.sep).join("/");
              cand = p.pattern.replace("*", starText);
            }
          }
          if (cand === null) continue;
          if (pathsMatches(cfg.paths, cand)[0]?.p !== p) continue;
          // An earlier substitution that already lands on a file would win over the moved one.
          const earlier = p.subs.slice(0, si).some((e) => probes(path.resolve(cfg.pathsBase!, e.replace("*", starText)), path.join, TS_SOURCE.test(newImporter)).some((x) => [...cfgRoots].some((r) => exists(r, x))));
          if (!earlier) return { after: cand };
        }
      }
      return { reason: "no tsconfig paths alias covers the new place" };
    }
    if (cfg.baseUrl && isInside(cfg.baseUrl, nb)) {
      const cand = path.relative(cfg.baseUrl, nb).split(path.sep).join("/");
      if (!cfg.paths || pathsMatches(cfg.paths, cand).length === 0) return { after: cand };
    }
    return { reason: "no tsconfig paths alias covers the new place" };
  };

  const TS_EXACT = new Set<RefKind>(["ts-import", "ts-reexport", "ts-require", "ts-dynamic-import", "ts-mock"]);

  // ---- every ref find usages returned ----
  for (const r of u.refs) {
    const base = { root: r.root, path: r.path, line: r.line, column: r.column, kind: r.kind, text: r.text, target: r.target };
    const f = fileOf(r.root, r.path);
    if (!f || !r.line || !r.column || r.text === undefined) {
      unres(base, "it could not be read again");
      continue;
    }
    const cls = r.class as "exact" | "loose" | "persisted";
    if (r.kind.startsWith("php-")) {
      const c = [...classes.values()].find((x) => x.file === r.target) ?? (r.target ? classesOfFile.get(r.target)?.[0] : undefined);
      const fq = r.kind === "php-class-string" || r.kind === "php-morph-map" ? r.text.replace(/\\\\/g, "\\").replace(/^\\/, "") : null;
      const info = (fq ? classes.get(low(fq)) : undefined) ?? c;
      if (!info) {
        if (cls === "persisted") {
          const at = locate(f, r.line, r.column, r.text);
          if (at) edit(f, { class: "persisted", kind: r.kind, line: r.line, column: at.column, before: at.raw, after: null, reason: "stored in data (a morph map): shown, never edited" });
          continue;
        }
        unres(base, "the class this names could not be read");
        continue;
      }
      phpEdit({ f, kind: r.kind, cls, line: r.line, column: r.column, text: r.text, needsEdit: r.needsEdit, c: info, target: r.target });
      continue;
    }
    const at = locate(f, r.line, r.column, r.text);
    if (!at) {
      unres(base, "the line changed since it was read");
      continue;
    }
    if (r.kind === "ts-barrel") {
      edit(f, { class: "loose", kind: r.kind, line: r.line, column: at.column, before: at.raw, after: null, ...(r.via ? { via: r.via } : {}), reason: `imports through the barrel ${r.via ?? ""}; the barrel's re-export is the edit, this line stays as it is` });
      continue;
    }
    if (r.kind === "file-name") {
      const oldName = path.posix.basename(fromRel);
      const newName = path.posix.basename(toRel);
      // The same form as written: with its extension, or without it.
      const t = at.raw === oldName ? newName : at.raw === stripExt(oldName) ? stripExt(newName) : null;
      if (t === null) unres(base, "the name is written in a form the engine does not rewrite");
      else if (t !== at.raw) edit(f, { class: "loose", kind: r.kind, line: r.line, column: at.column, before: at.raw, after: t, ...(r.target ? { target: r.target } : {}) });
      continue;
    }
    if (r.kind === "path-string") {
      const t = at.raw === fromRel ? toRel : at.raw === stripExt(fromRel) && !isDir ? stripExt(toRel) : null;
      if (t === null) unres(base, "the path is written in a form the engine does not rewrite");
      else edit(f, { class: "loose", kind: r.kind, line: r.line, column: at.column, before: at.raw, after: t, ...(r.target ? { target: r.target } : {}), ...(toRoot !== fromRoot ? { reason: "after the move the path is below another repository" } : {}) });
      continue;
    }
    if (TS_EXACT.has(r.kind) && r.target !== undefined) {
      const mv = moved(fromRoot, r.target);
      if (!mv) {
        unres(base, "the target file of this import does not move");
        continue;
      }
      const res = tsAfter(r.root, f.abs, f.abs, r.root, at.raw, absOf(fromRoot, r.target), absOf(mv.root, mv.rel), mv.root);
      if ("reason" in res) unres(base, res.reason);
      else edit(f, { class: cls, kind: r.kind, line: r.line, column: at.column, before: at.raw, after: res.after, target: r.target });
      continue;
    }
    unres(base, "a reference the engine does not rewrite");
  }

  // ---- the moved files themselves ----
  const movedPhpLow = new Set(classes.keys());
  const sibCache = new Map<string, ClassInfo[]>();
  for (const rel of targetList) {
    const f = fileOf(fromRoot, rel);
    if (!f) continue;
    const mv = moved(fromRoot, rel)!;
    if (isPhp(rel)) {
      const infos = classesOfFile.get(rel) ?? [];
      const c = infos[0];
      // Its namespace line, and its declaration when the short name changes.
      if (c && c.new !== null) {
        if (nsOf(c.new) !== nsOf(c.old)) {
          const hits = f.lines.map((l, i) => ({ m: /^(\s*namespace\s+)([A-Za-z_][\w\\]*)(\s*;)/.exec(l), i })).filter((x) => x.m);
          const anyNs = f.lines.filter((l) => /^\s*namespace\b/i.test(l)).length;
          if (hits.length !== 1 || anyNs !== 1 || !nsOf(c.new)) unres({ kind: "php-namespace" as RefKind, root: fromRoot, path: rel }, "the file's namespace line cannot be rewritten deterministically (none, several, braced, or no namespace after the move)");
          else edit(f, { class: "exact", kind: "php-namespace", line: hits[0].i + 1, column: hits[0].m![1].length + 1, before: hits[0].m![2], after: nsOf(c.new) });
        }
        if (shortOf(c.new) !== shortOf(c.old)) {
          const re = new RegExp(`\\b(?:class|interface|trait|enum)(\\s+)(${esc(shortOf(c.old))})\\b`, "g");
          const found = f.lines.flatMap((l, i) => [...l.matchAll(re)].filter((m) => !/::\s*$/.test(l.slice(0, m.index!))).map((m) => ({ i, col: m.index! + m[0].length - m[2].length + 1 })));
          if (found.length !== 1) unres({ kind: "php-declaration" as RefKind, root: fromRoot, path: rel }, "the class declaration cannot be found once");
          else edit(f, { class: "exact", kind: "php-declaration", line: found[0].i + 1, column: found[0].col, before: shortOf(c.old), after: shortOf(c.new) });
        }
      }
      // What it names: the moved classes (itself, and its neighbours in a moved folder), and the classes of its old folder that stay.
      if (movedPhpLow.size) {
        for (const h of scanPhp(f.text, movedPhpLow)) {
          const info = classes.get(h.fqcn);
          if (!info) continue;
          if (h.cls === "unresolved") {
            unres({ kind: h.kind, root: fromRoot, path: rel, line: h.line, column: h.column, text: h.text, target: info.file }, h.reason ?? "unresolved");
            continue;
          }
          phpEdit({ f, kind: h.kind, cls: h.cls, line: h.line, column: h.column, text: h.text, needsEdit: h.needsEdit, c: info, target: info.file });
        }
      }
      if (c && c.new !== null && nsOf(c.new) !== nsOf(c.old)) {
        const dirAbs = path.dirname(f.abs);
        let sibs = sibCache.get(dirAbs);
        if (!sibs) {
          sibs = [];
          let names: string[] = [];
          try {
            names = fs.readdirSync(dirAbs);
          } catch {
            names = [];
          }
          for (const n of names.sort()) {
            const sRel = dirRelOf(rel) ? `${dirRelOf(rel)}/${n}` : n;
            if (!isPhp(n) || isSecretName(n) || moved(fromRoot, sRel) || !exists(fromRoot, path.join(dirAbs, n))) continue;
            const sf = fileOf(fromRoot, sRel);
            for (const d of sf ? phpDeclarations(sf.text) : []) if (low(nsOf(d)) === low(nsOf(c.old))) sibs.push({ old: d, new: d, file: sRel });
          }
          sibCache.set(dirAbs, sibs);
        }
        if (sibs.length) {
          const byLow = new Map(sibs.map((s) => [low(s.old), s]));
          for (const h of scanPhp(f.text, new Set(byLow.keys()))) {
            const info = byLow.get(h.fqcn);
            if (!info || h.cls === "unresolved" || h.cls === "persisted") continue;
            phpEdit({ f, kind: h.kind, cls: h.cls, line: h.line, column: h.column, text: h.text, needsEdit: h.needsEdit, c: info, target: info.file });
          }
        }
      }
      continue;
    }
    if (!SCRIPT_FILE.test(rel)) continue;
    // A moved script's own imports: relative ones break on a move, alias ones when another tsconfig applies.
    const starts = [0];
    for (let i = 0; i < f.text.length; i++) {
      const ch = f.text.charCodeAt(i);
      if (ch === 13 && f.text.charCodeAt(i + 1) === 10) continue;
      if (ch === 10 || ch === 13) starts.push(i + 1);
    }
    const posOf = (at: number) => {
      let k = starts.length - 1;
      while (k > 0 && starts[k] > at) k--;
      return { line: k + 1, column: at - starts[k] + 1 };
    };
    const newAbs = absOf(mv.root, mv.rel);
    for (const s of specifiersOf(f.text)) {
      const pos = posOf(s.at);
      const base = { root: fromRoot, path: rel, ...pos, kind: s.kind, text: s.spec };
      const relSpecifier = s.spec === "." || s.spec === ".." || s.spec.startsWith("./") || s.spec.startsWith("../");
      if (s.dynamic) {
        if (relSpecifier) unres(base, "an import whose path is put together at run time; after the move it may point elsewhere");
        continue;
      }
      const ob = oldBase(fromRoot, f.abs, s.spec);
      if (!ob) continue;
      const hit = probes(ob.base, path.join, TS_SOURCE.test(rel)).find((p) => all.some((r) => exists(r, p)));
      if (!hit) continue;
      const hitRoot = all.find((r) => exists(r, hit))!;
      const tMoved = moved(hitRoot, relOf(hitRoot, hit));
      const newT = tMoved ? absOf(tMoved.root, tMoved.rel) : hit;
      const newTRoot = tMoved ? tMoved.root : hitRoot;
      if (!relSpecifier && toRoot === fromRoot && cfgOf(toRoot, path.dirname(newAbs))?.file === ob.cfg?.file && !tMoved) continue;
      const res = tsAfter(fromRoot, f.abs, newAbs, mv.root, s.spec, hit, newT, newTRoot);
      if ("reason" in res) unres(base, res.reason);
      else edit(f, { class: "exact", kind: s.kind, line: pos.line, column: pos.column, before: s.spec, after: res.after, target: relOf(hitRoot, hit) });
    }
  }

  // ---- importers of an existing file the moved one would shadow (`./post` reaching post.js today, post.ts after) ----
  const shadowed = new Set<string>();
  for (const rel of targetList) {
    const mv = moved(fromRoot, rel)!;
    if (!SCRIPT_FILE.test(rel) && !/\.json$/i.test(rel)) continue;
    const newT = absOf(mv.root, mv.rel);
    const stems = [stripExt(newT), ...(/^index\./i.test(path.basename(newT)) ? [path.dirname(newT)] : [])];
    for (const st of stems) for (const ts of [true, false]) for (const x of probes(st, path.join, ts)) if (x !== newT && !under(fromAbs, x) && !under(toAbs, x) && all.some((r) => exists(r, x))) shadowed.add(x);
  }
  for (const x of shadowed) {
    const xr = all.find((r) => exists(r, x))!;
    const su = usages([xr, ...all.filter((r) => r !== xr)], relOf(xr, x), { limit: opts.limit, deadlineMs: opts.deadlineMs, now: opts.now });
    if (!su.complete) unres({ kind: "limit", root: xr, path: relOf(xr, x) }, "the importers of this file, which the moved file may shadow, were not all looked at");
    for (const r of su.refs) {
      if (r.class !== "exact" || !TS_EXACT.has(r.kind) || r.text === undefined || moved(r.root, r.path)) continue;
      const hit = landing(r.root, absOf(r.root, r.path), r.text);
      if (hit !== x) unres({ kind: r.kind, root: r.root, path: r.path, line: r.line, column: r.column, text: r.text, target: relOf(xr, x) }, `after the move ${r.text} resolves to ${hit ? nameOf(hit) : "no file"} instead of ${nameOf(x)}`);
    }
  }

  // ---- `use` lines a same-namespace reference needs, one insert per file ----
  for (const { f, fqs, ref } of inserts.values()) {
    const base = { root: f.root, path: f.rel, line: ref.line, column: ref.column, kind: "php-use" as RefKind };
    const list = [...fqs].sort();
    const clash = list.find((fq) => {
      const s = esc(shortOf(fq));
      const others = f.lines.some((l) => new RegExp(`^\\s*use\\s[^;]*(?:\\\\|\\s|\\{|,)${s}\\s*[;,}]`, "i").test(l) && !new RegExp(`${esc(fq)}\\s*;`, "i").test(l)) || new RegExp(`\\bas\\s+${s}\\b`, "i").test(f.text);
      const declared = new RegExp(`\\b(?:class|interface|trait|enum)\\s+${s}\\b`).test(f.text) && !classesOfFile.get(f.rel)?.some((c) => shortOf(c.old) === shortOf(fq));
      return others || declared;
    });
    if (clash) {
      unres({ ...base, text: clash }, `the file already has a ${shortOf(clash)}; a use line for ${clash} would clash`);
      continue;
    }
    if (f.lines.filter((l) => /^\s*namespace\b/i.test(l)).length !== 1) {
      unres({ ...base, text: list.join(", ") }, "no single namespace line to put a use line after");
      continue;
    }
    let after = -1;
    let open = false;
    let nsLine = -1;
    for (let i = 0; i < f.lines.length; i++) {
      const l = f.lines[i];
      if (/^namespace\s+[A-Za-z_][\w\\]*\s*;/i.test(l)) nsLine = i;
      if (/^\s*(?:final\s+|abstract\s+|readonly\s+)*(?:class|interface|trait|enum|function)\b/i.test(l)) break;
      if (/^use\s/i.test(l)) open = true;
      if (open && l.includes(";")) {
        after = i;
        open = false;
      }
    }
    const at = after >= 0 ? after : nsLine;
    if (at < 0) {
      unres({ ...base, text: list.join(", ") }, "no single namespace line to put a use line after");
      continue;
    }
    const lines = list.map((fq) => `use ${fq};`).join(f.eol);
    edit(f, { class: "exact", kind: "php-use", line: at + 1, column: (f.lines[at] ?? "").length + 1, before: "", after: (after >= 0 ? f.eol : f.eol + f.eol) + lines, insert: true });
  }

  // ---- groups, binding ----
  const order = [fromRoot, toRoot, ...all.filter((r) => r !== fromRoot && r !== toRoot)].filter((r, i, a) => a.indexOf(r) === i);
  const rootRank = (r: string) => order.indexOf(r);
  edits.sort((a, b) => rootRank(a.root) - rootRank(b.root) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.line - b.line || a.column - b.column || Number(!!a.insert) - Number(!!b.insert));
  edits.forEach((e, i) => (e.id = i));
  const groups: MoveGroup[] = order.filter((r) => r === fromRoot || r === toRoot || edits.some((e) => e.root === r)).map((root) => ({ root, head: headOf(root), edits: edits.filter((e) => e.root === root) }));

  // R12: every file under the moved folder (git-ignored ones too), every file with an edit, every manifest read.
  const entries = new Map<string, { root: string; path: string; sha256: string; identity?: true }>();
  const put = (root: string, rel: string) => {
    const k = keyOf(root, rel);
    if (!entries.has(k)) entries.set(k, { root, path: rel, ...digestOf(root, rel, cache.get(k) ?? null) });
  };
  const inFolder: string[] = [];
  if (isDir) {
    let n = 0;
    const walk = (real: string, rel: string) => {
      let names: fs.Dirent[] = [];
      try {
        names = fs.readdirSync(real, { withFileTypes: true });
      } catch {
        return;
      }
      for (const d of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (d.name.toLowerCase() === ".git" || n >= WALK_MAX) continue;
        const r = `${rel}/${d.name}`;
        if (d.isDirectory()) walk(path.join(real, d.name), r);
        else {
          n++;
          inFolder.push(r);
        }
      }
    };
    walk(src.real, fromRel);
    if (n >= WALK_MAX) unres({ kind: "limit", root: fromRoot, path: fromRel }, `the folder holds more than ${WALK_MAX} files; the binding covers the first ${WALK_MAX}`);
  } else inFolder.push(fromRel);
  for (const rel of inFolder) put(fromRoot, rel);
  for (const e of edits) put(e.root, e.path);
  for (const m of manifests.values()) put(m.root, m.rel);
  const files = [...entries.values()].sort((a, b) => rootRank(a.root) - rootRank(b.root) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const heads = groups.map((g) => ({ root: g.root, head: g.head }));
  const hash = sha(JSON.stringify({ v: 2, from: { root: fromRoot, path: fromRel }, to: { root: toRoot, path: toRel }, fqcns: fqcnsOut, files, heads, edits: edits.map((e) => [e.root, e.path, e.line, e.column, e.kind, e.class, e.before, e.after, e.insert ? 1 : 0]) }));
  // The token: per item a kind, a 6-hex tag of what it is (path, root) and a 6-hex tag of its state. A moved folder is one item.
  const items = new Map<string, { root: string; path: string; what: "content" | "head"; state: string }>();
  const folderAbs = (e: { root: string; path: string }) => isDir && e.root === fromRoot && (e.path === fromRel || e.path.startsWith(`${fromRel}/`));
  if (isDir) items.set(`d${tagOf(`d\0${fromRoot}\0${fromRel}`)}`, { root: fromRoot, path: fromRel, what: "content", state: tagOf(files.filter(folderAbs).map((f) => `${f.path}\0${f.sha256}`).join("\n")) });
  for (const f of files) if (!folderAbs(f)) items.set(`f${tagOf(`f\0${f.root}\0${f.path}`)}`, { root: f.root, path: f.path, what: "content", state: tagOf(f.sha256) });
  for (const h of heads) items.set(`h${tagOf(`h\0${h.root}`)}`, { root: h.root, path: "", what: "head", state: tagOf(h.head ?? "") });
  const token = `${hash}${items.size ? "." : ""}${[...items].map(([k, v]) => k + v.state).join("")}`;
  const binding: MoveBinding = { hash, token, files, heads };

  if (opts.binding !== undefined && opts.binding.split(".")[0] !== hash) {
    // Compared item by item against the OLD token: changed, new in the plan, or dropped out of it.
    const old = new Map<string, string>();
    for (const m of (opts.binding.split(".")[1] ?? "").match(/[fdh][0-9a-f]{12}/g) ?? []) old.set(m.slice(0, 1 + TAG), m.slice(1 + TAG));
    const changed: { root: string; path: string; what: "content" | "head" | "added" | "dropped" }[] = [];
    let unknown = 0;
    if (old.size) {
      for (const [k, v] of items) {
        if (!old.has(k)) changed.push({ root: v.root, path: v.path, what: "added" });
        else if (old.get(k) !== v.state) changed.push({ root: v.root, path: v.path, what: v.what });
      }
      const known = new Map<string, { root: string; path: string }>();
      for (const sc of scanned) known.set(`f${tagOf(`f\0${sc.root}\0${sc.rel}`)}`, { root: sc.root, path: sc.rel });
      for (const r of all) known.set(`h${tagOf(`h\0${r}`)}`, { root: r, path: "" });
      for (const k of old.keys()) {
        if (items.has(k)) continue;
        const w = known.get(k);
        if (w) changed.push({ root: w.root, path: w.path, what: "dropped" });
        else unknown++;
      }
    }
    const named = changed.map((c) => (c.what === "head" ? `${c.root}: HEAD moved` : `${c.root}/${c.path} ${c.what === "content" ? "changed" : c.what === "added" ? "is new in the plan" : "dropped out of the plan"}`));
    if (unknown) named.push(`${unknown} more the preview held`);
    throw new FileRefused("stale-plan", `the plan is stale: ${named.length ? named.join(", ") : "what it would change is not what the preview showed"}; preview again`, { changed });
  }

  const counts = { exact: edits.filter((e) => e.class === "exact").length, loose: edits.filter((e) => e.class === "loose").length, persisted: edits.filter((e) => e.class === "persisted").length, unresolved: unresolved.length };
  const plan: MovePlan = {
    schema: 1,
    from: { root: fromRoot, path: fromRel, kind: isDir ? "dir" : "file" },
    to: { root: toRoot, path: toRel },
    fqcns: fqcnsOut,
    groups,
    unresolved,
    counts,
    truncated: u.truncated,
    complete: u.complete && u.truncated === 0 && !u.unresolved.some((x) => x.kind === "limit"),
    timedOut: u.timedOut,
    binding,
    gate: { apply: false, reason: "", languages: [], table: {} as MovePlan["gate"]["table"] },
  };
  plan.gate = gateFor(plan, opts.settings);
  return plan;
}

/**
 * Why `after` cannot replace `before` at `column` of `line`, or null. Inside a quoted literal: its quote, a
 * backslash, a line break, or `${` in a template literal would change what the literal means. Anywhere: a line
 * break. Pure.
 */
export function unwritable(line: string, column: number, before: string, after: string): string | null {
  if (/[\r\n\u2028\u2029]/.test(after)) return "line (it holds a line break)";
  const q = line[column - 2];
  if ((q !== '"' && q !== "'" && q !== "`") || line[column - 1 + before.length] !== q) return null;
  if (after.includes(q)) return `${q === "`" ? "template" : "string"} literal (it holds the literal's quote ${q})`;
  if (after.includes("\\")) return "string literal (it holds a backslash)";
  if (q === "`" && after.includes("${")) return "template literal (it holds ${)";
  return null;
}

const tagOf = (s: string) => crypto.createHash("sha256").update(s).digest("hex").slice(0, TAG);

/**
 * A binding entry's state: a link by what it says, a credentials file by its identity (size, mtime, inode — its
 * bytes are never read), any other file by the sha256 of all its bytes (streamed, confined like every read).
 */
function digestOf(root: string, rel: string, f: FileText | null): { sha256: string; identity?: true } {
  const abs = path.join(root, ...rel.split("/"));
  let l: fs.Stats;
  try {
    l = fs.lstatSync(abs);
  } catch {
    return { sha256: "" };
  }
  if (l.isSymbolicLink()) return { sha256: sha(`l:${fs.readlinkSync(abs)}`) };
  if (isSecretName(path.basename(abs))) return { sha256: sha(`identity:${l.size}:${l.mtimeMs}:${l.ino}`), identity: true };
  if (f) return { sha256: sha(f.buf) };
  return { sha256: streamSha(root, abs, l) };
}

function streamSha(root: string, abs: string, l: fs.Stats): string {
  try {
    const dir = path.dirname(abs);
    if (!l.isFile() || !isInside(root, dir) || fs.realpathSync.native(dir) !== dir) return "";
    const fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const st = fs.fstatSync(fd);
      if (st.ino !== l.ino || st.dev !== l.dev) return "";
      const h = crypto.createHash("sha256");
      const buf = Buffer.alloc(1024 * 1024);
      for (;;) {
        const n = fs.readSync(fd, buf, 0, buf.length, null);
        if (n === 0) break;
        h.update(buf.subarray(0, n));
      }
      return h.digest("hex");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}
