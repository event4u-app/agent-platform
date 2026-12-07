/**
 * PHP for find usages (R8): a small tokenizer and PHP's own name resolution — fully
 * qualified, qualified through an imported first segment, unqualified through an import,
 * else the file's namespace — so the same short name in another namespace is never a
 * reference. Class imports only (`use function`/`use const` and closure `use` are not;
 * a trait `use` inside a class body is a reference to the trait). Comments other than
 * docblocks are skipped. Pure.
 */

import { scanText } from "../vendor/secret-guard/index.js";
import type { RefClass, RefKind } from "./refs-types.js";

/** The class whose `morphMap`/`enforceMorphMap` stores class names in the database. */
const RELATION = "illuminate\\database\\eloquent\\relations\\relation";

interface Tok {
  t: "name" | "var" | "str" | "doc" | "op";
  v: string;
  line: number;
  col: number;
}

const NAME = /\\?[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*(?:\\[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)*/y;
const IDENT = /[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*/y;
const NUMBER = /\d[\w.]*/y;
const OPS = ["?->", "...", "::", "=>", "->", "??", "&&", "||", "#["];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  let col = 1;
  const to = (end: number) => {
    for (; i < end; i++) {
      if (src.charCodeAt(i) === 10) {
        line++;
        col = 1;
      } else col++;
    }
  };
  let php = false;
  while (i < n) {
    if (!php) {
      const m = /<\?(?:php\b|=)/gi;
      m.lastIndex = i;
      const r = m.exec(src);
      if (!r) break;
      to(r.index + r[0].length);
      php = true;
      continue;
    }
    const c = src[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v") {
      to(i + 1);
      continue;
    }
    const start = { line, col };
    if (c === "?" && src[i + 1] === ">") {
      to(i + 2);
      php = false;
      continue;
    }
    if ((c === "#" && src[i + 1] !== "[") || (c === "/" && src[i + 1] === "/")) {
      let j = i;
      while (j < n && src[j] !== "\n" && !(src[j] === "?" && src[j + 1] === ">")) j++;
      to(j);
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      const end = e < 0 ? n : e + 2;
      if (src[i + 2] === "*" && src[i + 3] !== "/") out.push({ t: "doc", v: src.slice(i, end), ...start });
      to(end);
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < n && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      const raw = src.slice(i + 1, Math.min(j, n));
      const v = c === "'" ? raw.replace(/\\([\\'])/g, "$1") : raw.replace(/\\([\\"$])/g, "$1");
      out.push({ t: "str", v, ...start });
      to(Math.min(j + 1, n));
      continue;
    }
    if (c === "<" && src.startsWith("<<<", i)) {
      const m = /^<<<[ \t]*(["']?)([A-Za-z_]\w*)\1\r?\n/.exec(src.slice(i, i + 256));
      if (m) {
        const close = new RegExp(`\\n[ \\t]*${m[2]}\\b`, "g");
        close.lastIndex = i + m[0].length - 1;
        const r = close.exec(src);
        const end = r ? r.index + r[0].length : n;
        out.push({ t: "str", v: src.slice(i + m[0].length, r ? r.index : n), ...start });
        to(end);
        continue;
      }
    }
    if (c === "$") {
      IDENT.lastIndex = i + 1;
      const m = IDENT.exec(src);
      if (m) {
        out.push({ t: "var", v: `$${m[0]}`, ...start });
        to(i + 1 + m[0].length);
        continue;
      }
    }
    NAME.lastIndex = i;
    const nm = NAME.exec(src);
    if (nm) {
      out.push({ t: "name", v: nm[0], ...start });
      to(i + nm[0].length);
      continue;
    }
    NUMBER.lastIndex = i;
    const num = NUMBER.exec(src);
    if (num) {
      to(i + num[0].length);
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i)) ?? c;
    out.push({ t: "op", v: op, ...start });
    to(i + op.length);
  }
  return out;
}

const BUILTIN = new Set([
  "self", "static", "parent", "int", "float", "string", "bool", "array", "iterable", "callable", "object", "mixed", "void", "never", "null",
  "false", "true", "integer", "boolean", "double", "resource", "list", "scalar", "numeric", "positive-int", "class-string", "non-empty-string",
]);
const KEYWORDS = new Set(
  ("abstract and as break case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif " +
    "endswitch endwhile enum extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof " +
    "interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait " +
    "try unset use var while xor yield").split(" "),
);
const DECLARES = new Set(["class", "interface", "trait", "enum"]);
const DOC_TAG = /@(param|return|var|throws|property(?:-read|-write)?|method|mixin|see|uses|extends|implements|use|template-(?:extends|implements|use)|(?:phpstan|psalm)-(?:param|return|var|property|method|mixin|extends|implements|use))\b/g;
const DOC_NAME = /\\?[A-Za-z_][A-Za-z0-9_]*(?:\\[A-Za-z_][A-Za-z0-9_]*)*/g;

/** The class-likes a file declares, as written (namespace + name). */
export function phpDeclarations(src: string): string[] {
  const toks = tokenize(src).filter((t) => t.t !== "doc");
  const out: string[] = [];
  let ns = "";
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== "name") continue;
    const low = t.v.toLowerCase();
    if (low === "namespace" && (toks[i + 1]?.t === "name" || toks[i + 1]?.v === "{")) {
      ns = toks[i + 1].t === "name" ? toks[i + 1].v.replace(/^\\/, "") : "";
      continue;
    }
    const prev = toks[i - 1];
    if (DECLARES.has(low) && toks[i + 1]?.t === "name" && !(prev && (prev.v === "::" || prev.v === "->" || prev.v === "?->" || prev.v.toLowerCase() === "new"))) {
      out.push(ns ? `${ns}\\${toks[i + 1].v}` : toks[i + 1].v);
    }
  }
  return out;
}

/** PSR-4 prefixes of one composer.json (autoload and autoload-dev), each with its folders as written. */
export function psr4Of(text: string): { prefix: string; dir: string }[] {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return [];
  }
  const out: { prefix: string; dir: string }[] = [];
  for (const sect of ["autoload", "autoload-dev"]) {
    const map = (j as Record<string, Record<string, unknown> | undefined>)?.[sect]?.["psr-4"];
    if (!map || typeof map !== "object") continue;
    for (const [prefix, dirs] of Object.entries(map as Record<string, unknown>)) {
      for (const d of Array.isArray(dirs) ? dirs : [dirs]) if (typeof d === "string") out.push({ prefix: prefix.replace(/^\\/, ""), dir: d });
    }
  }
  return out;
}

export interface PhpHit {
  line: number;
  column: number;
  kind: RefKind;
  cls: RefClass;
  /** The name or string as written. */
  text: string;
  /** The target's FQCN, lower-cased. */
  fqcn: string;
  needsEdit: boolean;
  reason?: string;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A matcher for the FQCNs as text: one or two backslashes between segments, an optional leading one, whole names only. */
export function fqcnText(fqcns: readonly string[]): RegExp | null {
  if (!fqcns.length) return null;
  const alts = fqcns.map((f) => f.split("\\").map(esc).join("\\\\{1,2}"));
  return new RegExp(`(?<![\\w\\\\])\\\\{0,2}(?:${alts.join("|")})(?![\\w]|\\\\{1,2}\\w)`, "gi");
}

/**
 * Every place `src` refers to one of `targets` (lower-cased FQCNs), plus class names built
 * at run time from a string that is a namespace prefix of a target.
 */
export function scanPhp(src: string, targets: ReadonlySet<string>): PhpHit[] {
  const toks = tokenize(src);
  const code: Tok[] = [];
  const docsAt: { at: number; tok: Tok }[] = [];
  for (const t of toks) {
    if (t.t === "doc") docsAt.push({ at: code.length, tok: t });
    else code.push(t);
  }
  const hits: PhpHit[] = [];
  const asText = fqcnText([...targets]);
  const prefixes = new Set<string>();
  for (const f of targets) {
    const parts = f.split("\\");
    for (let k = 1; k < parts.length; k++) prefixes.add(`${parts.slice(0, k).join("\\")}\\`);
  }

  let ns = "";
  let imports = new Map<string, string>();
  let depth = 0;
  let nsDepth = 0;
  let nsBrace = false;
  let paren = 0;
  let morphAt = -1;
  let morphKey: string | null = null;
  let list = false;
  let traitUse = false;
  let catchAt = -1;
  const attrs: number[] = [];
  let bracket = 0;

  const isOp = (t: Tok | undefined, v: string) => t?.t === "op" && t.v === v;
  const resolve = (written: string): { fq: string; kind: RefKind; needsEdit: boolean } => {
    if (written.startsWith("\\")) return { fq: written.slice(1), kind: "php-fqcn", needsEdit: true };
    const low = written.toLowerCase();
    if (low.startsWith("namespace\\")) return { fq: ns ? `${ns}\\${written.slice(10)}` : written.slice(10), kind: "php-fqcn", needsEdit: true };
    const cut = written.indexOf("\\");
    if (cut > 0) {
      const imp = imports.get(low.slice(0, cut));
      if (imp) return { fq: `${imp}${written.slice(cut)}`, kind: "php-name", needsEdit: true };
      return { fq: ns ? `${ns}\\${written}` : written, kind: "php-fqcn", needsEdit: true };
    }
    const imp = imports.get(low);
    if (imp) return { fq: imp, kind: "php-name", needsEdit: false };
    return { fq: ns ? `${ns}\\${written}` : written, kind: "php-same-namespace", needsEdit: true };
  };
  const hit = (t: { line: number; col: number }, text: string, kind: RefKind, fqLow: string, needsEdit: boolean) => {
    if (morphAt >= 0 && paren > morphAt) {
      // Stored in data: shown, never edited by a move (R8). The key is file content: named only when it is short and holds no credential.
      const key = morphKey !== null && morphKey.length <= 120 && scanText(morphKey).length === 0 ? morphKey : null;
      hits.push({ line: t.line, column: t.col, kind: "php-morph-map", cls: "persisted", text, fqcn: fqLow, needsEdit: false, reason: key !== null ? `the morph map stores "${key}" for this class in the database` : "the morph map stores an alias for this class in the database" });
    } else hits.push({ line: t.line, column: t.col, kind, cls: "exact", text, fqcn: fqLow, needsEdit });
  };
  const refName = (t: Tok) => {
    const low = t.v.toLowerCase();
    if (!t.v.includes("\\") && (BUILTIN.has(low) || KEYWORDS.has(low))) return;
    const r = resolve(t.v);
    const fq = r.fq.toLowerCase();
    if (targets.has(fq)) hit(t, t.v, r.kind, fq, r.needsEdit);
  };

  /** From the name at `i` forward: a type when a variable (or `...`, `&$x`) follows, through `|`/`&` alternatives and DNF parentheses. */
  const typeAhead = (i: number) => {
    let k = i + 1;
    for (let steps = 0; k < code.length && steps < 16; steps++) {
      const t = code[k];
      if (t.t === "var" || isOp(t, "...")) return true;
      if (isOp(t, "&") && (code[k + 1]?.t === "var" || isOp(code[k + 1], "..."))) return true;
      if (isOp(t, ")")) {
        k++;
        continue;
      }
      if (isOp(t, "|") || isOp(t, "&")) {
        k++;
        if (isOp(code[k], "(")) k++;
        if (code[k]?.t !== "name" || KEYWORDS.has(code[k].v.toLowerCase())) return false;
        k++;
        continue;
      }
      return false;
    }
    return false;
  };
  /** A return type: back over names, `?`, `|`, `&` and DNF parentheses (`(A&B)|null`) to a `:` after the `)` of a function or fn's parameter list. */
  const returnType = (i: number) => {
    let k = i - 1;
    while (k >= 0 && ((code[k].t === "name" && !KEYWORDS.has(code[k].v.toLowerCase())) || (code[k].t === "op" && ["?", "|", "&", "(", ")"].includes(code[k].v) && !(code[k].v === ")" && isOp(code[k + 1], ":"))))) k--;
    if (!isOp(code[k], ":") || !isOp(code[k - 1], ")")) return false;
    let d = 0;
    for (let p = k - 1; p >= 0; p--) {
      if (isOp(code[p], ")")) d++;
      else if (isOp(code[p], "(") && --d === 0) {
        const before = code[p - 1];
        const low = before?.t === "name" ? before.v.toLowerCase() : "";
        return low === "fn" || low === "function" || (before?.t === "name" && (code[p - 2]?.v.toLowerCase() === "function" || isOp(code[p - 2], "&")));
      }
    }
    return false;
  };
  const isClassRef = (i: number) => {
    const t = code[i];
    const low = t.v.toLowerCase();
    if (!t.v.includes("\\") && (BUILTIN.has(low) || KEYWORDS.has(low))) return false;
    const prev = code[i - 1];
    const next = code[i + 1];
    if (prev?.t === "op" && (prev.v === "->" || prev.v === "?->" || prev.v === "::")) return false;
    if (isOp(next, "::")) return true;
    const pl = prev?.t === "name" ? prev.v.toLowerCase() : "";
    if (pl === "new" || pl === "extends" || pl === "implements" || pl === "instanceof" || pl === "insteadof") return true;
    if ((list || traitUse) && isOp(prev, ",")) return true;
    if (traitUse && pl === "use") return true;
    if (attrs.length && attrs[attrs.length - 1] === bracket && (isOp(prev, "#[") || isOp(prev, ","))) return true;
    if (catchAt >= 0 && paren === catchAt) return true;
    if (pl === "function" || pl === "fn" || pl === "const") return false;
    return typeAhead(i) || returnType(i);
  };

  const doc = (d: Tok) => {
    const lines = d.v.split(/\r\n|\r|\n/);
    lines.forEach((text, n) => {
      const lineNo = d.line + n;
      const base = n === 0 ? d.col - 1 : 0;
      for (const m of text.matchAll(DOC_TAG)) {
        let rest = text.slice(m.index! + m[0].length);
        const restAt = m.index! + m[0].length;
        if (m[1] !== "method") rest = typeExpr(rest);
        else rest = rest.replace(/\*\/.*$/, "");
        for (const nm of rest.matchAll(DOC_NAME)) {
          const low = nm[0].toLowerCase();
          if (!nm[0].includes("\\") && (BUILTIN.has(low) || KEYWORDS.has(low))) continue;
          const r = resolve(nm[0]);
          const fq = r.fq.toLowerCase();
          if (targets.has(fq)) hits.push({ line: lineNo, column: base + restAt + nm.index! + 1, kind: "php-phpdoc", cls: "exact", text: nm[0], fqcn: fq, needsEdit: r.kind !== "php-name" || r.needsEdit });
        }
      }
    });
  };

  const str = (i: number) => {
    const t = code[i];
    if (asText) {
      asText.lastIndex = 0;
      for (const m of t.v.matchAll(asText)) {
        const fq = m[0].replace(/\\\\/g, "\\").replace(/^\\/, "").toLowerCase();
        if (!targets.has(fq)) continue;
        if (morphAt >= 0 && paren > morphAt) hit(t, m[0], "php-class-string", fq, true);
        else hits.push({ line: t.line, column: t.col, kind: "php-class-string", cls: "loose", text: m[0], fqcn: fq, needsEdit: false });
      }
    }
    const v = t.v.replace(/^\\/, "").toLowerCase();
    if (v.endsWith("\\") && v.length > 1 && prefixes.has(v) && (isOp(code[i + 1], ".") || isOp(code[i - 1], "."))) {
      const fq = [...targets].find((f) => f.startsWith(v))!;
      hits.push({ line: t.line, column: t.col, kind: "php-dynamic-class", cls: "unresolved", text: t.v, fqcn: fq, needsEdit: false, reason: `a class name put together at run time from "${t.v}"; it may name this class` });
    }
  };

  const parseUse = (i: number): number => {
    let k = i + 1;
    const kw = code[k]?.t === "name" ? code[k].v.toLowerCase() : "";
    if (kw === "function" || kw === "const") {
      while (k < code.length && !isOp(code[k], ";")) k++;
      return k;
    }
    const item = (nameTok: Tok, prefix: string, k2: number): number => {
      let alias: string | null = null;
      if (code[k2]?.t === "name" && code[k2].v.toLowerCase() === "as" && code[k2 + 1]?.t === "name") {
        alias = code[k2 + 1].v;
        k2 += 2;
      }
      const fq = `${prefix}${nameTok.v.replace(/^\\/, "")}`;
      imports.set((alias ?? fq.slice(fq.lastIndexOf("\\") + 1)).toLowerCase(), fq);
      if (targets.has(fq.toLowerCase())) hits.push({ line: nameTok.line, column: nameTok.col, kind: "php-use", cls: "exact", text: nameTok.v, fqcn: fq.toLowerCase(), needsEdit: true });
      return k2;
    };
    while (k < code.length) {
      const t = code[k];
      if (t.t === "name") {
        if (isOp(code[k + 1], "\\") && isOp(code[k + 2], "{")) {
          const prefix = `${t.v.replace(/^\\/, "")}\\`;
          k += 3;
          while (k < code.length && !isOp(code[k], "}")) {
            const g = code[k];
            const gl = g.t === "name" ? g.v.toLowerCase() : "";
            if (gl === "function" || gl === "const") {
              while (k < code.length && !isOp(code[k], ",") && !isOp(code[k], "}")) k++;
              continue;
            }
            if (g.t === "name") k = item(g, prefix, k + 1);
            else k++;
          }
          k++;
          continue;
        }
        k = item(t, "", k + 1);
        continue;
      }
      if (isOp(t, ";")) return k;
      k++;
    }
    return k;
  };

  let d = 0;
  for (let i = 0; i < code.length; i++) {
    while (d < docsAt.length && docsAt[d].at <= i) doc(docsAt[d++].tok);
    const t = code[i];
    if (t.t === "op") {
      switch (t.v) {
        case "{":
          if (nsBrace) {
            nsDepth = depth + 1;
            nsBrace = false;
          }
          depth++;
          list = false;
          traitUse = false;
          break;
        case "}":
          depth--;
          if (depth < nsDepth) {
            ns = "";
            imports = new Map();
            nsDepth = 0;
          }
          break;
        case ";":
          traitUse = false;
          break;
        case "(":
          paren++;
          break;
        case ")":
          if (catchAt === paren) catchAt = -1;
          paren--;
          if (morphAt >= 0 && paren <= morphAt) {
            morphAt = -1;
            morphKey = null;
          }
          break;
        case "#[":
          bracket++;
          attrs.push(bracket);
          break;
        case "[":
          bracket++;
          break;
        case "]":
          if (attrs.length && attrs[attrs.length - 1] === bracket) attrs.pop();
          bracket--;
          break;
        case "=>":
          if (morphAt >= 0 && code[i - 1]?.t === "str") morphKey = code[i - 1].v;
          break;
      }
      continue;
    }
    if (t.t === "str") {
      str(i);
      continue;
    }
    if (t.t !== "name") continue;
    const low = t.v.toLowerCase();
    if (low === "namespace" && (code[i + 1]?.t === "name" || isOp(code[i + 1], "{"))) {
      ns = code[i + 1].t === "name" ? code[i + 1].v.replace(/^\\/, "") : "";
      imports = new Map();
      if (code[i + 1].t === "name") i++;
      if (isOp(code[i + 1], "{")) nsBrace = true;
      else nsDepth = depth;
      continue;
    }
    if (low === "use" && !isOp(code[i + 1], "(")) {
      if (depth === nsDepth) {
        i = parseUse(i);
        continue;
      }
      traitUse = true;
      continue;
    }
    if (low === "implements" || (low === "extends" && code.slice(Math.max(0, i - 3), i).some((x) => x.t === "name" && x.v.toLowerCase() === "interface"))) list = true;
    if (low === "catch" && isOp(code[i + 1], "(")) catchAt = paren + 1;
    // The receiver resolves through the file's imports and namespace, like any class name: `R::morphMap` with `use …\\Relation as R` counts, `Other\\Relation::morphMap` does not.
    if (isOp(code[i + 1], "::") && /^(enforce)?morphmap$/i.test(code[i + 2]?.v ?? "") && isOp(code[i + 3], "(") && resolve(t.v).fq.toLowerCase() === RELATION) morphAt = paren;
    if (isClassRef(i)) refName(t);
  }
  while (d < docsAt.length) doc(docsAt[d++].tok);
  return hits;
}

/** The leading type expression of a docblock tag's text: up to whitespace outside brackets, a `$` or the end. */
function typeExpr(s: string): string {
  let i = 0;
  while (i < s.length && /\s/.test(s[i])) i++;
  let depth = 0;
  const start = i;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "<" || c === "{" || c === "(" || c === "[") depth++;
    else if (c === ">" || c === "}" || c === ")" || c === "]") depth--;
    else if (c === "$" && depth <= 0) break;
    else if (/\s/.test(c) && depth <= 0) break;
    if (s.startsWith("*/", i)) break;
  }
  return s.slice(start, i);
}
