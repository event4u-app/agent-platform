// What an environment runs (road-to-an-environment-that-says-what-it-runs 1.2–1.3): per
// repository the folder, where it came from, its HEAD and whether it has uncommitted work;
// per bind source and build context the tree it was mapped to; per built service the
// digests of what the image was built from and the image the container runs. A record says
// what was asked for and what was used, so a preview never silently runs other code.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { runGit } from "./git.js";
import type { RepositoryRole } from "./manifest.js";
import type { TreeSource } from "./state.js";

export interface RepositorySource {
  repository: string;
  path: string;
  origin: TreeSource;
  /** null: not a Git tree, or Git could not read it. */
  head: string | null;
  dirty: boolean | null;
  role: RepositoryRole;
}

export interface MountSource {
  service: string;
  kind: "bind" | "build";
  /** The folder as the containers get it. */
  source: string;
  /** The repository whose tree holds it (the deepest one), null when it is in none. */
  repository: string | null;
  tree: string | null;
}

export interface BuildSource {
  service: string;
  context: string;
  dockerfile: string;
  /** sha256 of the Dockerfile, null when it is not there. */
  dockerfileDigest: string | null;
  /** Lockfile name (relative to the context) → sha256. */
  lockfiles: Record<string, string>;
  /** The image the running container was created from, null until it runs or when the engine does not say. */
  image: string | null;
}

export interface SourceRecord {
  repositories: RepositorySource[];
  mounts: MountSource[];
  builds: BuildSource[];
  plannedAt: string;
}

/** HEAD and dirtiness of a folder; null each when unreadable. */
export type HeadReader = (dir: string) => { head: string | null; dirty: boolean | null };

export const gitHeads: HeadReader = (dir) => {
  if (!fs.existsSync(path.join(dir, ".git"))) return { head: null, dirty: null };
  try {
    const env = process.env as Record<string, string>;
    const h = runGit(["rev-parse", "--verify", "-q", "HEAD"], { cwd: dir, env });
    const head = h.status === 0 && /^[0-9a-f]{40,64}$/.test(h.stdout.trim()) ? h.stdout.trim() : null;
    if (head === null) return { head: null, dirty: null };
    const s = runGit(["status", "--porcelain", "--untracked-files=normal"], { cwd: dir, env });
    return { head, dirty: s.status === 0 ? s.stdout.trim() !== "" : null };
  } catch {
    return { head: null, dirty: null };
  }
};

export function repositorySources(trees: Readonly<Record<string, { dir: string; source: TreeSource }>>, roles: Readonly<Record<string, RepositoryRole>>, read: HeadReader): RepositorySource[] {
  return Object.entries(trees)
    .map(([repository, t]) => ({ repository, path: t.dir, origin: t.source, ...read(t.dir), role: roles[repository] ?? "required" }))
    .sort((a, b) => a.repository.localeCompare(b.repository));
}

/** Repositories whose HEAD moved since `before` was read (a planned start runs again from the new one). */
export function movedHeads(before: readonly RepositorySource[], now: readonly RepositorySource[]): string[] {
  const was = new Map(before.map((r) => [r.repository, r.head]));
  return now.filter((r) => was.has(r.repository) && was.get(r.repository) !== r.head).map((r) => r.repository);
}

const fold = (p: string): string => {
  let s = path.resolve(p);
  try {
    s = fs.realpathSync.native(s);
  } catch {
    // A folder that is not there yet keeps its spelling.
  }
  return process.platform === "win32" ? s.replace(/\\/g, "/").toLowerCase() : s;
};

function within(p: string, base: string): boolean {
  const a = fold(p);
  const b = fold(base).replace(/\/+$/, "");
  return a === b || a.startsWith(`${b}/`) || (process.platform !== "win32" && a.startsWith(`${b}${path.sep}`));
}

/**
 * The repository whose tree holds `p`: the deepest tree folder that contains it, so the answer does
 * not depend on the order the manifest lists its repositories in.
 */
export function ownerOf(p: string, trees: Readonly<Record<string, { dir: string }>>): { repository: string; tree: string } | null {
  let best: { repository: string; tree: string } | null = null;
  for (const [repository, t] of Object.entries(trees)) {
    if (!within(p, t.dir)) continue;
    if (!best || fold(t.dir).length > fold(best.tree).length || (fold(t.dir).length === fold(best.tree).length && repository < best.repository)) best = { repository, tree: t.dir };
  }
  return best;
}

type Obj = Record<string, any>;

/** Bind sources and build contexts of the rendered services, each with the tree it was mapped to. */
export function mountSources(services: Readonly<Record<string, Obj>>, trees: Readonly<Record<string, { dir: string }>>): MountSource[] {
  const out: MountSource[] = [];
  for (const [service, s] of Object.entries(services)) {
    const add = (kind: MountSource["kind"], source: string): void => {
      const o = ownerOf(source, trees);
      out.push({ service, kind, source, repository: o?.repository ?? null, tree: o?.tree ?? null });
    };
    if (Array.isArray(s?.volumes)) for (const v of s.volumes) if (v && v.type === "bind" && typeof v.source === "string") add("bind", v.source);
    if (s?.build && typeof s.build === "object" && typeof s.build.context === "string") add("build", s.build.context);
  }
  return out.sort((a, b) => a.service.localeCompare(b.service) || a.kind.localeCompare(b.kind) || a.source.localeCompare(b.source));
}

/** Lockfiles a build commonly copies; only these are read, never another file of the context. */
export const LOCKFILES: readonly string[] = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "composer.lock", "Gemfile.lock", "poetry.lock", "uv.lock", "Pipfile.lock", "go.sum", "Cargo.lock"];

const digest = (file: string): string | null => {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
};

/** What each built service is built from: the Dockerfile's and the lockfiles' digests. */
export function buildSources(services: Readonly<Record<string, Obj>>): BuildSource[] {
  const out: BuildSource[] = [];
  for (const [service, s] of Object.entries(services)) {
    const b = s?.build;
    if (!b || typeof b !== "object" || typeof b.context !== "string") continue;
    const context = b.context as string;
    const dockerfile = typeof b.dockerfile === "string" ? b.dockerfile : "Dockerfile";
    const lockfiles: Record<string, string> = {};
    for (const n of LOCKFILES) {
      const d = digest(path.join(context, n));
      if (d !== null) lockfiles[n] = d;
    }
    out.push({ service, context, dockerfile, dockerfileDigest: digest(path.resolve(context, dockerfile)), lockfiles, image: null });
  }
  return out.sort((a, b) => a.service.localeCompare(b.service));
}
