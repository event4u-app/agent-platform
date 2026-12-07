#!/usr/bin/env node
// Roadmap dashboards for every roadmap root of the platform: the platform root
// and each apps/<x>/agents/roadmaps/. Each root gets its own
// agents/roadmaps-progress.md (gitignored everywhere), rendered by
// agent-config's update_roadmap_progress through scripts/ac-run.mjs — always
// with --no-archive: at this root `/agents/roadmaps/*/` is ignored, so moving a
// finished roadmap to archive/ would untrack it. --archive is refused.
//
// Which roots: --repo <dir> names one, --all takes every root. Without either,
// every root except apps/agent-config, which joins once its dashboard exists
// (agent-config's dashboard is its own repository's business until cutover).
//
//   node scripts/roadmap-progress.mjs               write the dashboards
//   node scripts/roadmap-progress.mjs --check       exit 1 when a dashboard on disk is stale
//   node scripts/roadmap-progress.mjs --estate      --check plus completed / [~]-deferred roadmaps
//   node scripts/roadmap-progress.mjs --ci          render, every tracked roadmap linked, tree unchanged
//   node scripts/roadmap-progress.mjs --hook        editor PostToolUse: regenerate the edited roadmap's root
//   node scripts/roadmap-progress.mjs --stop        editor Stop: regenerate every root whose roadmaps changed
//   node scripts/roadmap-progress.mjs --watch       regenerate on every change until stopped
//
// --hook and --stop never print and always exit 0: an editor hook must not get
// in the way of the edit it follows.
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(HERE), "..");
const AC_RUN = path.join(REPO_ROOT, "scripts", "ac-run.mjs");
export const DASHBOARD = path.join("agents", "roadmaps-progress.md");
export const STATE_FILE = path.join("agents", "state", "roadmap-progress.json");
const AC_ID = "apps/agent-config";
const EXCLUDED_NAMES = new Set(["README.md", "template.md"]);

const USAGE =
  "usage: node scripts/roadmap-progress.mjs [--repo <dir> | --all] [--check | --estate | --ci | --hook | --stop | --watch] [--base <dir>]\n";

class UsageError extends Error {}

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const toPosix = (p) => p.split(path.sep).join("/");
const fold = process.platform === "win32" ? (s) => s.toLowerCase() : (s) => s;

function canonical(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** Every roadmap root under `base`: [{ id, dir }], the platform root first. */
export function discoverRoots(base) {
  const roots = [];
  if (isDir(path.join(base, "agents", "roadmaps"))) roots.push({ id: ".", dir: base });
  const apps = path.join(base, "apps");
  const names = isDir(apps) ? fs.readdirSync(apps).sort() : [];
  for (const name of names) {
    const dir = path.join(apps, name);
    if (isDir(path.join(dir, "agents", "roadmaps"))) roots.push({ id: `apps/${name}`, dir });
  }
  return roots;
}

export function parseArgs(argv) {
  const opts = { mode: "write", repo: null, all: false, base: REPO_ROOT };
  const modes = new Map([
    ["--check", "check"],
    ["--estate", "estate"],
    ["--ci", "ci"],
    ["--hook", "hook"],
    ["--stop", "stop"],
    ["--watch", "watch"],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (modes.has(tok)) {
      if (opts.mode !== "write") throw new UsageError(`${tok}: only one mode at a time`);
      opts.mode = modes.get(tok);
    } else if (tok === "--all") {
      opts.all = true;
    } else if (tok === "--repo" || tok === "--base") {
      const val = argv[i + 1];
      if (val === undefined) throw new UsageError(`${tok}: expected a directory`);
      if (tok === "--repo") opts.repo = val;
      else opts.base = path.resolve(val);
      i += 1;
    } else if (tok === "--archive") {
      throw new UsageError(
        "--archive is refused here: archived roadmaps are gitignored at this root, so archiving would untrack them",
      );
    } else if (tok === "-h" || tok === "--help") {
      opts.mode = "help";
    } else {
      throw new UsageError(`unrecognized argument: ${tok}`);
    }
  }
  if (opts.repo !== null && opts.all) throw new UsageError("--repo and --all exclude each other");
  return opts;
}

/** The roots a run covers. */
export function selectRoots(base, { repo, all }) {
  const roots = discoverRoots(base);
  if (repo !== null) {
    const want = fold(canonical(path.resolve(base, repo)));
    const hit = roots.find((r) => fold(canonical(r.dir)) === want);
    if (!hit) throw new UsageError(`--repo ${repo}: no agents/roadmaps/ there`);
    return [hit];
  }
  if (all) return roots;
  return roots.filter((r) => r.id !== AC_ID || fs.existsSync(path.join(r.dir, DASHBOARD)));
}

function generator(root, args, quiet) {
  return spawnSync(process.execPath, [AC_RUN, "roadmap-progress", "--no-archive", "--repo-root", root.dir, ...args], {
    cwd: root.dir,
    encoding: "utf8",
    stdio: quiet ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
    windowsHide: true,
  });
}

function generatorCheck(root, extra) {
  return spawnSync(
    process.execPath,
    [AC_RUN, "roadmap-progress", "--check", "--untracked-mode", ...extra, "--repo-root", root.dir],
    { cwd: root.dir, encoding: "utf8", stdio: ["ignore", "inherit", "inherit"], windowsHide: true },
  );
}

function label(root) {
  return root.id === "." ? "platform" : root.id;
}

// --- fingerprints --------------------------------------------------------------

function mdFiles(dir) {
  const out = [];
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".md")) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** A hash over the root's roadmaps and its dashboard; it changes when a render is due. */
/** The roadmaps of one root, as one digest (names and contents). */
function roadmapsDigest(root) {
  const h = crypto.createHash("sha256");
  const roadmaps = path.join(root.dir, "agents", "roadmaps");
  for (const f of mdFiles(roadmaps)) {
    h.update(toPosix(path.relative(roadmaps, f)));
    h.update("\0");
    h.update(fs.readFileSync(f));
    h.update("\0");
  }
  return h.digest("hex");
}

/**
 * The roadmaps plus the dashboard drawn from them. `inputs` is the roadmaps'
 * digest taken before a render: a roadmap written while the generator ran must
 * not be recorded as drawn, or the next change event would find nothing new.
 */
export function fingerprint(root, inputs = roadmapsDigest(root)) {
  const h = crypto.createHash("sha256");
  h.update(inputs);
  h.update("\0");
  const dash = path.join(root.dir, DASHBOARD);
  h.update("dashboard\0");
  if (fs.existsSync(dash)) h.update(fs.readFileSync(dash));
  return h.digest("hex");
}

function readState(base) {
  try {
    return JSON.parse(fs.readFileSync(path.join(base, STATE_FILE), "utf8"));
  } catch {
    return {};
  }
}

function writeState(base, state) {
  const file = path.join(base, STATE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}

function renderQuiet(base, root, state) {
  const inputs = roadmapsDigest(root);
  const r = generator(root, [], true);
  if (r.status === 0 || fs.existsSync(path.join(root.dir, DASHBOARD))) state[root.id] = fingerprint(root, inputs);
}

// --- modes ---------------------------------------------------------------------

function runWrite(roots) {
  let rc = 0;
  for (const root of roots) {
    process.stdout.write(`── ${label(root)}\n`);
    const r = generator(root, [], false);
    if (r.status !== 0) rc = 1;
  }
  return rc;
}

function runCheck(roots, estate) {
  let rc = 0;
  for (const root of roots) {
    process.stdout.write(`── ${label(root)}\n`);
    const r = generatorCheck(root, estate ? [] : ["--dashboard-only"]);
    if (r.status !== 0) rc = 1;
  }
  return rc;
}

function git(base, args) {
  return spawnSync("git", args, { cwd: base, encoding: "utf8", windowsHide: true });
}

/** Tracked active roadmaps of a root: files directly in agents/roadmaps/. */
export function trackedRoadmaps(base, root) {
  const rel = toPosix(path.relative(base, path.join(root.dir, "agents", "roadmaps")));
  const r = git(base, ["ls-files", "-z", "--", `${rel || "."}/`]);
  if (r.status !== 0) return [];
  return r.stdout
    .split("\0")
    .filter(Boolean)
    .map((f) => f.slice(rel ? rel.length + 1 : 0))
    .filter((f) => !f.includes("/") && f.endsWith(".md") && !EXCLUDED_NAMES.has(f) && !f.startsWith("open-questions"));
}

function isDraft(file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(file, "utf8"));
  return Boolean(m && /^status:\s*["']?draft["']?\s*$/m.test(m[1]));
}

function runCi(base, roots) {
  const before = git(base, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (before.status !== 0) {
    process.stderr.write(`roadmap-progress --ci: git status failed: ${before.stderr}`);
    return 1;
  }
  let rc = 0;
  for (const root of roots) {
    const r = generator(root, [], true);
    if (r.status !== 0) {
      process.stderr.write(`❌  ${label(root)}: the dashboard did not render\n${r.stdout}${r.stderr}`);
      rc = 1;
      continue;
    }
    const text = fs.readFileSync(path.join(root.dir, DASHBOARD), "utf8");
    const missing = trackedRoadmaps(base, root).filter(
      (f) => !text.includes(`](roadmaps/${f})`) && !isDraft(path.join(root.dir, "agents", "roadmaps", f)),
    );
    if (missing.length) {
      process.stderr.write(`❌  ${label(root)}: tracked roadmaps missing from the dashboard:\n`);
      for (const f of missing) process.stderr.write(`      - ${f}\n`);
      rc = 1;
    } else {
      process.stdout.write(`✅  ${label(root)}: dashboard renders, every tracked roadmap is on it\n`);
    }
  }
  const after = git(base, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (after.stdout !== before.stdout) {
    process.stderr.write(
      "❌  rendering changed the working tree (a dashboard is not gitignored, or the generator wrote elsewhere):\n",
    );
    const was = new Set(before.stdout.split("\0"));
    for (const line of after.stdout.split("\0").filter((l) => l && !was.has(l))) process.stderr.write(`      ${line}\n`);
    rc = 1;
  }
  return rc;
}

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

/** The root whose agents/roadmaps/ holds `file`, or null. */
export function rootOf(roots, file) {
  const target = fold(canonical(file));
  for (const root of roots) {
    const dir = fold(canonical(path.join(root.dir, "agents", "roadmaps")) + path.sep);
    if (target.startsWith(dir)) return root;
  }
  return null;
}

function runHook(base) {
  let payload;
  try {
    payload = JSON.parse(readStdin() || "{}");
  } catch {
    return;
  }
  const input = payload.tool_input ?? {};
  const files = [input.file_path, input.notebook_path, input.path].filter((f) => typeof f === "string");
  if (!files.length) return;
  const roots = discoverRoots(base);
  const state = readState(base);
  let touched = false;
  for (const f of files) {
    if (!f.endsWith(".md")) continue;
    const abs = path.resolve(typeof payload.cwd === "string" ? payload.cwd : process.cwd(), f);
    const root = rootOf(roots, abs);
    if (!root) continue;
    renderQuiet(base, root, state);
    touched = true;
  }
  if (touched) writeState(base, state);
}

function runStop(base, roots) {
  const state = readState(base);
  let changed = false;
  for (const root of roots) {
    if (state[root.id] === fingerprint(root)) continue;
    renderQuiet(base, root, state);
    changed = true;
  }
  if (changed) writeState(base, state);
}

function runWatch(base, roots) {
  const timers = new Map();
  const state = readState(base);
  const regen = (root) => {
    clearTimeout(timers.get(root.id));
    timers.set(
      root.id,
      setTimeout(() => {
        if (state[root.id] === fingerprint(root)) return;
        renderQuiet(base, root, state);
        writeState(base, state);
        process.stdout.write(`↻  ${label(root)} dashboard regenerated\n`);
      }, 150),
    );
  };
  for (const root of roots) {
    const dir = path.join(root.dir, "agents", "roadmaps");
    fs.watch(dir, { recursive: true }, (_event, name) => {
      if (name && String(name).endsWith(".md")) regen(root);
    });
    regen(root);
  }
  process.stdout.write(`watching ${roots.map(label).join(", ")} — Ctrl+C to stop\n`);
  return new Promise(() => {});
}

export async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (argv.includes("--hook") || argv.includes("--stop")) return 0;
    process.stderr.write(USAGE);
    process.stderr.write(`roadmap-progress: ${err.message}\n`);
    return 2;
  }
  if (opts.mode === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (opts.mode === "hook" || opts.mode === "stop") {
    try {
      if (opts.mode === "hook") runHook(opts.base);
      else runStop(opts.base, selectRoots(opts.base, opts));
    } catch {
      /* an editor hook never fails the edit */
    }
    return 0;
  }
  let roots;
  try {
    roots = selectRoots(opts.base, opts);
  } catch (err) {
    process.stderr.write(`roadmap-progress: ${err.message}\n`);
    return 2;
  }
  if (roots.length === 0) {
    process.stderr.write(`roadmap-progress: no roadmap root under ${opts.base}\n`);
    return 1;
  }
  switch (opts.mode) {
    case "check":
      return runCheck(roots, false);
    case "estate":
      return runCheck(roots, true);
    case "ci":
      return runCi(opts.base, roots);
    case "watch":
      return runWatch(opts.base, roots);
    default:
      return runWrite(roots);
  }
}

if (process.argv[1] && canonical(path.resolve(process.argv[1])) === canonical(HERE)) {
  process.exitCode = await main(process.argv.slice(2));
}
