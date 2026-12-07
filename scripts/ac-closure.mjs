// Walks the static import closure of agent-config files that ac-run.mjs runs,
// and reports what would stop plain Node from running them: an alias import, a
// package other than the allowed ones, syntax type stripping cannot erase, or
// a spawn site nobody reviewed. Used by tests/ac-tooling.test.mjs.
import * as fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import * as path from "node:path";

const IMPORT_RES = [
  /^\s*import\s+(?:type\s+)?[^'";]*?from\s*['"]([^'"]+)['"]/gm,
  /^\s*import\s*['"]([^'"]+)['"]/gm,
  /^\s*export\s+(?:type\s+)?[^'";]*?from\s*['"]([^'"]+)['"]/gm,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bcreateRequire\([^)]*\)\(\s*['"]([^'"]+)['"]\s*\)/g,
];
const TYPE_ONLY_RE = /^\s*(?:import|export)\s+type\s/;
const SPAWN_RE = /\b(?:spawnSync|spawn|execFileSync|execFile|execSync|fork)\s*\(/g;

function specifiers(text) {
  const out = [];
  for (const re of IMPORT_RES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const line = text.slice(text.lastIndexOf("\n", m.index) + 1, text.indexOf("\n", m.index + 1));
      out.push({ spec: m[1], typeOnly: TYPE_ONLY_RE.test(line) });
    }
  }
  return out;
}

function resolveRelative(from, spec) {
  const base = path.resolve(path.dirname(from), spec);
  const tries = spec.endsWith(".js") ? [`${base.slice(0, -3)}.ts`, base] : [base, `${base}.ts`, `${base}.mjs`, `${base}.js`];
  return tries.find((p) => fs.existsSync(p) && fs.statSync(p).isFile()) ?? null;
}

/**
 * @param {string[]} roots absolute start files
 * @param {{ packages?: string[] }} [opts]
 * @returns {{ files: string[], problems: string[], spawnFiles: string[] }}
 */
export function walkClosure(roots, { packages = ["yaml"] } = {}) {
  const seen = new Set();
  const problems = [];
  const spawnFiles = new Set();
  const queue = [...roots];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = fs.readFileSync(file, "utf8");
    if (file.endsWith(".ts")) {
      try {
        stripTypeScriptTypes(text, { mode: "strip" });
      } catch (err) {
        problems.push(`${file}: not erasable by type stripping (${String(err.message).split("\n")[0]})`);
      }
    }
    SPAWN_RE.lastIndex = 0;
    if (SPAWN_RE.test(text.replace(/^\s*(?:\/\/|\*).*$/gm, ""))) spawnFiles.add(file);
    for (const { spec, typeOnly } of specifiers(text)) {
      if (spec.startsWith("node:")) continue;
      if (spec.startsWith("./") || spec.startsWith("../")) {
        const target = resolveRelative(file, spec);
        if (target === null) {
          if (!typeOnly) problems.push(`${file}: cannot resolve ${spec}`);
          continue;
        }
        queue.push(target);
        continue;
      }
      if (/^[@~#]\//.test(spec) || spec.startsWith("#") || spec.startsWith("/")) {
        problems.push(`${file}: alias or absolute import ${spec}`);
        continue;
      }
      const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
      if (typeOnly) continue;
      if (!packages.includes(pkg)) problems.push(`${file}: package ${spec} is not allowed (only node: and ${packages.join(", ")})`);
    }
  }
  return { files: [...seen].sort(), problems, spawnFiles: [...spawnFiles].sort() };
}
