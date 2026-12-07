/**
 * TS/JS for find usages (R8): the module specifiers a file names, read from its text with
 * comments blanked (a keyword inside a string or comment is not an import), and the
 * tsconfig/jsconfig `paths` + `baseUrl` a bare specifier resolves through. Resolution
 * itself (./refs.ts) asks a set of known files, so no path is stat'ed to answer it. Pure.
 */

import type { RefKind } from "./refs-types.js";

const REGEX_BEFORE = new Set([..."(,=:[!&|?{};+-*%<>~^"]);

/**
 * `code`: the text with comments turned into spaces (newlines kept, offsets unchanged).
 * `bare`: the same with the inside of strings, templates and regular expressions blanked too.
 */
export function maskJs(src: string): { code: string; bare: string } {
  const code = src.split("");
  const bare = src.split("");
  const n = src.length;
  const blank = (arr: string[], a: number, b: number) => {
    for (let k = a; k < b && k < n; k++) if (arr[k] !== "\n" && arr[k] !== "\r") arr[k] = " ";
  };
  let last = "";
  let lastWord = "";
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      let j = i;
      while (j < n && src[j] !== "\n") j++;
      blank(code, i, j);
      blank(bare, i, j);
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      const j = e < 0 ? n : e + 2;
      blank(code, i, j);
      blank(bare, i, j);
      i = j;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === "\\") j++;
        else if (c !== "`" && src[j] === "\n") break;
        j++;
      }
      blank(bare, i + 1, j);
      i = j + 1;
      last = c;
      lastWord = "";
      continue;
    }
    if (c === "/" && (last === "" || REGEX_BEFORE.has(last) || ["return", "typeof", "case", "do", "else", "in", "of", "yield", "await", "void"].includes(lastWord))) {
      let j = i + 1;
      let cls = false;
      while (j < n && src[j] !== "\n") {
        if (src[j] === "\\") j++;
        else if (src[j] === "[") cls = true;
        else if (src[j] === "]") cls = false;
        else if (src[j] === "/" && !cls) break;
        j++;
      }
      blank(bare, i + 1, j);
      i = j + 1;
      last = "/";
      lastWord = "";
      continue;
    }
    if (/[\w$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(src[j])) j++;
      lastWord = src.slice(i, j);
      last = src[j - 1];
      i = j;
      continue;
    }
    if (!/\s/.test(c)) {
      last = c;
      lastWord = "";
    }
    i++;
  }
  return { code: code.join(""), bare: bare.join("") };
}

export interface Spec {
  kind: RefKind;
  /** The specifier as written; for a template with `${`, the part before it. */
  spec: string;
  /** Offset of the specifier's first character in the text. */
  at: number;
  /** A template literal whose value is built at run time. */
  dynamic?: boolean;
}

const RULES: { re: RegExp; kind: RefKind; word: string }[] = [
  { re: /\bimport\s+[\w$]+\s*=\s*require\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g, kind: "ts-import", word: "import" },
  { re: /\bimport\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s*from\s*)?(["'])([^"'\n]+)\1/g, kind: "ts-import", word: "import" },
  { re: /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(["'])([^"'\n]+)\1/g, kind: "ts-reexport", word: "export" },
  { re: /\b(?:vi|jest)\.(?:mock|doMock|unmock|requireActual|importActual|importMock)\s*\(\s*(["'])([^"'\n]+)\1/g, kind: "ts-mock", word: "" },
  { re: /\brequire\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g, kind: "ts-require", word: "require" },
];

/** Every module specifier `src` names, at most one per specifier position. */
export function specifiersOf(src: string): Spec[] {
  const { code, bare } = maskJs(src);
  const out: Spec[] = [];
  const seen = new Set<number>();
  for (const r of RULES) {
    for (const m of code.matchAll(r.re)) {
      const start = m.index!;
      const word = r.word || code.slice(start, code.indexOf(".", start));
      if (!bare.startsWith(word, start)) continue;
      if (start > 0 && code[start - 1] === ".") continue;
      const at = start + m[0].lastIndexOf(m[1] + m[2]) + 1;
      if (seen.has(at)) continue;
      seen.add(at);
      out.push({ kind: r.kind, spec: m[2], at });
    }
  }
  for (const s of dynamicImports(code, bare)) if (!seen.has(s.at)) out.push(s);
  return out.sort((a, b) => a.at - b.at);
}

/**
 * `import(…)`: exact only when the whole argument is one string literal (an options object
 * may follow); a literal joined with `+`, or a template with `${…}`, is put together at run
 * time — its fixed start is kept, marked `dynamic`.
 */
function dynamicImports(code: string, bare: string): Spec[] {
  const out: Spec[] = [];
  for (const m of code.matchAll(/\bimport\s*\(\s*(["'`])/g)) {
    const start = m.index!;
    if (!bare.startsWith("import", start) || (start > 0 && code[start - 1] === ".")) continue;
    const q = m[1];
    const open = start + m[0].length - 1;
    let j = open + 1;
    while (j < code.length && code[j] !== q) {
      if (code[j] === "\\") j++;
      else if (q !== "`" && code[j] === "\n") break;
      j++;
    }
    if (code[j] !== q) continue;
    const raw = code.slice(open + 1, j);
    const cut = q === "`" ? raw.indexOf("${") : -1;
    const whole = cut < 0 && /^\s*[),]/.test(code.slice(j + 1, j + 201));
    if (whole) out.push({ kind: "ts-dynamic-import", spec: raw, at: open + 1 });
    else out.push({ kind: "ts-unresolved-import", spec: cut < 0 ? raw : raw.slice(0, cut), at: open + 1, dynamic: true });
  }
  return out;
}

/** JSON with comments and trailing commas, as tsc reads a tsconfig. Null when it is not JSON then either. */
export function parseJsonc(text: string): unknown {
  const { code, bare } = maskJs(text.replace(/^﻿/, ""));
  let out = "";
  for (let i = 0; i < code.length; i++) {
    if (bare[i] === "," && /^\s*[}\]]/.test(bare.slice(i + 1, i + 200))) continue;
    out += code[i];
  }
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

export const TS_EXTS = [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".json"];
export const SCRIPT_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue)$/i;
const SWAP: Record<string, string[]> = { ".js": [".ts", ".tsx", ".d.ts"], ".jsx": [".tsx"], ".mjs": [".mts", ".d.mts"], ".cjs": [".cts", ".d.cts"] };
/** A TypeScript source: it imports `./x.js` meaning `./x.ts` first. */
export const TS_SOURCE = /\.(ts|tsx|mts|cts)$/i;

/**
 * Where a specifier's base may land, in the order TypeScript tries: for an importer that is
 * TypeScript (`fromTs`) a `.js`/`.mjs`/`.cjs` specifier means the TS source first, then as
 * written; otherwise as written first. Then with an extension, then `/index.*`.
 */
export function probes(base: string, join: (a: string, b: string) => string, fromTs = false): string[] {
  const ext = /\.[cm]?jsx?$/i.exec(base)?.[0].toLowerCase();
  const swapped = ext ? (SWAP[ext] ?? []).map((to) => base.slice(0, -ext.length) + to) : [];
  const out = fromTs ? [...swapped, base] : [base, ...swapped];
  for (const e of TS_EXTS) out.push(base + e);
  for (const e of TS_EXTS) out.push(join(base, `index${e}`));
  return out;
}

/** The `paths` keys that match `spec`, in the order TypeScript picks: an exact key first, then the longest prefix before `*`. */
export function pathsMatches<T extends { pattern: string }>(paths: readonly T[], spec: string): { p: T; star: string }[] {
  return paths
    .map((p) => ({ p, star: matchPattern(p.pattern, spec) }))
    .filter((x): x is { p: T; star: string } => x.star !== null)
    .sort((a, b) => rankOf(b.p.pattern) - rankOf(a.p.pattern));
}
const rankOf = (pattern: string) => (pattern.includes("*") ? pattern.indexOf("*") : Number.MAX_SAFE_INTEGER);

/** A `paths` key matched against a specifier: the text in place of `*`, or null. Exact keys match only themselves. */
export function matchPattern(pattern: string, spec: string): string | null {
  const star = pattern.indexOf("*");
  if (star < 0) return pattern === spec ? "" : null;
  const pre = pattern.slice(0, star);
  const post = pattern.slice(star + 1);
  if (spec.length < pre.length + post.length || !spec.startsWith(pre) || !spec.endsWith(post)) return null;
  return spec.slice(pre.length, spec.length - post.length);
}
