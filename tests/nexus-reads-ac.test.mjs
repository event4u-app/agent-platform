// Roadmap road-to-agent-config-in-the-platform 5.1 and 5.2: what Agent Nexus reads
// is what agent-config writes. Six seams, each compared from the SOURCE of both
// sides (text, no build, no dependencies):
//
//   settings   Nexus' sessions.ts refinedTitlesEnabled — the user-global root and
//              the two settings files it reads `sessions.auto_title` from — against
//              agent-config's user_global_paths.ts, agent_settings.ts and the
//              `settings:set` writer (cmd_settings_set.ts).
//   title      Nexus' refinedTitlePath / readRefinedTitle against agent-config's
//              session_title.ts sidecarPath / writeRefinedTitle (`session:title`).
//   bracket    Nexus' bracket.ts RUBRIC and run root against agent-config's
//              bracket/engine.ts RUBRIC and bracket/cli.ts ROOT.
//   tokens     the token file Nexus' GUI builds from (vite.config.ts →
//              @event4u/theme/vite → TOKENS_FILE) against the one agent-config
//              writes until the cutover (tokens/lib.mjs).
//   responses  Nexus' council-runs.ts council root, debate-round file names and the
//              response / seat fields it parses against agent-config's council_cli.ts
//              COUNCIL_CANONICAL_DIRS, _debate_round_filename, the run and debate
//              payloads, and ai_council/response_record.ts serializeResponses.
//   live       Nexus' council-runs.ts live root, `live.jsonl` / `inbox.jsonl`, the
//              event types and fields parseLive reads against agent-config's
//              ai_council/live_table.ts liveDirFor and its emitted events.
//
// Every extraction asserts it found something, so a moved constant fails with
// "not found" instead of passing vacuously. Each compare is a pure function of
// the texts; the sensitivity tests plant a change on each side and expect a
// "differ" failure, not a "not found" one.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

/** The first capture group of `re` in `text`; throws "not found" when absent. */
function grab(text, re, label) {
  const m = re.exec(text);
  if (!m) throw new Error(`${label}: not found (pattern ${re})`);
  return m.length > 2 ? m.slice(1) : m[1];
}

/** `"a", "b"` / `'a', 'b'` → ["a", "b"]. */
const segments = (args) => [...args.matchAll(/["']([^"']*)["']/g)].map((m) => m[1]);

function same(actual, expected, label) {
  assert.deepEqual(actual, expected, `${label}: Nexus and agent-config differ`);
}

/** Replace exactly one occurrence; a plant that changes nothing is a broken test, not a green one. */
function plant(text, from, to) {
  assert.ok(text.includes(from), `plant target missing: ${from}`);
  return text.replace(from, to);
}

const DIFFER = /differ/;


const SETTINGS = {
  nexus: { sessions: "apps/agent-nexus/src/sessions.ts" },
  ac: {
    paths: "apps/agent-config/src/scripts/_lib/user_global_paths.ts",
    settings: "apps/agent-config/src/scripts/_lib/agent_settings.ts",
    set: "apps/agent-config/src/scripts/_cli/cmd_settings_set.ts",
    title: "apps/agent-config/src/scripts/_lib/session_title.ts",
  },
};

function settingsNexus(t) {
  const fn = grab(t.sessions, /(export function refinedTitlesEnabled\([\s\S]*?\n}\n)/, "Nexus refinedTitlesEnabled");
  const [env, home] = grab(fn, /env\.(\w+)\s*\|\|\s*path\.join\(os\.homedir\(\),\s*((?:["'][^"']*["']\s*,?\s*)+)\)/, "Nexus config root");
  const [flat, canonical] = grab(
    fn,
    /for \(const f of \[path\.join\(root,\s*((?:["'][^"']*["']\s*,?\s*)+)\),\s*path\.join\(root,\s*((?:["'][^"']*["']\s*,?\s*)+)\)\]\)/,
    "Nexus settings files (flat, then canonical)",
  );
  const [section, key] = grab(fn, /\/\^(\w+):\[ \\t\]\*\\n[\s\S]*?\[ \\t\]\+(\w+):\[ \\t\]\*/, "Nexus sessions.auto_title pattern");
  return { env, home: segments(home), files: [segments(flat).join("/"), segments(canonical).join("/")], key: `${section}.${key}` };
}

function settingsAc(t) {
  const env = grab(t.paths, /export const EVENT4U_HOME_ENV = ['"](\w+)['"]/, "AC EVENT4U_HOME_ENV");
  const home = segments(grab(t.paths, /export const DEFAULT_EVENT4U_ROOT_RELATIVE = path\.join\(([^)]*)\)/, "AC DEFAULT_EVENT4U_ROOT_RELATIVE"));
  const flat = grab(t.settings, /export const USER_GLOBAL_FILENAME = ['"]([^'"]+)['"]/, "AC USER_GLOBAL_FILENAME");
  const canonical = grab(t.settings, /export const USER_GLOBAL_CANONICAL_RELATIVE = ['"]([^'"]+)['"]/, "AC USER_GLOBAL_CANONICAL_RELATIVE");
  const fn = grab(t.settings, /(export function user_global_settings_paths\(\)[\s\S]*?\n}\n)/, "AC user_global_settings_paths");
  const a = fn.indexOf("resolve_with_fallback(USER_GLOBAL_FILENAME)");
  const b = fn.indexOf("resolve_with_fallback(USER_GLOBAL_CANONICAL_RELATIVE)");
  if (a < 0 || b < 0) throw new Error("AC user_global_settings_paths: not found (flat / canonical resolution)");
  const [setEnv, setHome] = grab(
    t.set,
    /export function globalRoot\([\s\S]*?env\[['"](\w+)['"]\][\s\S]*?path\.join\(os\.homedir\(\),\s*((?:['"][^'"]*['"]\s*,?\s*)+)\)/,
    "AC settings:set globalRoot",
  );
  const written = segments(grab(t.set, /export function settingsFilePath\(root: string\): string \{\s*return path\.join\(root,\s*((?:['"][^'"]*['"]\s*,?\s*)+)\)/, "AC settings:set settingsFilePath"));
  const key = grab(t.title, /export const SETTING_KEY = ["']([\w.]+)["']/, "AC SETTING_KEY");
  return {
    env: [env, setEnv],
    home: [home, segments(setHome)],
    files: a < b ? [flat, canonical] : [canonical, flat],
    written: written.join("/"),
    key,
  };
}

function compareSettings(nexusTexts, acTexts) {
  const n = settingsNexus(nexusTexts);
  const a = settingsAc(acTexts);
  same([n.env, n.env], a.env, "config-root env variable (loader, settings:set)");
  same([n.home, n.home], a.home, "default config root under the home dir (loader, settings:set)");
  same(n.files, a.files, "user-global settings files, in precedence order (later wins)");
  same(n.files[1], a.written, "the file settings:set writes is the one Nexus reads last");
  same(n.key, a.key, "the title setting key");
  return { nexus: n, ac: a };
}

const settingsTexts = () => ({
  nexus: { sessions: read(SETTINGS.nexus.sessions) },
  ac: Object.fromEntries(Object.entries(SETTINGS.ac).map(([k, f]) => [k, read(f)])),
});

test("settings: Nexus reads sessions.auto_title from the files and root agent-config writes", () => {
  const { nexus, ac } = settingsTexts();
  const r = compareSettings(nexus, ac);
  assert.deepEqual(r.nexus.files, ["agent-settings.yml", "settings/.agent-settings.yml"]);
  assert.equal(r.nexus.env, "EVENT4U_CONFIG_HOME");
  assert.equal(r.nexus.key, "sessions.auto_title");
});

test("settings: a planted change on either side turns it red", () => {
  const { nexus, ac } = settingsTexts();
  const cases = [
    ["Nexus canonical file", { ...nexus, sessions: plant(nexus.sessions, `path.join(root, "settings", ".agent-settings.yml")`, `path.join(root, "settings", "agent-settings.yml")`) }, ac],
    ["Nexus env var", { ...nexus, sessions: plant(nexus.sessions, "env.EVENT4U_CONFIG_HOME ||", "env.AGENT_CONFIG_HOME ||") }, ac],
    ["Nexus key", { ...nexus, sessions: plant(nexus.sessions, "[ \\t]+auto_title:", "[ \\t]+autotitle:") }, ac],
    ["AC canonical file", nexus, { ...ac, settings: plant(ac.settings, "USER_GLOBAL_CANONICAL_RELATIVE = 'settings/.agent-settings.yml'", "USER_GLOBAL_CANONICAL_RELATIVE = 'settings/agent-settings.yml'") }],
    ["AC settings:set target", nexus, { ...ac, set: plant(ac.set, "return path.join(root, 'settings', '.agent-settings.yml');", "return path.join(root, '.agent-settings.yml');") }],
    ["AC default root", nexus, { ...ac, paths: plant(ac.paths, "path.join('.event4u', 'agent-config')", "path.join('.config', 'agent-config')") }],
    ["AC setting key", nexus, { ...ac, title: plant(ac.title, `SETTING_KEY = "sessions.auto_title"`, `SETTING_KEY = "session.auto_title"`) }],
  ];
  for (const [label, n, a] of cases) assert.throws(() => compareSettings(n, a), DIFFER, label);
});


const TITLE = {
  nexus: "apps/agent-nexus/src/sessions.ts",
  ac: "apps/agent-config/src/scripts/_lib/session_title.ts",
  acCli: "apps/agent-config/src/scripts/session_title_cli.ts",
};

function titleNexus(text) {
  const suffix = grab(text, /export const REFINED_TITLE_SUFFIX = ["']([^"']+)["']/, "Nexus REFINED_TITLE_SUFFIX");
  const strip = grab(text, /export function refinedTitlePath\(\w+: string\): string \{\s*return \w+\.replace\((\/[^/]+\/\w*), ""\) \+ REFINED_TITLE_SUFFIX;/, "Nexus refinedTitlePath");
  const fn = grab(text, /(export function readRefinedTitle\([\s\S]*?\n}\n)/, "Nexus readRefinedTitle");
  const field = grab(fn, /typeof raw\?\.(\w+) === "string"/, "Nexus title field");
  return { suffix, strip, fields: [field] };
}

function titleAc(text, cli) {
  const suffix = grab(text, /export const SIDECAR_SUFFIX = ["']([^"']+)["']/, "AC SIDECAR_SUFFIX");
  const strip = grab(text, /export function sidecarPath\(\w+: string\): string \{\s*return \w+\.replace\((\/[^/]+\/\w*), ""\) \+ SIDECAR_SUFFIX;/, "AC sidecarPath");
  const literal = grab(text, /const next: RefinedTitle = \{([^}]*)\};\s*write_atomic\(sidecarPath\(/, "AC writeRefinedTitle sidecar body");
  const fields = literal.split(",").map((p) => p.split(":")[0].trim()).filter(Boolean);
  if (!/writeRefinedTitle\(/.test(cli)) throw new Error("AC session_title_cli: not found (writeRefinedTitle call)");
  return { suffix, strip, fields };
}

function compareTitle(nexusText, acText, acCli) {
  const n = titleNexus(nexusText);
  const a = titleAc(acText, acCli);
  same(n.suffix, a.suffix, "sidecar suffix");
  same(n.strip, a.strip, "transcript-to-sidecar path rule");
  same(n.fields.filter((f) => !a.fields.includes(f)), [], "sidecar fields Nexus reads that agent-config writes");
  return { nexus: n, ac: a };
}

test("title sidecar: Nexus reads `<id>.agent-title.json` with the field session:title writes", () => {
  const r = compareTitle(read(TITLE.nexus), read(TITLE.ac), read(TITLE.acCli));
  assert.equal(r.nexus.suffix, ".agent-title.json");
  assert.deepEqual(r.nexus.fields, ["title"]);
});

test("title sidecar: a planted change on either side turns it red", () => {
  const n = read(TITLE.nexus);
  const a = read(TITLE.ac);
  const cli = read(TITLE.acCli);
  const cases = [
    ["Nexus suffix", plant(n, `REFINED_TITLE_SUFFIX = ".agent-title.json"`, `REFINED_TITLE_SUFFIX = ".title.json"`), a],
    ["Nexus field", plant(n, `typeof raw?.title === "string"`, `typeof raw?.name === "string"`), a],
    ["Nexus path rule", plant(n, `return jsonl.replace(/\\.jsonl$/, "")`, `return jsonl.replace(/\\.json$/, "")`), a],
    ["AC suffix", n, plant(a, `SIDECAR_SUFFIX = ".agent-title.json"`, `SIDECAR_SUFFIX = ".agent-title.v2.json"`)],
    ["AC field", n, plant(a, "const next: RefinedTitle = { title,", "const next: RefinedTitle = { label: title,")],
  ];
  for (const [label, nn, aa] of cases) assert.throws(() => compareTitle(nn, aa, cli), DIFFER, label);
});


const BRACKET = {
  nexus: "apps/agent-nexus/src/bracket.ts",
  acEngine: "apps/agent-config/src/scripts/bracket/engine.ts",
  acCli: "apps/agent-config/src/scripts/bracket/cli.ts",
};

/** `{ correctness: 35, … } as const` → [["correctness", 35], …], in source order. */
function rubric(text, label) {
  const body = grab(text, /export const RUBRIC = \{([^}]*)\} as const;/, label);
  const entries = [...body.matchAll(/(\w+)\s*:\s*(\d+)/g)].map((m) => [m[1], Number(m[2])]);
  if (entries.length === 0) throw new Error(`${label}: not found (no entries)`);
  return entries;
}

function compareBracket(nexusText, acEngine, acCli) {
  const n = rubric(nexusText, "Nexus RUBRIC");
  const a = rubric(acEngine, "AC engine RUBRIC");
  same(n, a, "bracket rubric (criteria, weights, order)");
  const nRoot = segments(grab(nexusText, /fs\.realpathSync(?:\.native)?\(path\.join\(cwd,\s*((?:["'][^"']*["']\s*,?\s*)+)\)\)/, "Nexus bracket root"));
  const aRoot = segments(grab(acCli, /const ROOT = process\.env\.BRACKET_ROOT \?\? path\.join\(process\.cwd\(\),\s*((?:["'][^"']*["']\s*,?\s*)+)\)/, "AC bracket ROOT"));
  same(nRoot, aRoot, "bracket run root under the cwd");
  const nState = grab(nexusText, /readIn\(root, path\.join\(dir, ["']([^"']+)["']\), STATE_BYTES\)/, "Nexus bracket state file");
  const aState = grab(acCli, /JSON\.parse\(readFileSync\(path\.join\(runDir\(run\), ["']([^"']+)["']\)/, "AC bracket state file");
  same(nState, aState, "bracket state file name");
  return { rubric: n, root: nRoot, state: nState };
}

test("bracket: Nexus' RUBRIC, run root and state file equal agent-config's engine", () => {
  const r = compareBracket(read(BRACKET.nexus), read(BRACKET.acEngine), read(BRACKET.acCli));
  assert.equal(r.rubric.reduce((s, [, w]) => s + w, 0), 100);
  assert.deepEqual(r.root, ["agents", "runtime", "bracket"]);
  assert.equal(r.state, "bracket.json");
});

test("bracket: a planted change on either side turns it red", () => {
  const n = read(BRACKET.nexus);
  const e = read(BRACKET.acEngine);
  const c = read(BRACKET.acCli);
  const cases = [
    ["Nexus weight", plant(n, "correctness: 35, requirements: 25", "correctness: 30, requirements: 30"), e, c],
    ["Nexus criterion", plant(n, "clarity: 10", "readability: 10"), e, c],
    ["AC weight", n, plant(e, "robustness: 20, clarity: 10", "robustness: 15, clarity: 15"), c],
    ["AC added criterion", n, plant(e, "efficiency: 10 }", "efficiency: 5, tests: 5 }"), c],
    ["AC run root", n, e, plant(c, "path.join(process.cwd(), 'agents', 'runtime', 'bracket')", "path.join(process.cwd(), 'agents', 'state', 'bracket')")],
  ];
  for (const [label, nn, ee, cc] of cases) assert.throws(() => compareBracket(nn, ee, cc), DIFFER, label);
});


const TOKENS = {
  nexus: {
    vite: "apps/agent-nexus/gui/vite.config.ts",
    pkg: "packages/theme/package.json",
    plugin: "packages/theme/src/vite.mjs",
    loader: "packages/theme/src/tokens.mjs",
  },
  ac: { lib: "apps/agent-config/tokens/lib.mjs" },
};

/** Git stores both copies with LF; a Windows checkout may write CRLF. */
const lf = (s) => s.replace(/\r\n/g, "\n");

/**
 * The token file Nexus' GUI build reads (path relative to the repo root) and the
 * one agent-config's generators read, then their contents.
 */
function compareTokens(nexus, ac, contents) {
  const spec = grab(nexus.vite, /import \{ themeTokens \} from ["'](@event4u\/theme\/vite)["']/, "Nexus vite.config themeTokens import");
  if (!/plugins: \[themeTokens\(\)/.test(nexus.vite)) throw new Error("Nexus vite.config: not found (themeTokens() plugin)");
  const sub = `./${spec.split("/").slice(2).join("/")}`;
  const entry = JSON.parse(nexus.pkg).exports?.[sub];
  if (entry !== "./src/vite.mjs") throw new Error(`packages/theme exports ${sub}: not found (got ${entry})`);
  if (!/import \{ TOKENS_FILE, loadTokens \} from "\.\/tokens\.mjs"/.test(nexus.plugin) || !/renderShadcn\(loadTokens\(\)\)/.test(nexus.plugin)) {
    throw new Error("packages/theme vite.mjs: not found (loadTokens() from tokens.mjs)");
  }
  const nFile = ["packages", "theme", ...segments(grab(nexus.loader, /export const TOKENS_FILE = path\.join\(PACKAGE_ROOT,\s*((?:["'][^"']*["']\s*,?\s*)+)\)/, "packages/theme TOKENS_FILE"))].join("/");
  if (!/export const TOKENS_DIR = path\.dirname\(fileURLToPath\(import\.meta\.url\)\)/.test(ac.lib)) throw new Error("AC tokens/lib.mjs: not found (TOKENS_DIR)");
  const aFile = ["apps", "agent-config", "tokens", ...segments(grab(ac.lib, /const file = path\.join\(TOKENS_DIR,\s*((?:["'][^"']*["']\s*,?\s*)+)\)/, "AC tokens/lib.mjs file"))].join("/");
  same(path.posix.basename(nFile), path.posix.basename(aFile), "token source file name");
  const [nText, aText] = contents(nFile, aFile);
  same(lf(nText), lf(aText), `token source contents (${nFile} vs ${aFile})`);
  return { nexusFile: nFile, acFile: aFile };
}

const tokenTexts = () => ({
  nexus: Object.fromEntries(Object.entries(TOKENS.nexus).map(([k, f]) => [k, read(f)])),
  ac: { lib: read(TOKENS.ac.lib) },
});
const fromDisk = (n, a) => [read(n), read(a)];

test("token source: Nexus' GUI builds from the token file agent-config writes, byte-equal", () => {
  const { nexus, ac } = tokenTexts();
  const r = compareTokens(nexus, ac, fromDisk);
  assert.equal(r.nexusFile, "packages/theme/tokens/event4u-agent-tokens.json");
  assert.equal(r.acFile, "apps/agent-config/tokens/event4u-agent-tokens.json");
});

test("token source: a planted change on either side turns it red", () => {
  const { nexus, ac } = tokenTexts();
  const flip = (s) => {
    const m = /"#[0-9a-fA-F]{6}"/.exec(s);
    assert.ok(m, "no hex token to flip");
    const c = m[0][2] === "0" ? "1" : "0";
    return s.slice(0, m.index + 2) + c + s.slice(m.index + 3);
  };
  const cases = [
    ["Nexus side token value", nexus, ac, (n, a) => { const [x, y] = fromDisk(n, a); return [flip(x), y]; }],
    ["AC side token value", nexus, ac, (n, a) => { const [x, y] = fromDisk(n, a); return [x, flip(y)]; }],
    ["AC file name", nexus, { lib: plant(ac.lib, "path.join(TOKENS_DIR, 'event4u-agent-tokens.json')", "path.join(TOKENS_DIR, 'agent-tokens.json')") }, fromDisk],
    ["Nexus file name", { ...nexus, loader: plant(nexus.loader, `"tokens", "event4u-agent-tokens.json"`, `"tokens", "tokens.json"`) }, ac, fromDisk],
  ];
  for (const [label, n, a, contents] of cases) assert.throws(() => compareTokens(n, a, contents), DIFFER, label);
});


const COUNCIL = {
  nexus: "apps/agent-nexus/src/council-runs.ts",
  // The live table's fold lives in its own pure module (the window folds history with it); read as one text with council-runs.
  nexusFold: "apps/agent-nexus/src/council-live-fold.ts",
  acCli: "apps/agent-config/src/scripts/council_cli.ts",
  acRecord: "apps/agent-config/src/scripts/ai_council/response_record.ts",
  acLive: "apps/agent-config/src/scripts/ai_council/live_table.ts",
};

const uniq = (xs) => [...new Set(xs)].sort();
const missing = (read, written) => read.filter((k) => !written.includes(k));

/** The body of the exported function `name` (up to its closing brace at column 0). */
const fnBody = (text, name, label) => grab(text, new RegExp(`(export function ${name}\\([\\s\\S]*?\\n}\\n)`), label);

/** The text between the bracket at `open` and its match (quotes skipped). */
function balanced(text, open) {
  const pairs = { "{": "}", "[": "]", "(": ")" };
  let depth = 0;
  let quote = "";
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c in pairs) depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  throw new Error(`unbalanced bracket at ${open}`);
}

/** Top-level comma-separated parts of an object-literal body. */
function splitTop(body) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      cur += c;
      if (c === "\\") cur += body[++i] ?? "";
      else if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"' || c === "`") quote = c;
    if ("{[(".includes(c)) depth++;
    if ("}])".includes(c)) depth--;
    if (c === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

/** The keys of an object-literal body (spreads skipped, shorthand counted). */
const keysOf = (body) => splitTop(body).map((p) => /^\s*(\w+)\s*(?::|$)/.exec(p)?.[1]).filter(Boolean);

/** The `{ ... }` literal that follows `re` (the match must end at its opening brace). */
function literalAfter(text, re, label) {
  const m = re.exec(text);
  if (!m) throw new Error(`${label}: not found (pattern ${re})`);
  return balanced(text, m.index + m[0].length - 1);
}

function responsesNexus(raw) {
  const text = lf(raw);
  const root = segments(grab(text, /export function councilRoot[\s\S]*?fs\.realpathSync(?:\.native)?\(path\.join\(cwd,\s*((?:["'][^"']*["']\s*,?\s*)+)\)\)/, "Nexus councilRoot"));
  const [prefix, suffix] = grab(text, /filter\(\(n\) => \/\^([\w-]+-)\\d\{1,2\}\\(\.json)\$\/\.test\(n\)\)/, "Nexus debate-round file pattern");
  const run = fnBody(text, "parseCouncil", "Nexus parseCouncil");
  const debate = grab(text, /(function parseDebate[\s\S]*?\n}\n)/, "Nexus parseDebate");
  const runKeys = uniq([...run.matchAll(/\bj\.(\w+)/g)].map((m) => m[1]));
  const debateKeys = uniq([...debate.matchAll(/\b(?:j|last|parsed\[0\])\.(\w+)/g)].map((m) => m[1]));
  if (runKeys.length === 0 || debateKeys.length === 0) throw new Error("Nexus response keys: not found");
  const seatFn = fnBody(text, "toSeat", "Nexus toSeat");
  const seat = uniq([...seatFn.matchAll(/\br\.(\w+)/g)].map((m) => m[1]));
  if (seat.length === 0) throw new Error("Nexus seat keys: not found");
  return { root, prefix, suffix, runKeys, debateKeys, seat };
}

function responsesAc(rawCli, rawRecord) {
  const cli = lf(rawCli);
  const record = lf(rawRecord);
  const root = grab(cli, /const COUNCIL_CANONICAL_DIRS[\s\S]*?responses: ['"]([^'"]+)['"]/, "AC COUNCIL_CANONICAL_DIRS.responses").split("/");
  const [prefix, suffix] = grab(cli, /function _debate_round_filename\([^)]*\): string \{\s*return `([\w-]+-)\$\{\w+\}(\.json)`;/, "AC _debate_round_filename");
  const blocks = [...cli.matchAll(/const payload: Dict = \{/g)].map((m) => ({ at: m.index, keys: keysOf(balanced(cli, m.index + m[0].length - 1)) }));
  const run = blocks.find((b) => b.keys.includes("peer_review_enabled"));
  const debate = blocks.find((b) => b.keys.includes("debate_round"));
  if (!run || !debate) throw new Error("AC run and debate payloads: not found");
  // Keys added after the literal belong to the same function; it ends at the next top-level function.
  const rest = cli.slice(run.at);
  const end = rest.slice(1).search(/\n(?:async )?function /);
  const runKeys = uniq([...run.keys, ...[...rest.slice(0, end < 0 ? rest.length : end).matchAll(/payload\['(\w+)'\] =/g)].map((m) => m[1])]);
  const lit = grab(record, /out\.push\(\{([\s\S]*?)\n        \}\);/, "AC serializeResponses entry");
  const seat = uniq([...lit.matchAll(/^\s{12}(\w+)[:,]/gm)].map((m) => m[1]));
  if (seat.length === 0) throw new Error("AC seat keys: not found");
  return { root, prefix, suffix, runKeys, debateKeys: uniq(debate.keys), seat };
}

function compareResponses(nexusText, acCli, acRecord) {
  const n = responsesNexus(nexusText);
  const a = responsesAc(acCli, acRecord);
  same(n.root, a.root, "council responses directory under the project");
  same([n.prefix, n.suffix], [a.prefix, a.suffix], "debate round file name");
  same(missing(n.runKeys, a.runKeys), [], "run-file fields parseCouncil reads that the run payload writes");
  same(missing(n.debateKeys, a.debateKeys), [], "round-file fields parseDebate reads that the debate payload writes");
  same(missing(n.seat, a.seat), [], "seat fields Nexus reads that agent-config writes");
  return { nexus: n, ac: a };
}

const councilTexts = () => {
  const { nexusFold, ...t } = Object.fromEntries(Object.entries(COUNCIL).map(([k, f]) => [k, read(f)]));
  return { ...t, nexus: `${t.nexus}\n${nexusFold}` };
};

test("council responses: Nexus reads the directory, round files and fields agent-config writes", () => {
  const t = councilTexts();
  const r = compareResponses(t.nexus, t.acCli, t.acRecord);
  assert.deepEqual(r.nexus.root, ["agents", "runtime", "council", "responses"]);
  assert.equal(r.nexus.prefix + "N" + r.nexus.suffix, "debate-round-N.json");
  for (const k of ["responses", "members", "absent_members", "quorum"]) assert.ok(r.nexus.runKeys.includes(k), k);
  for (const k of ["responses", "members", "debate_round", "debate_total_rounds"]) assert.ok(r.nexus.debateKeys.includes(k), k);
  for (const k of ["responses", "members", "peer_review_enabled"]) assert.ok(r.ac.runKeys.includes(k), k);
  for (const k of ["provider", "model", "text"]) assert.ok(r.nexus.seat.includes(k), k);
});

test("council responses: a planted change on either side turns it red", () => {
  const t = councilTexts();
  const cases = [
    ["Nexus directory", { ...t, nexus: plant(t.nexus, `"council", "responses"))`, `"council", "answers"))`) }],
    ["Nexus round file prefix", { ...t, nexus: plant(t.nexus, "/^debate-round-\\d{1,2}", "/^round-\\d{1,2}") }],
    ["Nexus response field", { ...t, nexus: plant(t.nexus, "j.debate_total_rounds", "j.debate_total") }],
    ["Nexus seat field", { ...t, nexus: plant(t.nexus, "num(r.latency_ms) !== undefined) seat.latencyMs = num(r.latency_ms)", "num(r.took_ms) !== undefined) seat.latencyMs = num(r.took_ms)") }],
    ["AC directory", { ...t, acCli: plant(t.acCli, "responses: 'agents/runtime/council/responses'", "responses: 'agents/runtime/council/answers'") }],
    ["AC round file name", { ...t, acCli: plant(t.acCli, "`debate-round-${round_number}.json`", "`round-${round_number}.json`") }],
    ["AC response field", { ...t, acCli: plant(t.acCli, "debate_total_rounds: opts.total_planned_rounds", "debate_total: opts.total_planned_rounds") }],
    ["AC seat field", { ...t, acRecord: plant(t.acRecord, "            latency_ms: r.latency_ms,", "            took_ms: r.latency_ms,") }],
    // The run payload alone renames `responses`: the debate payload still writes it, so a pooled compare stayed green.
    ["AC run payload responses only", { ...t, acCli: plant(t.acCli, "chairman_fields: chairman_fields_on,\n        responses: serializeResponses(responses),", "chairman_fields: chairman_fields_on,\n        answers: serializeResponses(responses),") }],
    ["AC debate payload responses only", { ...t, acCli: plant(t.acCli, "prompt_cache_round_gap_ms: opts.cache_gap_ms_since_previous_round ?? null,\n        responses: serializeResponses(responses),", "prompt_cache_round_gap_ms: opts.cache_gap_ms_since_previous_round ?? null,\n        answers: serializeResponses(responses),") }],
    // A key only the run reader needs, dropped from only the run payload while the debate payload has it.
    ["AC run payload members only", { ...t, acCli: plant(t.acCli, "        members: members.map((m) => `${m.name}/${m.model}`),", "        people: members.map((m) => `${m.name}/${m.model}`),") }],
    ["Nexus run reads a key only the debate payload has", { ...t, nexus: plant(t.nexus, "if (!Array.isArray(j.responses) || !Array.isArray(j.members)) return null;", "if (!Array.isArray(j.responses) || !Array.isArray(j.members) || j.debate_round === 0) return null;") }],
  ];
  for (const [label, x] of cases) assert.throws(() => compareResponses(x.nexus, x.acCli, x.acRecord), DIFFER, label);
});

// KNOWN DIVERGENCE, 2026-12-07: not a seam, a pin of a disagreement that exists in
// the current tree and cannot be fixed from here (apps/agent-config/ is frozen).
//   agent-config writes the live seat as an OBJECT: live_table.ts `metadata = { ..., seat: { id, role } }`;
//   response_record.ts serializeResponses then does `metadata[k] = String(v)`, so the
//   persisted run file holds "[object Object]" for `metadata.seat`;
//   Nexus toSeat reads `obj(meta.seat)` and wants `.id` / `.role`, so a finished
//   run shows no seat id or role, only the member name.
// This test asserts all three facts. It turns red the day agent-config stops
// stringifying objects or writes seat some other way — then replace it with an
// equality seam on metadata.seat (as the other seams do) and delete this block.
test("council responses: KNOWN DIVERGENCE, metadata.seat is written as an object and stringified before Nexus reads it", () => {
  const t = councilTexts();
  const how = "agent-config changed: replace this known-divergence test with an equality seam on metadata.seat";
  assert.match(lf(t.acLive), /r\.metadata = \{ \.\.\.\(r\.metadata \?\? \{\}\), seat: \{ id, role: spec\.role \?\? null \} \};/, how + " (live_table.ts no longer writes seat as an object)");
  assert.match(lf(t.acRecord), /metadata\[k\] = String\(v\);/, how + " (response_record.ts no longer String()s every metadata value)");
  assert.match(lf(t.acCli), /responses: serializeResponses\(responses\),\n    \};\n    if \(peer_review/, how + " (the run payload no longer goes through serializeResponses)");
  const n = lf(t.nexus);
  assert.match(n, /const declared = obj\(meta\.seat\);/, how + " (Nexus no longer reads metadata.seat)");
  assert.match(n, /str\(declared\.id\)[\s\S]*str\(declared\.role\)/, how + " (Nexus no longer reads seat id and role)");
  // What the persisted value is, and what Nexus makes of it.
  assert.equal(String({ id: "a", role: "b" }), "[object Object]");
});

function liveNexus(raw) {
  const text = lf(raw);
  const root = segments(grab(text, /export function liveRoot[\s\S]*?fs\.realpathSync(?:\.native)?\(path\.join\(cwd,\s*((?:["'][^"']*["']\s*,?\s*)+)\)\)/, "Nexus liveRoot"));
  const log = grab(text, /readConfined\(root, path\.join\(root, n, ["']([^"']+)["']\), LIVE_BYTES\)/, "Nexus live log file");
  const writerLog = grab(text, /const log = readConfined\(root, path\.join\(dir, ["']([^"']+)["']\), LIVE_BYTES\)/, "Nexus writeInbox log file");
  const inbox = grab(text, /const inbox = path\.join\(dir, ["']([^"']+)["']\)/, "Nexus inbox file");
  const parse = grab(text, /(\nfunction fold\([\s\S]*?\n}\n)/, "Nexus live fold");
  if (!/e\.type === "run\.started"/.test(parse)) throw new Error("Nexus parseLive: not found (run.started head)");
  if (!/\bstr\(e\.seat\)/.test(parse)) throw new Error("Nexus parseLive: not found (seat lookup str(e.seat))");
  const feedTime = grab(parse, /\{ at: str\(e\.(\w+)\), text, kind\b/, "Nexus feed time field");
  const swAt = parse.indexOf("switch (e.type)");
  const swEnd = parse.indexOf("if (!live.finishedAt)");
  if (swAt < 0 || swEnd < swAt) throw new Error("Nexus parseLive: not found (switch)");
  const sw = parse.slice(swAt, swEnd);
  const marks = [...sw.matchAll(/case "([\w.]+)":/g)];
  const events = {};
  marks.forEach((m, i) => {
    const body = sw.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : sw.length);
    const fields = new Set([...body.matchAll(/\be\.(\w+)/g)].map((x) => x[1]).filter((k) => k !== "type"));
    if (/\bseat\b/.test(body)) fields.add("seat"); // the seat the event names, resolved before the switch
    if (/\bfeed\(/.test(body)) fields.add(feedTime); // feed() reads the event's time
    events[m[1]] = [...fields].sort();
  });
  if (Object.keys(events).length === 0) throw new Error("Nexus parseLive: not found (event cases)");
  const head = uniq([...parse.matchAll(/\bhead\.(\w+)/g)].map((m) => m[1]));
  const seatEntry = uniq([...parse.matchAll(/\braw\.(\w+)/g)].map((m) => m[1]));
  const say = grab(text, /export const SAY_MAX = (\d+)/, "Nexus SAY_MAX");
  const inboxTypes = uniq([...grab(text, /export type InboxMessage =([\s\S]*?\}\s*;\s*\n)/, "Nexus InboxMessage").matchAll(/type: "(\w+)"/g)].map((m) => m[1]));
  return { root, log, writerLog, inbox, types: uniq([...Object.keys(events), "run.started"]), events, head, seatEntry, say, inboxTypes };
}

function liveAc(raw) {
  const text = lf(raw);
  const dir = segments(grab(text, /export function liveDirFor\([^)]*\): string \{[\s\S]*?return path\.join\(root,\s*((?:['"][^'"]*['"]\s*,?\s*)+)stem\)/, "AC liveDirFor"));
  const log = grab(text, /const logFile = dir \? path\.join\(dir, ['"]([^'"]+)['"]\) : null/, "AC live log file");
  const inbox = grab(text, /const inboxFile = dir \? path\.join\(dir, ['"]([^'"]+)['"]\) : null/, "AC inbox file");
  const events = {};
  for (const m of text.matchAll(/\bemit\(\{/g)) {
    const body = balanced(text, m.index + m[0].length - 1);
    const type = /\btype: '([\w.]+)'/.exec(body)?.[1];
    if (!type) continue;
    events[type] = uniq([...(events[type] ?? []), ...keysOf(body).filter((k) => k !== "type")]);
  }
  if (Object.keys(events).length === 0) throw new Error("AC emit calls: not found");
  // What emit() stamps on every line after the head.
  const stamp = keysOf(literalAfter(text, /JSON\.stringify\(\{(?= v: 1, \w+: now\(\)\.toISOString\(\), \.\.\.event)/, "AC emit stamp"));
  const headBody = literalAfter(text, /const head = \{/, "AC run.started head");
  const head = keysOf(headBody);
  const seatsAt = headBody.indexOf("seats: [");
  if (seatsAt < 0) throw new Error("AC run.started seats: not found");
  const seatsBody = balanced(headBody, seatsAt + "seats: ".length);
  const seatEntry = uniq([...seatsBody.matchAll(/=> \(\{/g)].flatMap((m) => keysOf(balanced(seatsBody, m.index + m[0].length - 1))));
  if (seatEntry.length === 0) throw new Error("AC run.started seat entry: not found");
  for (const t of Object.keys(events)) events[t] = uniq([...events[t], ...stamp.filter((k) => k !== "v")]);
  const say = grab(text, /export const SAY_MAX_CHARS = (\d+)/, "AC SAY_MAX_CHARS");
  const inboxTypes = uniq([...grab(text, /export type InboxMessage =([\s\S]*?\}\s*;\s*\n)/, "AC InboxMessage").matchAll(/type: '(\w+)'/g)].map((m) => m[1]));
  return { dir, log, inbox, types: uniq([...Object.keys(events), "run.started"]), events, head, seatEntry, say, inboxTypes };
}

function compareLive(nexusText, acText) {
  const n = liveNexus(nexusText);
  const a = liveAc(acText);
  same(n.root, a.dir, "council live directory (Nexus root, agent-config liveDirFor without the stem)");
  same([n.log, n.writerLog, n.inbox], [a.log, a.log, a.inbox], "live log and inbox file names (the display reader and the inbox writer both)");
  same(missing(n.types, a.types), [], "live event types Nexus reads that agent-config emits");
  for (const t of Object.keys(n.events)) same(missing(n.events[t], a.events[t] ?? []), [], `fields Nexus reads from ${t} that agent-config emits for ${t}`);
  same(missing(n.head, a.head), [], "run.started fields Nexus reads that agent-config emits");
  same(missing(n.seatEntry, a.seatEntry), [], "run.started seat-entry fields Nexus reads that agent-config emits");
  same(n.say, a.say, "longest remark");
  same(n.inboxTypes, a.inboxTypes, "inbox message types Nexus writes and agent-config reads");
  return { nexus: n, ac: a };
}

test("council live: Nexus reads the folder, files, events and fields agent-config writes", () => {
  const t = councilTexts();
  const r = compareLive(t.nexus, t.acLive);
  assert.deepEqual(r.nexus.root, ["agents", "runtime", "council", "live"]);
  assert.equal(r.nexus.log, "live.jsonl");
  assert.equal(r.nexus.writerLog, "live.jsonl");
  assert.equal(r.nexus.inbox, "inbox.jsonl");
  for (const k of ["run.started", "seat.finished", "run.finished", "human.said"]) assert.ok(r.nexus.types.includes(k), k);
  for (const k of ["seat", "headline", "ok", "latency_ms"]) assert.ok(r.nexus.events["seat.finished"].includes(k), k);
  for (const k of ["seats", "subcommand", "at"]) assert.ok(r.nexus.head.includes(k), k);
  for (const k of ["id", "member", "absent"]) assert.ok(r.nexus.seatEntry.includes(k), k);
  assert.deepEqual(r.nexus.inboxTypes, ["pause", "resume", "say", "stop"]);
  assert.deepEqual(r.ac.inboxTypes, ["pause", "resume", "say", "stop"]);
  assert.ok(r.ac.events["seat.finished"].includes("seat"));
});

test("council live: a planted change on either side turns it red", () => {
  const t = councilTexts();
  const cases = [
    ["Nexus directory", { ...t, nexus: plant(t.nexus, `"council", "live"))`, `"council", "tables"))`) }],
    ["Nexus log file", { ...t, nexus: plant(t.nexus, `path.join(root, n, "live.jsonl")`, `path.join(root, n, "table.jsonl")`) }],
    ["Nexus inbox writer's log file", { ...t, nexus: plant(t.nexus, `path.join(dir, "live.jsonl")`, `path.join(dir, "table.jsonl")`) }],
    ["Nexus event type", { ...t, nexus: plant(t.nexus, `case "seat.finished":`, `case "seat.done":`) }],
    ["Nexus event field", { ...t, nexus: plant(t.nexus, "num(e.latency_ms)", "num(e.took_ms)") }],
    ["Nexus inbox file", { ...t, nexus: plant(t.nexus, `path.join(dir, "inbox.jsonl")`, `path.join(dir, "mail.jsonl")`) }],
    ["Nexus inbox type", { ...t, nexus: plant(t.nexus, `| { type: "stop" }`, `| { type: "halt" }`) }],
    ["Nexus seat-entry field", { ...t, nexus: plant(t.nexus, "str(raw.absent)", "str(raw.gone)") }],
    ["Nexus time field", { ...t, nexus: plant(t.nexus, "at: str(e.at), text, kind", "at: str(e.ts), text, kind") }],
    ["AC directory", { ...t, acLive: plant(t.acLive, "'council', 'live', stem", "'council', 'tables', stem") }],
    ["AC log file", { ...t, acLive: plant(t.acLive, "path.join(dir, 'live.jsonl')", "path.join(dir, 'table.jsonl')") }],
    ["AC event type", { ...t, acLive: plant(t.acLive, "emit({ type: 'seat.finished'", "emit({ type: 'seat.done'") }],
    ["AC event field", { ...t, acLive: plant(t.acLive, "headline: headline ?", "summary: headline ?") }],
    ["AC inbox file", { ...t, acLive: plant(t.acLive, "path.join(dir, 'inbox.jsonl')", "path.join(dir, 'mail.jsonl')") }],
    ["AC inbox type", { ...t, acLive: plant(t.acLive, "{ type: 'resume' } | { type: 'stop' }", "{ type: 'resume' } | { type: 'halt' }") }],
    // The same field name is emitted by other events, so a pooled compare stayed green.
    ["AC seat.finished loses its seat", { ...t, acLive: plant(t.acLive, "emit({ type: 'seat.finished', seat: id, turn,", "emit({ type: 'seat.finished', turn,") }],
    ["AC seat-entry absent renamed", { ...t, acLive: plant(t.acLive, "absent: reason }))", "gone: reason }))") }],
    ["AC head time renamed", { ...t, acLive: plant(t.acLive, "at: now().toISOString(),\n                subcommand", "ts: now().toISOString(),\n                subcommand") }],
    ["AC line time renamed", { ...t, acLive: plant(t.acLive, "JSON.stringify({ v: 1, at: now().toISOString(), ...event })", "JSON.stringify({ v: 1, ts: now().toISOString(), ...event })") }],
  ];
  for (const [label, x] of cases) assert.throws(() => compareLive(x.nexus, x.acLive), DIFFER, label);
});

test("council seams read CRLF text (a Windows checkout) the same as LF", () => {
  const t = councilTexts();
  const crlf = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, lf(v).replace(/\n/g, "\r\n")]));
  assert.ok(crlf.nexus.includes("\r\n"));
  assert.deepEqual(compareResponses(crlf.nexus, crlf.acCli, crlf.acRecord), compareResponses(t.nexus, t.acCli, t.acRecord));
  assert.deepEqual(compareLive(crlf.nexus, crlf.acLive), compareLive(t.nexus, t.acLive));
  // A planted change is still found through CRLF, not swallowed by it.
  assert.throws(() => compareLive(crlf.nexus, plant(crlf.acLive, "'live.jsonl'", "'table.jsonl'")), DIFFER);
});


test("extraction fails loudly when a constant moves", () => {
  const { nexus, ac } = settingsTexts();
  assert.throws(() => compareSettings({ sessions: nexus.sessions.replace("export function refinedTitlesEnabled(", "export function titlesOn(") }, ac), /not found/);
  assert.throws(() => compareBracket(read(BRACKET.nexus).replace("export const RUBRIC", "export const WEIGHTS"), read(BRACKET.acEngine), read(BRACKET.acCli)), /not found/);
  assert.throws(() => compareTitle(read(TITLE.nexus), read(TITLE.ac).replace("SIDECAR_SUFFIX = ", "SUFFIX = "), read(TITLE.acCli)), /not found/);
});
