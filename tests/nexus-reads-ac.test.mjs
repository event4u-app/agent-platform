// Roadmap road-to-agent-config-in-the-platform 5.1: what Agent Nexus reads is
// what agent-config writes. Four seams, each compared from the SOURCE of both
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
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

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
  const nRoot = segments(grab(nexusText, /fs\.realpathSync\(path\.join\(cwd,\s*((?:["'][^"']*["']\s*,?\s*)+)\)\)/, "Nexus bracket root"));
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

test("extraction fails loudly when a constant moves", () => {
  const { nexus, ac } = settingsTexts();
  assert.throws(() => compareSettings({ sessions: nexus.sessions.replace("export function refinedTitlesEnabled(", "export function titlesOn(") }, ac), /not found/);
  assert.throws(() => compareBracket(read(BRACKET.nexus).replace("export const RUBRIC", "export const WEIGHTS"), read(BRACKET.acEngine), read(BRACKET.acCli)), /not found/);
  assert.throws(() => compareTitle(read(TITLE.nexus), read(TITLE.ac).replace("SIDECAR_SUFFIX = ", "SUFFIX = "), read(TITLE.acCli)), /not found/);
});
