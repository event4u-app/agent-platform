// Which folder each repository runs from: --tree <repo>=<dir>, else the tree of
// that name under the repository's .worktrees/, else its main checkout. A
// branch with a similar name is never looked for.
import * as fs from "node:fs";
import * as path from "node:path";

import { usage } from "./errors.js";
import type { Manifest } from "./manifest.js";
import type { TreeSource } from "./state.js";

export const TREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function resolveTrees(m: Manifest, tree: string, given: Readonly<Record<string, string>>, cwd: string): Record<string, { dir: string; source: TreeSource }> {
  for (const k of Object.keys(given)) if (!(k in m.repositories)) throw usage(`--tree ${k}=…: the manifest has no repository ${k} (it has ${Object.keys(m.repositories).join(", ")})`);
  const out: Record<string, { dir: string; source: TreeSource }> = {};
  for (const [key, repo] of Object.entries(m.repositories)) {
    const flag = given[key];
    if (flag !== undefined) {
      const dir = path.resolve(cwd, flag);
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw usage(`--tree ${key}=${flag}: no such folder`);
      out[key] = { dir: fs.realpathSync.native(dir), source: "flag" };
      continue;
    }
    const candidate = path.join(repo.path, ".worktrees", tree);
    if (tree !== "main" && fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) out[key] = { dir: fs.realpathSync.native(candidate), source: "tree" };
    else out[key] = { dir: fs.existsSync(repo.path) ? fs.realpathSync.native(repo.path) : repo.path, source: "main" };
  }
  return out;
}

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
