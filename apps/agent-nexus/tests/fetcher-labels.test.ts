import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { fetched, provenanceOf } from "../src/provenance.js";

/**
 * 8.1: every place Agent Nexus brings outside content in (network, the GitHub
 * CLI, a git remote, Apple Mail) carries a provenance label, and that label is
 * `untrusted`. A new fetcher without one fails here.
 */

// Tests run from dist-test/tests; the sources are two folders up from dist-test.
const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "..", "..");
const distSrc = path.resolve(here, "..", "src");

/** What reaches outside content. Each pattern is one way in. */
const FETCH_PATTERNS: readonly RegExp[] = [
  /\bfetch\(\s*(?:[`"']|[A-Z][A-Z_]+\b|url\b)/, // HTTP: fetch(URL…), d.fetch(CONST…)
  /\b(?:tls|net)\.connect\(/, // a socket (IMAP)
  /\b(?:spawnSync|spawn|execFile|execFileSync|run)\(\s*"gh"/, // the GitHub CLI
  /\[\s*(?:"-C",\s*\w+,\s*)?"(?:fetch|ls-remote)",\s*(?:"-|url\b|remote\b|\w+Remote\b)/, // a git remote
  /Application\("Mail"\)/, // Apple Mail over Apple Events
];

/** Files that match a pattern but bring nothing from outside; each says why. */
const NOT_FETCHERS: Record<string, string> = {
  "src/engine/client.ts": "connects to Agent Nexus's own engine socket on this machine",
  "src/engine/server.ts": "connects to Agent Nexus's own engine socket on this machine",
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "vendor" || e.name === "node_modules" || e.name === "src-tauri") continue;
      out.push(...sources(p));
    } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

const isFetcher = (text: string) => FETCH_PATTERNS.some((re) => re.test(text));
/** A GUI file cannot import the CLI's module; it declares the same shape inline. */
const GUI_LABEL = /export const FETCHED\b[^=]*=\s*\{[^}]*\bprovenance:\s*"untrusted"[^}]*\}/;

function fetchers(): string[] {
  return [...sources(path.join(app, "src")), ...sources(path.join(app, "gui", "src"))]
    .map((f) => path.relative(app, f).split(path.sep).join("/"))
    .filter((rel) => !(rel in NOT_FETCHERS) && isFetcher(fs.readFileSync(path.join(app, rel), "utf8")));
}

test("the scan sees every kind of way in (a planted fetcher is caught)", () => {
  for (const planted of [
    "await fetch(`https://x.example`)",
    "await this.d.fetch(url, {})",
    "d.fetch(TOKEN_URL, {})",
    "tls.connect({ host })",
    'spawnSync("gh", ["api"])',
    'spawnSync("git", ["-C", cwd, "fetch", "--quiet"])',
    'run("git", top, ["ls-remote", url])',
    'const Mail = Application("Mail");',
  ]) assert.ok(isFetcher(planted), planted);
  for (const harmless of ['case "fetch":', '["switch", "fetch", "error"]', "deps.fetch(provider, name)", 'export const MUTED = ["fetch"];', "fetch(provider: ProviderId)"]) assert.ok(!isFetcher(harmless), harmless);
});

test("8.1 verify: every fetcher is labelled, and the label is untrusted", async () => {
  const found = fetchers();
  assert.ok(found.length >= 10, `expected the known fetchers, found ${found.join(", ")}`);
  const unlabelled: string[] = [];
  for (const rel of found) {
    if (rel.startsWith("gui/")) {
      if (!GUI_LABEL.test(fs.readFileSync(path.join(app, rel), "utf8"))) unlabelled.push(rel);
      continue;
    }
    const mod = (await import(pathToFileURL(path.join(distSrc, rel.slice("src/".length).replace(/\.ts$/, ".js"))).href)) as { FETCHED?: { source?: unknown; provenance?: unknown } };
    if (mod.FETCHED?.provenance !== "untrusted" || typeof mod.FETCHED.source !== "string" || !mod.FETCHED.source) unlabelled.push(rel);
  }
  assert.deepEqual(unlabelled, [], `unlabelled fetchers: ${unlabelled.join(", ")}`);
});

test("the exceptions are still what they say (they exist and match a pattern)", () => {
  for (const rel of Object.keys(NOT_FETCHERS)) assert.ok(isFetcher(fs.readFileSync(path.join(app, rel), "utf8")), rel);
});

test("unlabelled is untrusted; only the owner's own typed text is `owner`, and a fetcher can only say untrusted", () => {
  assert.equal(provenanceOf(undefined), "untrusted");
  assert.equal(provenanceOf("plain text"), "untrusted");
  assert.equal(provenanceOf({ text: "hi" }), "untrusted");
  assert.equal(provenanceOf({ provenance: "trusted" }), "untrusted");
  assert.equal(provenanceOf({ provenance: "untrusted" }), "untrusted");
  assert.equal(provenanceOf({ provenance: "owner" }), "owner");
  assert.deepEqual(fetched("GitHub releases"), { source: "GitHub releases", provenance: "untrusted" });
  assert.throws(() => fetched(""), /names its source/);
});
