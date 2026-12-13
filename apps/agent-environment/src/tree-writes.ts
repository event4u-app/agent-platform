// What an environment may write into a tree, and nothing more (roadmap untouched 1.2–1.4).
//
// A rendered file is mounted, not written: a file delivery goes to the container path a bind mount of its service
// maps the tree path to. A tree file exists only for a host-side tool, only where git ignores it, never over a file
// this environment did not write. A volume or a file mounted below a bind-mounted tree makes the engine create an
// empty mount point in the tree (measured on macOS and Linux, untouched 1.1b), as root on Linux; so the environment
// makes each missing one itself first, records it, and `remove` takes it back while it is still empty. An empty file
// there is made only where git ignores it; an empty folder git never shows.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { refused } from "./errors.js";
import { exists, writeGuarded } from "./home.js";
import type { GuardInput } from "./guard.js";
import { type FileDelivery, ignoredByGit, type RenderedMount, sha256, type TreeFile, treeFileRefusal } from "./render.js";

type Obj = Record<string, any>;

/** What follows `base` in `p` (empty, or starting with a separator), or null when `p` is not `base` or below it. */
function rest(p: string, base: string): string | null {
  const rel = path.relative(base, p);
  if (rel === "") return "";
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel;
}

const posixJoin = (target: string, rel: string): string => (rel ? path.posix.join(target, rel.split(path.sep).join("/")) : target);

/** The bind mounts of a service whose source is a folder, as `{ source, target }`. */
function folderBinds(s: Obj): { source: string; target: string }[] {
  const out: { source: string; target: string }[] = [];
  for (const v of Array.isArray(s?.volumes) ? s.volumes : []) {
    if (v?.type !== "bind" || typeof v.source !== "string" || typeof v.target !== "string") continue;
    let dir = true;
    try {
      dir = fs.statSync(v.source).isDirectory();
    } catch {
      // A source that does not exist yet is a folder Compose would create.
    }
    if (dir) out.push({ source: v.source, target: v.target });
  }
  return out;
}

/** The container path a bind mount of `s` maps `hostPath` to (the most specific source wins), or null. */
export function containerPathFor(s: Obj, hostPath: string): string | null {
  let best: { source: string; target: string; rel: string } | null = null;
  for (const b of folderBinds(s)) {
    const rel = rest(hostPath, b.source);
    if (rel !== null && (!best || b.source.length > best.source.length)) best = { ...b, rel };
  }
  return best ? posixJoin(best.target, best.rel) : null;
}

/**
 * Untouched 1.2: a file delivery is mounted when a bind mount of its service holds its tree path (`model` with bind
 * sources already moved to the trees); otherwise, or when asked with `host: true`, it is a tree file for a host tool.
 */
export function placeDeliveries(model: Obj, deliveries: readonly FileDelivery[]): { mounts: Record<string, RenderedMount[]>; tree: FileDelivery[] } {
  const mounts: Record<string, RenderedMount[]> = {};
  const tree: FileDelivery[] = [];
  for (const d of deliveries) {
    const s = model.services?.[d.service];
    const target = d.host || !s ? null : containerPathFor(s, d.treePath);
    if (target === null) tree.push(d);
    else (mounts[d.service] ??= []).push({ source: d.homeFile, target });
  }
  return { mounts, tree };
}

const HOST_SOCKETS = ["/run/host-services/ssh-auth.sock"];

/** A bind source that hands a container the host's keys: a folder named .ssh on its path, or the SSH agent's socket. */
export function isHostKeySource(source: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (source.split(/[\\/]/).includes(".ssh")) return true;
  if (source === path.join(os.homedir(), ".ssh")) return true;
  if (env.SSH_AUTH_SOCK && source === env.SSH_AUTH_SOCK) return true;
  return HOST_SOCKETS.includes(source);
}

/**
 * Untouched 1.4: build-time secrets, the build's SSH forwarding, host key mounts and the SSH agent are dropped from
 * every service the manifest does not list in `host_keys`. Returns what was dropped, per service.
 */
export function dropHostKeys(services: Obj, keep: readonly string[]): Record<string, string[]> {
  const dropped: Record<string, string[]> = {};
  for (const [name, s] of Object.entries(services)) {
    if (keep.includes(name) || !s || typeof s !== "object") continue;
    const out: string[] = [];
    if (s.build && typeof s.build === "object") {
      if (s.build.secrets) {
        out.push("build secrets");
        delete s.build.secrets;
      }
      if (s.build.ssh) {
        out.push("build ssh");
        delete s.build.ssh;
      }
    }
    if (Array.isArray(s.volumes)) {
      const before = s.volumes.length;
      s.volumes = s.volumes.filter((v: Obj) => !(v?.type === "bind" && typeof v.source === "string" && isHostKeySource(v.source)));
      if (s.volumes.length < before) out.push("host key mount");
    }
    if (s.environment && !Array.isArray(s.environment) && "SSH_AUTH_SOCK" in s.environment) {
      delete s.environment.SSH_AUTH_SOCK;
      out.push("SSH_AUTH_SOCK");
    } else if (Array.isArray(s.environment) && s.environment.some((e: string) => e.split("=")[0] === "SSH_AUTH_SOCK")) {
      s.environment = s.environment.filter((e: string) => e.split("=")[0] !== "SSH_AUTH_SOCK");
      out.push("SSH_AUTH_SOCK");
    }
    if (out.length) dropped[name] = out;
  }
  return dropped;
}

export interface MountPoint {
  service: string;
  target: string;
  /** The path in a tree the engine would create the mount point at. */
  hostPath: string;
  /** The tree folder the bind mount comes from; the mount point's missing folders lie between it and `hostPath`. */
  bindSource: string;
  file: boolean;
}

/** Every mount (a volume, a file, a tmpfs) of the overlay that lies below a bind-mounted tree folder. */
export function mountPointsInTrees(overlayModel: Obj, treeDirs: readonly string[]): MountPoint[] {
  const out: MountPoint[] = [];
  for (const [service, s] of Object.entries((overlayModel.services ?? {}) as Obj)) {
    const binds = folderBinds(s).filter((b) => treeDirs.some((t) => rest(b.source, t) !== null));
    if (!binds.length) continue;
    for (const v of Array.isArray(s.volumes) ? s.volumes : []) {
      if (typeof v?.target !== "string") continue;
      if (v.type === "bind" && binds.some((b) => b.source === v.source && b.target === v.target)) continue;
      let best: { source: string; target: string; rel: string } | null = null;
      for (const b of binds) {
        const rel = path.posix.relative(b.target, v.target);
        if (!rel || rel.startsWith("..") || path.posix.isAbsolute(rel)) continue;
        if (!best || b.target.length > best.target.length) best = { ...b, rel };
      }
      if (!best) continue;
      let file = false;
      if (v.type === "bind" && typeof v.source === "string") {
        try {
          file = fs.statSync(v.source).isFile();
        } catch {
          file = false;
        }
      }
      out.push({ service, target: v.target, hostPath: path.join(best.source, ...best.rel.split("/")), bindSource: best.source, file });
    }
  }
  return out;
}

/** The mount points that do not exist yet, as the empty files and folders to make; refused where git would show a file. */
export function stubsFor(points: readonly MountPoint[]): { stubs: TreeFile[]; refusals: string[] } {
  const stubs = new Map<string, TreeFile>();
  const refusals: string[] = [];
  for (const p of points) {
    if (exists(p.hostPath)) continue;
    const dirs: string[] = [];
    let d = p.file ? path.dirname(p.hostPath) : p.hostPath;
    while (d !== p.bindSource && rest(d, p.bindSource) && !exists(d)) {
      dirs.push(d);
      d = path.dirname(d);
    }
    // Every path is recorded through the real path of its nearest existing folder, which must lie in the bind
    // mount's real folder: a link on the way would make a mount point (and its removal) land outside the tree.
    const realBase = realOf(d);
    const realBind = realOf(p.bindSource);
    if (realBase === null || realBind === null || rest(realBase, realBind) === null) {
      refusals.push(`${p.service} mounts at ${p.target}, but ${d} leads out of the tree through a link; mount it at a container path outside the tree`);
      continue;
    }
    const real = (x: string): string => path.join(realBase, path.relative(d, x));
    for (const x of dirs) stubs.set(real(x), { path: real(x), sha256: "", kind: "stub-dir" });
    if (p.file) {
      const ignored = ignoredByGit(p.bindSource, [p.hostPath]);
      if (!ignored?.has(path.resolve(p.hostPath))) {
        refusals.push(`${p.service} mounts a file at ${p.target}; the engine would leave an empty file at ${p.hostPath}, which git ${ignored === null ? "cannot classify" : "would show"}; mount it at a container path outside the tree`);
        continue;
      }
      stubs.set(real(p.hostPath), { path: real(p.hostPath), sha256: sha256(""), kind: "stub-file" });
    }
  }
  return { stubs: [...stubs.values()].sort((a, b) => a.path.length - b.path.length), refusals };
}

function realOf(p: string): string | null {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

/** The tree files to write (host tools) and the refusals, checked before anything is recorded or written. */
export function treeFilesFor(tree: readonly FileDelivery[], dirOf: (d: FileDelivery) => string, previous: readonly TreeFile[]): { files: (TreeFile & { text: string })[]; refusals: string[] } {
  const files: (TreeFile & { text: string })[] = [];
  const refusals: string[] = [];
  for (const d of tree) {
    const why = treeFileRefusal(`env.${d.service}.deliver`, d.treePath, dirOf(d), previous);
    if (why) refusals.push(why);
    else {
      // Recorded and written through the folder's real path, so `remove` can tell when a link was put in between.
      const dir = realOf(path.dirname(d.treePath));
      if (dir === null) refusals.push(`env.${d.service}.deliver: ${path.dirname(d.treePath)} does not exist`);
      else files.push({ path: path.join(dir, path.basename(d.treePath)), sha256: sha256(d.text), kind: "file", text: d.text });
    }
  }
  return { files, refusals };
}

/**
 * Makes the recorded stubs and writes the tree files; call only after they are in the state (a crash leaves a record,
 * never an orphan). Returns the stubs someone else made in between: they are not this environment's, and the caller
 * takes them out of the record so `remove` never deletes them.
 */
export function materialize(stubs: readonly TreeFile[], files: readonly (TreeFile & { text: string })[], guard?: GuardInput): { notOurs: string[] } {
  const notOurs: string[] = [];
  for (const s of stubs) {
    try {
      if (s.kind === "stub-dir") fs.mkdirSync(s.path);
      else fs.writeFileSync(s.path, "", { flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      notOurs.push(s.path);
    }
  }
  for (const f of files) writeGuarded("environment.tree-file", f.path, f.text, guard, false);
  return { notOurs };
}

/** Refuses with every reason at once. */
export function refuseTreeWrites(refusals: readonly string[]): void {
  if (refusals.length) throw refused(`${refusals.join("; ")}; nothing was started`, { problems: [...refusals] });
}
