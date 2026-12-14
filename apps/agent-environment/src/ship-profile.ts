// A profile travels without Git (road-to-environments-that-leave-the-project-untouched 4.2). A
// manifest outside every Git repository (a home profile, profile.ts) cannot ride along as a tree,
// and its repository paths are this laptop's. So it goes as a versioned package: the manifest text
// with every repository path rewritten relative to the shipped base, and the same logical names
// beside it. The host compares the package with the trees it was sent before it writes anything,
// then writes the profile beside the trees (never inside one) with paths relative to where it lies.
import * as fs from "node:fs";
import * as path from "node:path";

import { parse as parseYaml, parseDocument } from "yaml";

import { refused } from "./errors.js";
import type { GuardInput } from "./guard.js";
import { ensureDir, writeGuarded } from "./home.js";
import { loadManifest, MANIFEST_NAME, type Manifest } from "./manifest.js";

export const PROFILE_PACKAGE_VERSION = 1;

export interface ProfilePackage {
  version: number;
  /** The manifest text, its repository paths relative to the shipped base (POSIX). */
  text: string;
  /** Logical repository name → its path relative to the shipped base (POSIX, "." for the base). */
  repositories: Record<string, string>;
}

const toPosix = (p: string): string => p.split(path.sep).join("/");

/**
 * What of a profile outside Git cannot travel: anything read from its own folder, which is not
 * among the trees. Refused on the laptop, before anything is sent.
 */
export function checkProfileTravels(m: Manifest): void {
  const why = `${m.dir} is in no Git repository, so it does not travel to a machine`;
  if (m.projectSection) throw refused(`${m.file} is a project file outside Git; ${why}. A project file goes from its environment repository by Git; a profile outside Git is a flat manifest`, { needs: "flat-profile" });
  if (m.compose.repository === null) throw refused(`${m.file}: compose.repository is not set, so the Compose files are read from the profile's folder; ${why}. Name the repository that holds them (compose.repository: <name>)`, { needs: "repository" });
  const specs = [...Object.entries(m.env).map(([s, v]) => [`env.${s}`, v] as const), ...(m.compose.env ? [["compose.env", m.compose.env] as const] : [])];
  for (const [key, spec] of specs) {
    if (spec.repository === null && (spec.template !== null || spec.deliver.kind === "file")) throw refused(`${m.file}: ${key} reads its template or delivers its file in the profile's folder; ${why}. Name the repository (${key}.repository: <name>)`, { needs: "repository" });
  }
}

/** The package of `m`, its repositories relative to `base`, the folder every shipped tree lies below. */
export function profilePackage(m: Manifest, base: string): ProfilePackage {
  const doc = parseDocument(fs.readFileSync(m.file, "utf8"));
  const repositories: Record<string, string> = {};
  for (const [k, r] of Object.entries(m.repositories)) {
    const rel = path.relative(base, r.path);
    if (rel.startsWith("..") || path.isAbsolute(rel)) throw refused(`repositories.${k}.path is ${r.path}, which is not among the trees sent; nothing is sent`, { needs: "repository" });
    repositories[k] = toPosix(rel) || ".";
    doc.setIn(["repositories", k, "path"], repositories[k]);
  }
  return { version: PROFILE_PACKAGE_VERSION, text: doc.toString(), repositories };
}

/**
 * The host's comparison, before anything is checked out or written: a version it reads, a project
 * of the same name, every repository below the project and among the trees sent, and the manifest
 * text naming exactly the repositories and paths the package names. `below` is ship.ts's
 * confinement check.
 */
export function checkProfileOnHost(pkg: ProfilePackage, project: string, sent: readonly string[], below: (rel: string) => string): void {
  if (pkg.version !== PROFILE_PACKAGE_VERSION) throw refused(`a profile package of version ${String(pkg.version)}; this machine reads version ${PROFILE_PACKAGE_VERSION}. agent-environment machine install <name> brings it to the laptop's version`, { needs: "same-version" });
  if (typeof pkg.text !== "string" || !pkg.repositories || typeof pkg.repositories !== "object") throw refused("the profile package names no manifest or repositories");
  for (const [k, rel] of Object.entries(pkg.repositories)) {
    below(rel);
    if (!sent.some((t) => t === "." || rel === t || rel.startsWith(`${t}/`))) throw refused(`the profile's repository ${k} (${rel}) is not among the trees sent; nothing written`, { repository: k });
  }
  let raw: { project?: unknown; repositories?: Record<string, { path?: unknown } | null> } | null;
  try {
    raw = parseYaml(pkg.text) as typeof raw;
  } catch (e) {
    throw refused(`the profile's manifest does not parse: ${(e as Error).message}`);
  }
  if (raw?.project !== project) throw refused(`the profile is of project ${JSON.stringify(raw?.project)}, the trees of ${project}; nothing written`);
  const inText = Object.fromEntries(Object.entries(raw?.repositories ?? {}).map(([k, r]) => [k, r?.path]));
  const names = (o: object) => Object.keys(o).sort().join(",");
  const same = names(inText) === names(pkg.repositories) && Object.entries(pkg.repositories).every(([k, rel]) => inText[k] === rel);
  if (!same) throw refused(`the profile's manifest does not match its package: it names ${JSON.stringify(inText)}, the package ${JSON.stringify(pkg.repositories)}; nothing written`);
}

/**
 * Writes the compared profile to `dir` (beside the trees, never inside one) with every repository
 * path relative to it; answers the file. A manifest that does not load there is taken back.
 */
export function writeProfileOnHost(pkg: ProfilePackage, dir: string, below: (rel: string) => string, guard?: GuardInput): string {
  const doc = parseDocument(pkg.text);
  ensureDir(dir);
  for (const [k, rel] of Object.entries(pkg.repositories)) doc.setIn(["repositories", k, "path"], toPosix(path.relative(dir, below(rel))) || ".");
  const file = path.join(dir, MANIFEST_NAME);
  writeGuarded("environment.machine-profiles", file, doc.toString(), guard);
  try {
    loadManifest(file);
  } catch (e) {
    fs.rmSync(file, { force: true });
    throw e;
  }
  return file;
}
