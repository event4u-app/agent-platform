/**
 * A swarm's result bundle (road-to-a-swarm-judged-by-its-work 3.2-3.5, D1, D4,
 * D8): what each member changed, written by code, under a label instead of a
 * name, so a judge compares work and not tools.
 *
 *   <bundle>/task.md            the task, once (read back from a member's transcript)
 *   <bundle>/<A|B|…>/change.patch  the member's change against its start commit; absent when unavailable
 *   <bundle>/<A|B|…>/facts.json    state, turns and change size, from the timeline and the patch
 *   <bundle>/<A|B|…>/claims.md     the member's last message: what it says it did
 *
 * Labels are dealt by a seeded shuffle; the key (seed and order) is kept in
 * `swarms.json`, never in the bundle. No file names a tool, model, account,
 * session, branch or path: the members' own folders, branches and session ids
 * are replaced where their text repeats them (free text may still name a tool,
 * and no further scrubbing is promised).
 *
 * Where: in a git folder `<top>/agents/runtime/swarm/<id>/`, kept out of git
 * through the repository's own `.git/info/exclude` when nothing ignores it yet;
 * anywhere else, or when that path is tracked, `<state>/swarm-bundles/<id>/`.
 * Removed with the swarm (`swarm end --yes`, `swarm remove`).
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { confineBelow, confineDir, removeConfined as removeTree, renameConfined, writeConfined, type ConfinedDir } from "./plain-dir.js";
import { existingConfined, listConfined, readConfinedText } from "./plain-read.js";
import { ROOT } from "./profiles.js";
import { cleanForStore } from "./store-guard.js";

/** The bundle folder inside a repository, relative to its top (POSIX separators). */
export const BUNDLE_REL = "agents/runtime/swarm";
/** The bundle folder under the state folder, outside any repository. */
export const HOME_BUNDLES = "swarm-bundles";
const STORE = "swarm-bundle";
const SWARM_ID = /^sw-[0-9]{8}-[0-9a-f]{6}$/;
const LABEL = /^[A-Z]$/;
/** A patch larger than this is not written; its facts say so. */
export const MAX_PATCH_BYTES = 16 * 1024 * 1024;

export type GitRun = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) => { status: number | null; stdout: string };

export const git: GitRun = (cwd, args, env) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 60_000, maxBuffer: MAX_PATCH_BYTES * 2, ...(env ? { env } : {}) });
  return { status: r.status, stdout: r.stdout ?? "" };
};

/** The label of the k-th place: A, B, C, … Pure. */
export function labelOf(k: number): string {
  if (!Number.isInteger(k) || k < 0 || k > 25) throw new Error(`no label for place ${k}`);
  return String.fromCharCode(65 + k);
}

/** Member indexes in label order, by a shuffle `seed` decides alone. Pure. */
export function shuffleOrder(n: number, seed: string): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  let round = 0;
  const next = () => crypto.createHash("sha256").update(`${seed}:${round++}`).digest().readUInt32BE(0) / 2 ** 32;
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

export const newSeed = (): string => crypto.randomBytes(8).toString("hex");

/**
 * Replaces every occurrence of the given identifying strings (a member's
 * folder, branch, session id) with `<hidden>`, longest first, also in the
 * other slash direction. Strings shorter than 4 characters are left alone. Pure.
 */
export function scrub(text: string, hidden: readonly (string | null | undefined)[]): string {
  const all = new Set<string>();
  for (const h of hidden) {
    if (!h || h.length < 4) continue;
    all.add(h);
    all.add(h.replace(/\\/g, "/"));
    all.add(h.replace(/\//g, "\\"));
  }
  let out = text;
  for (const h of [...all].sort((a, b) => b.length - a.length)) out = out.split(h).join("<hidden>");
  return out;
}

/** Whether git ignores `rel` (a folder, POSIX) in the repository at `top`. */
function ignored(top: string, rel: string, run: GitRun): boolean {
  return run(top, ["check-ignore", "-q", `${rel}/`]).status === 0;
}

/** Keeps `rel` out of `git status` through the repository's own exclude file (as `.worktrees` is, ADR-012). */
function exclude(top: string, rel: string, run: GitRun): void {
  const common = run(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim();
  if (!common) return;
  const file = path.join(common, "info", "exclude");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  if (text.split(/\r?\n/).includes(`/${rel}/`)) return;
  fs.appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}/${rel}/\n`);
}

/**
 * The folder a swarm's bundles go in, for its folder: inside the repository
 * when that path is ignored (made so through `.git/info/exclude` if nothing
 * ignores it yet) and nothing under it is tracked; else under the state folder.
 * Never a tracked path.
 */
export function bundleRoot(folder: string, run: GitRun = git, home: string = ROOT): string {
  const top = run(folder, ["rev-parse", "--show-toplevel"]);
  const fallback = path.join(home, HOME_BUNDLES);
  if (top.status !== 0 || !top.stdout.trim()) return fallback;
  const root = path.resolve(top.stdout.trim());
  if (run(root, ["ls-files", "--", BUNDLE_REL]).stdout.trim()) return fallback;
  if (!ignored(root, BUNDLE_REL, run)) {
    try {
      exclude(root, BUNDLE_REL, run);
    } catch {
      return fallback;
    }
    if (!ignored(root, BUNDLE_REL, run)) return fallback;
  }
  return path.join(root, ...BUNDLE_REL.split("/"));
}

/** A bundle folder this module made: `<…>/agents/runtime/swarm/<id>` or `<…>/swarm-bundles/<id>`, never anything else. Pure. */
export function isBundleDir(dir: string): boolean {
  const id = path.basename(dir);
  const parent = path.basename(path.dirname(dir));
  return SWARM_ID.test(id) && (parent === HOME_BUNDLES || (parent === "swarm" && path.basename(path.dirname(path.dirname(dir))) === "runtime"));
}

/**
 * A member's change: every tracked and untracked (not ignored) file of its
 * folder against `startSha`, through a throw-away index, so neither its index
 * nor its files are touched.
 */
export function memberPatch(cwd: string, startSha: string, run: GitRun = git): { patch: string } | { error: string } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asw-swarm-idx-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, "index") };
    if (run(cwd, ["read-tree", "HEAD"], env).status !== 0) return { error: "its folder has no commit to compare with" };
    if (run(cwd, ["add", "-A"], env).status !== 0) return { error: "its files could not be read" };
    const d = run(cwd, ["diff", "--cached", "--binary", "--no-color", "--no-ext-diff", startSha], env);
    if (d.status !== 0) return { error: "its start commit is not in its folder" };
    if (Buffer.byteLength(d.stdout) > MAX_PATCH_BYTES) return { error: `its change is larger than ${MAX_PATCH_BYTES / 1024 / 1024} MiB` };
    return { patch: d.stdout };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Added and removed lines and changed files of a unified patch. Pure. */
export function patchSize(patch: string): { files: number; added: number; removed: number } {
  let files = 0;
  let added = 0;
  let removed = 0;
  for (const l of patch.split("\n")) {
    if (l.startsWith("diff --git ")) files++;
    else if (l.startsWith("+") && !l.startsWith("+++ ")) added++;
    else if (l.startsWith("-") && !l.startsWith("--- ")) removed++;
  }
  return { files, added, removed };
}

export interface BundleEntry {
  label: string;
  facts: Record<string, unknown>;
  claims: string | null;
  /** null: `change: unavailable` (the facts say why). */
  patch: string | null;
}

/**
 * Where a bundle folder is confined: under the state root, `<root>/swarm-bundles`
 * is a part checked to be no link (a symlink or junction there is refused, never
 * followed); in a repository the bundle folder's parent, as it resolves. Below
 * that, every folder and file is made, read and removed through `plain-dir.ts`.
 */
function bundleAnchor(dir: string): { root: string; parts: string[] } {
  const parent = path.dirname(path.resolve(dir));
  return path.basename(parent) === HOME_BUNDLES ? { root: path.dirname(parent), parts: [HOME_BUNDLES] } : { root: parent, parts: [] };
}
const bundleLinked = (dir: string, realRoot: string) => `${dir} is a symlink or junction; a swarm bundle is kept only inside ${realRoot}`;
/** The bundle folder as it stands, never created; null when missing or reached through a link. */
const existingBundle = (dir: string, ...more: string[]): ConfinedDir | null => {
  const a = bundleAnchor(dir);
  return existingConfined(a.root, [...a.parts, path.basename(dir), ...more], bundleLinked);
};
/** A patch is at most MAX_PATCH_BYTES before redaction; a redacted one may be a little longer. */
const READ_MAX = MAX_PATCH_BYTES * 2;

/** A bundle that could not be written because the credential check is not working. */
export class BundleNotWritten extends Error {
  constructor() {
    super("swarm bundle: the credential check is not working, so no bundle was written");
    this.name = "BundleNotWritten";
  }
}

/**
 * Writes a whole bundle to `dir`, replacing one that is there: built next to it
 * and renamed in, so a reader never sees half of one. Every text passes the
 * store guard; while it does not work nothing is written.
 */
export function writeBundle(dir: string, task: string | null, entries: readonly BundleEntry[]): void {
  if (!isBundleDir(dir)) throw new Error(`refused: ${dir} is not a swarm bundle folder`);
  const clean = (text: string): string => {
    const c = cleanForStore(STORE, text);
    if (c === null) throw new BundleNotWritten();
    return c;
  };
  const a = bundleAnchor(dir);
  const home = confineDir(a.root, a.parts, bundleLinked);
  const id = path.basename(dir);
  const tmpName = `${id}.tmp-${process.pid}`;
  // A link already at the bundle's own name is refused, not replaced: nothing is put where it points.
  try {
    if (fs.lstatSync(path.join(home.dir, id)).isSymbolicLink()) throw new Error(bundleLinked(path.join(home.dir, id), home.dir));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  removeTree(home, tmpName, { recursive: true });
  try {
    const tmp = confineBelow(home, [tmpName], bundleLinked);
    writeConfined(tmp, "task.md", clean(task ?? "(The task could not be read back from any member's transcript.)\n"));
    for (const e of entries) {
      if (!LABEL.test(e.label)) throw new Error(`bad label ${e.label}`);
      const at = confineBelow(tmp, [e.label], bundleLinked);
      writeConfined(at, "facts.json", clean(JSON.stringify(e.facts, null, 2) + "\n"));
      writeConfined(at, "claims.md", clean(e.claims ?? "(No message.)\n"));
      if (e.patch !== null) writeConfined(at, "change.patch", clean(e.patch));
    }
    if (!removeTree(home, id, { recursive: true })) throw new Error(`${home.message} (the folder changed while the bundle was written)`);
    renameConfined(home, tmpName, id);
  } catch (err) {
    removeTree(home, tmpName, { recursive: true });
    throw err;
  }
}

export interface ReadBundle {
  task: string;
  labels: { label: string; facts: Record<string, unknown>; claims: string; patch: string | null }[];
}

/** A bundle as written; null when it is not there or not a bundle folder. */
export function readBundle(dir: string): ReadBundle | null {
  if (!isBundleDir(dir)) return null;
  // Read only through folders that are no link: a bundle behind one reads as no bundle.
  const top = existingBundle(dir);
  const task = top && readConfinedText(top, "task.md", READ_MAX);
  if (!top || task === null) return null;
  const labels = listConfined(top)
    .filter((n) => LABEL.test(n))
    .sort()
    .flatMap((label) => {
      const at = existingBundle(dir, label);
      if (!at) return [];
      let facts: Record<string, unknown> = {};
      try {
        facts = JSON.parse(readConfinedText(at, "facts.json", READ_MAX) ?? "{}");
      } catch {
        facts = {};
      }
      return [{ label, facts, claims: readConfinedText(at, "claims.md", READ_MAX) ?? "", patch: readConfinedText(at, "change.patch", READ_MAX) }];
    });
  return { task, labels };
}

/** Removes a bundle folder this module made; anything else is left alone. Returns whether one went. */
export function removeBundle(dir: string | undefined): boolean {
  if (!dir || !isBundleDir(dir)) return false;
  // Only a bundle reached through no link: one behind a symlink or junction is left alone.
  const a = bundleAnchor(dir);
  const home = existingConfined(a.root, a.parts, bundleLinked);
  if (!home || !existingBundle(dir)) return false;
  return removeTree(home, path.basename(dir), { recursive: true });
}
