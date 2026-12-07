#!/usr/bin/env node
// Roadmap structure checks for the platform's own roadmap roots: the platform
// root, Agent Nexus and Agent Switch. agent-config checks its own roadmaps in
// its own CI, so its root is left out.
//
// Both checks are agent-config's, imported through scripts/ac-run.mjs so the
// rules cannot drift from what agent-config enforces:
//   - trackability: every non-draft roadmap has `## Phase <id>` headings and at
//     least one checkbox under each (check_roadmap_trackable);
//   - blockers: every `### blocker:` entry is complete and every
//     `blocked-by:` marker resolves to an open blocker (lint_roadmap_blockers,
//     hard findings only — its ratchets carry agent-config's own baselines).
// Only tracked files count when the base is a git checkout, so a local
// gitignored stub or parked roadmap never changes the verdict CI sees.
// A root with no roadmap at all is an error: a scan that saw nothing proves
// nothing.
//
//   node scripts/check-roadmaps.mjs [--base <dir>]
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { AcRunError, loadAc } from "./ac-run.mjs";
import { discoverRoots } from "./roadmap-progress.mjs";

const HERE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(HERE), "..");
const SKIP = new Set(["apps/agent-config"]);
const toPosix = (p) => p.split(path.sep).join("/");

function trackedSet(base) {
  const r = spawnSync("git", ["ls-files", "-z"], { cwd: base, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) return null;
  return new Set(r.stdout.split("\0").filter(Boolean));
}

function mdCount(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && e.name.endsWith(".md")) n += 1;
  }
  return n;
}

/** Findings for one root: string[] (empty = clean). */
export function checkRoot(base, root, { trackable, blockers }, tracked) {
  const dir = path.join(root.dir, "agents", "roadmaps");
  const keep = (p) => tracked === null || tracked.has(toPosix(path.relative(base, p)));
  const rel = (p) => toPosix(path.relative(base, p));
  const findings = [];
  const active = trackable.find_active_roadmaps(dir).filter(keep);
  const anyRoadmap = tracked === null ? mdCount(dir) : [...tracked].some((f) => f.startsWith(`${rel(dir)}/`) && f.endsWith(".md"));
  if (!anyRoadmap) {
    findings.push(`${rel(dir)}: no roadmap found — a root with zero roadmaps is an error`);
    return findings;
  }
  for (const p of active) {
    for (const v of trackable.violations_for(p)) findings.push(v.split(p).join(rel(p)));
  }
  const index = blockers._targetIndex(dir);
  for (const p of blockers._globRoadmaps(dir).filter(keep)) {
    const { hard } = blockers._scanBoth(fs.readFileSync(p, "utf8"), { selfStem: path.basename(p, ".md"), index });
    for (const v of hard) findings.push(`${rel(p)}: line ${v.line}: ${v.message}`);
  }
  return findings;
}

export async function main(argv) {
  let base = REPO_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--base" && argv[i + 1] !== undefined) {
      base = path.resolve(argv[i + 1]);
      i += 1;
    } else {
      process.stderr.write("usage: node scripts/check-roadmaps.mjs [--base <dir>]\n");
      return 2;
    }
  }
  let mods;
  try {
    mods = {
      trackable: await loadAc("src/scripts/check_roadmap_trackable.ts"),
      blockers: await loadAc("src/scripts/lint_roadmap_blockers.ts"),
    };
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return err instanceof AcRunError ? err.code : 2;
  }
  for (const [name, mod] of Object.entries(mods)) {
    const need = name === "trackable" ? ["find_active_roadmaps", "violations_for"] : ["_globRoadmaps", "_targetIndex", "_scanBoth"];
    const gone = need.filter((k) => typeof mod[k] !== "function");
    if (gone.length) {
      process.stderr.write(`check-roadmaps: agent-config no longer exports ${gone.join(", ")} — update scripts/check-roadmaps.mjs\n`);
      return 2;
    }
  }
  const roots = discoverRoots(base).filter((r) => !SKIP.has(r.id));
  if (roots.length === 0) {
    process.stderr.write(`❌  no roadmap root under ${base}\n`);
    return 1;
  }
  const tracked = trackedSet(base);
  let failed = 0;
  for (const root of roots) {
    const findings = checkRoot(base, root, mods, tracked);
    const label = root.id === "." ? "platform" : root.id;
    if (findings.length) {
      failed += 1;
      process.stderr.write(`❌  ${label}\n`);
      for (const f of findings) process.stderr.write(`    ${f}\n`);
    } else {
      process.stdout.write(`✅  ${label}: roadmaps trackable, blockers complete\n`);
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === HERE) {
  process.exitCode = await main(process.argv.slice(2));
}
