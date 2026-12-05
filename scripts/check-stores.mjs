#!/usr/bin/env node
// Reads every product's store manifest (docs/contracts/store-manifest.md) and
// fails on a private store under a tracked path, a written store without a
// guard, a named guard no writer calls, a writer the manifest does not name,
// or a malformed row. agent-config stays outside by name until its writer
// freeze (privacy roadmap 1.5); a product without a manifest fails.
//
//   node scripts/check-stores.mjs [product] [--root DIR] [--json]
//
// Exit codes: 0 clean · 1 findings · 2 usage.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCTS, presentProducts } from "./products.mjs";

export const MANIFEST = "store-manifest.json";
/** Outside the check by name, with the step that brings each in. */
export const OUTSIDE = { "agent-config": "outside until its writer freeze (agent-config-in-the-platform 6.2, privacy 1.5)" };
/** A writer calls a guard by importing it: the package, or the copy its bin/vendor.mjs writes into a product. */
export const GUARDS = { "secret-guard": /["'`](?:@event4u\/secret-guard|(?:\.{1,2}\/)+(?:[\w-]+\/)*vendor\/secret-guard)(?:\/[^"'`]*)?["'`]/ };

const ROOTS = new Set(["repo", "workspace", "home", "app-data", "temp", "keychain", "none"]);
const PRIVACY = new Set(["public", "project", "personal", "secret"]);
const OWNERS = new Set(["user", "project", "team", "machine"]);
const STATUS = new Set(["active", "parked", "retired"]);
const REQUIRED = ["name", "path", "format", "writer", "readers", "privacy", "owner", "delete_path", "hosts", "status"];
const WRITE_CALL = /\b(?:writeFileSync|appendFileSync|writeFile|appendFile|renameSync|rename|DatabaseSync|createWriteStream|copyFileSync|mkdirSync|fs::write|File::create|OpenOptions)\s*[(:]/;
const SOURCE = /\.(ts|tsx|js|mjs|cjs|rs)$/;

/** Parses a manifest's text; agent-config's registry parses too (no root, guard or markers). */
export function parseManifest(text) {
  const doc = JSON.parse(text);
  if (!doc || !Array.isArray(doc.stores)) throw new Error("no stores array");
  return {
    product: doc.product,
    scanDirs: doc.scan_dirs ?? [],
    notWriters: doc.reviewed_not_writers ?? [],
    stores: doc.stores.map((s) => ({ ...s, root: s.root ?? "repo", markers: s.markers ?? [s.path] })),
  };
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === "target" || e.name === "dist" || e.name.startsWith(".")) return [];
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return SOURCE.test(e.name) && !/\.test\.|\.d\.ts$|[\\/]tests?[\\/]/.test(p) ? [p] : [];
  });
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const comment = (l) => /^\s*(\*|\/\/|\/\*|#)/.test(l);

/**
 * The markers a file writes next to: a write call whose line holds a marker
 * literal, or names a constant whose definition holds one (followed one step).
 * A heuristic over source text, like agent-config's registry check.
 */
export function storeWrites(text, markers) {
  const lines = text.split("\n").filter((l) => !comment(l));
  const has = (l) => markers.filter((m) => [...l.matchAll(/(['"`])((?:(?!\1).){1,300})\1/g)].some((q) => q[2].includes(m)));
  const named = new Map();
  for (const l of lines) {
    const def = /\b(?:const|let|var|function|fn|static)\s+([A-Za-z_$][\w$]*)/.exec(l);
    const hits = has(l);
    if (def && hits.length) named.set(def[1], hits);
  }
  for (const l of lines) {
    const def = /\b(?:const|let|var|function|fn)\s+([A-Za-z_$][\w$]*)/.exec(l);
    if (!def || named.has(def[1])) continue;
    for (const [n, hits] of [...named]) if (new RegExp(`\\b${escape(n)}\\b`).test(l.slice(def.index + def[0].length))) named.set(def[1], hits);
  }
  const out = new Set();
  for (const l of lines) {
    if (!WRITE_CALL.test(l)) continue;
    for (const m of has(l)) out.add(m);
    for (const [n, hits] of named) if (new RegExp(`\\b${escape(n)}\\b`).test(l)) for (const m of hits) out.add(m);
  }
  return [...out].sort();
}

/** true when Git would track `rel` or already does; null when Git could not answer. */
function tracked(root, rel) {
  const listed = spawnSync("git", ["ls-files", "--", rel], { cwd: root, encoding: "utf8" });
  if (listed.status !== 0) return null;
  if (listed.stdout.trim()) return true;
  const file = spawnSync("git", ["check-ignore", "--no-index", "-q", rel], { cwd: root });
  const inside = spawnSync("git", ["check-ignore", "--no-index", "-q", `${rel}/probe`], { cwd: root });
  if (![0, 1].includes(file.status) || ![0, 1].includes(inside.status)) return null;
  return file.status === 1 && inside.status === 1;
}

/** Findings for one product's manifest; `home` is the product folder. */
export function checkManifest(root, home, manifest) {
  const at = path.relative(root, path.join(home, MANIFEST)).split(path.sep).join("/");
  const findings = [];
  const add = (kind, detail) => findings.push({ kind, file: at, detail });
  const seen = new Set();
  for (const n of manifest.notWriters) if (!n.reason?.trim()) add("bad-row", `reviewed_not_writers ${n.file}: needs a reason`);
  for (const s of manifest.stores) {
    const id = s.name ?? "(unnamed)";
    const missing = REQUIRED.filter((k) => s[k] === undefined || s[k] === "");
    if (missing.length) add("bad-row", `${id}: missing ${missing.join(", ")}`);
    if (seen.has(id)) add("bad-row", `${id}: two rows with this name`);
    seen.add(id);
    if (!ROOTS.has(s.root)) add("bad-row", `${id}: unknown root ${JSON.stringify(s.root)}`);
    if (s.privacy && !PRIVACY.has(s.privacy)) add("bad-row", `${id}: unknown privacy ${JSON.stringify(s.privacy)}`);
    if (s.owner && !OWNERS.has(s.owner)) add("bad-row", `${id}: unknown owner ${JSON.stringify(s.owner)}`);
    if (s.status && !STATUS.has(s.status)) add("bad-row", `${id}: unknown status ${JSON.stringify(s.status)}`);
    for (const w of [...(s.writer ?? []), ...(s.readers ?? [])]) if (!fs.existsSync(path.join(home, w))) add("dead-file", `${id} names ${w}, which does not exist`);
    const privateRow = s.owner === "user" || s.privacy === "personal" || s.privacy === "secret";
    if (privateRow && s.root === "repo" && s.path) {
      const rel = path.relative(root, path.join(home, s.path)).split(path.sep).join("/");
      const t = tracked(root, rel);
      if (t === null) add("git-failed", `${id}: Git could not say whether ${rel} is tracked`);
      else if (t) add("tracked-private", `${id}: ${s.owner === "user" ? "user-owned" : s.privacy} store under ${rel}, a path Git would track`);
    }
    const written = s.status === "active" && !s.read_only && (s.writer ?? []).length > 0;
    if (!written) continue;
    const g = s.guard;
    if (g === undefined || g === null || (typeof g === "object" && !g.reason?.trim()) || (typeof g === "string" && !g.trim())) {
      add("no-guard", `${id}: a written store needs a guard name or a reason`);
    } else if (typeof g === "string") {
      if (!GUARDS[g]) add("bad-row", `${id}: unknown guard ${JSON.stringify(g)} (known: ${Object.keys(GUARDS).join(", ")})`);
      else {
        const pkg = GUARDS[g];
        for (const w of s.writer) {
          const file = path.join(home, w);
          if (fs.existsSync(file) && !callsGuard(home, file, pkg)) add("guard-not-wired", `${id}: ${w} does not call ${g}`);
        }
      }
    }
  }
  const writers = new Map();
  for (const s of manifest.stores) for (const w of s.writer ?? []) writers.set(w, [...(writers.get(w) ?? []), ...s.markers]);
  const markers = [...new Set(manifest.stores.filter((s) => s.root !== "none").flatMap((s) => s.markers))];
  for (const dir of manifest.scanDirs) {
    for (const f of walk(path.join(home, dir)).sort()) {
      const rel = path.relative(home, f).split(path.sep).join("/");
      const hits = storeWrites(fs.readFileSync(f, "utf8"), markers);
      const own = writers.get(rel) ?? [];
      const open = hits.filter((h) => !own.includes(h) && !manifest.notWriters.some((n) => n.file === rel && n.root === h && n.reason?.trim()));
      if (open.length) findings.push({ kind: "writer-without-row", file: path.relative(root, f).split(path.sep).join("/"), detail: `writes next to ${open.join(", ")} but no row names it as the writer` });
    }
  }
  return findings;
}

/** Source text without comments, so a guard named only in a comment does not count. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

/** The names a file imports from a specifier matching `spec`. */
function importsFrom(text, spec) {
  const names = [];
  for (const m of text.matchAll(/(?:import|export)\s+(?:type\s+)?(\{[^}]*\}|\*\s+as\s+\w+|\w+)\s+from\s+(["'`][^"'`]+["'`])/g)) {
    if (!spec.test(m[2])) continue;
    if (m[1].startsWith("{")) for (const part of m[1].slice(1, -1).split(",")) {
      const n = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop();
      if (n) names.push(n);
    } else names.push(m[1].replace(/^\*\s+as\s+/, ""));
  }
  return names;
}

const used = (text, name) => new RegExp(`\\b${escape(name)}\\b`, "g").test(text.replace(/(?:import|export)[^;\n]*from\s+["'`][^"'`]+["'`];?/g, ""));

/**
 * A writer calls the guard when it imports from the guard and uses an imported
 * name outside the import, or does so through one local module that imports
 * the guard (its store-guard module).
 */
function callsGuard(home, file, pkg) {
  const text = code(fs.readFileSync(file, "utf8"));
  if (importsFrom(text, pkg).some((n) => used(text, n))) return true;
  for (const m of text.matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)) {
    const base = path.resolve(path.dirname(file), m[1]);
    for (const cand of [base, base.replace(/\.js$/, ".ts"), `${base}.ts`, path.join(base, "index.ts")]) {
      if (!cand.startsWith(home) || !fs.existsSync(cand) || !fs.statSync(cand).isFile()) continue;
      if (!pkg.test(code(fs.readFileSync(cand, "utf8")))) continue;
      const local = new RegExp(`^["']${escape(m[1])}["']$`);
      if (importsFrom(text, local).some((n) => used(text, n))) return true;
    }
  }
  return false;
}

/** Findings over every present product (or one), plus the products left outside by name. */
export function check(root, only) {
  const { present } = presentProducts(PRODUCTS, root);
  const findings = [];
  const outside = [];
  for (const [module, p] of Object.entries(present)) {
    if (only && module !== only) continue;
    if (OUTSIDE[module]) {
      outside.push(`${module}: ${OUTSIDE[module]}`);
      continue;
    }
    const home = path.join(root, p.dir);
    const file = path.join(home, MANIFEST);
    if (!fs.existsSync(file)) {
      findings.push({ kind: "no-manifest", file: `${p.dir}/${MANIFEST}`, detail: `${module} declares no stores` });
      continue;
    }
    let manifest;
    try {
      manifest = parseManifest(fs.readFileSync(file, "utf8"));
    } catch (e) {
      findings.push({ kind: "bad-manifest", file: `${p.dir}/${MANIFEST}`, detail: e.message });
      continue;
    }
    if (manifest.product !== module) findings.push({ kind: "bad-manifest", file: `${p.dir}/${MANIFEST}`, detail: `product is ${JSON.stringify(manifest.product)}, expected ${module}` });
    findings.push(...checkManifest(root, home, manifest));
  }
  return { findings, outside };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = at >= 0 ? args[at + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const only = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--root");
  if (only && !PRODUCTS[only]) {
    console.error(`unknown product ${JSON.stringify(only)} (known: ${Object.keys(PRODUCTS).join(", ")})`);
    process.exit(2);
  }
  const { findings, outside } = check(root, only);
  if (args.includes("--json")) console.log(JSON.stringify({ findings, outside }, null, 2));
  else {
    for (const o of outside) console.log(`skipped ${o}`);
    for (const f of findings) console.error(`${f.kind}: ${f.file}: ${f.detail}`);
    console.log(findings.length ? `check-stores: ${findings.length} finding(s)` : "check-stores: every declared store passes");
  }
  process.exit(findings.length ? 1 : 0);
}
