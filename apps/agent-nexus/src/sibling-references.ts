/**
 * Sibling-relative references between the members of a project
 * (road-to-an-environment-repository-per-project 5.1; ADR-012 § Proposed amendment, option B).
 *
 * At the start of a multi-repository task: does one reached member point at another by a relative
 * path, so that a tree of ADR-012 decision 1 (`<repo>/.worktrees/<name>`) would break its build?
 * The read is the one projects 0.1 did by hand, limited to the build-relevant kinds it found:
 * Composer `path` repositories, npm `file:` dependencies and compose files.
 *
 * Only committed files are read — the checkout's `HEAD`, as a new tree gets them, from git's
 * object store, so neither an unstaged edit nor a folder of the working copy that became a link
 * changes the answer — never `vendor/` or `node_modules/`, never a file committed as a symbolic
 * link, at most FILE_CAP files of at most SIZE_CAP bytes per member. A file that does not parse
 * is skipped. A backslash in a reference is a separator, as it is for the
 * Windows build that may read it. Absolute paths are no sibling-relative reference. A reference
 * whose target lies in no other member (it stays in its own, or leaves them all) is no link.
 *
 * This is a heuristic: a kind it does not read still breaks, and says so only at build time.
 */

import { spawnSync } from "node:child_process";
import * as path from "node:path";

import { canonical, pathKey } from "./git-facts.js";

export type ReferenceKind = "composer-path" | "npm-file" | "compose";

export interface Reference {
  /** The file it is written in, relative to the member, with forward slashes. */
  file: string;
  kind: ReferenceKind;
  /** As written (npm's with its `file:`). */
  ref: string;
  /** Where it points, absolute. */
  target: string;
}

export interface MemberLink {
  from: string;
  to: string;
  file: string;
  kind: ReferenceKind;
  ref: string;
}

export const FILE_CAP = 500;
export const SIZE_CAP = 1024 * 1024;

const COMPOSE = ["docker-compose.yml", "docker-compose.yaml", "docker-compose.*.yml", "docker-compose.*.yaml", "compose.yml", "compose.yaml", "compose.*.yml", "compose.*.yaml"];
const NAMES = ["composer.json", "package.json"];
const COMPOSE_NAME = /^(?:docker-)?compose(?:\.[^/]+)?\.ya?ml$/;
const SKIPPED_DIRS = new Set(["vendor", "node_modules"]);
const NPM_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/**
 * A `../` path in a compose file: a build context, a volume, a variable's default. Quoted, it runs
 * to the quote (spaces included) or a `:`; unquoted, to a space, `:`, quote, `,`, `}` or `]`. Not
 * part of a longer word.
 */
const COMPOSE_REF = /"((?:\.\.[/\\])+[^":]*)|'((?:\.\.[/\\])+[^':]*)|(?<![A-Za-z0-9_./\\])((?:\.\.[/\\])+[^\s:"'`,}\]]*)/g;

/** A YAML comment: `#` at a line's start or after a space, outside quotes, to the end of the line. */
function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]!))) return line.slice(0, i);
  }
  return line;
}

const isAbsolute = (ref: string) => ref.startsWith("/") || ref.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(ref);

const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };

/** The committed candidate files of a checkout's HEAD: path (forward slashes) and blob; regular files only. */
function candidates(dir: string): { rel: string; blob: string }[] {
  const r = spawnSync("git", ["-C", dir, "ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD"], { encoding: "utf8", timeout: 30_000, maxBuffer: 256 * 1024 * 1024, env: GIT_ENV });
  if (r.status !== 0) return [];
  const out: { rel: string; blob: string }[] = [];
  for (const entry of r.stdout.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, blob, size] = entry.slice(0, tab).split(/ +/);
    const rel = entry.slice(tab + 1);
    // 100644 / 100755 only: a link (120000) or a submodule (160000) is never read.
    if (type !== "blob" || (mode !== "100644" && mode !== "100755") || !blob) continue;
    if (Number(size) > SIZE_CAP) continue;
    const parts = rel.split("/");
    const base = parts[parts.length - 1]!;
    if (!NAMES.includes(base) && !COMPOSE_NAME.test(base)) continue;
    if (parts.some((part) => SKIPPED_DIRS.has(part))) continue;
    out.push({ rel, blob });
    if (out.length >= FILE_CAP) break;
  }
  return out;
}

/** The blobs' contents, by object id, in one `git cat-file --batch`. */
function readBlobs(dir: string, blobs: string[]): Map<string, string> {
  const texts = new Map<string, string>();
  if (!blobs.length) return texts;
  const r = spawnSync("git", ["-C", dir, "cat-file", "--batch"], { input: blobs.join("\n") + "\n", timeout: 30_000, maxBuffer: (FILE_CAP + 1) * (SIZE_CAP + 200), env: GIT_ENV });
  if (r.status !== 0 || !r.stdout) return texts;
  const buf = r.stdout as Buffer;
  let at = 0;
  while (at < buf.length) {
    const nl = buf.indexOf(0x0a, at);
    if (nl < 0) break;
    const [id, type, size] = buf.subarray(at, nl).toString("utf8").split(" ");
    if (type === undefined || size === undefined) {
      at = nl + 1;
      continue;
    }
    const n = Number(size);
    texts.set(id!, buf.subarray(nl + 1, nl + 1 + n).toString("utf8"));
    at = nl + 1 + n + 1;
  }
  return texts;
}

function json(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The paths a file names, as written, by its kind. */
function refsOf(rel: string, text: string): { kind: ReferenceKind; ref: string; path: string }[] {
  const base = rel.split("/").pop()!;
  if (base === "composer.json") {
    const repos = json(text)?.repositories;
    const list = Array.isArray(repos) ? repos : repos && typeof repos === "object" ? Object.values(repos) : [];
    return list.flatMap((r) => (r && typeof r === "object" && (r as { type?: unknown }).type === "path" && typeof (r as { url?: unknown }).url === "string" ? [{ kind: "composer-path" as const, ref: (r as { url: string }).url, path: (r as { url: string }).url }] : []));
  }
  if (base === "package.json") {
    const o = json(text);
    if (!o) return [];
    return NPM_FIELDS.flatMap((field) => {
      const deps = o[field];
      if (!deps || typeof deps !== "object") return [];
      return Object.values(deps).flatMap((v) => (typeof v === "string" && v.startsWith("file:") ? [{ kind: "npm-file" as const, ref: v, path: v.slice("file:".length) }] : []));
    });
  }
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(stripComment)
    .flatMap((line) => [...line.matchAll(COMPOSE_REF)].map((m) => m[1] ?? m[2] ?? m[3]!))
    .map((ref) => ({ kind: "compose" as const, ref, path: ref }));
}

/** A reference's folder: separators unified, a glob's part dropped (Composer's `packages/*`). */
function resolveRef(memberDir: string, rel: string, ref: string): string | null {
  if (!ref || isAbsolute(ref)) return null;
  const parts = ref.replace(/\\/g, "/").split("/").filter((p) => p !== "" && p !== ".");
  const glob = parts.findIndex((p) => /[*?[]/.test(p));
  const kept = glob === -1 ? parts : parts.slice(0, glob);
  return path.resolve(memberDir, ...rel.split("/").slice(0, -1), ...kept);
}

/** Every relative path the member's committed build files name, with where it points. */
export function referencesIn(memberDir: string): Reference[] {
  const out: Reference[] = [];
  const files = candidates(memberDir);
  const texts = readBlobs(memberDir, [...new Set(files.map((f) => f.blob))]);
  for (const { rel, blob } of files) {
    const text = texts.get(blob);
    if (text === undefined) continue;
    for (const r of refsOf(rel, text)) {
      const target = resolveRef(memberDir, rel, r.path);
      if (target !== null) out.push({ file: rel, kind: r.kind, ref: r.ref, target });
    }
  }
  return out;
}

const key = (p: string) => pathKey(canonical(p));

/** `b` is `a` or below it, both keys. */
function inside(a: string, b: string): boolean {
  const rel = path.relative(a, b);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The references from each of `members` into another of `targets` (default: the members
 * themselves), in the order of the members and their files. A member is matched by its real
 * folder, so one reached through a link counts as itself.
 */
export function memberLinks(members: readonly { name: string; dir: string }[], targets: readonly { name: string; dir: string }[] = members): MemberLink[] {
  const keyedTargets = targets.map((m) => ({ ...m, key: key(m.dir) }));
  const links: MemberLink[] = [];
  for (const m of members.map((x) => ({ ...x, key: key(x.dir) }))) {
    for (const r of referencesIn(canonical(m.dir))) {
      const t = key(r.target);
      // The deepest member holding the target: a member nested in another is its own.
      const to = [...keyedTargets, m].filter((o) => inside(o.key, t)).sort((a, b) => b.key.length - a.key.length)[0];
      if (to && to.name !== m.name) links.push({ from: m.name, to: to.name, file: r.file, kind: r.kind, ref: r.ref });
    }
  }
  return links;
}
