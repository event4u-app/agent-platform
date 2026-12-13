import * as fs from "node:fs";

import { usage } from "../errors.js";
import { profileFor, readProfiles, setProfile, unsetProfile } from "../profile.js";
import type { Ctx } from "./context.js";

const USAGE = "usage: agent-environment profile <list | set <manifest> [--folder <dir>] | unset [--folder <dir>]>";

/** profile list | set <manifest> [--folder <dir>] | unset [--folder <dir>]: the home's folder → manifest mapping. */
export async function profileCommand(c: Ctx): Promise<number> {
  const [, verb, arg] = c.a.positional;
  const folder = c.a.one.get("folder");
  if (verb === "list" && arg === undefined && folder === undefined) {
    const here = profileFor(c.env, c.deps.cwd);
    const rows = readProfiles(c.env).map((p) => ({ ...p, exists: fs.existsSync(p.manifest), applies: here !== null && here.folder === p.folder }));
    const human = rows.length
      ? rows.map((r) => `${r.folder}\n  ${r.manifest}${r.exists ? "" : "  (gone)"}${r.applies ? "  (applies here)" : ""}\n`).join("")
      : "no profiles; agent-environment profile set <manifest> [--folder <dir>] maps a folder to a manifest\n";
    return c.emit({ profiles: rows }, human);
  }
  if (verb === "set" && arg !== undefined) {
    const r = await setProfile(c.env, c.deps.cwd, arg, folder, c.deps.now(), c.deps.guard);
    return c.emit(r, `${r.profile.folder} and every folder below it now run from ${r.profile.manifest}${r.replaced ? ` (was ${r.replaced.manifest})` : ""}; a manifest in the folder itself still wins\n`);
  }
  if (verb === "unset" && arg === undefined) {
    const removed = await unsetProfile(c.env, c.deps.cwd, folder, c.deps.guard);
    return c.emit({ removed }, `${removed.folder} no longer runs from ${removed.manifest}; the manifest file itself stays\n`);
  }
  throw usage(USAGE);
}
