#!/usr/bin/env node
// Brings the two release lines of the old repository into their modules, the
// first time and for every later commit, without rewriting history.
//
//   node scripts/sync-line.mjs [--source <url|path>] [--check]
//
// For each line it keeps a branch `line/<id>` whose commits are the old tip
// moved into the module. Each moved commit has the old tip as a parent, so old
// hashes stay reachable and `git log --follow` crosses the move.
//
// A branch that carries a catch-up is merged with a merge commit: a squash drops
// the join, and the next run no longer knows what it already brought.
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const DEFAULT_SOURCE = "git@github.com:event4u-app/agent-switch.git";
const LINES = [
  { id: "switch", branch: "main", dir: "apps/agent-switch" },
  { id: "nexus", branch: "dev/v3", dir: "apps/agent-nexus" },
];
/** Workflows, the security policy and the root lockfile belong to the
 *  repository root: the platform's one `pnpm-lock.yaml`, and the
 *  `package-lock.json` an old line still carries at its root. Assets under
 *  `.github/` and a module's nested lockfiles are module content and move with
 *  their line. */
const REPO_WIDE = [".github/workflows", "SECURITY.md", "package-lock.json", "pnpm-lock.yaml"];
const TRAILER = "Old-Tip";

function git(args, { input, env } = {}) {
  return execFileSync("git", args, {
    encoding: "utf8",
    input,
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  }).replace(/\n$/, "");
}

const succeeds = (args) => spawnSync("git", args, { stdio: "ignore" }).status === 0;
const isAncestor = (a, b) => succeeds(["merge-base", "--is-ancestor", a, b]);
const trailerOf = (commit) => git(["log", "-1", `--format=%(trailers:key=${TRAILER},valueonly)`, commit]).trim();

/** Runs `fn` against a throw-away index and returns the tree it builds. */
function buildTree(fn) {
  const index = path.resolve(git(["rev-parse", "--git-path", `sync-index-${process.pid}`]));
  const env = { GIT_INDEX_FILE: index };
  try {
    fn(env);
    return git(["write-tree"], { env });
  } finally {
    fs.rmSync(index, { force: true });
  }
}

/** Of these NUL-separated paths, those the platform's ignore rules keep local.
 *  Only planning folders are asked: an old line may track code that a module's
 *  own rules happen to match. A personal ignore file is left out, so every
 *  machine moves the same files. */
function localOnly(paths) {
  if (!paths) return "";
  const r = spawnSync("git", ["-c", "core.excludesFile=/dev/null", "check-ignore", "--no-index", "-z", "--stdin"], { encoding: "utf8", input: paths, maxBuffer: 256 * 1024 * 1024 });
  // 1 means "none of them is ignored".
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore failed: ${r.stderr}`);
  return r.stdout;
}

function movedTree(oldTip, dir) {
  return buildTree((env) => {
    git(["read-tree", "--empty"], { env });
    git(["read-tree", `--prefix=${dir}/`, oldTip], { env });
    const rootOnly = git(["ls-files", "-z", "--", ...REPO_WIDE.map((p) => `${dir}/${p}`)], { env });
    if (rootOnly) git(["update-index", "--force-remove", "-z", "--stdin"], { env, input: rootOnly });
    const local = localOnly(git(["ls-files", "-z", "--", `${dir}/agents`], { env }));
    if (local) git(["update-index", "--force-remove", "-z", "--stdin"], { env, input: local });
  });
}

const commitTree = (tree, parents, message) =>
  git(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-F", "-"], { input: message });

/** The line's newest moved commit: its branch, or, in a clone without that
 *  branch, the one HEAD already contains. */
function lastMoved(line, ref) {
  if (succeeds(["rev-parse", "--verify", "--quiet", ref])) return git(["rev-parse", ref]);
  const subject = `^chore\\(import\\): (move ${line.branch} into |catch up ${line.branch}$)`;
  return git(["log", "-1", "--topo-order", "-E", `--grep=${subject}`, "--format=%H", "HEAD"]) || null;
}

/** The moved commit for the line's current old tip, creating it if needed. */
function movedCommit(line, oldTip) {
  const ref = `refs/heads/line/${line.id}`;
  const previous = lastMoved(line, ref);
  if (previous && trailerOf(previous) === oldTip) {
    git(["update-ref", ref, previous]);
    return previous;
  }
  const subject = previous ? `chore(import): catch up ${line.branch}` : `chore(import): move ${line.branch} into ${line.dir}`;
  const commit = commitTree(
    movedTree(oldTip, line.dir),
    previous ? [previous, oldTip] : [oldTip],
    `${subject}\n\n${TRAILER}: ${oldTip}\n`,
  );
  git(["update-ref", ref, commit]);
  return commit;
}

/** The newest moved commit already part of HEAD, or null before the import. */
function joinedBase(moved) {
  for (let c = moved; trailerOf(c); c = git(["rev-parse", `${c}^1`])) {
    if (isAncestor(c, "HEAD")) return c;
  }
  return null;
}

function join(line, moved, base) {
  const head = git(["rev-parse", "HEAD"]);
  const message = `chore(import): join ${line.branch} into ${line.dir}\n`;

  if (!base) {
    if (git(["ls-tree", "--name-only", head, "--", line.dir])) {
      throw new Error(`${line.dir} already exists but holds no imported ${line.branch} history`);
    }
    const union = buildTree((env) => {
      git(["read-tree", head], { env });
      git(["read-tree", `--prefix=${line.dir}/`, `${moved}:${line.dir}`], { env });
    });
    git(["reset", "--quiet", "--keep", commitTree(union, [head, moved], message)]);
    return [];
  }

  // The histories of the two lines overlap, so git must not pick the merge base
  // itself: three synthetic commits pin it to the previous old tip, moved by
  // today's rules. An earlier move may hold files that no longer travel, which
  // git would take for renames of similar platform files.
  const root = commitTree(movedTree(trailerOf(base), line.dir), [], "base\n");
  const ours = commitTree(`${head}^{tree}`, [root], "ours\n");
  const theirs = commitTree(`${moved}^{tree}`, [root], "theirs\n");
  const result = spawnSync("git", ["merge-tree", "--write-tree", ours, theirs], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0 && result.status !== 1) throw new Error(`git merge-tree failed: ${result.stderr}`);
  const [tree, ...rest] = result.stdout.split("\n");

  if (result.status === 0) {
    git(["reset", "--quiet", "--keep", commitTree(tree, [head, moved], message)]);
    return [];
  }

  const stages = rest.slice(0, rest.indexOf("")).filter(Boolean);
  const conflicted = [...new Set(stages.map((s) => s.split("\t")[1]))];
  git(["read-tree", "-m", "-u", head, tree]);
  const none = "0".repeat(head.length);
  git(["update-index", "--index-info"], {
    input: [...conflicted.map((p) => `0 ${none}\t${p}`), ...stages].join("\n") + "\n",
  });
  fs.writeFileSync(git(["rev-parse", "--git-path", "MERGE_HEAD"]), `${moved}\n`);
  fs.writeFileSync(git(["rev-parse", "--git-path", "MERGE_MSG"]), message);
  return conflicted;
}

function main(argv) {
  const check = argv.includes("--check");
  const at = argv.indexOf("--source");
  const source = at >= 0 ? argv[at + 1] : DEFAULT_SOURCE;

  if (!check && git(["status", "--porcelain", "--untracked-files=no"])) {
    throw new Error("the worktree has uncommitted changes; commit or stash them first");
  }
  git([
    "fetch", "--quiet", "--no-tags", source,
    ...LINES.map((l) => `+refs/heads/${l.branch}:refs/remotes/old/${l.branch}`),
    "+refs/tags/*:refs/tags/legacy/switch/*",
  ]);

  if (check) {
    let missing = 0;
    for (const line of LINES) {
      const count = Number(git(["rev-list", "--count", `refs/remotes/old/${line.branch}`, "--not", "HEAD"]));
      console.log(`${line.id}: ${count} commit(s) of ${line.branch} missing here`);
      missing += count;
    }
    return missing ? 1 : 0;
  }

  let refused = 0;
  for (const line of LINES) {
    const oldTip = git(["rev-parse", `refs/remotes/old/${line.branch}`]);
    // A catch-up only moves forward: from any other tip it would take imported work back.
    const previous = lastMoved(line, `refs/heads/line/${line.id}`);
    const imported = previous && trailerOf(previous);
    if (imported && !isAncestor(imported, oldTip)) {
      if (isAncestor(oldTip, imported)) {
        console.log(`${line.id}: nothing newer, ${line.branch} there is behind the imported ${imported.slice(0, 9)}`);
        continue;
      }
      console.error(`${line.id}: ${line.branch} there does not contain the imported ${imported.slice(0, 9)}; bring the old repository's ${line.branch} up to date first`);
      refused = 1;
      continue;
    }
    const moved = movedCommit(line, oldTip);
    const base = joinedBase(moved);
    if (base === moved) {
      console.log(`${line.id}: up to date`);
      continue;
    }
    const conflicts = join(line, moved, base);
    if (base) {
      const byHand = git(["diff", "--name-only", trailerOf(base), oldTip, "--", ...REPO_WIDE]);
      if (byHand) console.log(`${line.id}: port by hand: ${byHand.split("\n").join(", ")}`);
    }
    if (conflicts.length) {
      console.error(
        `${line.id}: conflicts, resolve them (the platform wins on paths and identity), then 'git commit'; ` +
          `run again for any remaining line:\n  ${conflicts.join("\n  ")}`,
      );
      return 2;
    }
    console.log(`${line.id}: ${base ? "caught up to" : "imported"} ${line.branch} at ${oldTip.slice(0, 9)}`);
  }
  return refused;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error.stderr?.toString().trim() || error.message);
  process.exitCode = 1;
}
