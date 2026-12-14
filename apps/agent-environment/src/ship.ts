// How a tree reaches another machine (roadmap 1.1): by Git, never by a mounted laptop path.
// Each Git tree an environment reads becomes one snapshot commit — HEAD plus the uncommitted and
// the untracked-but-not-ignored work, built with a temporary index so the person's own index and
// branch stay untouched — and is pushed over SSH into a store on the host, where it is checked out
// at the same place relative to the others. The secret keys the manifest names travel separately,
// on SSH's standard input, and only those.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { refused } from "./errors.js";
import { firstLine, runGit } from "./git.js";
import { parse as parseYaml } from "yaml";

import { type Env, ensureDir, exists, gitTreeOf, layout, openHome, realOrPlanned, withLock, writeMachineSecrets } from "./home.js";
import { type Manifest, MANIFEST_NAME } from "./manifest.js";
import { parseDotenv } from "./render.js";
import { checkProfileOnHost, checkProfileTravels, type ProfilePackage, profilePackage, writeProfileOnHost } from "./ship-profile.js";
import { resolveTrees } from "./trees.js";

/** One Git tree to send: where it sits relative to the others, and the work tree it is built from. */
export interface ShipTree {
  rel: string;
  dir: string;
  /** The repository's common Git folder: trees of one repository share a store on the host. */
  store: string;
}

export interface ShipPlan {
  /** The folder every shipped tree lies below, on the laptop. */
  base: string;
  trees: ShipTree[];
  /** The manifest, relative to base. */
  manifest: string;
  /** Secret values per folder (relative to base) whose `.env` the host's process reads them from. */
  secrets: { rel: string; values: Record<string, string> }[];
  /** Laptop `.env` files a snapshot left out (they never travel whole). */
  leftOut: string[];
  /** A manifest outside Git (a home profile): the package it travels as instead of a tree (4.2). */
  profile?: ProfilePackage;
}

const toPosix = (p: string): string => p.split(path.sep).join("/");

function commonBase(dirs: readonly string[]): string {
  let base = dirs[0] as string;
  for (const d of dirs.slice(1)) {
    while (d !== base && !d.startsWith(base.endsWith(path.sep) ? base : base + path.sep)) {
      const up = path.dirname(base);
      if (up === base) break;
      base = up;
    }
  }
  return base;
}

/** Every secret key name the manifest reads from a `.env`. */
export function secretNames(m: Manifest): string[] {
  const names = new Set<string>();
  for (const spec of Object.values(m.env)) for (const s of spec.secrets) names.add(s);
  for (const s of m.compose.env?.secrets ?? []) names.add(s);
  if (m.data.server?.passwordSecret) names.add(m.data.server.passwordSecret);
  return [...names].sort();
}

/** What a call for `tree` of `m` sends: the Git trees it reads, the manifest's place, the named secrets. */
export function planShip(m: Manifest, tree: string, treeDirs: Readonly<Record<string, string>>, cwd: string, env: Env): ShipPlan {
  // A manifest in Git travels as it is, inside its tree: a repository path it states absolutely would
  // point at this laptop there. One outside Git (a home profile) travels as a package instead, its
  // paths rewritten relative to the shipped base; its own folder is not sent.
  const asProfile = gitTreeOf(m.dir) === null;
  if (asProfile) checkProfileTravels(m);
  else {
    const raw = parseYaml(fs.readFileSync(m.file, "utf8")) as { repositories?: Record<string, { path?: unknown }> } | null;
    for (const [k, r] of Object.entries(raw?.repositories ?? {})) {
      if (typeof r?.path === "string" && (path.isAbsolute(r.path) || path.win32.isAbsolute(r.path))) throw refused(`repositories.${k}.path is ${r.path}, a path of this laptop; a machine needs it relative to the manifest`, { needs: "relative-paths" });
    }
  }
  const resolved = resolveTrees(m, tree, treeDirs, cwd);
  const used = new Set<string>([...(asProfile ? [] : [m.dir]), ...Object.values(m.repositories).map((r) => r.path), ...Object.values(resolved).map((r) => r.dir)]);
  const roots = new Map<string, string>();
  for (const d of used) {
    if (!exists(d)) continue;
    const top = gitTreeOf(d);
    if (top === null) throw refused(`${d} is not in a Git repository; a machine receives trees by Git only`, { needs: "git" });
    roots.set(top, d);
  }
  const tops = [...roots.keys()].sort();
  if (!tops.length) throw refused(`nothing of ${m.project} is on this machine to send`);
  const base = commonBase(tops);
  const trees = tops.map((top) => {
    const r = runGit(["rev-parse", "--git-common-dir"], { cwd: top, env });
    if (r.status !== 0) throw refused(`${top}: ${firstLine(r.stderr)}`);
    return { rel: toPosix(path.relative(base, top)) || ".", dir: top, store: fs.realpathSync.native(path.resolve(top, r.stdout.trim())) };
  });
  const names = secretNames(m);
  const secrets: ShipPlan["secrets"] = [];
  const leftOut: string[] = [];
  // Every main checkout gets its .env written on each send, empty when nothing is named or set:
  // a key removed here is gone there too.
  for (const d of new Set([...(asProfile ? [] : [m.dir]), ...Object.values(m.repositories).map((r) => r.path)])) {
    const rel = path.relative(base, d);
    if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const file = path.join(d, ".env");
    const values: Record<string, string> = {};
    if (exists(file)) {
      leftOut.push(file);
      const all = parseDotenv(fs.readFileSync(file, "utf8"));
      for (const k of names) if (typeof all[k] === "string" && all[k] !== "") values[k] = all[k] as string;
    }
    secrets.push({ rel: toPosix(rel) || ".", values });
  }
  if (asProfile) return { base, trees, manifest: MANIFEST_NAME, secrets, leftOut, profile: profilePackage(m, base) };
  return { base, trees, manifest: toPosix(path.relative(base, m.file)), secrets, leftOut };
}

/** A laptop path inside the shipped trees, as the host's path below `root`; null when outside. */
export function onHost(plan: ShipPlan, root: string, local: string): string | null {
  const rel = path.relative(plan.base, path.resolve(local));
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel ? path.posix.join(root, toPosix(rel)) : root;
}

const IDENT: Record<string, string> = {
  GIT_AUTHOR_NAME: "agent-environment",
  GIT_AUTHOR_EMAIL: "agent-environment@localhost",
  GIT_COMMITTER_NAME: "agent-environment",
  GIT_COMMITTER_EMAIL: "agent-environment@localhost",
};

/** A `.env` file is never part of a snapshot; an example of one is. */
const isEnvFile = (p: string): boolean => {
  const b = path.posix.basename(p);
  return (b === ".env" || b.startsWith(".env.")) && !/\.(example|sample|dist|template|defaults)$/.test(b);
};

/**
 * The snapshot commit of `dir`: the files of HEAD plus its uncommitted and untracked-not-ignored
 * ones, without any `.env` file, tracked or not. It has no parent, so a push carries this one tree
 * and none of the history (a secret committed once and deleted since stays here). Only a temporary
 * index is written; the person's index, branch and files stay as they are.
 */
export function snapshot(dir: string, env: Env): { commit: string; left: string[] } {
  const idx = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aenv-ship-")), "index");
  const e: Env = { ...env, ...IDENT, GIT_INDEX_FILE: idx, GIT_LITERAL_PATHSPECS: "1" };
  const git = (args: string[]): string => {
    const r = runGit(args, { cwd: dir, env: e });
    if (r.status !== 0) throw refused(`${dir}: git ${args[0]}: ${firstLine(r.stderr)}`);
    return r.stdout.trim();
  };
  try {
    if (runGit(["rev-parse", "--verify", "-q", "HEAD"], { cwd: dir, env: e }).status !== 0) throw refused(`${dir} has no commit yet; a machine receives a tree from its first commit on`);
    git(["read-tree", "HEAD"]);
    git(["add", "-A"]);
    const left = git(["ls-files", "-z"]).split("\0").filter(Boolean).filter(isEnvFile);
    if (left.length) git(["rm", "--cached", "-q", "--", ...left]);
    const tree = git(["write-tree"]);
    const commit = git(["commit-tree", tree, "-m", "agent-environment snapshot"]);
    return { commit, left };
  } finally {
    fs.rmSync(path.dirname(idx), { recursive: true, force: true });
  }
}

export const storeKey = (store: string): string => createHash("sha256").update(store).digest("hex").slice(0, 16);
export const refFor = (rel: string): string => `refs/heads/ae/${createHash("sha256").update(rel).digest("hex").slice(0, 16)}`;

// ---- the host's side (`agent-environment __ship <prepare|checkout>`, standard input is JSON) ----

export interface PrepareInput {
  project: string;
  stores: string[];
}

export interface CheckoutInput {
  project: string;
  trees: { rel: string; store: string; commit: string }[];
  secrets: { rel: string; values: Record<string, string> }[];
  /** A profile outside Git (4.2): compared with the trees before anything is written, then written beside them. */
  profile?: ProfilePackage;
}

const PROJECT = /^[a-z0-9][a-z0-9-]{0,62}$/;
const STORE_KEY = /^[0-9a-f]{16}$/;

/** Where a project's trees are checked out, and (beside them, never inside) its stores and its shipped profile. */
function sourcesRoot(env: Env, project: string): { root: string; stores: string; profiles: string } {
  if (!PROJECT.test(project)) throw refused(`${JSON.stringify(project)} is no project name`);
  const sources = layout(openHome(env) as string).sources;
  return { root: path.join(sources, project), stores: path.join(sources, ".stores", project), profiles: path.join(sources, ".profiles", project) };
}

/** A relative path below `root` that cannot leave it, by its name or through a link on the way. */
function below(root: string, rel: string): string {
  if (path.posix.isAbsolute(rel) || (rel !== "." && rel.split("/").some((s) => s === ".." || s === "" || s === "."))) throw refused(`${JSON.stringify(rel)} is not a path below the project`);
  const p = rel === "." ? root : path.join(root, ...rel.split("/"));
  const realRoot = realOrPlanned(root);
  const real = realOrPlanned(p);
  if (!realRoot || !real || (real !== realRoot && !real.startsWith(realRoot + path.sep))) throw refused(`${JSON.stringify(rel)} leads out of the project through a link`);
  return p;
}

/** Creates the bare stores the laptop pushes into; answers where they are. */
export function prepareOnHost(env: Env, input: PrepareInput): { root: string; stores: Record<string, string> } {
  const { root, stores: storesRoot } = sourcesRoot(env, input.project);
  const storesDir = ensureDir(storesRoot);
  const stores: Record<string, string> = {};
  for (const key of input.stores) {
    if (!STORE_KEY.test(key)) throw refused(`${JSON.stringify(key)} is no store key`);
    const dir = path.join(storesDir, `${key}.git`);
    if (!exists(dir)) {
      const r = runGit(["init", "--bare", "-q", dir], { cwd: storesDir, env });
      if (r.status !== 0) throw refused(`git init: ${firstLine(r.stderr)}`);
    }
    stores[key] = dir;
  }
  return { root, stores };
}

const envLine = (k: string, v: string): string => {
  if (/['\r\n]/.test(v)) throw refused(`the secret ${k} holds a quote or a line break; a machine receives single-line values without ' only`);
  return `${k}='${v}'\n`;
};

/**
 * Checks out each tree at its commit (outer trees first) and writes the named secrets, one send at a
 * time; a profile package is compared with the trees before anything happens and written after.
 */
export async function checkoutOnHost(env: Env, input: CheckoutInput): Promise<{ root: string; trees: string[]; manifest?: string }> {
  const { root, stores: storesDir, profiles } = sourcesRoot(env, input.project);
  const pkg = input.profile;
  if (pkg) checkProfileOnHost(pkg, input.project, input.trees.map((t) => t.rel), (rel) => below(root, rel));
  ensureDir(path.dirname(storesDir));
  return withLock(`${storesDir}.lock`, { what: `the trees of ${input.project}`, waitMs: 120_000 }, () => {
    const done = checkoutLocked(root, storesDir, env, input);
    return pkg ? { ...done, manifest: writeProfileOnHost(pkg, profiles, (rel) => below(root, rel)) } : done;
  });
}

function checkoutLocked(root: string, storesDir: string, env: Env, input: CheckoutInput): { root: string; trees: string[] } {
  const done: string[] = [];
  for (const t of [...input.trees].sort((a, b) => a.rel.split("/").length - b.rel.split("/").length || a.rel.localeCompare(b.rel))) {
    if (!STORE_KEY.test(t.store) || !/^[0-9a-f]{40,64}$/.test(t.commit)) throw refused("a tree names no store or commit");
    const store = path.join(storesDir, `${t.store}.git`);
    const target = below(root, t.rel);
    const git = (args: string[], cwd: string): void => {
      // The host's own line-ending settings never rewrite a shipped tree: it holds the snapshot's bytes.
      const r = runGit(["-c", "core.autocrlf=false", "-c", "core.eol=lf", ...args], { cwd, env });
      if (r.status !== 0) throw refused(`${t.rel}: git ${args[0]}: ${firstLine(r.stderr)}`);
    };
    if (exists(path.join(target, ".git"))) git(["checkout", "-q", "--detach", "--force", t.commit], target);
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      git(["--git-dir", store, "worktree", "add", "-q", "--detach", "--force", target, t.commit], storesDir);
    }
    done.push(target);
  }
  for (const s of input.secrets) {
    const dir = below(root, s.rel);
    writeMachineSecrets(path.join(dir, ".env"), Object.entries(s.values).map(([k, v]) => envLine(k, v)).join(""));
  }
  return { root, trees: done };
}
