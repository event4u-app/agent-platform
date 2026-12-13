// A profile outside every repository (road-to-environments-that-leave-the-project-untouched 4.1):
// the home maps a working folder to a manifest file, so a project that carries no
// agent-environment.yml of its own runs from one kept elsewhere. Resolved from any subfolder, the
// most specific folder winning. Folders and manifests are stored as this machine's real paths: a
// profile belongs to the machine it lives on and never goes into a repository.
import * as fs from "node:fs";
import * as path from "node:path";

import { notFound, refused } from "./errors.js";
import type { GuardInput } from "./guard.js";
import { type Env, layout, openHome, readJson, withLock, writeGuarded } from "./home.js";
import { loadManifest } from "./manifest.js";

export interface Profile {
  /** The working folder, its real path. */
  folder: string;
  /** The manifest file, its real path. */
  manifest: string;
  /** When it was set (ISO). */
  set: string;
}

interface ProfileFile {
  schema: 1;
  profiles: Profile[];
}

/** Every profile of the home; none when the home or the file is absent. */
export function readProfiles(env: Env): Profile[] {
  const home = openHome(env, false);
  if (home === null) return [];
  const doc = readJson<ProfileFile>(layout(home).profiles);
  if (doc === null) return [];
  if (doc.schema !== 1 || !Array.isArray(doc.profiles)) throw refused(`${layout(home).profiles} is not a profile file this agent-environment reads (schema 1)`);
  return doc.profiles;
}

/** `dir` as spelled (resolved) and through its real path: a folder reached through a link still matches. */
function spellings(dir: string): string[] {
  const out = [path.resolve(dir)];
  try {
    const real = fs.realpathSync.native(dir);
    if (real !== out[0]) out.push(real);
  } catch {
    // not there: only as spelled
  }
  return out;
}

const within = (dir: string, folder: string): boolean => dir === folder || dir.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);

/** The profile whose folder holds `cwd`, the most specific one; null when none does. */
export function profileFor(env: Env, cwd: string): Profile | null {
  const profiles = readProfiles(env);
  if (!profiles.length) return null;
  const here = spellings(cwd);
  let best: Profile | null = null;
  for (const p of profiles) {
    if (!here.some((d) => within(d, p.folder))) continue;
    if (best === null || p.folder.length > best.folder.length) best = p;
  }
  return best;
}

function realFolder(dir: string): string {
  let st: fs.Stats;
  try {
    st = fs.statSync(dir);
  } catch {
    throw refused(`${dir} does not exist; a profile maps an existing folder`);
  }
  if (!st.isDirectory()) throw refused(`${dir} is not a folder`);
  return fs.realpathSync.native(dir);
}

async function change(env: Env, guard: GuardInput, fn: (profiles: Profile[]) => Profile[]): Promise<void> {
  const home = openHome(env) as string;
  const l = layout(home);
  await withLock(l.profilesLock, { what: "the profiles" }, () => {
    const next = fn(readProfiles(env)).sort((a, b) => a.folder.localeCompare(b.folder));
    writeGuarded("environment.profiles", l.profiles, `${JSON.stringify({ schema: 1, profiles: next } satisfies ProfileFile, null, 2)}\n`, guard);
  });
}

/** Maps `folder` to `manifest` (both resolved from `cwd`); the manifest must load. Answers the entry and the one it replaced. */
export async function setProfile(env: Env, cwd: string, manifest: string, folder: string | undefined, now: Date, guard?: GuardInput): Promise<{ profile: Profile; replaced: Profile | null }> {
  const dir = realFolder(path.resolve(cwd, folder ?? "."));
  const given = path.resolve(cwd, manifest);
  if (!fs.existsSync(given) || !fs.statSync(given).isFile()) throw refused(`${given} is not a manifest file`);
  const file = fs.realpathSync.native(given);
  // Refused here, not at the next up: a profile that does not load would make every command in the folder fail.
  loadManifest(file);
  const profile: Profile = { folder: dir, manifest: file, set: now.toISOString() };
  let replaced: Profile | null = null;
  await change(env, guard, (all) => {
    replaced = all.find((p) => p.folder === dir) ?? null;
    return [...all.filter((p) => p.folder !== dir), profile];
  });
  return { profile, replaced };
}

/** Removes the profile of exactly `folder` (resolved from `cwd`); refused with exit 1 when there is none. */
export async function unsetProfile(env: Env, cwd: string, folder: string | undefined, guard?: GuardInput): Promise<Profile> {
  const here = spellings(path.resolve(cwd, folder ?? "."));
  const found = readProfiles(env).find((p) => here.includes(p.folder));
  if (!found) throw notFound(`no profile for ${here[0]}; agent-environment profile list lists them`, { folder: here[0] });
  await change(env, guard, (all) => all.filter((p) => p.folder !== found.folder));
  return found;
}
