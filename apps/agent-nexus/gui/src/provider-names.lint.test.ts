/**
 * Lint: a view never decides by comparing a provider's name. What a provider
 * can do is asked of its capability record (provider-capabilities.ts), which
 * it is shown as of the identity helper (provider-identity.ts). A comparison
 * like `tool === "codex"` meets a fourth provider as "neither", whatever it can do.
 *
 * Parses every non-test .ts/.tsx file under src/ with the TypeScript compiler and
 * counts `===` / `!==` / `==` / `!=` against "claude", "codex" or "antigravity".
 * Files written before the rule are listed in `provider-names-pending.ts` with
 * their count. That list only shrinks: a file not on it has to be clean, a listed
 * file may not gain a comparison, and one that lost comparisons has to be lowered.
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PENDING } from "./provider-names-pending.js";

const SOURCES = import.meta.glob(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./**/*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const NAMES = new Set(["claude", "codex", "antigravity"]);
const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);

type Finding = { file: string; line: number; text: string };

const isName = (e: ts.Expression) => (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) && NAMES.has(e.text);

function scan(file: string, code: string): Finding[] {
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Finding[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isBinaryExpression(n) && EQUALITY.has(n.operatorToken.kind) && (isName(n.left) || isName(n.right))) {
      const { line } = src.getLineAndCharacterOfPosition(n.getStart(src));
      found.push({ file: file.replace(/^\.\//, ""), line: line + 1, text: n.getText(src) });
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return found;
}

const HOW = "ask provider-capabilities.ts for what it can do, or provider-identity.ts for its name and order";

describe("provider-name lint", () => {
  it("no view compares a provider's name; the pending list only shrinks", () => {
    const files = Object.keys(SOURCES);
    expect(files.length).toBeGreaterThan(10);
    const findings = files.flatMap((f) => scan(f, SOURCES[f]!));
    const counts: Record<string, number> = {};
    for (const f of findings) counts[f.file] = (counts[f.file] ?? 0) + 1;
    const problems: string[] = [];
    for (const f of findings) if (!(f.file in PENDING)) problems.push(`${f.file}:${f.line}  ${f.text}  — ${HOW}`);
    for (const [file, n] of Object.entries(PENDING)) {
      const now = counts[file] ?? 0;
      if (now > n) problems.push(...findings.filter((f) => f.file === file).map((f) => `${f.file}:${f.line}  ${f.text}  (pending file: ${n} allowed, ${now} found) — ${HOW}`));
      else if (now < n) problems.push(`${file}: ${now} left of ${n} pending — lower it in provider-names-pending.ts${now === 0 ? " (remove the line)" : ""}`);
    }
    expect(problems, `provider-name comparisons:\n${problems.join("\n")}`).toEqual([]);
  });

  it("the converted files and the two helpers stay off the list", () => {
    for (const f of ["v3/limits.tsx", "provider-capabilities.ts", "provider-identity.ts"]) {
      expect(PENDING).not.toHaveProperty(f);
      expect(SOURCES[`./${f}`], f).toBeTruthy();
    }
  });

  it("catches a comparison either way round, in .ts and .tsx (self-test)", () => {
    const probe = [
      'export const a = (t: string) => t === "codex";',
      'export const b = (t: string) => "claude" !== t;',
      "export const c = (t: string) => t == `antigravity`;",
      'export const d = (t: string) => t === "gemini" || t.startsWith("claude") || ["codex"].includes(t);',
    ].join("\n");
    expect(scan("./clean.ts", probe).map((f) => f.text)).toEqual(['t === "codex"', '"claude" !== t', "t == `antigravity`"]);
    expect(scan("./clean.tsx", 'export const V = ({ t }: { t: string }) => <b>{t === "claude" ? "x" : "y"}</b>;').map((f) => f.line)).toEqual([1]);
  });
});
