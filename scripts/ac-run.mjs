#!/usr/bin/env node
// The one front door to agent-config's own repository tooling at the platform
// root. It runs agent-config's TypeScript on plain Node (built-in type
// stripping plus the resolve hook in ac-ts-loader.mjs) — no tsx, no install of
// agent-config's devDependencies, which the workspace leaves out.
//
// Only allowlisted files run: ENTRIES are commands, IN_PROCESS are modules a
// root script imports through loadAc(). tests/ac-tooling.test.mjs walks the
// import closure of both lists and fails when a catch-up of agent-config brings
// in syntax plain Node cannot strip, an alias, or a package other than `yaml`.
//
//   node scripts/ac-run.mjs <entry> [args…]
//   node scripts/ac-run.mjs --list
//
// Exit 2: unknown entry, or a Node without type stripping (needs >= 22.18).
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { registerAcLoader } from "./ac-ts-loader.mjs";

const HERE = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(HERE), "..");
export const AC_ROOT = path.join(REPO_ROOT, "apps", "agent-config");

/** Commands: id → file under apps/agent-config/. */
export const ENTRIES = Object.freeze({
  "roadmap-progress": "src/agent-src/scripts/update_roadmap_progress.ts",
  "link-crypto": "src/scripts/_lib/link_crypto.ts",
});

/** Modules root scripts import in-process through loadAc(). */
export const IN_PROCESS = Object.freeze([
  "src/scripts/_lib/link_crypto.ts",
  "src/scripts/check_roadmap_trackable.ts",
  "src/scripts/lint_roadmap_blockers.ts",
  "src/scripts/check_no_external_sources.ts",
  "src/scripts/_lib/source_shape.ts",
  "src/scripts/code_graph/repo_identity.ts",
]);

export class AcRunError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}

export function hasTypeStripping() {
  return Boolean(process.features?.typescript);
}

function assertRuntime() {
  if (!hasTypeStripping()) {
    throw new AcRunError(
      `ac-run: this Node (${process.version}) has no built-in TypeScript type stripping; ` +
        "agent-config's tooling needs Node >= 22.18.",
    );
  }
  registerAcLoader();
}

let yamlWarned = false;
function warnWithoutYaml() {
  if (yamlWarned) return;
  yamlWarned = true;
  try {
    createRequire(path.join(AC_ROOT, "package.json")).resolve("yaml");
  } catch {
    process.stderr.write("ac-run: warning: the `yaml` package is not installed (run `pnpm install`); parts that read YAML are skipped.\n");
  }
}

/** Imports an allowlisted agent-config module and returns its namespace. */
export async function loadAc(rel) {
  if (!IN_PROCESS.includes(rel) && !Object.values(ENTRIES).includes(rel)) {
    throw new AcRunError(`ac-run: ${rel} is not on the allowlist (ENTRIES / IN_PROCESS in scripts/ac-run.mjs)`);
  }
  assertRuntime();
  warnWithoutYaml();
  return import(pathToFileURL(path.join(AC_ROOT, rel)).href);
}

/** Runs entry `id` in this process with `args`, as if its file had been invoked. */
export async function runEntry(id, args) {
  const rel = Object.hasOwn(ENTRIES, id) ? ENTRIES[id] : undefined;
  if (rel === undefined) {
    throw new AcRunError(`ac-run: unknown entry '${id}'. Known: ${Object.keys(ENTRIES).join(", ")}`);
  }
  assertRuntime();
  warnWithoutYaml();
  const file = path.join(AC_ROOT, rel);
  process.argv = [process.argv[0], file, ...args];
  await import(pathToFileURL(file).href);
}

function isMain() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  if (path.resolve(argv1) === HERE) return true;
  try {
    return fs.realpathSync.native(path.resolve(argv1)) === fs.realpathSync.native(HERE);
  } catch {
    return false;
  }
}

async function main(argv) {
  const [id, ...rest] = argv;
  if (id === undefined || id === "-h" || id === "--help") {
    process.stdout.write("usage: node scripts/ac-run.mjs <entry> [args…] | --list\n");
    process.stdout.write(`entries: ${Object.keys(ENTRIES).join(", ")}\n`);
    return id === undefined ? 2 : 0;
  }
  if (id === "--list") {
    for (const [k, v] of Object.entries(ENTRIES)) process.stdout.write(`${k}\tapps/agent-config/${v}\n`);
    return 0;
  }
  await runEntry(id, rest);
  return undefined;
}

if (isMain()) {
  try {
    const code = await main(process.argv.slice(2));
    if (code !== undefined) process.exitCode = code;
  } catch (err) {
    if (err instanceof AcRunError) {
      process.stderr.write(`${err.message}\n`);
      process.exitCode = err.code;
    } else {
      throw err;
    }
  }
}
