#!/usr/bin/env node
// The base agent-config's diff-scoped gates measure a pull request against
// (road-to-agent-config-in-the-platform 4.5).
//
// AC's gates diff against the pull request's base (`origin/main`, the base
// SHA, a merge base). That is right for an edit of AC, and wrong for a pull
// request that carries a sync-line join or catch-up: there the base holds the
// previous import (or none), so every file the import brings counts as a new
// change, which AC's own CI judged long ago in AC's repository. Such a pull
// request is recognised by the parity manifest (scripts/sync-line.mjs writes
// the imported old tip into it on every join):
//
//   n/a           the head has no manifest: agent-config is not imported
//   ordinary      the base and the head record the same old tip: the normal
//                 merge base, nothing is pinned
//   catch-up      the old tip changed: the join that brought the previous old
//                 tip, so the gates see what AC changed since then plus any
//                 platform edit under apps/agent-config
//   first-import  the base has no manifest. No platform commit holds AC from
//                 before, so the base is the moved commit of the old tip the
//                 head records (its tree is that tip under apps/agent-config
//                 and nothing else): the gates, which read apps/agent-config,
//                 see only the platform's own files there (project.json).
//
//   node scripts/config-diff-base.mjs --base <sha> [--head <rev>] [--fetch] [--pin --branch <name>]
//
// Prints kind=… and base=…. With --pin (first-import and catch-up only) it
// points refs/remotes/origin/<branch> and origin/main at that base, exports
// CONFIG_DIFF_BASE and RATCHET_BASE_REF through $GITHUB_ENV (with
// CONFIG_COMMIT_BASE, the base for commit-range gates: see commitBase), and puts a git shim first on
// $GITHUB_PATH that re-pins both refs after any fetch, so a gate's own
// `git fetch origin main` cannot take the base back. An ordinary pull request
// changes nothing.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { LINES } from "./sync-line.mjs";

const LINE = LINES.find((l) => l.id === "config");
const JOIN = `chore(import): join ${LINE.branch} into ${LINE.dir}`;

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

function oldTipAt(root, rev) {
  const r = git(root, ["show", `${rev}:${LINE.manifest}`]);
  if (!r.ok) return null;
  try {
    return JSON.parse(r.out).oldTip ?? null;
  } catch {
    return null;
  }
}

const trailer = (root, c) => git(root, ["log", "-1", "--format=%(trailers:key=Old-Tip,valueonly)", c]).out;

const present = (root, rev) => git(root, ["cat-file", "-e", `${rev}^{commit}`]).ok;

/** { kind, base } for a pull request from `base` to `head`. With `fetch`, a
 *  shallow checkout fetches the base commit, and the whole history only when
 *  the pull request carries a join. */
export function resolve(root, base, head = "HEAD", { fetch = false } = {}) {
  if (base && fetch && !present(root, base)) git(root, ["fetch", "--quiet", "--no-tags", "--depth=1", "origin", base]);
  if (!base || !present(root, base)) return { kind: "n/a", base: null, why: "the base commit is not here (shallow checkout?)" };
  const tip = oldTipAt(root, head);
  if (!tip) return { kind: "n/a", base: null, why: `${LINE.manifest} is not at the head` };
  const before = oldTipAt(root, base);
  if (before !== tip && fetch && git(root, ["rev-parse", "--is-shallow-repository"]).out === "true") git(root, ["fetch", "--quiet", "--no-tags", "--unshallow", "origin"]);
  if (before === tip) return { kind: "ordinary", base: git(root, ["merge-base", base, head]).out || null };

  if (before === null) {
    const moved = git(root, ["rev-list", `${base}..${head}`, "--format=%H %(trailers:key=Old-Tip,valueonly)", "--no-commit-header"]).out
      .split("\n")
      .map((l) => l.trim().split(/\s+/))
      .find(([, t]) => t === tip)?.[0];
    if (!moved) return { kind: "n/a", base: null, why: `no moved commit for old tip ${tip.slice(0, 9)} between base and head` };
    return { kind: "first-import", base: moved, tip };
  }
  const joins = git(root, ["log", "--merges", "--fixed-strings", `--grep=${JOIN}`, "--format=%H %P", base]).out.split("\n").filter(Boolean);
  const join = joins.map((l) => l.split(" ")).find(([, , second]) => second && trailer(root, second) === before)?.[0];
  if (!join) return { kind: "n/a", base: null, why: `no join of old tip ${before.slice(0, 9)} in the base's history` };
  return { kind: "catch-up", base: join, tip };
}

/** A commit that has both the pull request's base and AC's old tip as parents:
 *  `<it>..<head>` is the pull request's own commits, without AC's history,
 *  which a join brings and AC's commit-range gates judged in AC long ago. */
export function commitBase(root, base, tip) {
  const tree = git(root, ["rev-parse", `${base}^{tree}`]).out;
  const r = spawnSync("git", ["commit-tree", tree, "-p", base, "-p", tip, "-m", "agent-config commit range base"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "config-diff-base", GIT_AUTHOR_EMAIL: "config-diff-base@localhost", GIT_COMMITTER_NAME: "config-diff-base", GIT_COMMITTER_EMAIL: "config-diff-base@localhost" },
  });
  if (r.status !== 0) throw new Error(`cannot write the commit range base: ${r.stderr}`);
  return r.stdout.trim();
}

/** Points the refs at `base` and keeps them there across fetches. */
export function pin(root, base, branch, env = process.env, rangeBase = null) {
  const refs = [...new Set([`refs/remotes/origin/${branch}`, "refs/remotes/origin/main"])];
  for (const r of refs) if (!git(root, ["update-ref", r, base]).ok) throw new Error(`cannot set ${r}`);
  const realGit = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const dir = path.join(env.RUNNER_TEMP || fs.mkdtempSync(path.join(root, ".config-diff-")), "config-diff-base-git");
  fs.mkdirSync(dir, { recursive: true });
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(
    path.join(dir, "git"),
    [
      "#!/usr/bin/env bash",
      "# Written by scripts/config-diff-base.mjs: a fetch must not move the pinned diff base.",
      `${q(realGit)} "$@"`,
      "rc=$?",
      'for a in "$@"; do',
      '  if [ "$a" = fetch ]; then',
      ...refs.map((r) => `    ${q(realGit)} -C ${q(root)} update-ref ${q(r)} ${q(base)} >/dev/null 2>&1`),
      "    break",
      "  fi",
      "done",
      "exit $rc",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  if (env.GITHUB_PATH) fs.appendFileSync(env.GITHUB_PATH, `${dir}\n`);
  // RATCHET_BASE_REF too: on a push of a merge commit AC's base resolver takes
  // HEAD^1 before origin/main, and only this variable comes ahead of that.
  if (env.GITHUB_ENV) fs.appendFileSync(env.GITHUB_ENV, `CONFIG_DIFF_BASE=${base}\nRATCHET_BASE_REF=${base}\n${rangeBase ? `CONFIG_COMMIT_BASE=${rangeBase}\n` : ""}`);
  return { refs, shim: path.join(dir, "git") };
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function main(argv) {
  const root = path.resolve(arg(argv, "--root") ?? git(process.cwd(), ["rev-parse", "--show-toplevel"]).out);
  const r = resolve(root, arg(argv, "--base"), arg(argv, "--head") ?? "HEAD", { fetch: argv.includes("--fetch") });
  console.log(`kind=${r.kind}\nbase=${r.base ?? ""}${r.why ? `\nwhy=${r.why}` : ""}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `kind=${r.kind}\nbase=${r.base ?? ""}\n`);
  if (argv.includes("--pin") && (r.kind === "first-import" || r.kind === "catch-up")) {
    const { refs } = pin(root, r.base, arg(argv, "--branch") || "main", process.env, commitBase(root, arg(argv, "--base"), r.tip));
    console.log(`pinned ${refs.join(", ")} to ${r.base.slice(0, 9)} for agent-config's diff-scoped gates`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
