#!/usr/bin/env node
// Brings the release lines of the old repositories into their modules, the
// first time and for every later commit, without rewriting history.
//
//   node scripts/sync-line.mjs [--line <id>]... [--source [<id>=]<url|path>]... [--check]
//
// Without --line every line runs. A --source names where to fetch from instead
// of a line's default: `<id>=<url>` for one line; a bare `<url>` for the lines
// named by --line, or, without --line, for the lines of the agent-switch
// repository (the form the script took when there was only that source).
// Without --line, only the lines whose source was given run.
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
import { fileURLToPath } from "node:url";

const SWITCH_SOURCE = "git@github.com:event4u-app/agent-switch.git";
const CONFIG_SOURCE = "git@github.com:event4u-app/agent-config.git";
/** For the agent-switch lines, workflows, the security policy and the root
 *  lockfile belong to the repository root: the platform's one `pnpm-lock.yaml`,
 *  and the `package-lock.json` an old line still carries at its root. Assets
 *  under `.github/` and a module's nested lockfiles are module content and move
 *  with their line. */
const SWITCH_REPO_WIDE = [".github/workflows", "SECURITY.md", "package-lock.json", "pnpm-lock.yaml"];

/**
 * id            the line's name: branch `line/<id>`, `--line <id>`.
 * source        the repository it is fetched from by default.
 * branch        the branch there.
 * dir           the module it lands in.
 * tagNamespace  the source's tags arrive as `refs/tags/<tagNamespace>/<tag>`.
 * repoWide      paths (relative to the source root) that stay out of the
 *               module; a change to one is named for porting by hand.
 * agentsPolicy  "platform-ignore": files under <dir>/agents that the platform's
 *               ignore rules keep local stay out; "keep": every tracked file
 *               comes (D5).
 * inert         paths that move with the line but do nothing below <dir>
 *               (GitHub reads .github/ at the root only); named on each run.
 * ported        inert paths the platform derives root files from by a script;
 *               a run that brings a change to one names the script to re-run.
 * overlay       files the platform owns inside <dir>, from a platform path,
 *               written by every join.
 * manifest      where the join records what came, for the parity test.
 */
export const LINES = [
  { id: "switch", source: SWITCH_SOURCE, branch: "main", dir: "apps/agent-switch", tagNamespace: "legacy/switch", repoWide: SWITCH_REPO_WIDE, agentsPolicy: "platform-ignore" },
  { id: "nexus", source: SWITCH_SOURCE, branch: "dev/v3", dir: "apps/agent-nexus", tagNamespace: "legacy/switch", repoWide: SWITCH_REPO_WIDE, agentsPolicy: "platform-ignore" },
  {
    id: "config",
    source: CONFIG_SOURCE,
    branch: "main",
    dir: "apps/agent-config",
    tagNamespace: "legacy/config",
    // AC keeps its own npm lockfile until the cutover (D2). Its workflow files
    // come along inert: AC's own gates read them from its package root, and
    // scripts/port-config-workflows.mjs derives .github/workflows/config-*.yml
    // from them (4.5).
    repoWide: [],
    agentsPolicy: "keep",
    inert: [".github"],
    ported: { paths: [".github/workflows"], by: "node scripts/port-config-workflows.mjs --write" },
    overlay: { "project.json": "scripts/import/agent-config.project.json" },
    manifest: "tests/fixtures/imported/agent-config.json",
  },
];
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
const tracking = (line) => `refs/remotes/import/${line.id}`;
const listOf = (out) => out.split("\n").filter(Boolean);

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

/** The old tip moved into the line's module, and what stayed out (source-relative). */
function move(oldTip, line) {
  const out = { stripped: [], dropped: [] };
  const relative = (zList) => zList.split("\0").filter(Boolean).map((p) => p.slice(line.dir.length + 1));
  out.tree = buildTree((env) => {
    git(["read-tree", "--empty"], { env });
    git(["read-tree", `--prefix=${line.dir}/`, oldTip], { env });
    // An empty pathspec would name every file.
    const rootOnly = line.repoWide.length ? git(["ls-files", "-z", "--", ...line.repoWide.map((p) => `${line.dir}/${p}`)], { env }) : "";
    if (rootOnly) git(["update-index", "--force-remove", "-z", "--stdin"], { env, input: rootOnly });
    out.stripped = relative(rootOnly);
    if (line.agentsPolicy === "keep") return;
    const local = localOnly(git(["ls-files", "-z", "--", `${line.dir}/agents`], { env }));
    if (local) git(["update-index", "--force-remove", "-z", "--stdin"], { env, input: local });
    out.dropped = relative(local);
  });
  return out;
}

const movedTree = (oldTip, line) => move(oldTip, line).tree;

const commitTree = (tree, parents, message) =>
  git(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-F", "-"], { input: message });

/** The line's newest moved commit: its branch, or, in a clone without that
 *  branch, the one HEAD already contains. Two lines may share a branch name, so
 *  a candidate counts only when its tree holds this line's module. */
function lastMoved(line, ref) {
  if (succeeds(["rev-parse", "--verify", "--quiet", ref])) return git(["rev-parse", ref]);
  const subject = `^chore\\(import\\): (move ${line.branch} into |catch up ${line.branch}$)`;
  const candidates = listOf(git(["log", "--topo-order", "-E", `--grep=${subject}`, "--format=%H", "HEAD"]));
  return candidates.find((c) => git(["ls-tree", "--name-only", c, "--", line.dir])) ?? null;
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
    movedTree(oldTip, line),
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

/** Platform-owned files a join writes beside the module: path → blob. */
function platformFiles(line, oldTip, head) {
  const files = {};
  for (const [inside, from] of Object.entries(line.overlay ?? {})) {
    const blob = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${head}:${from}`], { encoding: "utf8" });
    if (blob.status !== 0) throw new Error(`${from} is missing: the platform keeps ${line.dir}/${inside} there and needs it committed before ${line.id} is joined`);
    files[`${line.dir}/${inside}`] = blob.stdout.trim();
  }
  if (line.manifest) {
    const { stripped, dropped } = move(oldTip, line);
    const sourceFiles = listOf(git(["ls-tree", "-r", "--name-only", oldTip])).length;
    const manifest = {
      line: line.id,
      branch: line.branch,
      oldTip,
      sourceFiles,
      stripped,
      dropped,
      files: sourceFiles - stripped.length - dropped.length,
      platformFiles: Object.keys(line.overlay ?? {}),
    };
    files[line.manifest] = git(["hash-object", "-w", "--stdin"], { input: JSON.stringify(manifest, null, 2) + "\n" });
  }
  return files;
}

const cacheInfo = (files) => Object.entries(files).flatMap(([p, blob]) => ["--cacheinfo", `100644,${blob},${p}`]);

function withFiles(tree, files) {
  if (!Object.keys(files).length) return tree;
  return buildTree((env) => {
    git(["read-tree", tree], { env });
    git(["update-index", "--add", ...cacheInfo(files)], { env });
  });
}

function join(line, moved, base, oldTip) {
  const head = git(["rev-parse", "HEAD"]);
  const message = `chore(import): join ${line.branch} into ${line.dir}\n`;
  const files = platformFiles(line, oldTip, head);

  if (!base) {
    if (git(["ls-tree", "--name-only", head, "--", line.dir])) {
      throw new Error(`${line.dir} already exists but holds no imported ${line.branch} history`);
    }
    const union = buildTree((env) => {
      git(["read-tree", head], { env });
      git(["read-tree", `--prefix=${line.dir}/`, `${moved}:${line.dir}`], { env });
      if (Object.keys(files).length) git(["update-index", "--add", ...cacheInfo(files)], { env });
    });
    git(["reset", "--quiet", "--keep", commitTree(union, [head, moved], message)]);
    return [];
  }

  // The histories of the two lines overlap, so git must not pick the merge base
  // itself: three synthetic commits pin it to the previous old tip, moved by
  // today's rules. An earlier move may hold files that no longer travel, which
  // git would take for renames of similar platform files.
  const root = commitTree(movedTree(trailerOf(base), line), [], "base\n");
  const ours = commitTree(`${head}^{tree}`, [root], "ours\n");
  const theirs = commitTree(`${moved}^{tree}`, [root], "theirs\n");
  const result = spawnSync("git", ["merge-tree", "--write-tree", ours, theirs], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0 && result.status !== 1) throw new Error(`git merge-tree failed: ${result.stderr}`);
  const [tree, ...rest] = result.stdout.split("\n");

  if (result.status === 0) {
    git(["reset", "--quiet", "--keep", commitTree(withFiles(tree, files), [head, moved], message)]);
    return [];
  }

  const stages = rest.slice(0, rest.indexOf("")).filter(Boolean);
  const conflicted = [...new Set(stages.map((s) => s.split("\t")[1]))];
  git(["read-tree", "-m", "-u", head, tree]);
  const none = "0".repeat(head.length);
  git(["update-index", "--index-info"], {
    input: [...conflicted.map((p) => `0 ${none}\t${p}`), ...stages].join("\n") + "\n",
  });
  const top = git(["rev-parse", "--show-toplevel"]);
  for (const [p, blob] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(top, p)), { recursive: true });
    fs.writeFileSync(path.join(top, p), execFileSync("git", ["cat-file", "blob", blob]));
  }
  if (Object.keys(files).length) git(["update-index", "--add", ...cacheInfo(files)]);
  fs.writeFileSync(git(["rev-parse", "--git-path", "MERGE_HEAD"]), `${moved}\n`);
  fs.writeFileSync(git(["rev-parse", "--git-path", "MERGE_MSG"]), message);
  return conflicted;
}

function parse(argv) {
  const byId = new Map(LINES.map((l) => [l.id, l]));
  const ids = [];
  const named = {};
  let bare;
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i];
    if (option !== "--line" && option !== "--source") continue;
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) throw new Error(`${option} needs a value`);
    if (option === "--line") {
      for (const id of value.split(",")) {
        if (!byId.has(id)) throw new Error(`unknown line ${id} (known: ${[...byId.keys()].join(", ")})`);
        ids.push(id);
      }
      continue;
    }
    const qualified = /^([a-z][a-z0-9-]*)=(.+)$/.exec(value);
    if (qualified && byId.has(qualified[1])) named[qualified[1]] = qualified[2];
    else bare = value;
  }
  const defaultBare = (l) => ids.length > 0 || l.source === SWITCH_SOURCE;
  let lines;
  if (ids.length) lines = [...new Set(ids)].map((id) => byId.get(id));
  else if (bare !== undefined || Object.keys(named).length) lines = LINES.filter((l) => l.id in named || (bare !== undefined && defaultBare(l)));
  else lines = LINES;
  const sourceOf = (l) => named[l.id] ?? (bare !== undefined && defaultBare(l) ? bare : l.source);
  return { check: argv.includes("--check"), lines, sourceOf };
}

function fetchLines(lines, sourceOf) {
  const bySource = new Map();
  for (const line of lines) {
    const source = sourceOf(line);
    if (!bySource.has(source)) bySource.set(source, []);
    bySource.get(source).push(line);
  }
  for (const [source, group] of bySource) {
    git([
      "fetch", "--quiet", "--no-tags", source,
      ...group.map((l) => `+refs/heads/${l.branch}:${tracking(l)}`),
      ...[...new Set(group.map((l) => l.tagNamespace))].map((ns) => `+refs/tags/*:refs/tags/${ns}/*`),
    ]);
  }
}

function main(argv) {
  const { check, lines, sourceOf } = parse(argv);

  if (!check && git(["status", "--porcelain", "--untracked-files=no"])) {
    throw new Error("the worktree has uncommitted changes; commit or stash them first");
  }
  fetchLines(lines, sourceOf);

  if (check) {
    let missing = 0;
    for (const line of lines) {
      const count = Number(git(["rev-list", "--count", tracking(line), "--not", "HEAD"]));
      console.log(`${line.id}: ${count} commit(s) of ${line.branch} missing here`);
      missing += count;
    }
    return missing ? 1 : 0;
  }

  let refused = 0;
  for (const line of lines) {
    const oldTip = git(["rev-parse", tracking(line)]);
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
    // Refuse before anything is created when a platform-owned file is missing.
    platformFiles({ ...line, manifest: undefined }, oldTip, "HEAD");
    const moved = movedCommit(line, oldTip);
    const base = joinedBase(moved);
    if (base === moved) {
      console.log(`${line.id}: up to date`);
      continue;
    }
    const conflicts = join(line, moved, base, oldTip);
    if (base) {
      const byHand = line.repoWide.length ? git(["diff", "--name-only", trailerOf(base), oldTip, "--", ...line.repoWide]) : "";
      if (byHand) console.log(`${line.id}: port by hand: ${byHand.split("\n").join(", ")}`);
    } else {
      const { stripped } = move(oldTip, line);
      if (stripped.length) console.log(`${line.id}: left at the old root, port by hand: ${stripped.join(", ")}`);
    }
    if (line.inert?.length) {
      const range = base ? ["diff", "--name-only", trailerOf(base), oldTip] : ["ls-tree", "-r", "--name-only", oldTip];
      const inert = listOf(git([...range, "--", ...line.inert])).filter((p) => !line.repoWide.some((w) => p === w || p.startsWith(`${w}/`)));
      if (inert.length) console.log(`${line.id}: inert below ${line.dir}: ${inert.join(", ")}`);
      const ported = inert.filter((p) => line.ported?.paths.some((w) => p === w || p.startsWith(`${w}/`)));
      if (ported.length) console.log(`${line.id}: ported to the root, re-run ${line.ported.by}: ${ported.join(", ")}`);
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.stderr?.toString().trim() || error.message);
    process.exitCode = 1;
  }
}
