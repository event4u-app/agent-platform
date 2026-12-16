/**
 * `agent-nexus diff <session> [--scope worktree|staged|session|turn] [--json]`
 * and its actions — the Review page (spec §10.9, road-to-agent-switch-v3-client
 * Phase 3).
 *
 * Every hunk says which layer it lives in: `committed` (already in a commit
 * since the base), `staged`, `unstaged` (the working tree, Bash changes and new
 * files included) or `turn` (what the last turn's edits recorded). Only staged
 * and unstaged changes can be acted on, after a preflight: no index lock, no
 * turn running, and what is acted on unchanged since it was shown. One hunk goes
 * through `git apply` with the exact hunk; a whole file through git's own file
 * commands (`add`, `restore`), so a deletion, a new file, a binary file or a
 * link keeps its meaning. A discard is undoable.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { readPending } from "../bridge/pending.js";
import { confineDir, removeConfined as removeTree, writeConfined, type ConfinedData, type ConfinedDir } from "../plain-dir.js";
import { existingConfined, listConfined, readConfined, readConfinedText, removeConfined } from "../plain-read.js";
import { canonical, pathKey } from "../git-facts.js";
import { die, ROOT } from "../profiles.js";
import { turnInFlight } from "../telemetry.js";
import { readClaudeTranscript } from "../timeline/claude.js";
import { parseUnifiedDiff, type DiffHunk } from "../timeline/events.js";
import { target, type Target } from "./bridge.js";
import { byPath, MAX_CHANGED_FILES } from "./changes.js";
import { sessionsWithGit } from "./pr.js";
import { repoFlag, scopeOrRefuse } from "../repo-scope.js";

export const SCOPES = ["uncommitted", "turn", "session", "worktree", "staged"] as const;
export type Scope = (typeof SCOPES)[number];
export type Layer = "committed" | "staged" | "unstaged" | "turn";

export interface ReviewHunk extends DiffHunk {
  layer: Layer;
  /** The hunk's identity for an action: changes when the hunk does. */
  hash: string;
  header: string;
}

export interface ReviewFile {
  path: string;
  status: "A" | "M" | "D" | "R" | "?";
  /** The layers the file has changes in, also those without hunks (a binary file, a pure rename). */
  layers: Layer[];
  /** The file's state in the index and the working tree when it was read: a whole-file action carries it, and is refused when it moved. */
  hash: string;
  /** Why the file has no lines to show: binary, a new file over the size limit, or a link. */
  preview?: "binary" | "too large" | "link";
  /** A rename's old name. */
  from?: string;
  added: number;
  removed: number;
  hunks: ReviewHunk[];
  /** Past the review's line budget: listed with its counts, its hunks left out. */
  omitted?: boolean;
}

export interface Review {
  /** The commit compared against (null for `turn`, or when none was found). */
  base: string | null;
  /** What `base` is, in words the page shows: `HEAD`, `origin/main`, `session start`. */
  baseRef: string | null;
  /** Why the scope is empty or differs from what its name promises. */
  note: string | null;
  files: ReviewFile[];
  /** Files whose hunks were left out (see `ReviewFile.omitted`). */
  omitted: number;
  /** Changed files past the file cap, not listed at all (the same cap and order as `changes`). */
  more: number;
}

/** Lines of hunks one review sends; past it, files keep their counts but not their hunks. */
export const MAX_REVIEW_LINES = 20_000;

export class ReviewRefused extends Error {}

const GIT_MS = 5000;

const GIT_MAX_BUFFER = 64 * 1024 * 1024;

/** Why a git run did not succeed, in one line; null when it did. Pure. */
export function gitFailure(r: { status: number | null; signal: NodeJS.Signals | null; error?: Error; stderr: string | null }): string | null {
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ETIMEDOUT") return `timed out after ${GIT_MS / 1000} s`;
  if (code === "ENOBUFS") return `its output is too large (over ${GIT_MAX_BUFFER / 1024 / 1024} MB)`;
  if (r.error) return r.error.message;
  if (r.status === 0) return null;
  if (r.signal) return `stopped by ${r.signal}`;
  return (r.stderr ?? "").trim().split("\n")[0] || `exited ${r.status}`;
}

function git(cwd: string, args: string[], input?: string): { ok: boolean; out: string; err: string } {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: GIT_MS, maxBuffer: GIT_MAX_BUFFER, input, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  const failed = gitFailure(r);
  return { ok: failed === null, out: r.stdout ?? "", err: failed ?? "" };
}

/** A git read the review cannot do without: a failure or a timeout is refused, never shown as "no changes". */
function gitRead(cwd: string, args: string[]): string {
  const r = git(cwd, args);
  if (!r.ok) throw new ReviewRefused(`git ${args.find((a) => !a.startsWith("-")) ?? ""} failed: ${r.err}`);
  return r.out;
}

export const hunkHash = (path: string, h: DiffHunk) => crypto.createHash("sha256").update(`${path}\0${h.oldStart}\0${h.newStart}\0${h.lines.join("\n")}`).digest("hex").slice(0, 16);

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** A name as a patch header writes it → the name. Git C-quotes a name with control characters, quotes,
 *  backslashes or non-ASCII bytes (`"b/\303\244.txt"`), and ends an unquoted name holding a space with a TAB. Pure. */
export function unquotePath(s: string): string {
  if (!s.startsWith('"')) return s.replace(/\t$/, "");
  const body = s.slice(1, s.lastIndexOf('"'));
  const bytes: number[] = [];
  for (const m of body.matchAll(/\\([0-7]{3}|.)|[^\\]+/gsu)) {
    if (m[1] === undefined) bytes.push(...Buffer.from(m[0], "utf8"));
    else if (/^[0-7]{3}$/.test(m[1])) bytes.push(parseInt(m[1], 8));
    else bytes.push(C_ESCAPES[m[1]] ?? m[1].charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** A name for a patch header, quoted the way git quotes it, so `git apply` reads it back. Pure. */
export function quotePath(p: string): string {
  if (!/[\x00-\x1f"\\\x7f]|[^\x00-\x7f]/u.test(p)) return p;
  let out = "";
  for (const b of Buffer.from(p, "utf8")) {
    const esc = Object.entries(C_ESCAPES).find(([, v]) => v === b)?.[0];
    if (esc) out += `\\${esc}`;
    else if (b < 0x20 || b >= 0x7f) out += `\\${b.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(b);
  }
  return `"${out}"`;
}

/** One side of a patch header (`a/x`, `"b/x y"`, `/dev/null`) → the path, or null for /dev/null. Pure. */
function headerPath(raw: string | undefined, prefix: "a/" | "b/"): string | null {
  if (raw === undefined) return null;
  const name = unquotePath(raw);
  if (name === "/dev/null") return null;
  return name.startsWith(prefix) ? name.slice(2) : name;
}

/** One file's part of one layer. */
interface Part {
  status: ReviewFile["status"];
  hunks: ReviewHunk[];
  binary?: boolean;
  from?: string;
}

/** `git diff` output for many files → per-file hunks, keyed by the file's real name. Pure. */
export function splitDiff(text: string, layer: Layer): Map<string, Part> {
  const out = new Map<string, Part>();
  for (const part of text.split(/^diff --git /m).slice(1)) {
    const header = part.split("\n")[0];
    const plus = headerPath(/^\+\+\+ (.+)$/m.exec(part)?.[1], "b/");
    const minus = headerPath(/^--- (.+)$/m.exec(part)?.[1], "a/");
    // A binary file has no ---/+++ lines: its name is the header's second one.
    const fromHeader = () => headerPath(/("(?:[^"\\]|\\.)*")$/.exec(header)?.[1] ?? / (b\/.+)$/.exec(header)?.[1], "b/") ?? header;
    const file = plus ?? minus ?? fromHeader();
    const status: ReviewFile["status"] = /^new file mode/m.test(part) ? "A" : /^deleted file mode/m.test(part) ? "D" : /^rename from/m.test(part) ? "R" : "M";
    const hunks = parseUnifiedDiff(part).map((h) => {
      const head = /^@@[^\n]*@@[^\n]*$/m.exec(part.slice(part.indexOf(`@@ -${h.oldStart}`)))?.[0] ?? `@@ -${h.oldStart} +${h.newStart} @@`;
      return { ...h, layer, hash: hunkHash(file, h), header: head };
    });
    const from = /^rename from (.+)$/m.exec(part)?.[1];
    out.set(file, { status, hunks, ...(/^(Binary files .* differ|GIT binary patch)$/m.test(part) ? { binary: true } : {}), ...(from ? { from: unquotePath(from) } : {}) });
  }
  return out;
}

/** A short branch name as its full ref (a local branch first, else a remote-tracking one), so a tag or another
 *  ref spelled the same never takes its place; null when neither exists. */
function fullRef(cwd: string, short: string): string | null {
  for (const full of [`refs/heads/${short}`, `refs/remotes/${short}`]) if (git(cwd, ["rev-parse", "--verify", "--quiet", full]).ok) return full;
  return null;
}

/** The repository's main line: origin's HEAD, else main or master. */
function mainRef(cwd: string): string | null {
  const head = git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (head.ok && head.out.trim()) return head.out.trim();
  for (const r of ["origin/main", "main", "origin/master", "master"]) if (fullRef(cwd, r)) return r;
  return null;
}

/** How many recently committed local branches the base picker offers besides the main line. */
const MAX_OTHER_BASES = 8;

/**
 * The refs "Branch vs main" may compare against: the main line (what the scope uses by default), the local
 * default branch, the current branch's upstream, then the most recently committed local branches. Never the
 * current branch, never a value git could read as an option.
 */
export function baseCandidates(cwd: string): string[] {
  const main = mainRef(cwd);
  const current = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]).out.trim();
  const out: string[] = [];
  const add = (r: string | null | undefined) => {
    const ref = r?.trim();
    if (ref && !ref.startsWith("-") && ref !== current && !out.includes(ref)) out.push(ref);
  };
  if (main) out.push(main);
  const localMain = main?.replace(/^origin\//, "");
  if (localMain && git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${localMain}`]).ok) add(localMain);
  if (current) add(git(cwd, ["for-each-ref", "--format=%(upstream:lstrip=2)", `refs/heads/${current}`]).out);
  const recent = git(cwd, ["for-each-ref", "--sort=-committerdate", `--count=${MAX_OTHER_BASES + 2}`, "refs/heads", "--format=%(refname:lstrip=2)"]).out;
  let others = 0;
  for (const name of recent.split("\n")) {
    if (others >= MAX_OTHER_BASES) break;
    const before = out.length;
    add(name);
    if (out.length > before) others++;
  }
  return out;
}

/** `base` when it is a listed candidate of Branch vs main, else a refusal naming the allowed ones. */
function checkedBase(cwd: string, scope: Scope, base: string | undefined): string | undefined {
  if (base === undefined) return undefined;
  if (scope !== "worktree") throw new ReviewRefused("--base needs --scope worktree");
  const allowed = baseCandidates(cwd);
  if (!allowed.includes(base)) throw new ReviewRefused(`base must be one of: ${allowed.slice(0, 6).join(", ")}${allowed.length > 6 ? ", …" : ""}`);
  return base;
}

/** Where "Session" starts: the commit HEAD was on when the session began. */
function sessionBase(cwd: string, transcript: string | null): string | null {
  if (!transcript) return null;
  let first: string | null = null;
  try {
    const line = fs.readFileSync(transcript, "utf8").split("\n").find((l) => l.includes('"timestamp"'));
    first = line ? (JSON.parse(line) as { timestamp?: string }).timestamp ?? null : null;
  } catch {
    return null;
  }
  if (!first) return null;
  const r = git(cwd, ["rev-list", "-1", "--first-parent", `--before=${first}`, "HEAD"]);
  return r.ok && r.out.trim() ? r.out.trim() : null;
}

/** The new files, by name only: their content is read once the file cap has picked the listed ones. */
function untracked(cwd: string): Map<string, Part> {
  const list = gitRead(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return new Map(list.split("\0").filter(Boolean).map((file) => [file, { status: "?" as const, hunks: [] }]));
}

/** A new file as one added hunk; none, and why, when it is a link, over the size limit, binary, not a file, or gone. */
function untrackedHunks(cwd: string, file: string): { hunks: ReviewHunk[]; preview?: ReviewFile["preview"] } {
  const abs = path.join(cwd, file);
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) return { hunks: [], preview: "link" };
    if (!st.isFile()) return { hunks: [] };
    if (st.size > 1_000_000) return { hunks: [], preview: "too large" };
    const buf = fs.readFileSync(abs);
    // git's own test: a NUL in the first 8000 bytes makes a file binary.
    if (buf.subarray(0, 8000).includes(0)) return { hunks: [], preview: "binary" };
    const text = buf.toString("utf8").replace(/\n$/, "");
    const h: DiffHunk = { oldStart: 0, newStart: 1, lines: text ? text.split("\n").map((l) => `+${l}`) : [] };
    return { hunks: [{ ...h, layer: "unstaged", hash: hunkHash(file, h), header: `@@ -0,0 +1,${h.lines.length} @@` }] };
  } catch {
    return { hunks: [] };
  }
}

/** Files past this size are stamped by size and time instead of read whole. */
const STAMP_READ_MAX = 64 * 1024 * 1024;

/** What is in the working tree at `file` now, as a short string: a link's target, a file's mode and content hash, or gone. */
function worktreeStamp(cwd: string, file: string): string {
  const abs = path.join(cwd, file);
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) return `link:${fs.readlinkSync(abs)}`;
    if (!st.isFile()) return "other";
    if (st.size > STAMP_READ_MAX) return `big:${st.size}:${st.mtimeMs}`;
    return `file:${(st.mode & 0o111) !== 0 ? "x" : "-"}:${crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex")}`;
  } catch {
    return "gone";
  }
}

/** Each listed file's hash: its index entries and its working-tree state, the same in every scope. */
function fileHashes(cwd: string, files: string[]): Map<string, string> {
  const index = new Map<string, string>();
  if (files.length) {
    const out = git(cwd, ["--literal-pathspecs", "ls-files", "-s", "-z", "--", ...files]).out;
    for (const entry of out.split("\0").filter(Boolean)) {
      const tab = entry.indexOf("\t");
      const name = entry.slice(tab + 1);
      index.set(name, `${index.get(name) ?? ""}${entry.slice(0, tab)};`);
    }
  }
  return new Map(files.map((f) => [f, crypto.createHash("sha256").update(`${f}\0${index.get(f) ?? "-"}\0${worktreeStamp(cwd, f)}`).digest("hex").slice(0, 16)]));
}

function merge(into: Map<string, ReviewFile>, from: Map<string, Part>, layer: Layer): void {
  for (const [p, v] of from) {
    const cur = into.get(p) ?? { path: p, status: v.status, layers: [], hash: "", added: 0, removed: 0, hunks: [] };
    if (cur.status === "M" && v.status !== "M") cur.status = v.status;
    if (!cur.layers.includes(layer)) cur.layers.push(layer);
    if (v.binary) cur.preview = "binary";
    if (v.from) cur.from = v.from;
    cur.hunks.push(...v.hunks);
    into.set(p, cur);
  }
}

/** The commit a scope compares against, and its name. Session never falls back to the main line. */
function baseFor(cwd: string, t: Target, scope: Scope, chosen?: string): { base: string | null; baseRef: string | null; note: string | null } {
  if (scope === "turn") return { base: null, baseRef: null, note: null };
  if (scope === "uncommitted" || scope === "staged") return { base: null, baseRef: "HEAD", note: null };
  if (scope === "session") {
    const base = sessionBase(cwd, t.transcript);
    return base
      ? { base, baseRef: "session start", note: null }
      : { base: null, baseRef: null, note: "The commit this session started on was not found, so there is nothing to compare with. Branch vs main shows the whole branch." };
  }
  const main = chosen ?? mainRef(cwd);
  const mb = main ? git(cwd, ["merge-base", fullRef(cwd, main) ?? main, "HEAD"]) : null;
  if (!main || !mb?.ok) return { base: null, baseRef: main, note: main ? `This branch shares no history with ${main}.` : "No main line (origin/HEAD, main or master) was found to compare with." };
  return { base: mb.out.trim(), baseRef: main, note: null };
}

/**
 * `p` (absolute, or relative to `top`) as a path inside the checkout `top`, `/`-separated; null when it lies
 * outside. Both sides canonical (links followed, a deleted file by its folder), compared by path segment and
 * without case on Windows, so a sibling folder sharing a prefix is not inside.
 */
export function insideCheckout(top: string, p: string, platform: NodeJS.Platform = process.platform): string | null {
  const root = canonical(top);
  const real = canonical(path.resolve(root, p));
  const base = root.endsWith(path.sep) ? root : root + path.sep;
  if (!pathKey(real, platform).startsWith(pathKey(base, platform))) return null;
  const rel = real.slice(base.length);
  return rel ? rel.split(platform === "win32" ? /[\\/]/ : path.sep).join("/") : null;
}

/** The review of one session in one scope. `maxLines` bounds the hunks sent (files past it keep their counts); `maxFiles` the files listed, in `changes` order; `only` reads just that file, for an action. */
export function review(t: Target, scope: Scope, opts: { maxLines?: number; maxFiles?: number; only?: string; base?: string } = {}): Review {
  const top = git(t.cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) throw new ReviewRefused(`${t.key} does not work in a git repository`);
  const cwd = top.out.trim();
  const files = new Map<string, ReviewFile>();
  const { base, baseRef, note } = baseFor(cwd, t, scope, checkedBase(cwd, scope, opts.base));
  const diff = (args: string[]) => gitRead(cwd, ["diff", "--no-color", "--no-ext-diff", ...args]);
  if (scope === "turn") {
    if (t.transcript) {
      const { events } = readClaudeTranscript(t.transcript);
      const lastTurn = events.map((e) => e.t).lastIndexOf("turn");
      for (const e of events.slice(Math.max(0, lastTurn))) {
        if (e.t !== "diff") continue;
        // Only this checkout's edits (a session reaching several shows each in its own); relative to it.
        const rel = insideCheckout(cwd, e.path);
        if (rel === null) continue;
        merge(files, new Map([[rel, { status: "M" as const, hunks: e.hunks.map((h) => ({ ...h, layer: "turn" as const, hash: hunkHash(rel, h), header: `@@ -${h.oldStart} +${h.newStart} @@` })) }]]), "turn");
      }
    }
  } else if (!(scope === "session" && !base)) {
    if (base) merge(files, splitDiff(diff([base, "HEAD"]), "committed"), "committed");
    merge(files, splitDiff(diff(["--cached"]), "staged"), "staged");
    if (scope !== "staged") {
      merge(files, splitDiff(diff([]), "unstaged"), "unstaged");
      merge(files, untracked(cwd), "unstaged");
    }
  }
  let budget = opts.maxLines ?? Infinity;
  let omitted = 0;
  const all = [...files.values()].sort(byPath);
  const kept = (opts.only === undefined ? all : all.filter((f) => f.path === opts.only)).slice(0, opts.maxFiles ?? Infinity);
  const hashes = fileHashes(cwd, kept.map((f) => f.path));
  const list = kept
    .map((f): ReviewFile => {
      const own = { ...f, hash: hashes.get(f.path) ?? "" };
      if (f.status !== "?" || f.hunks.length) return own;
      const u = untrackedHunks(cwd, f.path);
      return { ...own, hunks: u.hunks, ...(u.preview ? { preview: u.preview } : {}) };
    })
    .map((f): ReviewFile => {
      let added = 0;
      let removed = 0;
      let lines = 0;
      for (const h of f.hunks)
        for (const l of h.lines) {
          lines++;
          if (l.startsWith("+")) added++;
          else if (l.startsWith("-")) removed++;
        }
      if (lines > budget) {
        budget = 0;
        omitted++;
        return { ...f, added, removed, hunks: [], omitted: true };
      }
      budget -= lines;
      return { ...f, added, removed };
    });
  return { base, baseRef, note, files: list, omitted, more: opts.only === undefined ? all.length - kept.length : 0 };
}

/** The page's answer for one poll: `unchanged` while the token still holds, else the review. The token covers
 *  who else works here too, so a session that joins or leaves the worktree is never hidden by an unchanged diff. */
export function reviewJson(t: Target, scope: Scope, opts: { since?: string; shared: string[]; base?: string }): Record<string, unknown> {
  const fp = `${fingerprint(t, scope, opts.base)}.${crypto.createHash("sha256").update(opts.shared.join("\0")).digest("hex").slice(0, 8)}`;
  if (opts.since === fp) return { key: t.key, scope, unchanged: true, fingerprint: fp };
  const r = review(t, scope, { maxLines: MAX_REVIEW_LINES, maxFiles: MAX_CHANGED_FILES, base: opts.base });
  // Branch vs main also names the bases it may compare with, the default first.
  const top = scope === "worktree" ? git(t.cwd, ["rev-parse", "--show-toplevel"]).out.trim() : "";
  const bases = scope === "worktree" ? { bases: baseCandidates(top), baseDefault: mainRef(top) } : {};
  return { key: t.key, scope, shared: opts.shared, fingerprint: fp, ...r, ...bases };
}

/** What a scope's review would show, cheaply: HEAD, the base, the index and each changed file's size and time.
 *  The page re-reads the review only when this moves. */
export function fingerprint(t: Target, scope: Scope, base?: string): string {
  const top = git(t.cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) throw new ReviewRefused(`${t.key} does not work in a git repository`);
  const cwd = top.out.trim();
  const chosen = checkedBase(cwd, scope, base);
  const h = crypto.createHash("sha256").update(`${scope}\0${git(cwd, ["rev-parse", "HEAD"]).out}`);
  if (scope === "turn") {
    if (t.transcript) {
      try {
        const st = fs.statSync(t.transcript);
        h.update(`${st.size}:${st.mtimeMs}`);
      } catch {
        h.update("no transcript");
      }
    }
    return h.digest("hex").slice(0, 16);
  }
  if (scope === "worktree") {
    const main = chosen ?? mainRef(cwd);
    const full = main ? fullRef(cwd, main) : null;
    h.update(`${main}\0${full ? git(cwd, ["rev-parse", "--verify", "--quiet", full]).out : ""}`);
    // The picker's candidates are part of what the page shows: a new branch must not be answered `unchanged`.
    h.update(`\0${baseCandidates(cwd).join("\n")}`);
  }
  if (scope === "session") h.update(t.transcript ?? "");
  // No optional locks: a poll must not rewrite the index (that would move what it measures).
  const status = gitRead(cwd, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  h.update(status);
  // What is staged, by blob: a staged file changed again keeps its status letters.
  h.update(git(cwd, ["--no-optional-locks", "diff-index", "--cached", "--raw", "-z", "HEAD"]).out);
  const paths = status.split("\0").filter((p) => p.length > 3).map((p) => path.join(cwd, p.slice(3)));
  for (const f of paths) {
    try {
      const st = fs.statSync(f);
      h.update(`${f}:${st.size}:${st.mtimeMs}`);
    } catch {
      h.update(`${f}:gone`);
    }
  }
  return h.digest("hex").slice(0, 16);
}

// ---------- actions ----------

/** The undo slot of a key as parts below the state root: `undo/<hash>`, every part a plain folder. */
const undoParts = (key: string) => ["undo", crypto.createHash("sha256").update(key).digest("hex").slice(0, 32)];
const undoLinked = (dir: string, realRoot: string) => `${dir} is a symlink or junction; the undo copy of a discard is kept only inside ${realRoot}, so nothing was discarded`;
/** The whole kept copy is read back; a discarded file is not capped by the reader's default. */
const KEPT_MAX = 2 ** 31 - 2;

/** A session's target, `repo` set when `--repo` named a checkout other than the one it works in (4.1). */
export type DiffTarget = Target & { repo?: string };
/** One undo slot per session and checkout: a discard in one checkout is never put back in another. */
const slotKey = (t: DiffTarget) => (t.repo ? `${t.key}\0${t.repo}` : t.key);

/** One hunk as a patch `git apply` takes. Pure. */
export function hunkPatch(file: string, h: DiffHunk, newFile = false): string {
  const oldLen = h.lines.filter((l) => !l.startsWith("+")).length;
  const newLen = h.lines.filter((l) => !l.startsWith("-")).length;
  const a = quotePath(`a/${file}`);
  const b = quotePath(`b/${file}`);
  const head = newFile ? `--- /dev/null\n+++ ${b}\n` : `--- ${a}\n+++ ${b}\n`;
  return `diff --git ${a} ${b}\n${newFile ? "new file mode 100644\n" : ""}${head}@@ -${h.oldStart}${oldLen === 1 ? "" : `,${oldLen}`} +${h.newStart}${newLen === 1 ? "" : `,${newLen}`} @@\n${h.lines.join("\n")}\n`;
}

function preflight(t: Target, cwd: string): void {
  const gitDir = git(cwd, ["rev-parse", "--absolute-git-dir"]).out.trim();
  if (gitDir && fs.existsSync(path.join(gitDir, "index.lock"))) throw new ReviewRefused("git is busy (index.lock exists); try again in a moment");
  const busy = (t.transcript && turnInFlight(t.transcript, Date.now(), 120_000)) || readPending(ROOT).some((p) => p.key === t.key && p.items.length > 0);
  if (busy) throw new ReviewRefused("a turn is running — this unlocks when it ends");
}

export type Action = "stage" | "unstage" | "discard";

/** A fresh undo id in the slot, made confined below the state root: ordered by time, never one already taken
 *  (two discards in one millisecond). A link on the way refuses the discard before anything is changed. */
function undoSlot(key: string): { dir: ConfinedDir; id: string } {
  let dir: ConfinedDir;
  try {
    dir = confineDir(ROOT, undoParts(key), undoLinked);
  } catch (e) {
    throw new ReviewRefused((e as Error).message);
  }
  const taken = new Set(listConfined(dir));
  let n = Date.now();
  while (taken.has(`${n}.json`)) n++;
  return { dir, id: `${n}` };
}

/** One file of the slot, written confined; a folder that moved meanwhile refuses the discard. */
function keep(dir: ConfinedDir, name: string, data: ConfinedData): void {
  try {
    writeConfined(dir, name, data);
  } catch (e) {
    throw new ReviewRefused((e as Error).message);
  }
}

/** A copy of what is at `file` now, for undo: a link as its target, a file as a copy with its mode, nothing when it is gone. */
function keepCopy(cwd: string, file: string, dir: ConfinedDir, id: string): { link?: string; gone?: true; mode?: number } {
  const abs = path.join(cwd, file);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return { gone: true };
  }
  if (st.isSymbolicLink()) return { link: fs.readlinkSync(abs) };
  keep(dir, `${id}.file`, { copyOf: abs });
  return { mode: st.mode & 0o777 };
}

/** A git file command on names as written (no pathspec magic): refused with git's reason when it fails. */
function runGit(cwd: string, args: string[], what: string): void {
  const r = git(cwd, ["--literal-pathspecs", ...args]);
  if (!r.ok) throw new ReviewRefused(`${what}: ${r.err.split("\n")[0]}`);
}

/** Stage, unstage or discard one hunk (`expect`, its hash) or the whole file. A whole-file action given the
 *  file's hash as shown (`fileHash`) is refused when the file changed since. */
export function act(t: DiffTarget, action: Action, file: string, expect: string | null, fileHash?: string): { done: string; undo: boolean } {
  const cwd = git(t.cwd, ["rev-parse", "--show-toplevel"]).out.trim();
  if (!cwd) throw new ReviewRefused(`${t.key} does not work in a git repository`);
  preflight(t, cwd);
  const layer: Layer = action === "unstage" ? "staged" : "unstaged";
  const cur = review(t, "uncommitted", { only: file }).files.find((f) => f.path === file);
  if (fileHash !== undefined && cur?.hash !== fileHash) throw new ReviewRefused("the file changed since you looked — read it again");
  if (!expect) return actFile(t, cwd, action, file, cur);
  const hunks = (cur?.hunks ?? []).filter((h) => h.layer === layer && h.hash === expect);
  if (!hunks.length) throw new ReviewRefused("that change is no longer there as shown — refresh");
  // A new file's one hunk is the whole file.
  if (cur?.status === "?") return actFile(t, cwd, action, file, cur);
  const patch = hunks.map((h) => hunkPatch(file, h)).join("");
  const args = action === "stage" ? ["apply", "--cached", "--whitespace=nowarn", "-"] : action === "unstage" ? ["apply", "--cached", "-R", "--whitespace=nowarn", "-"] : ["apply", "-R", "--whitespace=nowarn", "-"];
  const check = git(cwd, [...args.slice(0, -1), "--check", "-"], patch);
  if (!check.ok) throw new ReviewRefused(`git would not apply it: ${check.err.split("\n")[0]}`);
  if (action === "discard") {
    const { dir, id } = undoSlot(slotKey(t));
    keep(dir, `${id}.patch`, patch);
    keep(dir, `${id}.json`, JSON.stringify({ kind: "patch", file }));
  }
  const r = git(cwd, args, patch);
  if (!r.ok) throw new ReviewRefused(`git apply failed: ${r.err.split("\n")[0]}`);
  return { done: `${action === "stage" ? "staged" : action === "unstage" ? "unstaged" : "discarded"} ${hunks.length === 1 ? "a change" : `${hunks.length} changes`} in ${file}`, undo: action === "discard" };
}

/** A whole file through git's file commands, so what the file is (deleted, new, binary, a link) is kept. */
function actFile(t: DiffTarget, cwd: string, action: Action, file: string, cur: ReviewFile | undefined): { done: string; undo: boolean } {
  const layer: Layer = action === "unstage" ? "staged" : "unstaged";
  if (!cur?.layers.includes(layer)) throw new ReviewRefused(`nothing ${layer} in ${file}`);
  if (action === "stage") {
    runGit(cwd, ["add", "-A", "--", file], `could not stage ${file}`);
    return { done: `staged ${file}`, undo: false };
  }
  if (action === "unstage") {
    const paths = cur.from ? [file, cur.from] : [file];
    // Before the first commit there is no HEAD to restore from: the index entry goes, the file stays.
    if (git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).ok) runGit(cwd, ["restore", "--staged", "--", ...paths], `could not unstage ${file}`);
    else runGit(cwd, ["rm", "--cached", "-q", "--", ...paths], `could not unstage ${file}`);
    return { done: `unstaged ${file}`, undo: false };
  }
  const { dir, id } = undoSlot(slotKey(t));
  const kept = keepCopy(cwd, file, dir, id);
  if (cur.status === "?") {
    // Discarding a new file deletes it.
    keep(dir, `${id}.json`, JSON.stringify({ kind: "file", file, ...kept }));
    fs.rmSync(path.join(cwd, file), { force: true });
    return { done: `discarded ${file}`, undo: true };
  }
  // The working tree goes back to the index: a deleted file returns, an edit goes. Undo checks nothing moved since.
  try {
    runGit(cwd, ["restore", "--", file], `could not discard ${file}`);
  } catch (e) {
    removeTree(dir, `${id}.file`);
    throw e;
  }
  keep(dir, `${id}.json`, JSON.stringify({ kind: "content", file, after: worktreeStamp(cwd, file), ...kept }));
  return { done: `discarded ${file}`, undo: true };
}

/** Put the last discard back. */
export function undo(t: DiffTarget): string {
  // The slot as it stands, never created: reached through a link it holds nothing to put back.
  const dir = existingConfined(ROOT, undoParts(slotKey(t)), undoLinked);
  const ids = (dir ? listConfined(dir) : []).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
  const id = ids.at(-1);
  if (!dir || !id) throw new ReviewRefused("nothing to undo");
  const cwd = git(t.cwd, ["rev-parse", "--show-toplevel"]).out.trim();
  preflight(t, cwd);
  const raw = readConfinedText(dir, `${id}.json`);
  if (raw === null) throw new ReviewRefused(`the last discard could not be read from ${dir.dir}`);
  const meta = JSON.parse(raw) as { kind: "file" | "content" | "patch"; file: string; link?: string; gone?: true; after?: string; mode?: number };
  const dest = path.join(cwd, meta.file);
  const put = () => {
    // Read before anything at `dest` goes: a copy that cannot be read from the slot leaves the file as it is.
    const bytes = meta.link === undefined && !meta.gone ? readConfined(dir, `${id}.file`, KEPT_MAX) : null;
    if (meta.link === undefined && !meta.gone && bytes === null) throw new ReviewRefused(`the kept copy of ${meta.file} could not be read from ${dir.dir}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.rmSync(dest, { force: true });
    if (meta.link !== undefined) fs.symlinkSync(meta.link, dest);
    else if (bytes) {
      fs.writeFileSync(dest, bytes);
      if (meta.mode !== undefined) fs.chmodSync(dest, meta.mode);
    }
    removeConfined(dir, `${id}.file`);
  };
  if (meta.kind === "file") {
    if (worktreeStamp(cwd, meta.file) !== "gone") throw new ReviewRefused(`${meta.file} exists again; not overwriting it`);
    put();
  } else if (meta.kind === "content") {
    if (worktreeStamp(cwd, meta.file) !== meta.after) throw new ReviewRefused(`the file changed since; the discard cannot be put back cleanly (${meta.file})`);
    put();
  } else {
    const patch = readConfinedText(dir, `${id}.patch`, KEPT_MAX);
    if (patch === null) throw new ReviewRefused(`the last discard could not be read from ${dir.dir}`);
    const r = git(cwd, ["apply", "--whitespace=nowarn", "-"], patch);
    if (!r.ok) throw new ReviewRefused(`the file changed since; the discard cannot be put back cleanly (${r.err.split("\n")[0]})`);
    removeConfined(dir, `${id}.patch`);
  }
  removeConfined(dir, `${id}.json`);
  return `restored the last discard in ${meta.file}`;
}

/** Commit what is staged, with the hooks the repository has. */
export function commitStaged(t: Target, message: string): string {
  const cwd = git(t.cwd, ["rev-parse", "--show-toplevel"]).out.trim();
  preflight(t, cwd);
  if (!message.trim()) throw new ReviewRefused("a commit needs a message");
  if (git(cwd, ["diff", "--cached", "--quiet"]).ok) throw new ReviewRefused("nothing is staged");
  const r = git(cwd, ["commit", "-m", message]);
  if (!r.ok) throw new ReviewRefused(`git commit failed: ${(r.err || r.out).split("\n")[0]}`);
  return git(cwd, ["rev-parse", "--short", "HEAD"]).out.trim();
}

/** Other live sessions working in the same worktree (a conflict risk for stage/discard). */
export function sharedWorktree(t: Target, others: readonly { key: string; toplevel: string | null; live: boolean }[]): string[] {
  return sharedCheckout(t.cwd, others, t.key);
}

/** The live sessions working in the checkout `cwd` is in, other than `self`; none outside git. Also what a start
 *  in that checkout names (road-to-a-tree-of-its-own-and-one-step-to-ship 2.4). */
export function sharedCheckout(cwd: string, others: readonly { key: string; toplevel: string | null; live: boolean }[], self?: string): string[] {
  const out = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!out.ok || !out.out.trim()) return [];
  const top = samePathKey(out.out.trim());
  return others.filter((o) => o.live && o.key !== self && o.toplevel && samePathKey(o.toplevel) === top).map((o) => o.key);
}

/** One spelling per folder: git writes `C:/Users/…`, Node `C:\Users\…` and 8.3 short names; Windows ignores case. */
function samePathKey(p: string): string {
  let r = path.resolve(p);
  try {
    r = fs.realpathSync.native(r);
  } catch {
    /* gone: compare as written */
  }
  return process.platform === "win32" ? r.toLowerCase() : r;
}

export function cmdDiff(arg: string | undefined, action: string | undefined, flags: Record<string, string | boolean>): void {
  const usage = "usage: agent-nexus diff <session> [--scope uncommitted|turn|session|worktree|staged] [--json [--since FINGERPRINT]] [--base REF (worktree scope, one of its `bases`)] [--repo TOPLEVEL] · diff <session> stage|unstage|discard --file F [--hunk HASH | --file-hash HASH] · diff <session> undo · diff <session> commit --message M";
  if (!arg) die(usage);
  const found = target(arg);
  const json = !!flags.json;
  // `--repo`: one of the checkouts the session reaches, refused before any git runs on anything else (4.1).
  const reached = scopeOrRefuse(found, repoFlag(flags, usage), json);
  if (!reached) return;
  const t: DiffTarget = reached.folder ? { ...found, cwd: reached.folder, ...(reached.start ? {} : { repo: reached.folder }) } : found;
  const say = (o: Record<string, unknown>, text: string) => console.log(json ? JSON.stringify(o) : text);
  try {
    if (!action) {
      const scope = (typeof flags.scope === "string" ? flags.scope : "worktree") as Scope;
      if (!SCOPES.includes(scope)) die(`--scope is one of ${SCOPES.join(", ")}`);
      if (flags.base !== undefined && (typeof flags.base !== "string" || scope !== "worktree")) die(`--base needs --scope worktree and a ref\n${usage}`);
      const base = typeof flags.base === "string" ? flags.base : undefined;
      const shared = sharedWorktree(t, sessionsWithGit(20).map((x) => ({ key: x.key, toplevel: x.git?.toplevel ?? null, live: x.row.live })));
      if (json) return void console.log(JSON.stringify({ ...reviewJson(t, scope, { since: typeof flags.since === "string" ? flags.since : undefined, shared, base }), repositories: reached.repositories() }));
      const r = review(t, scope, { maxFiles: MAX_CHANGED_FILES, base });
      if (shared.length) console.log(`Also working here: ${shared.join(", ")} — stage and discard affect them too.`);
      if (r.baseRef) console.log(`Compared with ${r.baseRef}${r.base ? ` (${r.base.slice(0, 7)})` : ""}.`);
      if (r.note) console.log(r.note);
      for (const f of r.files) console.log(`${f.status} ${f.path}  +${f.added} -${f.removed}`);
      if (r.more) console.log(`${r.more} more ${r.more === 1 ? "file" : "files"} not listed.`);
      return;
    }
    if (action === "stage" || action === "unstage" || action === "discard") {
      if (typeof flags.file !== "string") die(`usage: agent-nexus diff <session> ${action} --file F [--hunk HASH | --file-hash HASH]`);
      const r = act(t, action, flags.file, typeof flags.hunk === "string" ? flags.hunk : null, typeof flags["file-hash"] === "string" ? flags["file-hash"] : undefined);
      return say({ ok: true, ...r }, r.done);
    }
    if (action === "undo") {
      const m = undo(t);
      return say({ ok: true, done: m }, m);
    }
    if (action === "commit") {
      const sha = commitStaged(t, typeof flags.message === "string" ? flags.message : "");
      return say({ ok: true, commit: sha }, `Committed ${sha}.`);
    }
    die(`unknown diff action ${action}`);
  } catch (err) {
    if (!(err instanceof ReviewRefused)) throw err;
    if (json) {
      // A read in a folder that is no repository still names the repositories it reaches (4.4).
      const repositories = action ? [] : reached.repositories();
      console.log(JSON.stringify({ ok: false, error: err.message, ...(repositories.length ? { repositories } : {}) }));
      process.exitCode = 2;
      return;
    }
    die(err.message);
  }
}
