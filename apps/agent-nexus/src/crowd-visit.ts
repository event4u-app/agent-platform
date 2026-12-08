/**
 * The visit check of a crowd run (review round 2, findings 1, 5 and 10). A
 * visit is ONE self-contained Playwright test: its only import is
 * `@playwright/test` (or `playwright/test`), it holds exactly one `test(` call,
 * and it cannot reach anything that changes how the browser is launched or
 * connected (`test.use`, launch / proxy / connect options, a second browser
 * or context), adds tests or retries, or reaches Node directly (`fetch`,
 * `process`, `require`, dynamic `import`, globals, computed member access,
 * escape sequences that spell identifiers).
 *
 * It is a strict token scan over the raw source, not a parser: comments and
 * strings get no pass, and a word that only looks like one of the refused
 * tokens is refused too. Loop words (`for`, `while`, `do`, `forEach`, `.map(`)
 * are refused anywhere, and the one `test(` call must sit at the top level as
 * a statement of its own — outside every bracket and after nothing but `;`,
 * `}` or the start, measured on the source with strings, templates and
 * comments blanked (review round 3, finding 8). So that nothing inside a
 * regular expression can fake a bracket, a `/` outside a string or comment
 * (division, a regular expression literal) is refused. It errs towards refusing a harmless visit rather than
 * letting a harmful one through; a refused visit is rewritten, never waved on.
 *
 * Residual, stated: the visit still runs as code in Node under the person's
 * account. This check narrows what it can name; it does not sandbox it. Browser
 * traffic is bounded by the gate proxy (`crowd-proxy.ts`), not by this check.
 */

/** A longer visit is not a visit. */
export const MAX_VISIT_CHARS = 64 * 1024;

const ALLOWED_MODULE = /^(?:@playwright\/test|playwright\/test)$/;
const IMPORT_LINE = /\bimport\s*\{([^}]*)\}\s*from\s*(["'])([^"']+)\2\s*;?/g;
const SPECIFIER = /^(?:test|expect)$/;

/** Words and fragments a visit may not contain anywhere, with what each guards. */
const REFUSED: readonly (readonly [RegExp, string])[] = [
  [/\btest\s*\.\s*use\b/, "test.use"],
  [/launchOptions/, "launchOptions"],
  [/proxy/i, "proxy"],
  [/connectOptions/, "connectOptions"],
  [/browserType/, "browserType"],
  [/\bchromium\b/i, "chromium"],
  [/\bfirefox\b/i, "firefox"],
  [/\bwebkit\b/i, "webkit"],
  [/newContext/, "newContext"],
  [/\bnewPage\b/, "newPage"],
  [/\brequest\s*\./, "request."],
  [/APIRequest/, "APIRequest"],
  [/\bretries\b/, "retries"],
  [/describe\s*\.\s*configure/, "describe.configure"],
  [/\btest\s*\.\s*describe\b/, "test.describe"],
  [/\bdescribe\b/, "describe"],
  [/\bfetch\s*\(/, "fetch("],
  [/\brequire\s*\(/, "require("],
  [/\bimport\s*\(/, "import("],
  [/\bimport\s*\.\s*meta\b/, "import.meta"],
  [/\bprocess\b/, "process"],
  [/child_process/, "child_process"],
  [/\bnode:/, "node:"],
  [/\bglobalThis\b/, "globalThis"],
  [/\bglobal\b/, "global"],
  [/\bReflect\b/, "Reflect"],
  [/\beval\b/, "eval"],
  [/\bFunction\b/, "Function"],
  [/\bconstructor\b/, "constructor"],
  [/__proto__|\bprototype\b/, "prototype"],
  [/\bWebSocket\b/, "WebSocket"],
  [/\bEventSource\b/, "EventSource"],
  [/\bXMLHttpRequest\b/, "XMLHttpRequest"],
  [/\bplaywright\s*\./, "the playwright fixture"],
  [/\bbrowser\s*\./, "the browser fixture"],
  [/\bconnect\s*\(/, "connect("],
  [/\blaunch\w*\s*\(/, "launch("],
  [/\\u|\\x/, "an escape sequence"],
  [/(?:[\w$\])]|\?\.)\s*\[/, "computed member access"],
  // Review round 3, finding 8: a loop around the one test() call would register many tests.
  [/\bfor\b/, "for (a loop)"],
  [/\bwhile\b/, "while (a loop)"],
  [/\bdo\b/, "do (a loop)"],
  [/forEach/, "forEach (a loop)"],
  [/\.\s*map\s*\(/, ".map( (a loop)"],
];

/**
 * The source with the contents of strings, template literals and comments
 * replaced by spaces (the code inside a template's `${…}` is kept), or why it
 * cannot be read that way. Pure.
 */
function codeOnly(src: string): { code: string } | { refused: string } {
  const out: string[] = [];
  const templates: number[] = []; // brace depth at each open `${`
  let braces = 0;
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) out.push(src[k] === "\n" ? "\n" : " ");
  };
  // Inside a template literal from `i`: up to its closing backtick or the next `${`.
  const template = (): string | null => {
    const start = i;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === "`") {
        i++;
        blank(start, i);
        return null;
      }
      if (c === "$" && src[i + 1] === "{") {
        i += 2;
        blank(start, i);
        templates.push(++braces);
        return null;
      }
    }
    return "a template literal is not closed";
  };
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      const end = src.indexOf("\n", i);
      const to = end < 0 ? src.length : end;
      blank(i, to);
      i = to;
    } else if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return { refused: "a comment is not closed" };
      blank(i, end + 2);
      i = end + 2;
    } else if (c === "/") {
      return { refused: "the visit holds a / outside a string or comment (division or a regular expression), which the strict check does not read" };
    } else if (c === '"' || c === "'") {
      let k = i + 1;
      for (; k < src.length && src[k] !== c; k++) {
        if (src[k] === "\n" || src[k] === "\r") return { refused: "a string is not closed on its line" };
        if (src[k] === "\\") k++;
      }
      if (k >= src.length) return { refused: "a string is not closed" };
      blank(i, k + 1);
      i = k + 1;
    } else if (c === "`") {
      i++;
      out.push(" ");
      const bad = template();
      if (bad) return { refused: bad };
    } else if (c === "}" && templates.length && templates[templates.length - 1] === braces) {
      templates.pop();
      braces--;
      out.push(" ");
      i++;
      const bad = template();
      if (bad) return { refused: bad };
    } else {
      if (c === "{") braces++;
      else if (c === "}") braces--;
      out.push(c);
      i++;
    }
  }
  if (templates.length) return { refused: "a template literal is not closed" };
  return { code: out.join("") };
}

/** The bracket depth at `at` in code-only text, or null when the brackets do not balance. Pure. */
function depthAt(code: string, at: number): number | null {
  let depth = 0;
  let found: number | null = null;
  for (let k = 0; k < code.length; k++) {
    if (k === at) found = depth;
    const c = code[k];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (--depth < 0) return null;
    }
  }
  return depth === 0 ? found : null;
}

/** The visit is acceptable, or the first reason it is not. Pure. */
export function checkVisit(source: string): { ok: true } | { refused: string } {
  if (typeof source !== "string" || !source.trim()) return { refused: "the visit file is empty" };
  if (source.length > MAX_VISIT_CHARS) return { refused: `the visit file is over ${MAX_VISIT_CHARS} characters; a visit is one short test` };

  // Imports: every `import` / `from "…"` must be one named import of test/expect from Playwright's test module.
  let allowed = 0;
  for (const m of source.matchAll(IMPORT_LINE)) {
    if (!ALLOWED_MODULE.test(m[3]!)) return { refused: `the visit imports ${JSON.stringify(m[3]!.slice(0, 60))}; a visit imports nothing but @playwright/test` };
    const names = m[1]!.split(",").map((x) => x.trim()).filter(Boolean);
    if (!names.length || !names.every((n) => SPECIFIER.test(n))) return { refused: "the visit may import only test and expect from @playwright/test, by those names" };
    allowed++;
  }
  const imports = source.match(/\bimport\b/g)?.length ?? 0;
  const froms = source.match(/\bfrom\s*["']/g)?.length ?? 0;
  if (imports !== allowed || froms !== allowed || /\bexport\b/.test(source)) return { refused: "the visit imports or re-exports something other than test and expect from @playwright/test" };

  // The checked imports are taken out; everything else is scanned as written.
  const body = source.replace(IMPORT_LINE, " ");
  for (const [pattern, what] of REFUSED) {
    if (pattern.test(body)) return { refused: `the visit mentions ${what}, which a crowd visit may not use (the check is strict: comments and strings count too)` };
  }

  // `test` may appear only as the one call and as test.step.
  for (const m of body.matchAll(/\btest\b(\s*\.\s*(\w+))?/g)) {
    const member = m[2];
    if (member !== undefined) {
      if (member !== "step") return { refused: `the visit uses test.${member}; a visit uses only test(…) once and test.step` };
      continue;
    }
    if (body.slice(m.index! + 4).trimStart()[0] !== "(") return { refused: "the visit passes test around; a visit uses only test(…) once and test.step" };
  }
  const calls = body.match(/(?<![.\w$])test\s*\(/g)?.length ?? 0;
  if (calls !== 1) return { refused: `the visit holds ${calls} test calls; a visit is exactly one test` };

  // Review round 3, finding 8: the one call sits at the top level, outside every bracket, so it runs once.
  const lexed = codeOnly(body);
  if ("refused" in lexed) return { refused: lexed.refused };
  const call = [...lexed.code.matchAll(/(?<![.\w$])test\s*\(/g)];
  if (call.length !== 1) return { refused: "the visit's one test call is not plain code" };
  const depth = depthAt(lexed.code, call[0]!.index!);
  if (depth === null) return { refused: "the visit's brackets do not balance" };
  if (depth !== 0) return { refused: "the visit's test call is inside a block, a call or a function; a visit calls test(…) once, at the top level" };
  // And it starts a statement: not the body of an arrow (`() => test(…)`), an operand or an argument.
  const before = lexed.code.slice(0, call[0]!.index!).trimEnd();
  if (before !== "" && !before.endsWith(";") && !before.endsWith("}"))
    return { refused: "the visit's test call does not start a statement; a visit calls test(…) once, at the top level, as a statement of its own" };
  return { ok: true };
}
