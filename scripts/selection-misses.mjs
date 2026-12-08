#!/usr/bin/env node
// Selection misses (roadmap step 2.3): which failed nightly test did a pull
// request's test selection skip?
//
// A pull request runs only the tests scripts/select-tests.mjs selects for it.
// The nightly run runs everything. When a test fails at night, this report
// looks at the pull requests merged since the last green night and names each
// one whose selection did not include that test (a list without it, or "none":
// the product was not reached). A failure no PR skipped is reported as a plain
// failure, not a selection miss. A report only: exit 0, the failed tests have
// already turned the night red.
//
// Approximation: each PR's selection is recomputed now, with the import graph of
// the nightly head, not the graph of the PR's own head. Acceptable because the
// report is a pointer for a person, not a gate: the push to main already ran
// every test of each merge. The graph may have gained or lost edges since a PR,
// so a PR can be named although its own run did select the test, or missed
// although it skipped it; the failed test itself is always listed.
//
//   node scripts/selection-misses.mjs --since <sha> [--head <sha>]
//       [--junit-suite <product>:<suite>] --junit <file> [--junit <file> ...]
//
//   --junit <file>        a JUnit XML file of the nightly run; repeatable.
//   --junit-suite p:s     product and suite (node|gui) for the --junit files
//                         that FOLLOW it, until the next --junit-suite. Needed
//                         for vitest files, whose testcase has only a
//                         gui-relative classname ("src/x.test.ts"). Node's
//                         files carry an absolute `file` attribute under
//                         apps/<product>/dist-test/ and need no flag.
//   --since <sha>         head of the last green nightly run (exclusive).
//   --head <sha>          default HEAD.
//
// Prints markdown to stdout and to $GITHUB_STEP_SUMMARY when set, and one
// `::warning title=Selection miss::...` line per miss.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const PRODUCT_RE = "(agent-nexus|agent-switch)";

function decode(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

function attrsOf(text) {
  const out = {};
  for (const m of text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = decode(m[2] ?? m[3] ?? "");
  return out;
}

const posix = (p) => p.replace(/\\/g, "/");

/** Map one testcase's file/classname to {product, suite, test}, or null. */
function mapCase(attrs, context) {
  for (const raw of [attrs.file, attrs.classname]) {
    if (!raw) continue;
    const p = posix(raw);
    let m = new RegExp(`(?:^|/)apps/${PRODUCT_RE}/dist-test/(.+)$`).exec(p);
    if (m) return { product: m[1], suite: "node", test: m[2] };
    m = new RegExp(`(?:^|/)apps/${PRODUCT_RE}/gui/(.+)$`).exec(p);
    if (m) return { product: m[1], suite: "gui", test: m[2] };
  }
  if (context?.product && context?.suite) {
    const rel = [attrs.file, attrs.classname].map((v) => (v ? posix(v) : "")).find((v) => v && !/^([a-z]:)?\//i.test(v));
    if (rel) return { product: context.product, suite: context.suite, test: rel.replace(/^\.\//, "") };
  }
  return null;
}

/**
 * Failed testcases of one JUnit XML text.
 * @returns {{failures: {product,suite,test,name}[], unmapped: {name,file}[]}}
 */
export function parseJunit(xml, context) {
  const failures = [];
  const unmapped = [];
  const seen = new Set();
  const re = /<testcase\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = attrsOf(m[1]);
    let body = "";
    if (!m[2]) {
      const end = xml.indexOf("</testcase>", re.lastIndex);
      body = end < 0 ? "" : xml.slice(re.lastIndex, end);
    }
    const failed = /<(failure|error)\b/.test(body) || "failure" in attrs;
    if (!failed) continue;
    const name = attrs.name ?? "";
    const mapped = mapCase(attrs, context);
    if (!mapped) {
      unmapped.push({ name, file: attrs.file ?? attrs.classname ?? "" });
      continue;
    }
    const key = `${mapped.product}\0${mapped.suite}\0${mapped.test}`;
    if (seen.has(key)) continue;
    seen.add(key);
    failures.push({ ...mapped, name });
  }
  return { failures, unmapped };
}

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28, shell: false });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

const names = (out) => out.split("\0").filter(Boolean).map(posix);

/**
 * Pull requests merged into the first-parent history of since..head: merge
 * commits "Merge pull request #N" and squash commits whose subject ends "(#N)".
 * @returns {{number:number, sha:string, subject:string, files:string[]}[]} oldest first
 */
export function listMergedPrs({ since, head = "HEAD", cwd = process.cwd() }) {
  const log = git(cwd, ["log", "--first-parent", "--reverse", "-z", "--format=%H%x1f%P%x1f%s", `${since}..${head}`]);
  const prs = [];
  for (const rec of log.split("\0").filter(Boolean)) {
    const [sha, parents, subject] = rec.split("\x1f");
    const ps = parents.split(" ").filter(Boolean);
    let number;
    let files;
    let m = /^Merge pull request #(\d+)\b/.exec(subject);
    if (m && ps.length >= 2) {
      number = Number(m[1]);
      const base = git(cwd, ["merge-base", ps[0], ps[1]]).trim();
      files = names(git(cwd, ["-c", "core.quotepath=off", "diff", "--name-only", "--no-renames", "-z", base, ps[1]]));
    } else if ((m = /\(#(\d+)\)\s*$/.exec(subject)) && ps.length === 1) {
      number = Number(m[1]);
      files = names(git(cwd, ["-c", "core.quotepath=off", "diff", "--name-only", "--no-renames", "-z", ps[0], sha]));
    } else continue;
    prs.push({ number, sha, subject, files });
  }
  return prs;
}

/**
 * @param {{failures, prs, select:(files:string[])=>Record<string,{node,gui}>}} a
 * @returns {{misses:{failure, prs}[], plain:object[]}}
 */
export function findMisses({ failures, prs, select }) {
  const selections = prs.map((pr) => ({ pr, sel: select(pr.files) ?? {} }));
  const misses = [];
  const plain = [];
  for (const f of failures) {
    const skipping = [];
    for (const { pr, sel } of selections) {
      const spec = sel[f.product]?.[f.suite];
      if (spec === undefined || spec === "all") continue;
      if (spec === "none" || (Array.isArray(spec) && !spec.map(posix).includes(f.test))) skipping.push(pr);
    }
    if (skipping.length) misses.push({ failure: f, prs: skipping });
    else plain.push(f);
  }
  return { misses, plain };
}

const escWarn = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const label = (f) => `${f.product} ${f.suite}: ${f.test}`;
const prList = (prs) => prs.map((p) => `#${p.number}`).join(", ");

export function renderReport({ misses, plain, unmapped = [], hasRange = true, reports = 1 }) {
  const lines = ["## Selection misses", ""];
  const warnings = [];
  if (!reports) {
    lines.push("No test report from the nightly run: nothing was compared, so this is not a clean night.", "");
    return { markdown: lines.join("\n"), warnings };
  }
  if (!hasRange) lines.push("No `--since` given: no pull request could be checked, every failure is listed as a plain failure.", "");
  if (misses.length) {
    lines.push("Failed in the nightly run; the selection of a pull request merged since the last green night, recomputed with tonight's graph, would skip it:", "");
    for (const { failure, prs } of misses) {
      lines.push(`- \`${label(failure)}\`: ${prList(prs)}`);
      warnings.push(`::warning title=Selection miss::${escWarn(`${label(failure)} failed at night; the selection of ${prList(prs)} would skip it with tonight's graph`)}`);
    }
    lines.push("");
  } else lines.push("No selection miss.", "");
  if (plain.length) {
    lines.push("Failed, but no pull request in range skipped it (not a selection miss):", "");
    for (const f of plain) lines.push(`- \`${label(f)}\``);
    lines.push("");
  }
  if (unmapped.length) {
    lines.push("Failed, but could not be mapped to a product and suite:", "");
    for (const u of unmapped) lines.push(`- ${u.name || "(unnamed)"}${u.file ? ` (\`${u.file}\`)` : ""}`);
    lines.push("");
  }
  return { markdown: lines.join("\n"), warnings };
}

/** Pure-ish core: read junit files, list PRs, find misses, render. */
export function run({ junit, since, head = "HEAD", cwd = process.cwd(), select }) {
  const failures = [];
  const unmapped = [];
  for (const j of junit) {
    const parsed = parseJunit(fs.readFileSync(j.file, "utf8"), j.context);
    failures.push(...parsed.failures);
    unmapped.push(...parsed.unmapped);
  }
  const hasRange = Boolean(since);
  const prs = hasRange ? listMergedPrs({ since, head, cwd }) : [];
  const { misses, plain } = findMisses({ failures, prs, select });
  return { ...renderReport({ misses, plain, unmapped, hasRange, reports: junit.length }), misses, plain, unmapped };
}

// ALIGN WITH scripts/select-tests.mjs: the only place that knows its signature.
// Assumed: selectSuite({ product, suite, changed, root }) -> "all"|"none"|string[].
// Returns the `select(files)` function the core takes.
export async function adaptSelectTests(root) {
  const mod = await import(pathToFileURL(fileURLToPath(new URL("./select-tests.mjs", import.meta.url))).href);
  // A product the PR did not select (scripts/affected-products.mjs) ran none of
  // its tests, whatever the per-file selection says. Nx's own affected list is
  // not recomputed here: without it a PR can only look as if it ran less.
  const affected = await import(pathToFileURL(fileURLToPath(new URL("./affected-products.mjs", import.meta.url))).href);
  const nx = await import(pathToFileURL(fileURLToPath(new URL("./nx-graph.mjs", import.meta.url))).href);
  const declared = nx.declaredGraph();
  const graphs = {};
  for (const product of mod.SUITE_PRODUCTS) {
    const dir = `apps/${product}`;
    graphs[product] = { node: mod.buildGraph(root, dir, "node"), gui: mod.buildGraph(root, dir, "gui") };
  }
  return (files) => {
    const out = {};
    const products = affected.selectProducts({ files, graph: declared }).products;
    for (const product of mod.SUITE_PRODUCTS) {
      if (!products.includes(product)) {
        out[product] = { node: "none", gui: "none" };
        continue;
      }
      const g = graphs[product];
      out[product] = {
        node: mod.selectSuite({ files, graph: g.node, sibling: g.gui }).selection,
        gui: mod.selectSuite({ files, graph: g.gui, sibling: g.node }).selection,
      };
    }
    return out;
  };
}

export function parseArgs(argv) {
  const o = { junit: [], since: "", head: "HEAD" };
  let context;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--junit") o.junit.push({ file: argv[++i], context });
    else if (a === "--junit-suite") {
      const [product, suite] = (argv[++i] ?? "").split(":");
      context = { product, suite };
    } else if (a === "--since") o.since = argv[++i] ?? "";
    else if (a === "--head") o.head = argv[++i] ?? "HEAD";
    else throw new Error(`unknown argument: ${a}`);
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const root = fileURLToPath(new URL("..", import.meta.url));
  const select = await adaptSelectTests(root);
  const out = run({ ...o, cwd: root, select });
  process.stdout.write(`${out.markdown}\n`);
  for (const w of out.warnings) process.stdout.write(`${w}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.markdown}\n`);
}

if (process.argv[1] && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url))) {
  main().catch((e) => {
    process.stderr.write(`${e.message}\n`);
    process.exit(2);
  });
}
