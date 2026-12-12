import * as fs from "node:fs";
import * as path from "node:path";

import { exists, homePath } from "../home.js";
import type { Ctx } from "./context.js";

const HOME_PREFIX = ".event4u/environment/";

interface StoreEntry {
  name: string;
  path: string;
  root: string;
  privacy: string;
  delete_path: string;
}

/**
 * home: where the home is and every store it holds, with its delete path, as
 * store-manifest.json declares them (it ships beside package.json). Reads
 * nothing of the home and creates nothing.
 */
export function homeCommand(c: Ctx, pkgDir: string | null): number {
  const home = homePath(c.env);
  let stores: StoreEntry[] = [];
  try {
    if (pkgDir) stores = (JSON.parse(fs.readFileSync(path.join(pkgDir, "store-manifest.json"), "utf8")) as { stores: StoreEntry[] }).stores;
  } catch {
    stores = [];
  }
  const rows = stores
    .filter((s) => s.root === "home" && s.path.startsWith(HOME_PREFIX))
    .map((s) => ({ name: s.name, path: path.join(home, ...s.path.slice(HOME_PREFIX.length).split("/")), secrets: s.privacy === "secret", delete_path: s.delete_path }));
  const there = exists(home);
  const human = `${home}${there ? "" : " (not created yet)"}\n${rows.map((r) => `  ${r.name.padEnd(30)} ${r.path}${r.secrets ? "  (may hold a secret)" : ""}\n    delete: ${r.delete_path}\n`).join("")}`;
  return c.emit({ home, exists: there, stores: rows }, human);
}
