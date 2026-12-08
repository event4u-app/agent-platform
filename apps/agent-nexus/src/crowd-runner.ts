/**
 * The runner of a crowd run (road-to-a-crowd-that-asks-before-it-arrives, CQ5:
 * council answer R1): the project's own installed `playwright test` replays the
 * visit spec. Nothing is bundled and nothing is installed: Playwright is looked
 * up from the project folder (its `node_modules`, then each parent folder's,
 * the way Node resolves — without Node's global folders), and a project without
 * it is refused. The runner's name and version go into the record at the start.
 *
 * `runnerFor(run, { proxyPort, evidence })` returns the final command (paths
 * already in place, no placeholder to substitute) plus two files the
 * supervisor writes into the run's evidence folder before the spawn — never
 * into the project:
 *
 * - `crowd.config.mjs`, a standalone Playwright config. It does not import the
 *   project's config, so no retries, web server, global setup, projects or
 *   timeouts of the project come in. It pins the visit file as the only test,
 *   `workers` = visitors, no retries, the run's seconds as the global timeout,
 *   the target as `baseURL`, headless Chromium, and every browser request
 *   through the gate proxy (`crowd-proxy.ts`, review round 2): the only proxy
 *   flags are `--proxy-server=http://127.0.0.1:<proxyPort>` and
 *   `--proxy-bypass-list=<-loopback>`. The bypass list names no host, so
 *   Chromium has no pattern to interpret; `<-loopback>` removes its implicit
 *   loopback bypass, without which every local port would be reachable
 *   (measured). Which hosts are reachable is decided by the proxy alone.
 * - `crowd-reporter.mjs`, which appends one JSONL record per finished step and
 *   visit to `visits.jsonl` beside it: the step's index within its visit,
 *   durations, statuses, HTTP statuses of failed responses when the failure
 *   names one. No titles (they come from the visit and can carry tokens, review
 *   round 3, finding 12), no bodies, no URLs, no headers. The supervisor reads
 *   it live for the stop conditions.
 *
 * - a copy of the visit (review round 3, finding 9): the runner reads the
 *   project's visit file once, checks those bytes against the card's sha-256
 *   and the visit check, and hands back those bytes as an evidence file
 *   (written with O_EXCL by the supervisor). `testDir` and `testMatch` point at
 *   the copy, so a change to the project file after the check has no effect.
 *   One mechanical change: the copy lives outside the project, where
 *   `@playwright/test` does not resolve (measured: "Cannot find package"), so
 *   its Playwright import specifier — the only kind the visit check lets
 *   through — is replaced by the file URL of the project's own Playwright test
 *   module (the same package the runner starts). The copy is named with an ESM
 *   extension (`.mjs` / `.mts`), as the visit check admits import syntax only.
 *
 * Rate bound (CD7/CQ3). The gate proxy holds the hard request-rate ceiling.
 * On top, `repeatEach` = visitors × seconds ÷ {@link CROWD_MIN_PAUSE_MS} bounds
 * the number of visits. Before a run starts, the visit passes the visit check
 * (`crowd-visit.ts`): one test, no retries, no `test.use`, no imports but
 * Playwright's test module — checked at the ask, at the start, and again here,
 * on the bytes that run.
 *
 * Residuals, stated: the visit is code — it runs in Node, and what the visit
 * check cannot name it could still do (the proxy covers the browser only).
 * Resolving Playwright walks up from the project folder, so a copy in a parent
 * folder is used.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import type { CrowdRun } from "./crowd-runs.js";
import { VISITS_FILE } from "./crowd-stops.js";
import { checkVisit } from "./crowd-visit.js";

/** The rate bound: on average at most one visit per visitor per this many ms (see the module note). */
export const CROWD_MIN_PAUSE_MS = 1000;
export const CONFIG_FILE = "crowd.config.mjs";
export const REPORTER_FILE = "crowd-reporter.mjs";
/** The copy of the visit in the evidence folder: this name plus `.mjs` (JavaScript) or `.mts` (TypeScript). */
export const VISIT_COPY = "crowd-visit";
/** Visit extensions, by the ESM extension their copy takes; anything else is refused rather than renamed. */
const VISIT_EXT = /\.(?:([cm]?js)|([cm]?ts))$/;
/** The Playwright import of a visit (the visit check admits no other `from "…"`). */
const PLAYWRIGHT_FROM = /\bfrom\s*(["'])(?:@playwright\/test|playwright\/test)\1/g;

const MISSING = "Playwright is not installed in this project";

function readPackage(file: string): { version?: unknown; bin?: unknown } | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The CLI of a Playwright package folder, with its version, or null. */
function cliIn(dir: string): { cli: string; version: string | null; dir: string } | null {
  const pkg = readPackage(path.join(dir, "package.json"));
  if (!pkg) return null;
  const bin = typeof pkg.bin === "object" && pkg.bin && typeof (pkg.bin as Record<string, unknown>).playwright === "string" ? (pkg.bin as Record<string, string>).playwright : "cli.js";
  const cli = path.join(dir, bin);
  if (!fs.existsSync(cli)) return null;
  return { cli: fs.realpathSync.native(cli), version: typeof pkg.version === "string" ? pkg.version : null, dir: fs.realpathSync.native(dir) };
}

/** The ESM entry of `playwright/test` in a Playwright package folder (its `exports`), or null. */
function testModuleIn(dir: string): string | null {
  const pkg = readPackage(path.join(dir, "package.json")) as { exports?: Record<string, unknown> } | null;
  const entry = pkg?.exports?.["./test"];
  const rel = typeof entry === "object" && entry && typeof (entry as Record<string, unknown>).import === "string" ? ((entry as Record<string, string>).import as string) : "./test.mjs";
  const abs = path.resolve(dir, rel);
  const inside = path.relative(dir, abs);
  if (!inside || inside.startsWith("..") || path.isAbsolute(inside) || !fs.existsSync(abs)) return null;
  return abs;
}

/**
 * The project's Playwright: `node_modules/playwright` in the project folder or
 * the nearest parent that has one (`@playwright/test`'s own `playwright` when
 * only that is installed). Node's global folders are never searched.
 */
export function findPlaywright(project: string): { cli: string; version: string | null; dir: string } | null {
  for (let dir = path.resolve(project); ; dir = path.dirname(dir)) {
    const own = cliIn(path.join(dir, "node_modules", "playwright"));
    if (own) return own;
    const wrapper = path.join(dir, "node_modules", "@playwright", "test");
    if (fs.existsSync(path.join(wrapper, "package.json"))) {
      // @playwright/test depends on playwright: next to it (hoisted) or inside it.
      let real = wrapper;
      try {
        real = fs.realpathSync.native(wrapper);
      } catch {
        /* keep the link path */
      }
      for (const candidate of [path.join(real, "node_modules", "playwright"), path.join(real, "..", "..", "playwright")]) {
        const found = cliIn(candidate);
        if (found) return found;
      }
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** The visit budget as Playwright's `repeatEach` (see the module note). Pure. */
export function repeatEachFor(visitors: number, seconds: number): number {
  return Math.max(1, visitors * Math.floor((seconds * 1000) / CROWD_MIN_PAUSE_MS));
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** The generated config's text. Pure. */
export function configText(o: { visitAbs: string; visitors: number; seconds: number; origin: string; proxyPort: number }): string {
  const settings = {
    testDir: path.dirname(o.visitAbs),
    workers: o.visitors,
    fullyParallel: true,
    repeatEach: repeatEachFor(o.visitors, o.seconds),
    retries: 0,
    maxFailures: 0,
    globalTimeout: o.seconds * 1000,
    timeout: 30_000,
    forbidOnly: false,
    preserveOutput: "never",
    use: {
      baseURL: o.origin,
      browserName: "chromium",
      headless: true,
      trace: "off",
      screenshot: "off",
      video: "off",
      launchOptions: {
        args: [`--proxy-server=http://127.0.0.1:${o.proxyPort}`, "--proxy-bypass-list=<-loopback>", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
      },
    },
  };
  return [
    "// Generated by agent-nexus for one crowd run. Standalone: the project's own Playwright config is not read.",
    'import { fileURLToPath } from "node:url";',
    "",
    `const settings = ${JSON.stringify(settings, null, 2)};`,
    "",
    "export default {",
    "  ...settings,",
    `  testMatch: new RegExp(${JSON.stringify(`^${escapeRegExp(o.visitAbs)}$`)}),`,
    '  outputDir: fileURLToPath(new URL("./test-results/", import.meta.url)),',
    `  reporter: [[fileURLToPath(new URL("./${REPORTER_FILE}", import.meta.url))]],`,
    "};",
    "",
  ].join("\n");
}

/**
 * The reporter (ESM, runs in Playwright's runner process). Self-locating: it
 * writes `visits.jsonl` beside itself. Refusals: more than one test in the
 * visit file (the budget counts one), a retry, an error outside a test.
 */
export const REPORTER = `// Generated by agent-nexus for one crowd run.
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

const OUT = fileURLToPath(new URL("./${VISITS_FILE}", import.meta.url));
const MAX_LINES = 100000;
const RUNNER_ERROR = /browserType\\.launch|Executable doesn't exist|worker process exited unexpectedly/;
const ANSI = /\\u001b\\[[0-9;]*m/g;
const STATUS = /(?:\\u2190|Received:|status(?:\\s+code)?\\s*[:=]?)\\s*(\\d{3})\\b/gi;

let lines = 0;
function put(record) {
  if (lines >= MAX_LINES) return;
  lines++;
  try { fs.appendFileSync(OUT, JSON.stringify({ ...record, at: Date.now() }) + "\\n"); } catch {}
}
// No title is written: titles come from the visit and can carry tokens. A step is its index in its visit.
function statuses(errors) {
  const out = new Set();
  for (const e of errors ?? []) {
    const text = String(e?.message ?? "").replace(ANSI, "");
    for (const m of text.matchAll(STATUS)) { const n = Number(m[1]); if (n >= 400 && n <= 599) out.add(n); }
  }
  return [...out];
}

export default class CrowdReporter {
  constructor() { this.steps = new WeakMap(); }
  printsToStdio() { return false; }
  onBegin(_config, suite) {
    const tests = suite.allTests();
    const distinct = new Set(tests.map((t) => t.titlePath().join("\\u0000")));
    put({ t: "begin", tests: distinct.size });
    if (distinct.size !== 1) put({ t: "refused", why: distinct.size ? "the visit file holds " + distinct.size + " tests; a visit is one test" : "the visit file holds no test" });
  }
  onTestBegin(_test, result) {
    if (result.retry > 0) put({ t: "refused", why: "a visit was retried; retries are not part of a crowd run" });
  }
  onStepEnd(test, result, step) {
    if (step.category !== "test.step") return;
    const i = this.steps.get(result) ?? 0;
    this.steps.set(result, i + 1);
    put({ t: "step", i, ms: Math.max(0, Math.round(step.duration)), status: step.error ? "failed" : "passed" });
  }
  onTestEnd(test, result) {
    const errors = result.errors ?? [];
    const runner = errors.some((e) => RUNNER_ERROR.test(String(e?.message ?? "")));
    const http = result.status === "passed" ? [] : statuses(errors);
    const ms = Math.max(0, Math.round(result.duration));
    // A visit without steps counts as one step, so the slow stop sees it.
    if (!this.steps.has(result) && result.status !== "skipped" && result.status !== "interrupted") put({ t: "step", i: 0, ms, status: result.status === "passed" ? "passed" : "failed" });
    put({ t: "test", ms, status: result.status, ...(http.length ? { http } : {}), ...(runner ? { runner: true } : {}) });
  }
  onError(error) {
    put({ t: "refused", why: "the runner reported an error outside a visit" + (RUNNER_ERROR.test(String(error?.message ?? "")) ? " (the browser could not start)" : "") });
  }
  onEnd(result) { put({ t: "end", status: String(result?.status ?? "") }); }
}
`;

/** What the supervisor's holder runs, with the files to write into the evidence folder first. */
export interface CrowdRunnerCommand {
  cmd: string;
  args: string[];
  env?: Record<string, string>;
  /** Plain file names in the run's evidence folder. */
  files?: Record<string, string>;
  runner?: { name: string; version: string | null };
}

/**
 * The runner for `run`: the project's Playwright CLI under the current Node,
 * `test --config <evidence>/crowd.config.mjs`, with the files to write there,
 * every browser request through the gate proxy on `proxyPort`. The arguments
 * are final (no placeholder is substituted, so a path holding any literal text
 * stays as it is). Refused when the project has no Playwright, the visit's
 * bytes no longer match the card's sha-256, or they fail the visit check;
 * throws on a proxy port that is not a port. The visit runs from its copy in
 * `evidence` (see the module note).
 */
export function runnerFor(run: CrowdRun, opts: { proxyPort: number; evidence: string }): CrowdRunnerCommand | { refused: string } {
  if (!Number.isInteger(opts.proxyPort) || opts.proxyPort < 1 || opts.proxyPort > 65535) throw new Error(`crowd runner: proxy port ${String(opts.proxyPort)} is not a port`);
  const pw = findPlaywright(run.project);
  if (!pw) return { refused: MISSING };
  const ext = VISIT_EXT.exec(run.visit.file);
  if (!ext) return { refused: `the visit file ${run.visit.file} does not end in .js, .mjs, .cjs, .ts, .mts or .cts` };
  const testModule = testModuleIn(pw.dir);
  if (!testModule) return { refused: "the project's Playwright has no test module (playwright/test)" };
  // Read once; everything below works on these bytes only.
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(path.join(run.project, ...run.visit.file.split("/")));
  } catch {
    return { refused: `the visit file ${run.visit.file} cannot be read` };
  }
  if (crypto.createHash("sha256").update(bytes).digest("hex") !== run.visit.sha) return { refused: `the visit file ${run.visit.file} changed since the ask (its sha-256 differs)` };
  const source = bytes.toString("utf8");
  if (!Buffer.from(source, "utf8").equals(bytes)) return { refused: `the visit file ${run.visit.file} is not UTF-8 text` };
  const visit = checkVisit(source);
  if ("refused" in visit) return { refused: `the visit file ${run.visit.file} is refused: ${visit.refused}` };
  const copyName = `${VISIT_COPY}${ext[1] ? ".mjs" : ".mts"}`;
  const visitAbs = path.join(opts.evidence, copyName);
  const copy = source.replace(PLAYWRIGHT_FROM, () => `from ${JSON.stringify(pathToFileURL(testModule).href)}`);
  const { visitors, seconds } = run.load.planned;
  return {
    cmd: process.execPath,
    args: [pw.cli, "test", "--config", path.join(opts.evidence, CONFIG_FILE)],
    files: { [CONFIG_FILE]: configText({ visitAbs, visitors, seconds, origin: run.origin, proxyPort: opts.proxyPort }), [REPORTER_FILE]: REPORTER, [copyName]: copy },
    runner: { name: "playwright", version: pw.version },
  };
}
