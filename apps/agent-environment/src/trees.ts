// Which folder each repository runs from: --tree <repo>=<dir>, else the tree of
// that name under the repository's .worktrees/, else its main checkout. A
// branch with a similar name is never looked for. A repository marked `required`
// (the default) never falls back silently: its missing tree refuses the start
// (road-to-an-environment-that-says-what-it-runs 1.1); a `dependency` may run
// from the main checkout, and says so.
import * as fs from "node:fs";
import * as path from "node:path";

import { usage } from "./errors.js";
import type { Manifest, RepositoryRole } from "./manifest.js";
import type { TreeSource } from "./state.js";

export const TREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export interface ResolvedTree {
  dir: string;
  source: TreeSource;
  role: RepositoryRole;
  /** The tree asked for is not there and the main checkout stands in: `up` refuses it for a required repository. */
  missing: boolean;
}

export function resolveTrees(m: Manifest, tree: string, given: Readonly<Record<string, string>>, cwd: string): Record<string, ResolvedTree> {
  for (const k of Object.keys(given)) if (!(k in m.repositories)) throw usage(`--tree ${k}=…: the manifest has no repository ${k} (it has ${Object.keys(m.repositories).join(", ")})`);
  const out: Record<string, ResolvedTree> = {};
  for (const [key, repo] of Object.entries(m.repositories)) {
    const role = repo.role ?? "required";
    const flag = given[key];
    if (flag !== undefined) {
      const dir = path.resolve(cwd, flag);
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw usage(`--tree ${key}=${flag}: no such folder`);
      out[key] = { dir: fs.realpathSync.native(dir), source: "flag", role, missing: false };
      continue;
    }
    const candidate = path.join(repo.path, ".worktrees", tree);
    if (tree !== "main" && fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) out[key] = { dir: fs.realpathSync.native(candidate), source: "tree", role, missing: false };
    else out[key] = { dir: fs.existsSync(repo.path) ? fs.realpathSync.native(repo.path) : repo.path, source: "main", role, missing: tree !== "main" };
  }
  return out;
}

/** The trees a start may use: a required repository whose tree is missing refuses it, naming the tree and the way out. */
export function requireTrees(m: Manifest, tree: string, resolved: Readonly<Record<string, ResolvedTree>>): void {
  const gone = Object.entries(resolved).filter(([, r]) => r.missing && r.role === "required");
  if (!gone.length) return;
  const lines = gone.map(([k]) => `  ${k}: no tree ${tree} at ${path.join((m.repositories[k] as { path: string }).path, ".worktrees", tree)}`);
  throw usage(
    `${gone.length === 1 ? "a required repository has" : "required repositories have"} no tree ${tree}; the environment would run other code than the tree asked for:\n${lines.join("\n")}\n` +
      `create the tree, give its folder with --tree <repo>=<dir>, or mark the repository role: dependency in the manifest to run it from its main checkout`,
  );
}

/** The record's shape: folder and where it came from. */
export const treeRecord = (r: Readonly<Record<string, ResolvedTree>>): Record<string, { dir: string; source: TreeSource }> => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { dir: v.dir, source: v.source }]));

/** --tree values: a bare name sets the tree name, `<repo>=<dir>` one repository's folder. */
export function splitTreeFlags(values: readonly string[]): { name: string | null; dirs: Record<string, string> } {
  let name: string | null = null;
  const dirs: Record<string, string> = {};
  for (const v of values) {
    const eq = v.indexOf("=");
    if (eq > 0) {
      const k = v.slice(0, eq);
      if (k in dirs) throw usage(`--tree ${k}=… given twice`);
      dirs[k] = v.slice(eq + 1);
    } else {
      if (name !== null) throw usage("--tree <name> given twice");
      if (!TREE_NAME.test(v)) throw usage(`--tree ${JSON.stringify(v)}: a tree name is letters, digits, ., _ and -`);
      name = v;
    }
  }
  return { name, dirs };
}
