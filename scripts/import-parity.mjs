#!/usr/bin/env node
// Nothing tracked is lost by an import (road-to-agent-config-in-the-platform
// 4.2): a module that sync-line records in a manifest holds exactly the files
// of its old tip minus the declared repo-wide set, plus the platform's own
// files, and none of them is ignored here.
//
//   node scripts/import-parity.mjs [<line>]...
//
// The manifest lives outside the module (tests/fixtures/imported/), so the
// module stays a file-for-file copy of its source and a catch-up never meets a
// platform edit inside it. It carries the counts, so the check also runs in a
// shallow clone that lacks the old tip; with the old tip present, the paths are
// compared one by one.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { LINES } from "./sync-line.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(root, args, input) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024 });
  return { ok: r.status === 0, status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
const list = (out) => out.split("\n").filter(Boolean);

/** null before the line is imported; otherwise the problems found (empty = parity). */
export function checkParity(root, line) {
  const tracked = list(git(root, ["ls-files", "--", line.dir]).out);
  if (!tracked.length) return null;
  const problems = [];
  const manifestPath = path.join(root, line.manifest);
  if (!fs.existsSync(manifestPath)) return [`${line.dir} is tracked but ${line.manifest} is missing: import it with scripts/sync-line.mjs`];
  const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const own = m.platformFiles.map((p) => `${line.dir}/${p}`);

  if (m.dropped.length) problems.push(`the import left out ${m.dropped.length} tracked file(s): ${m.dropped.slice(0, 5).join(", ")}`);
  const undeclared = m.stripped.filter((p) => !line.repoWide.some((w) => p === w || p.startsWith(`${w}/`)));
  if (undeclared.length) problems.push(`left out but not repo-wide: ${undeclared.join(", ")}`);
  if (m.files !== m.sourceFiles - m.stripped.length - m.dropped.length) problems.push(`manifest counts disagree: ${m.files} != ${m.sourceFiles} - ${m.stripped.length} - ${m.dropped.length}`);
  if (tracked.length !== m.files + own.length) {
    problems.push(`${tracked.length} file(s) tracked under ${line.dir}, expected ${m.files} from ${line.branch} at ${m.oldTip.slice(0, 9)} plus ${own.length} platform file(s)`);
  }

  if (git(root, ["cat-file", "-e", `${m.oldTip}^{commit}`]).ok) {
    const stripped = new Set(m.stripped);
    const expected = new Set([...list(git(root, ["ls-tree", "-r", "--name-only", m.oldTip]).out).filter((p) => !stripped.has(p)).map((p) => `${line.dir}/${p}`), ...own]);
    const have = new Set(tracked);
    const missing = [...expected].filter((p) => !have.has(p));
    const extra = tracked.filter((p) => !expected.has(p));
    if (missing.length) problems.push(`missing here: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? `, … (${missing.length})` : ""}`);
    if (extra.length) problems.push(`not in the source: ${extra.slice(0, 10).join(", ")}${extra.length > 10 ? `, … (${extra.length})` : ""}`);
  }

  for (const [inside, from] of Object.entries(line.overlay ?? {})) {
    const a = git(root, ["rev-parse", `HEAD:${line.dir}/${inside}`]).out.trim();
    const b = git(root, ["rev-parse", `HEAD:${from}`]).out.trim();
    if (!a || a !== b) problems.push(`${line.dir}/${inside} differs from ${from}: edit ${from} and run sync-line, or copy it over`);
  }

  const ignored = git(root, ["-c", "core.excludesFile=/dev/null", "check-ignore", "--no-index", "--stdin"], tracked.join("\n"));
  if (ignored.status !== 0 && ignored.status !== 1) problems.push(`git check-ignore failed: ${ignored.err}`);
  const lost = list(ignored.out);
  if (lost.length) problems.push(`${lost.length} tracked file(s) the ignore rules here would drop on a new add: ${lost.slice(0, 5).join(", ")}`);
  return problems;
}

export const MANIFEST_LINES = LINES.filter((l) => l.manifest);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ids = process.argv.slice(2);
  let failed = 0;
  for (const line of MANIFEST_LINES.filter((l) => !ids.length || ids.includes(l.id))) {
    const problems = checkParity(ROOT, line);
    if (problems === null) console.log(`${line.id}: ${line.dir} not imported yet`);
    else if (problems.length) {
      failed = 1;
      console.error(`${line.id}: ${problems.join("\n  ")}`);
    } else console.log(`${line.id}: parity ok`);
  }
  process.exitCode = failed;
}
