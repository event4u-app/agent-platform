// What a project's setup writes, found before anything is built for it (roadmap untouched 1.5).
//
// `run <env> <action> --probe-writes` runs the action once in a new one-off container of the environment whose
// bind mounts of the trees point at disposable copies of those trees, and compares each copy before and after
// with the fingerprint (fingerprint.ts). The developer's tree is never mounted, read-only or otherwise, so a
// write cannot reach it; every write the setup makes is listed, not only the first one a read-only mount would
// stop. Per path the answer: a volume per environment, a mounted file, or a named limit (gate-copy).
//
// Where setup runs is stated: inside the container. A linked worktree's `.git` is a file naming a folder on the
// host that does not resolve there, so a setup step that calls git fails; it is listed, never fixed by mounting
// the shared Git directory (decision U-D4).
import * as fs from "node:fs";
import * as path from "node:path";

import { composeArgs, type ComposeTarget } from "./compose.js";
import { refused } from "./errors.js";
import { diffFingerprints, fingerprint } from "./fingerprint.js";
import { type Env, layout, openHome, writeGuarded } from "./home.js";
import type { GuardInput } from "./guard.js";
import type { Manifest } from "./manifest.js";
import { ignoredByGit } from "./render.js";
import type { EnvRecord } from "./state.js";

type Obj = Record<string, any>;

export interface ProbedWrite {
  repository: string;
  /** Relative to the repository's tree, forward slashes. */
  path: string;
  change: "added" | "changed" | "removed";
  ignored: boolean;
  answer: "volume" | "mounted-file" | "limit";
  why: string;
}

export interface ProbeReport {
  service: string;
  writes: ProbedWrite[];
  /** The output names a git failure: a setup step calls git, which a linked worktree's `.git` cannot answer in a container. */
  gitStep: boolean;
}

const below = (p: string, base: string): string | null => {
  const rel = path.relative(base, p);
  return rel === "" ? "" : rel.startsWith("..") || path.isAbsolute(rel) ? null : rel;
};

/** The answer for one written path (relative to its repository, forward slashes). */
export function answerFor(rel: string, ignored: boolean, isDir: boolean, dependencyDirs: readonly string[]): Pick<ProbedWrite, "answer" | "why"> {
  if (dependencyDirs.some((d) => rel === d || rel.startsWith(`${d}/`))) return { answer: "volume", why: `${rel.split("/")[0]} holds installed dependencies: declare dependencies.<service> so each environment installs into its own volume` };
  if (ignored && isDir) return { answer: "volume", why: "an ignored folder the setup fills: a volume per environment at that path" };
  if (ignored) return { answer: "mounted-file", why: "an ignored file the setup writes: render it and mount it (mounts:), or a volume over its folder" };
  return { answer: "limit", why: "outside ignored paths: no volume or mount takes it without hiding project files; a named limit until gate-copy decides on a runtime copy" };
}

const realOf = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

/**
 * The tree folders the service's bind mounts come from, with the repository each lies in, matched by real path (a
 * link to a tree is the tree). A bind of a folder that holds a tree would hand the container the live tree: refused.
 */
function treeBinds(service: Obj, rec: EnvRecord): { source: string; repo: string; root: string; rel: string }[] {
  const out: { source: string; repo: string; root: string; rel: string }[] = [];
  const trees = Object.entries(rec.trees).map(([repo, tr]) => ({ repo, root: tr.dir, real: realOf(tr.dir) }));
  for (const v of Array.isArray(service?.volumes) ? service.volumes : []) {
    if (v?.type !== "bind" || typeof v.source !== "string") continue;
    const src = realOf(v.source);
    const inside = trees.find((t) => below(src, t.real) !== null);
    if (inside) {
      out.push({ source: v.source, repo: inside.repo, root: inside.root, rel: below(src, inside.real) as string });
      continue;
    }
    const holds = trees.find((t) => below(t.real, src) !== null);
    if (holds) throw refused(`${v.source} holds the tree ${holds.root}; mounted as it is it would let the setup write into the live tree, so it is not probed`);
  }
  return out;
}

export interface ProbeSetup {
  args: string[];
  /** Removes the probe's own containers, networks and volumes (a Compose project of its own). */
  down: string[];
  copies: { repo: string; root: string; copy: string }[];
  dir: string;
}

/**
 * Copies each tree the service mounts into the home and writes a probe overlay whose bind mounts point at the
 * copies; returns the engine's arguments for a one-off container running `command`.
 */
export function prepareProbe(env: Env, rec: EnvRecord, t: ComposeTarget, service: string, command: readonly string[], guard?: GuardInput): ProbeSetup {
  const home = openHome(env) as string;
  const ov = JSON.parse(fs.readFileSync(t.overlay, "utf8")) as Obj;
  const s = ov.services?.[service];
  if (!s) throw refused(`${rec.id} starts no service ${service}`);
  const binds = treeBinds(s, rec);
  if (!binds.length) throw refused(`${service} mounts no tree of ${rec.id}; there is nothing in a tree its setup could write`);
  const dir = path.join(layout(home).env(rec.id), "probe");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const copies: ProbeSetup["copies"] = [];
  for (const b of binds) {
    if (copies.some((c) => c.repo === b.repo)) continue;
    const copy = path.join(dir, "trees", b.repo);
    fs.cpSync(b.root, copy, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    copies.push({ repo: b.repo, root: b.root, copy });
  }
  for (const v of s.volumes as Obj[]) {
    if (v?.type !== "bind" || typeof v.source !== "string") continue;
    const b = binds.find((x) => x.source === v.source);
    if (!b) continue;
    const c = copies.find((x) => x.repo === b.repo) as ProbeSetup["copies"][number];
    v.source = path.join(c.copy, b.rel);
  }
  // A Compose project of its own: the environment's named volumes (its data) are fresh ones here, so the setup
  // never changes what the running environment holds; external ones (the shared download caches) stay.
  const project = `${t.composeProject}-probe`;
  ov.name = project;
  const file = path.join(dir, "compose.probe.json");
  writeGuarded("environment.overlay", file, `${JSON.stringify(ov, null, 2)}\n`, guard);
  const pt = { ...t, overlay: file, composeProject: project };
  return { args: composeArgs(pt, "run", "--rm", "--no-deps", "-T", service, ...command), down: composeArgs(pt, "down", "-v", "--remove-orphans"), copies, dir };
}

/** Compares the copies before and after and classifies every write; removes the copies. */
export function readProbe(setup: ProbeSetup, before: ReadonlyMap<string, ReturnType<typeof fingerprint>>, m: Manifest, service: string, output: string): ProbeReport {
  const deps = m.dependencies[service];
  const writes: ProbedWrite[] = [];
  try {
    for (const c of setup.copies) {
      const after = fingerprint(c.copy);
      const d = diffFingerprints(before.get(c.repo) as ReturnType<typeof fingerprint>, after);
      const all = [...d.added.map((p) => [p, "added"] as const), ...d.changed.map((p) => [p, "changed"] as const), ...d.removed.map((p) => [p, "removed"] as const)].filter(([p]) => !p.startsWith("git:"));
      // Only the topmost changed path of a new folder: its content is the folder's.
      const added = new Set(d.added);
      const underAdded = (p: string): boolean => {
        const parts = p.split("/");
        for (let i = 1; i < parts.length; i++) if (added.has(parts.slice(0, i).join("/"))) return true;
        return false;
      };
      const top = all.filter(([p]) => !underAdded(p));
      const ignored = ignoredByGit(c.copy, top.map(([p]) => path.join(c.copy, p))) ?? new Set<string>();
      const dependencyDirs = deps ? [path.posix.basename(deps.path)] : [];
      for (const [p, change] of top) {
        const isDir = (change === "removed" ? before.get(c.repo)?.get(p)?.type : after.get(p)?.type) === "dir";
        const ign = ignored.has(path.resolve(c.copy, p));
        writes.push({ repository: c.repo, path: p, change, ignored: ign, ...answerFor(p, ign, isDir, dependencyDirs) });
      }
    }
  } finally {
    fs.rmSync(setup.dir, { recursive: true, force: true });
  }
  return { service, writes, gitStep: /not a git repository|fatal: .*\.git/i.test(output) };
}
