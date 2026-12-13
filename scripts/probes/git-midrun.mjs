#!/usr/bin/env node
// Where do git's writes land when a folder it was given is swapped for a link DURING its run?
// (env-repository 5.5b; the macOS rows were measured by the 5.5 panel, this is the port that runs on every platform.)
//
// The swap is made by git's own reference-transaction hook on its first "prepared" call, so it happens inside the
// ref transaction, after git checked and opened what it needed before it. The hook calls a small node script that
// renames the folder aside to `<folder>.moved` and puts a link to a victim folder in its place: a junction on Windows
// (no developer mode needed), a symlink elsewhere. A write that reaches the victim is a write that followed the swap.
//
// Each git call runs in two forms: held (the process's working directory is the folder, as Nexus' `inConfined`
// does, with GIT_DIR given) and by path (`git -C <main>`, the form before 5.5). `--strace` (Linux) runs every call
// under strace and prints, per call, git's writes before and after the swap by what their path is relative to.
//
//   node scripts/probes/git-midrun.mjs [--strace | --locks] [--keep]
//
// `--locks` (Linux, implies `--strace`) prints only git's calls on lock files after the swap and the line
// env-repository 5.5f's record takes: "absolute lock rename/unlink after swap: yes|no|unmeasured (…), git X.Y".
//
// Plain Node >= 22.18, no dependencies. Exit 0 whatever was measured (the rows are the result), 1 when a case could
// not be measured (setup failed, the hook never swapped, a trace is missing); the report is written either way.
// The verdict compares the victim before and after git: it sees lasting changes, not a file made and removed during
// the run; on Linux the strace counts see those too.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** Every case: one git call, one form, the folder the hook swaps. */
export const CASES = [
  { id: "worktree-add-held", call: "worktree add", form: "held <main>/.worktrees, GIT_DIR=<main>/.git", swapped: "<main>/.worktrees" },
  { id: "worktree-add-dash-C", call: "worktree add", form: "git -C <main>, absolute tree path", swapped: "<main>/.worktrees" },
  { id: "worktree-add-held-gitdir", call: "worktree add", form: "held <main>/.worktrees, GIT_DIR=<main>/.git", swapped: "<main>/.git" },
  { id: "fetch-held", call: "fetch", form: "held <main>/.git, GIT_DIR=.", swapped: "<main>/.git" },
  { id: "fetch-dash-C", call: "fetch", form: "git -C <main>", swapped: "<main>/.git" },
  { id: "update-ref-held", call: "update-ref -d", form: "held <main>/.git, GIT_DIR=.", swapped: "<main>/.git" },
  { id: "update-ref-dash-C", call: "update-ref -d", form: "git -C <main>", swapped: "<main>/.git" },
  // Nexus' tree add since env-repository 5.5e, in two held phases: the branch and the entry in the held git directory,
  // then the checkout in the held entry folder (the tree itself made, linked and moved in by Nexus' confined writes).
  { id: "worktree-add-5.5e-entry", call: "worktree add", form: "held <main>/.git, GIT_DIR=., --no-checkout (5.5e phase 1)", swapped: "<main>/.git" },
  // The checkout writes no ref, so no reference-transaction hook runs: a smudge filter on a.txt swaps instead, mid-checkout.
  { id: "worktree-add-5.5e-checkout", call: "worktree add", form: "held <main>/.git/worktrees/<id>, GIT_DIR=., GIT_WORK_TREE=<tree>, read-tree --reset -u (5.5e checkout)", swapped: "<main>/.git", trigger: "smudge" },
];

// ---------------------------------------------------------------------------------------------------------------
// Pure parts (tested in tests/git-midrun-probe.test.mjs).

/** What changed between two snapshots (relative path → "d" for a folder, a content hash for a file). */
export function diffSnapshots(before, after) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [p, h] of after) {
    if (!before.has(p)) added.push(p);
    else if (before.get(p) !== h) changed.push(p);
  }
  for (const p of before.keys()) if (!after.has(p)) removed.push(p);
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() };
}

const isEmpty = (d) => d.added.length + d.removed.length + d.changed.length === 0;

/** "escaped" when anything reached the folder behind the link; otherwise whether the swap was made at all. */
export function verdictOf({ swap, victim }) {
  if (!isEmpty(victim)) return "escaped";
  return swap === "swapped" ? "stayed" : `no swap (${swap})`;
}

function describe(d, max = 12) {
  const part = (label, list) => (list.length ? `${label} ${list.slice(0, max).join(", ")}${list.length > max ? ` (+${list.length - max})` : ""}` : "");
  return [part("added", d.added), part("removed", d.removed), part("changed", d.changed)].filter(Boolean).join("; ") || "nothing";
}

const WRITES = new Set(["mkdir", "mkdirat", "rename", "renameat", "renameat2", "unlink", "unlinkat", "rmdir", "link", "linkat", "symlink", "symlinkat", "open", "openat", "creat", "truncate"]);
const WRITE_FLAGS = /\bO_(WRONLY|RDWR|CREAT|TRUNC)\b/;

/**
 * One strace line (`strace -f -o`) → its write paths, each with what it is relative to: `abs` (an absolute path),
 * `cwd` (relative to the working directory) or `fd` (relative to a numeric directory descriptor, which folder it names
 * is not resolved). `execve` is returned
 * too, so a reader can tell git's processes from the hook's. Reads and resumed halves give nothing.
 */
export function parseStraceLine(line) {
  const m = /^(\d+)\s+([a-z0-9_]+)\((.*)$/.exec(line.trim());
  if (!m) return [];
  const [, pid, call, args] = m;
  const tokens = (args.match(/"(?:[^"\\]|\\.)*"|[^,]+/g) ?? []).map((t) => t.trim());
  const strings = tokens.map((t, i) => ({ t, i })).filter(({ t }) => t.startsWith('"'));
  const unquote = (t) => t.slice(1, t.lastIndexOf('"'));
  if (call === "execve") return strings.length ? [{ pid, call, path: unquote(strings[0].t), base: "abs" }] : [];
  if (!WRITES.has(call)) return [];
  if ((call === "open" || call === "openat") && !WRITE_FLAGS.test(args)) return [];
  const targets = call === "symlink" || call === "symlinkat" ? strings.slice(1) : strings;
  return targets.map(({ t, i }) => {
    const p = unquote(t);
    const dirfd = call.endsWith("at") || call === "renameat2" ? tokens[i - 1] : undefined;
    const base = p.startsWith("/") ? "abs" : dirfd !== undefined && /^\d+$/.test(dirfd) ? "fd" : "cwd";
    return { pid, call, path: p, base };
  });
}

/**
 * git's pathname writes in one strace log, counted before and after the hook's swap: the non-git process's rename of
 * `swap` when it is given, else its first rename. Writes through a descriptor opened before the swap are not counted;
 * such a descriptor names the original file, which the swap does not move behind the link.
 */
export function summarizeStrace(text, root, swap) {
  const exe = new Map();
  const isGit = (pid) => !exe.has(pid) || path.posix.basename(exe.get(pid)).startsWith("git");
  const before = { abs: 0, cwd: 0, fd: 0 };
  const after = { abs: 0, cwd: 0, fd: 0 };
  const afterPaths = [];
  const afterLocks = [];
  let swapSeen = false;
  for (const line of text.split(/\r?\n/)) {
    const entries = parseStraceLine(line);
    for (const [i, e] of entries.entries()) {
      if (e.call === "execve") {
        exe.set(e.pid, e.path);
        continue;
      }
      if (!isGit(e.pid)) {
        if (e.call.startsWith("rename") && i === 0 && (swap === undefined || e.path === swap)) swapSeen = true;
        continue;
      }
      (swapSeen ? after : before)[e.base] += 1;
      if (swapSeen) {
        const shown = root && e.path.startsWith(root) ? `<t>${e.path.slice(root.length)}` : e.path;
        const key = `${e.call} ${e.base} ${shown}`;
        if (!afterPaths.includes(key)) afterPaths.push(key);
        if (e.path.endsWith(".lock") && !afterLocks.includes(key)) afterLocks.push(key);
      }
    }
  }
  return { swapSeen, before, after, afterPaths, afterLocks };
}

/**
 * git's distinct calls on a `*.lock` path after the swap (env-repository 5.5f), one per call, base and path (a repeat of
 * the same call on the same path counts once): `commit` counts the renames and unlinks (committing or rolling back a
 * lock), `take` the opens and links (taking one), each by base; any other write on a lock path is listed, not counted. `absolute` is
 * what 5.5f waits on: whether any commit or rollback named its lock by an absolute path.
 */
export function lockCalls(summary) {
  if (!summary) return undefined;
  const commit = { abs: 0, cwd: 0, fd: 0 };
  const take = { abs: 0, cwd: 0, fd: 0 };
  const calls = summary.afterLocks ?? [];
  for (const c of calls) {
    const [call, base] = c.split(" ");
    if (call.startsWith("rename") || call.startsWith("unlink")) commit[base] += 1;
    else if (call.startsWith("open") || call === "creat" || call.startsWith("link")) take[base] += 1;
  }
  return { commit, take, calls, absolute: commit.abs > 0 };
}

const gitShort = (v) => v.replace(/^git version\s+/, "").trim();
const triple = (c) => `${c.abs} / ${c.cwd} / ${c.fd}`;

/** The `--locks` report: per case git's lock calls after the swap, then the one line 5.5f's record takes. */
export function formatLockReport(results, meta) {
  const views = results.map((r) => ({ r, l: lockCalls(r.strace) }));
  const absolute = views.some(({ l }) => l?.absolute);
  // "no" is an answer only when every case swapped under a trace; a gap is named, never read as "no".
  const unmeasured = views.filter(({ r, l }) => !l || !r.strace.swapSeen).map(({ r }) => r.id);
  const verdict = absolute ? "yes" : unmeasured.length ? `unmeasured (${unmeasured.join(", ")})` : "no";
  const lines = [
    `# git lock calls after the swap — ${meta.os}, ${meta.git}, node ${meta.node}`,
    "",
    "| case | swap | distinct lock rename/unlink after the swap (abs / cwd / fd) | distinct lock open/link after the swap (abs / cwd / fd) |",
    "|---|---|---|---|",
    ...views.map(({ r, l }) => `| ${r.id} | ${r.swap} | ${l ? triple(l.commit) : "no trace"} | ${l ? triple(l.take) : "no trace"} |`),
    "",
  ];
  for (const { r, l } of views) {
    if (!l?.calls.length) continue;
    lines.push(`- ${r.id}:`);
    for (const c of l.calls.slice(0, 40)) lines.push(`    ${c}`);
  }
  lines.push("", `absolute lock rename/unlink after swap: ${verdict}, git ${gitShort(meta.git)}`, "");
  return lines.join("\n");
}

/** Why a run is not a complete measurement (a refused swap is an answer, a swap never attempted is not). */
export function incompleteCases(results, { strace }) {
  const out = [];
  for (const r of results) {
    if (r.setupError) out.push(`${r.id}: setup failed`);
    else if (r.swap === "not reached") out.push(`${r.id}: the hook never swapped`);
    else if (strace && !r.strace) out.push(`${r.id}: no strace log`);
  }
  return out;
}

const HEADER ="| call | form | swapped folder | platform | git | exit | verdict | behind the link | left in the moved folder |";

/** One measured row of the evidence table. */
export function formatRow(r, { os: platform, git }) {
  const moved = r.moved.length ? r.moved.join(", ") : "nothing";
  return `| ${r.call} | ${r.form} | ${r.swapped} | ${platform} | ${git} | ${r.status ?? "-"} | ${verdictOf(r)} | ${describe(r.victim)} | ${moved} |`;
}

/** The whole report: the table, then the raw results as JSON. */
export function formatReport(results, meta) {
  const rows = results.map((r) => formatRow(r, meta));
  return [
    `# git mid-run probe — ${meta.os}, ${meta.git}, node ${meta.node}`,
    "",
    HEADER,
    "|---|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
    "```json",
    JSON.stringify({ meta, results }, null, 2),
    "```",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// The measurement.

const ENV = (() => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return { ...env, GIT_AUTHOR_NAME: "probe", GIT_AUTHOR_EMAIL: "probe@example.invalid", GIT_COMMITTER_NAME: "probe", GIT_COMMITTER_EMAIL: "probe@example.invalid", GIT_TERMINAL_PROMPT: "0" };
})();

function git(args, { cwd, env, strace } = {}) {
  const full = { ...ENV, ...(env ?? {}) };
  if (strace) return spawnSync("strace", ["-f", "-s", "4096", "-e", "trace=%file", "-o", strace, "git", ...args], { encoding: "utf8", env: full, cwd });
  return spawnSync("git", args, { encoding: "utf8", env: full, cwd });
}

function must(r, what) {
  if (r.status !== 0) throw new Error(`${what}: ${r.error?.message ?? r.stderr}`);
  return r.stdout;
}

/** Relative path → "d" (folder), "l:<target>" (link, not followed) or a content hash. */
function snapshot(dir) {
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const p = path.join(abs, e.name);
      if (e.isSymbolicLink()) out.set(r, `l:${fs.readlinkSync(p)}`);
      else if (e.isDirectory()) {
        out.set(`${r}/`, "d");
        walk(p, r);
      } else out.set(r, crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex"));
    }
  };
  walk(dir, "");
  return out;
}

const slash = (p) => p.replace(/\\/g, "/");

/** A repository with one commit, a branch b1, an origin one commit ahead, and the swap hook outside the tree. */
function setup(t) {
  const main = path.join(t, "main");
  const origin = path.join(t, "origin");
  fs.writeFileSync(path.join(t, "global.gitconfig"), "");
  ENV.GIT_CONFIG_GLOBAL = path.join(t, "global.gitconfig");
  must(git(["-c", "init.defaultBranch=main", "init", "-q", main]), "init");
  fs.writeFileSync(path.join(main, "a.txt"), "a");
  must(git(["-C", main, "add", "a.txt"]), "add");
  must(git(["-C", main, "commit", "-q", "-m", "one"]), "commit");
  must(git(["-C", main, "branch", "b1"]), "branch");
  must(git(["clone", "-q", main, origin]), "clone");
  fs.writeFileSync(path.join(origin, "b.txt"), "b");
  must(git(["-C", origin, "add", "b.txt"]), "add origin");
  must(git(["-C", origin, "commit", "-q", "-m", "two"]), "commit origin");
  must(git(["-C", main, "remote", "add", "origin", origin]), "remote");
  fs.mkdirSync(path.join(main, ".worktrees"));
  const hooks = path.join(t, "hooks");
  fs.mkdirSync(hooks);
  must(git(["-C", main, "config", "core.hooksPath", slash(hooks)]), "hooksPath");
  return { main, hooks };
}

/**
 * The hook: on the first "prepared", rename `swap` aside and put a link to `victim` there (a junction on Windows).
 * With `smudgeIn` (a main checkout) the same swap runs from a smudge filter on a.txt instead, configured in that
 * repository's git directory, so it fires while git checks the file out.
 */
function armHook(t, hooks, swap, victim, smudgeIn) {
  const flag = path.join(t, "swap-result");
  const script = path.join(t, "swap.mjs");
  fs.writeFileSync(
    script,
    [
      'import * as fs from "node:fs";',
      "const [flag, swap, victim] = process.argv.slice(2);",
      "if (fs.existsSync(flag)) process.exit(0);",
      'fs.writeFileSync(flag, "started");',
      "try {",
      '  fs.renameSync(swap, swap + ".moved");',
      '  fs.symlinkSync(victim, swap, process.platform === "win32" ? "junction" : "dir");',
      '  fs.writeFileSync(flag, "swapped");',
      "} catch (e) {",
      '  fs.writeFileSync(flag, `refused ${e.code ?? ""} ${String(e.message).split("\\n")[0]}`.trim());',
      "}",
      "",
    ].join("\n"),
  );
  const q = (p) => `'${slash(p)}'`;
  const run = `${q(process.execPath)} ${q(script)} ${q(flag)} ${q(swap)} ${q(victim)}`;
  if (smudgeIn) {
    const common = path.join(smudgeIn, ".git");
    fs.mkdirSync(path.join(common, "info"), { recursive: true });
    fs.writeFileSync(path.join(common, "info", "attributes"), "a.txt filter=swap\n");
    must(git(["-C", smudgeIn, "config", "filter.swap.smudge", `${run} >/dev/null 2>&1; cat`]), "smudge filter");
    return flag;
  }
  fs.writeFileSync(path.join(hooks, "reference-transaction"), `#!/bin/sh\n[ "$1" = prepared ] || exit 0\n${run}\nexit 0\n`, { mode: 0o755 });
  return flag;
}

function runCase(c, { strace, keep, traceDir }) {
  const t = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "git-midrun-")));
  try {
    const { main, hooks } = setup(t);
    const common = path.join(main, ".git");
    const trees = path.join(main, ".worktrees");
    const swap = c.swapped === "<main>/.git" ? common : trees;
    const victim = path.join(t, "victim");
    // The checkout case starts where Nexus' first phase ends: the branch, the entry and the tree folder linked to it.
    const tree = path.join(trees, "mk-rand");
    const entry = path.join(common, "worktrees", "mk-rand");
    if (c.id === "worktree-add-5.5e-checkout") {
      must(git(["worktree", "add", "-q", "--no-checkout", "--no-track", "-b", "wt-x", "mk-rand", "HEAD"], { cwd: common, env: { GIT_DIR: "." } }), "phase 1");
      fs.rmSync(path.join(common, "mk-rand"), { recursive: true });
      fs.mkdirSync(tree);
      fs.writeFileSync(path.join(tree, ".git"), `gitdir: ${slash(entry)}\n`);
      fs.writeFileSync(path.join(entry, "gitdir"), `${slash(path.join(tree, ".git"))}\n`);
    }
    if (swap === common) fs.cpSync(common, victim, { recursive: true });
    else fs.mkdirSync(victim);
    fs.writeFileSync(path.join(victim, "theirs"), "theirs");
    const commit = must(git(["-C", main, "rev-parse", "b1"]), "rev-parse").trim();
    const flag = armHook(t, hooks, swap, victim, c.trigger === "smudge" ? main : undefined);
    const victimBefore = snapshot(victim);
    const swapBefore = snapshot(swap);
    const traceFile = strace ? path.join(t, `${c.id}.trace`) : undefined;

    const fetchArgs = ["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"];
    const addArgs = (tree) => ["worktree", "add", "-q", "--no-track", "-b", "wt-x", tree, "HEAD"];
    const plan = {
      "worktree-add-held": { cwd: trees, env: { GIT_DIR: common }, args: addArgs("mk-rand") },
      "worktree-add-dash-C": { args: ["-C", main, ...addArgs(path.join(trees, "mk-rand"))] },
      "worktree-add-held-gitdir": { cwd: trees, env: { GIT_DIR: common }, args: addArgs("mk-rand") },
      "fetch-held": { cwd: common, env: { GIT_DIR: "." }, args: fetchArgs },
      "fetch-dash-C": { args: ["-C", main, ...fetchArgs] },
      "update-ref-held": { cwd: common, env: { GIT_DIR: "." }, args: ["update-ref", "-d", "refs/heads/b1", commit] },
      "update-ref-dash-C": { args: ["-C", main, "update-ref", "-d", "refs/heads/b1", commit] },
      "worktree-add-5.5e-entry": { cwd: common, env: { GIT_DIR: "." }, args: ["worktree", "add", "-q", "--no-checkout", "--no-track", "-b", "wt-x", "mk-rand", "HEAD"] },
      "worktree-add-5.5e-checkout": { cwd: entry, env: { GIT_DIR: ".", GIT_WORK_TREE: tree }, args: ["read-tree", "--reset", "-u", "--no-recurse-submodules", "HEAD"] },
    }[c.id];

    // Held like Nexus' inConfined: this process's own working directory is the folder while git runs.
    const back = process.cwd();
    if (plan.cwd) process.chdir(plan.cwd);
    let r;
    try {
      r = git(plan.args, { env: plan.env, strace: traceFile });
    } finally {
      process.chdir(back);
    }
    const swapState = fs.existsSync(flag) ? fs.readFileSync(flag, "utf8").trim() : "not reached";
    const movedNow = fs.existsSync(`${swap}.moved`) ? snapshot(`${swap}.moved`) : snapshot(swap);
    const movedDiff = diffSnapshots(swapBefore, movedNow);
    const result = {
      ...c,
      status: r.status,
      stderr: (r.error?.message ?? r.stderr ?? "").trim().slice(0, 400),
      swap: swapState,
      victim: diffSnapshots(victimBefore, snapshot(victim)),
      moved: [...movedDiff.added.map((p) => `+${p}`), ...movedDiff.removed.map((p) => `-${p}`), ...movedDiff.changed.map((p) => `~${p}`)].filter((p) => !p.includes("/objects/") && !/^[+~-]objects\//.test(p)),
    };
    if (traceFile && fs.existsSync(traceFile)) {
      result.strace = summarizeStrace(fs.readFileSync(traceFile, "utf8"), t, swap);
      if (traceDir) fs.copyFileSync(traceFile, path.join(traceDir, `${c.id}.trace`));
    }
    return result;
  } finally {
    if (!keep) fs.rmSync(t, { recursive: true, force: true, maxRetries: 3 });
  }
}

function main(argv) {
  const locks = argv.includes("--locks");
  const strace = locks || argv.includes("--strace");
  const keep = argv.includes("--keep");
  if (strace && spawnSync("strace", ["-V"], { encoding: "utf8" }).status !== 0) {
    console.error("--strace needs strace on PATH (Linux)");
    return 2;
  }
  const traceDir = strace ? path.resolve("strace") : undefined;
  if (traceDir) fs.mkdirSync(traceDir, { recursive: true });
  const meta = { os: `${os.type()} ${os.release()} ${os.arch()}`, git: spawnSync("git", ["--version"], { encoding: "utf8" }).stdout.trim(), node: process.version };
  const results = [];
  for (const c of CASES) {
    try {
      results.push(runCase(c, { strace, keep, traceDir }));
    } catch (e) {
      results.push({ ...c, status: null, stderr: String(e.message).slice(0, 400), swap: "not reached", victim: { added: [], removed: [], changed: [] }, moved: [], setupError: true });
    }
  }
  if (locks) process.stdout.write(formatLockReport(results, meta));
  else process.stdout.write(formatReport(results, meta));
  if (strace && !locks) {
    const lines = ["", "## strace: git's pathname writes after the swap, by base (abs = absolute path, cwd = relative to the working directory, fd = relative to a directory descriptor)", ""];
    for (const r of results) {
      if (!r.strace) continue;
      lines.push(`- ${r.id}: swap seen ${r.strace.swapSeen}; before ${JSON.stringify(r.strace.before)}; after ${JSON.stringify(r.strace.after)}`);
      for (const p of r.strace.afterPaths.slice(0, 40)) lines.push(`    ${p}`);
    }
    process.stdout.write(`${lines.join("\n")}\n`);
  }
  const missing = incompleteCases(results, { strace });
  for (const m of missing) console.error(`incomplete: ${m}`);
  return missing.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync.native(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
