/**
 * The readability floor of the v3 window (road-to-the-workbench-second-pass 6.2):
 * no text under 11px, no text at 60% opacity or less, and every icon-only button
 * has an accessible name. Scans the v3 sources and the `ui/` primitives they
 * render through, so a regression fails here instead of in a person's eyes.
 *
 * Out of scope on purpose: `opacity-0` (hidden until hover or focus) and the
 * keyframes of an animation. Anything else that stays below the floor is named in
 * `EXEMPT` with its reason; a key matches a class string that contains it.
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";

const CODE = import.meta.glob(["./**/*.{tsx,ts}", "../ui/**/*.{tsx,ts}", "!./**/*.test.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

// Vitest turns a CSS `?raw` import into an empty string, so the stylesheets are
// listed through the glob and read from disk.
const CSS_FILES = Object.keys(import.meta.glob(["./**/*.css", "../ui/**/*.css"]));
type NodeFs = { readFileSync(file: string, enc: "utf8"): string };
type NodeUrl = { fileURLToPath(u: URL): string };
const fs = (await import(/* @vite-ignore */ "node:fs" as string)) as NodeFs;
const url = (await import(/* @vite-ignore */ "node:url" as string)) as NodeUrl;
const SOURCES: Record<string, string> = {
  ...CODE,
  ...Object.fromEntries(CSS_FILES.map((f) => [f, fs.readFileSync(url.fileURLToPath(new URL(f, import.meta.url)), "utf8")])),
};

const MIN_PX = 11;
const MAX_FAINT = 60;

/** file → class snippet (or CSS selector) → why it may stay. Only ever shrinks. */
const EXEMPT: Record<string, Record<string, string>> = {
  "./settings.tsx": {
    "text-[7.5px]": "aria-hidden miniature of a terminal theme in the theme picker; a picture, not text to read",
    "rounded-full bg-ac-muted opacity-60": "a line of the same miniature, no text",
  },
  "./live.tsx": { "bg-ac-ok opacity-60": "a segment of the status bar, no text" },
  "./board/ArenaBoard.tsx": { "rounded-full bg-ac-brand opacity-60": "the moving part of a progress bar, no text" },
  "./board/board.css": { ".ab-dim": "transient: dims the other lines only while one path is traced" },
  "./workbench.tsx": {
    "opacity-50": "transient: the tab being dragged, only while it moves",
    "opacity-40": "transient: tabs of other groups, only while a tab drags",
  },
  "./image-editor/bars.tsx": { "opacity-40": "aria-hidden drop zone of a dock, a coloured area without text" },
  "./limits.tsx": { "opacity-50": "the fill of a usage bar from stale data, no text" },
  "../ui/Meters.tsx": { "opacity-60": "the fill of a meter bar from stale data, no text" },
};

type Finding = string;

function classFindings(file: string, literal: string, line: number, out: Finding[]): void {
  const keys = Object.keys(EXEMPT[file] ?? {});
  const exempt = (token: string) => keys.some((k) => k.includes(token) && literal.includes(k));
  for (const m of literal.matchAll(/(?<![\w-])text-\[(\d+(?:\.\d+)?)(px|rem)\]/g)) {
    const px = m[2] === "rem" ? Number(m[1]) * 16 : Number(m[1]);
    if (px < MIN_PX && !exempt(m[0])) out.push(`${file}:${line} ${m[0]} is under ${MIN_PX}px`);
  }
  for (const m of literal.matchAll(/(?<![\w-])(?:[\w-]+:)*opacity-(\d+)\b/g)) {
    const n = Number(m[1]);
    if (n > 0 && n <= MAX_FAINT && !exempt(m[0])) out.push(`${file}:${line} ${m[0]} dims text to ${n}%`);
  }
}

function scanTsx(file: string, code: string): Finding[] {
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Finding[] = [];
  const lineOf = (n: ts.Node) => src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
  const NAMED = new Set(["aria-label", "aria-labelledby", "title", "label"]);
  const onlyElements = (e: ts.Expression | undefined): boolean =>
    !e ||
    (ts.isParenthesizedExpression(e) ? onlyElements(e.expression)
      : ts.isConditionalExpression(e) ? onlyElements(e.whenTrue) && onlyElements(e.whenFalse)
      : ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? onlyElements(e.right)
      : ts.isJsxSelfClosingElement(e) || e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && /icon|glyph/i.test(e.text)));
  const textChild = (c: ts.JsxChild): boolean =>
    (ts.isJsxText(c) && /\S/.test(c.text)) ||
    (ts.isJsxExpression(c) && !!c.expression && !onlyElements(c.expression)) ||
    (ts.isJsxElement(c) && c.children.some(textChild));
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) classFindings(file, n.text, lineOf(n), out);
    else if (ts.isTemplateExpression(n)) classFindings(file, n.getText(src), lineOf(n), out);
    else if (ts.isPropertyAssignment(n) && n.name.getText(src) === "fontSize" && ts.isNumericLiteral(n.initializer) && Number(n.initializer.text) < MIN_PX) {
      out.push(`${file}:${lineOf(n)} fontSize ${n.initializer.text} is under ${MIN_PX}px`);
    } else if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const open = ts.isJsxElement(n) ? n.openingElement : n;
      if (["button", "Button", "Act"].includes(open.tagName.getText(src))) {
        // A spread of props passed through may carry the name; a spread object literal is read like attributes.
        const named = open.attributes.properties.some((a) =>
          ts.isJsxSpreadAttribute(a)
            ? !ts.isObjectLiteralExpression(a.expression) || a.expression.properties.some((p) => !!p.name && NAMED.has(p.name.getText(src).replace(/["']/g, "")))
            : NAMED.has(a.name.getText(src)),
        );
        const text = ts.isJsxElement(n) && n.children.some(textChild);
        if (!named && !text) out.push(`${file}:${lineOf(n)} icon-only button without aria-label or title`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

function scanCss(file: string, code: string): Finding[] {
  const out: Finding[] = [];
  const exempt = EXEMPT[file] ?? {};
  const body = code.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  // Strip keyframes blocks (animation frames, not resting states), keeping line numbers.
  const flat = body.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, (k) => k.replace(/[^\n]/g, " "));
  for (const m of flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim().split("\n").pop()!.trim();
    if (selector in exempt) continue;
    const line = flat.slice(0, m.index! + m[0].indexOf("{")).split("\n").length;
    const fs = /font-size:\s*(\d+(?:\.\d+)?)(px|rem)/.exec(m[2]);
    if (fs && (fs[2] === "rem" ? Number(fs[1]) * 16 : Number(fs[1])) < MIN_PX) out.push(`${file}:${line} ${selector} font-size ${fs[0]}`);
    const op = /(?<![\w-])opacity:\s*(0?\.\d+|0)\s*[;}]?/.exec(m[2]);
    if (op && Number(op[1]) > 0 && Number(op[1]) * 100 <= MAX_FAINT) out.push(`${file}:${line} ${selector} opacity ${op[1]}`);
  }
  return out;
}

const scan = (file: string, code: string) => (file.endsWith(".css") ? scanCss(file, code) : scanTsx(file, code));

describe("readability floor (v3)", () => {
  it("has no text under 11px, no text at 60% opacity or less, and names every icon-only button", () => {
    const files = Object.keys(SOURCES);
    expect(files.length).toBeGreaterThan(50);
    expect(CSS_FILES.length, "the stylesheets are scanned").toBeGreaterThan(0);
    for (const f of CSS_FILES) expect(SOURCES[f]!.length, `${f} is read`).toBeGreaterThan(100);
    const findings = files.flatMap((f) => scan(f, SOURCES[f]!));
    expect(findings, findings.join("\n")).toEqual([]);
  });

  it("catches each kind (self-test)", () => {
    const tsx = [
      'export const A = () => <span className="text-[10.5px] text-ac-muted">x</span>;',
      'export const B = (off: boolean) => <span className={off ? "opacity-60" : ""}>y</span>;',
      'export const C = () => <button type="button" onClick={go}><X /></button>;',
      'export const D = () => <span className="bg-ac-panel opacity-50">Waiting</span>;',
      'export const E = () => <button type="button" aria-label={t("close")}><X /></button>;',
      'export const F = () => <span className="text-[11px] disabled:opacity-45">z</span>;',
      'export const G = () => <button {...{ type: "button" }}><X /></button>;',
      'export const H = (p: object) => <button {...p}><X /></button>;',
    ].join("\n");
    expect(scanTsx("probe.tsx", tsx)).toEqual([
      "probe.tsx:1 text-[10.5px] is under 11px",
      "probe.tsx:2 opacity-60 dims text to 60%",
      "probe.tsx:3 icon-only button without aria-label or title",
      "probe.tsx:4 opacity-50 dims text to 50%",
      "probe.tsx:6 disabled:opacity-45 dims text to 45%",
      "probe.tsx:7 icon-only button without aria-label or title",
    ]);
    const css = ".a {\n  font-size: 10px;\n}\n.b { opacity: 0.6; }\n@keyframes k {\n  50% { opacity: 0.35; }\n}\n.c { opacity: 0.75; }\n";
    expect(scanCss("probe.css", css)).toEqual(["probe.css:1 .a font-size font-size: 10px", "probe.css:4 .b opacity 0.6"]);
  });
});
