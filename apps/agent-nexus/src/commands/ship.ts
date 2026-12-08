/**
 * `agent-nexus ship <session> [--message M] [--rename B] [--no-pr] [--base B] [--title T] [--body TEXT]
 * [--yes --expect-branch B --expect-head SHA --expect-remote R --expect-ref REF --expect-push-url URL
 * --expect-repo OWNER/NAME --expect-content HASH --expect-base B --expect-stages commit,push,pr --expect-effects HASH] [--json]` — commit, push and open the PR in one
 * preview and one confirmation (ADR-012 decisions 7, 8 and 10).
 *
 * What ships: in a tree the session owns (a linked worktree it started in, where no other live session
 * works) every changed and new file; anywhere else only the staged set, and the plan says why. The push
 * target, base and title are `pr create`'s own plan (`prPlan`), so the binding is the same — branch,
 * head, remote, destination ref, push URL, PR repository — plus the content of the change set as a
 * hash (with each file's mode), the PR's base and the stages the person agreed to run. Without --yes it only shows the plan. With the plan's --expect-* values, --yes refuses when any
 * of them changed. Repository hooks run; when a commit hook changed files, the push waits and the new
 * plan is shown.
 *
 * What the push sends that reaches production later (road-to-one-harness-under-every-product 2.7 and
 * 4.9, D10) — a migration that drops, renames or truncates, a removed infrastructure resource, a tag — is
 * read from the outgoing change (every commit the push destination does not have, plus the blobs the commit
 * takes) by the harness's `laterEffects`; the push itself passes the harness's D4 floor (`classify` +
 * `decide`), its target resolved from the remote's host (D9: undeclared is unknown, which is production).
 * When either says the owner must answer, the plan shows each statement and the target, and the push
 * needs `--expect-effects` bound to exactly that set on top of the other values; a reserved push (a force
 * push to a protected branch) is refused outright. Such a push runs only when this process is the
 * owner's (`shipProvenance`): from inside an agent's session it is refused even with the right values
 * (the agent cannot answer its own ask), and where that cannot be established (no process table, as on
 * Windows) it is refused too. A change that cannot be read counts as an effect, never as none.
 *
 * A lost answer is looked up, never repeated: after a failed push the remote ref is read, after a failed
 * `gh pr create` the PRs for the head; each stage is reported `done`, `not done` or `unknown`, and the
 * next run starts at the first stage not done. A stage still `unknown` (the lookup fails again) is not
 * run again until it can be read. Every git and gh argument is passed as argv.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { carriedLaunch, defaultCarryDeps } from "../launch-carry.js";
import { findLaunch } from "../launches.js";
import { die } from "../profiles.js";
import { readSessionHeader } from "../sessions.js";
import { findTarget, target, type Target } from "./bridge.js";
import { sharedWorktree } from "./diff.js";
import { launchFile } from "./launches.js";
import { prPlan, runPr, type PrConfirmed, type PrRunner } from "./pr-create.js";
import { sessionsWithGit } from "./pr.js";
import { repoFlag, scopeOrRefuse, sessionReach } from "../repo-scope.js";
import { cmdShipSet } from "./ship-set.js";
import { repositoriesOf, sessionCheckouts, type Repository } from "../checkouts.js";
import { gitFacts } from "../git-facts.js";
import { fetched } from "../provenance.js";
import { NO_FACTS, readHostFacts, startersFrom, type HostFacts } from "../start-mode.js";
import {
  classify,
  decide,
  laterEffects,
  parseDiff,
  printable,
  resolveTarget,
  worstTarget,
  type ChangedFile,
  type EnvironmentFile,
  type LaterEffect,
  type TargetClass,
  type VerdictKind,
} from "../vendor/harness/index.js";

/** 8.1: what this module reads from outside is untrusted (src/provenance.ts). */
export const FETCHED = fetched("GitHub CLI and git remote: open pull requests and remote refs");

export type StageState = "done" | "not done" | "unknown" | "skipped";

export interface ShipStages {
  commit: StageState;
  push: StageState;
  pr: StageState;
}

/** What the one button does next, as git stands (road W7). */
export type ShipNext = "commit-push-pr" | "push-pr" | "pr" | "view" | "commit-push" | "push" | "nothing";

/** Where the session works and who else does. */
export interface ShipContext {
  /** The session's folder now. */
  cwd: string;
  /** The folder it started in (its launch record, else its transcript's first line); null when unknown. */
  startCwd: string | null;
  /** Other live sessions working in the same checkout. */
  others: string[];
}

/** What a preview showed and a confirm binds: `pr create`'s binding plus the change set. */
export interface ShipConfirmed extends PrConfirmed {
  /** The change set's content as a hash (`ShipPlan.content`). */
  content: string;
  /** The base the PR goes into. */
  base: string;
  /** The stages the confirmation agreed to run, as `shipRuns` writes them (`commit,push,pr`). */
  stages: string;
  /** What the owner acknowledged the push carries (`ShipPlan.effects`); needed only when that is not "". */
  effects: string;
}

export interface ShipFile {
  path: string;
  /** `A` new, `M` changed, `D` deleted. */
  status: "A" | "M" | "D";
}

export interface ShipPlan {
  /** True in a tree the session owns: every change ships. */
  owned: boolean;
  /** Why only the staged set ships; null when owned. */
  reason: string | null;
  /** The same as a word an app translates: a shared checkout, a tree the session did not start in, one another session works in. */
  shared: "checkout" | "started-elsewhere" | "others" | null;
  /** The other live sessions in this checkout, when they are why. */
  others: string[];
  /** What the commit takes; empty when there is nothing to commit. */
  files: ShipFile[];
  /** Changed files that stay out (a shared checkout's unstaged and new files). */
  left: number;
  /** The change set's content: each file's blob (or gone) as git would commit it, hashed. */
  content: string;
  message: string | null;
  branch: string | null;
  /** The name the branch gets before its first push. */
  rename: { from: string; to: string } | null;
  /** The commit HEAD is on now (before the commit `ship` makes). */
  head: string | null;
  remote: string;
  ref: string | null;
  pushUrl: string | null;
  repo: string | null;
  base: string | null;
  /** The head `gh pr create` gets (`owner:branch` for a fork). */
  prHead: string | null;
  title: string;
  setsUpstream: boolean;
  /** Commits ahead of the base before the commit `ship` makes. */
  ahead: number | null;
  noPr: boolean;
  stages: ShipStages;
  next: ShipNext;
  existing: { number: number; url: string } | null;
  problem: { message: string; fix: string } | null;
  /** What the push carries that reaches production later (harness 2.7); empty when nothing is pushed. */
  later: LaterEffect[];
  /** The push through the D4 floor: `run`, or what the owner must answer, with why as a code an app translates and where it goes. */
  floor: ShipFloor;
  /** `later` and `floor` as a hash the confirmation binds (`--expect-effects`); "" when the owner has nothing to answer. */
  effects: string;
  /** Every checkout the session reaches, with its branch and changed count (projects 4.1); set by the CLI and the MCP read, not by `shipPlan`. */
  repositories?: Repository[];
}

/** Why the push passes the floor or not, as a word an app translates (`ShipFloor.reason` is the CLI's English). */
export type FloorCode = "none" | "run" | "unknown" | "production" | "protected" | "reserved" | "unclassified" | "other";

export interface ShipFloor {
  verdict: VerdictKind;
  reason: string;
  code: FloorCode;
  /** Where the push lands (D9): the remote's host resolved against the environment file; null host: a path on this machine. */
  target: { class: TargetClass; host: string | null };
}

/** Who runs this `ship --yes`: the owner, an agent's session, or not establishable here (no process table). */
export interface ShipProvenance {
  by: "owner" | "agent" | "unknown";
  why: string;
}

export interface ShipOptions {
  /** The project's environment file (D9). Not read from disk until the harness's step 2.2 fixes its place: without it every remote host is undeclared, so unknown, so production. */
  environment?: EnvironmentFile;
  message?: string;
  rename?: string;
  noPr?: boolean;
  base?: string;
  title?: string;
  body?: string;
}

export class ShipRefused extends Error {
  constructor(
    message: string,
    /** The plan as it stands now, when that is what to look at next (a hook changed files). */
    readonly plan?: ShipPlan,
    /** Where each stage stands after this run. */
    readonly stages?: ShipStages,
    /** The PR, when one exists. */
    readonly url?: string,
  ) {
    super(message);
  }
}

const line = (s: string) => s.trim().split("\n")[0] ?? "";
const short = (ref: string) => ref.replace(/^refs\/heads\//, "");
const real = (p: string) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
const inside = (child: string, parent: string) => {
  const rel = path.relative(real(parent), real(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** A linked worktree, not a repository's main checkout. */
function linkedTree(top: string, run: PrRunner): boolean {
  const r = run("git", top, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
  const [gitDir, common] = r.out.trim().split("\n");
  return r.ok && !!gitDir && !!common && real(gitDir) !== real(common);
}

function ownership(ctx: ShipContext, top: string, run: PrRunner): { owned: boolean; reason: string | null; shared: ShipPlan["shared"] } {
  if (!linkedTree(top, run)) return { owned: false, shared: "checkout", reason: "this is a shared checkout (the repository's own, not a tree of its own), so only the staged set ships" };
  if (!ctx.startCwd || !inside(ctx.startCwd, top)) return { owned: false, shared: "started-elsewhere", reason: "the session did not start in this tree, so only the staged set ships" };
  if (ctx.others.length) return { owned: false, shared: "others", reason: `${ctx.others.join(", ")} also ${ctx.others.length === 1 ? "works" : "work"} in this tree, so only the staged set ships` };
  return { owned: true, reason: null, shared: null };
}

const letter = (x: string): ShipFile["status"] => (x === "D" ? "D" : x === "A" || x === "?" ? "A" : "M");

/** Every change in the tree: tracked edits, deletions and new files, by name. */
function treeChanges(top: string, run: PrRunner): ShipFile[] {
  const out = run("git", top, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]).out;
  return out
    .split("\0")
    .filter((e) => e.length > 3)
    .map((e) => {
      const xy = e.slice(0, 2);
      return { path: e.slice(3), status: xy === "??" ? ("A" as const) : xy.includes("D") ? ("D" as const) : letter(xy[0] === " " ? "M" : xy[0]) };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The staged set, and how many changed files stay out of it. */
function stagedChanges(top: string, run: PrRunner): { files: ShipFile[]; left: number } {
  const parts = run("git", top, ["diff", "--cached", "--name-status", "-z", "--no-renames"]).out.split("\0");
  const files: ShipFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) files.push({ path: parts[i + 1], status: letter(parts[i][0]) });
  const left = run("git", top, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"])
    .out.split("\0")
    .filter((e) => e.length > 3 && e[1] !== " ").length;
  return { files: files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)), left };
}

/** A git blob id of `buf`, in the repository's hash. */
function blobId(algo: string, buf: Buffer): string {
  return crypto.createHash(algo === "sha256" ? "sha256" : "sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

/**
 * Each path in the working tree as git would commit it: `file:<mode>:<blob>` (clean filters applied), `link:<blob>`, `gone`.
 * With `write` the file blobs are written to the object store (as `git add` would), so the effects are read from exactly them.
 */
function worktreeStamps(top: string, run: PrRunner, paths: readonly string[], write = false): Map<string, string> {
  const out = new Map<string, string>();
  const algo = line(run("git", top, ["rev-parse", "--show-object-format"]).out) || "sha1";
  // Like git: the owner's x bit decides 100755, unless core.fileMode is off, when the index's mode stands.
  const fileMode = line(run("git", top, ["config", "--type=bool", "--get", "core.fileMode"]).out) !== "false";
  const modes = new Map<string, string>();
  const files: string[] = [];
  for (const p of paths) {
    const abs = path.join(top, p);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch {
      out.set(p, "gone");
      continue;
    }
    if (st.isSymbolicLink()) out.set(p, `link:${blobId(algo, Buffer.from(fs.readlinkSync(abs)))}`);
    else if (st.isFile()) {
      files.push(p);
      if (fileMode) modes.set(p, st.mode & 0o100 ? "100755" : "100644");
    } else out.set(p, "other");
  }
  if (files.length) {
    if (!fileMode) for (const [p, s] of indexStamps(top, run, files)) modes.set(p, s.startsWith("file:100755:") ? "100755" : "100644");
    const r = run("git", top, ["hash-object", ...(write ? ["-w"] : []), "--", ...files]);
    const ids = r.ok ? r.out.trim().split("\n") : [];
    files.forEach((p, i) => out.set(p, ids[i] ? `file:${modes.get(p) ?? "100644"}:${ids[i]}` : "unread"));
  }
  return out;
}

const stampOf = (mode: string, id: string) => (mode === "120000" ? `link:${id}` : mode === "160000" ? `commit:${id}` : `file:${mode}:${id}`);

/** Each path as the index holds it. */
function indexStamps(top: string, run: PrRunner, paths: readonly string[]): Map<string, string> {
  const out = new Map<string, string>(paths.map((p) => [p, "gone"]));
  if (!paths.length) return out;
  for (const e of run("git", top, ["--literal-pathspecs", "ls-files", "-s", "-z", "--", ...paths]).out.split("\0").filter(Boolean)) {
    const [meta, name] = [e.slice(0, e.indexOf("\t")), e.slice(e.indexOf("\t") + 1)];
    const [mode, id] = meta.split(" ");
    if (out.has(name)) out.set(name, stampOf(mode, id));
  }
  return out;
}

/** Each path as the commit `rev` holds it. */
function commitStamps(top: string, run: PrRunner, rev: string, paths: readonly string[]): Map<string, string> {
  const out = new Map<string, string>(paths.map((p) => [p, "gone"]));
  if (!paths.length) return out;
  for (const e of run("git", top, ["--literal-pathspecs", "ls-tree", "-r", "-z", "--full-tree", rev, "--", ...paths]).out.split("\0").filter(Boolean)) {
    const [meta, name] = [e.slice(0, e.indexOf("\t")), e.slice(e.indexOf("\t") + 1)];
    const [mode, , id] = meta.split(" ");
    if (out.has(name)) out.set(name, stampOf(mode, id));
  }
  return out;
}

const hashStamps = (m: Map<string, string>) =>
  crypto
    .createHash("sha256")
    .update(
      [...m]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([p, s]) => `${p}\0${s}`)
        .join("\n"),
    )
    .digest("hex")
    .slice(0, 16);

/** The commit `ref` points at on `url`: its sha, "" when the remote has no such ref, null when the remote could not be read. */
function remoteSha(top: string, run: PrRunner, url: string, ref: string): string | null {
  const r = run("git", top, ["ls-remote", url, ref]);
  if (!r.ok) return null;
  return (
    r.out
      .split("\n")
      .find((l) => l.trim().endsWith(`\t${ref}`))
      ?.split("\t")[0]
      ?.trim() ?? ""
  );
}

const todo = (s: StageState) => s === "not done" || s === "unknown";

/** The stages a run would do, in order, comma-separated: what a confirmation agrees to. */
export const shipRuns = (s: ShipStages): string => (["commit", "push", "pr"] as const).filter((k) => todo(s[k])).join(",");

/** `v` as one word a shell takes literally: POSIX single quotes, or PowerShell's on Windows. Plain words stay bare. */
export function shellQuote(v: string, platform: NodeJS.Platform = process.platform): string {
  if (/^[A-Za-z0-9_\/.:@%+=,-]+$/.test(v)) return v;
  return platform === "win32" ? `'${v.replace(/'/g, "''")}'` : `'${v.replace(/'/g, "'\\''")}'`;
}

function nextOf(s: ShipStages, existing: boolean): ShipNext {
  const prLeft = todo(s.pr);
  if (todo(s.commit)) return prLeft ? "commit-push-pr" : "commit-push";
  if (todo(s.push)) return prLeft ? "push-pr" : "push";
  if (prLeft) return "pr";
  return existing ? "view" : "nothing";
}

function emptyPlan(problem: ShipPlan["problem"], opts: ShipOptions): ShipPlan {
  return {
    owned: false,
    reason: null,
    shared: null,
    others: [],
    files: [],
    left: 0,
    content: "",
    message: opts.message ?? null,
    branch: null,
    rename: null,
    head: null,
    remote: "origin",
    ref: null,
    pushUrl: null,
    repo: null,
    base: null,
    prHead: null,
    title: "",
    setsUpstream: false,
    ahead: null,
    noPr: !!opts.noPr,
    stages: { commit: "unknown", push: "unknown", pr: opts.noPr ? "skipped" : "unknown" },
    next: "nothing",
    existing: null,
    problem,
    later: [],
    floor: NOTHING_PUSHED,
    effects: "",
  };
}

const NOTHING_PUSHED: ShipFloor = { verdict: "run", reason: "nothing is pushed", code: "none", target: { class: "local", host: null } };

/** The host a git remote URL names: `scheme://[user@]host`, scp-like `[user@]host:path`; null for a path on this machine (`/…`, `./…`, `C:\…`, `file://`, a bare name). Anything else is its own unresolvable value. */
function remoteHost(url: string): string | null {
  if (/^file:\/\//i.test(url) || /^[A-Za-z]:[\\/]/.test(url) || /^[\\/.~]/.test(url)) return null;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(url);
  if (scheme) return scheme[1].toLowerCase();
  const scp = /^(?:[^@/:]*@)?(\[[^\]]+\]|[^/:@]+):/.exec(url);
  if (scp) return scp[1].toLowerCase();
  return url.includes(":") ? url : null;
}

/** Where a push to `url` lands (D9), through the harness's target resolver: undeclared is `unknown`, which counts as production. */
export function pushTarget(url: string, environment?: EnvironmentFile): ShipFloor["target"] {
  const host = remoteHost(url);
  return { class: resolveTarget(host === null ? {} : { hosts: [host] }, environment).class, host };
}

const TARGET_WORDS: Record<TargetClass, string> = {
  local: "this machine",
  development: "a declared development target",
  staging: "a declared staging target",
  production: "a production target",
  unknown: "no environment file declares it, so it counts as production",
};
const targetWords = (t: ShipFloor["target"]) => `${t.host ?? "a path on this machine"} (${TARGET_WORDS[t.class]})`;

/**
 * The push through the harness's D4 floor: classified as the command it is; each effect lands where the
 * remote's host resolves (D9, the stricter of that and the classifier's own target); then the gate's
 * verdict. A reserved push is `refuse`; a state change on a production or unknown target is the owner's.
 */
export function pushFloor(top: string, branch: string | null, args: readonly string[], environment?: EnvironmentFile): ShipFloor {
  const url = args.slice(args.indexOf("push") + 1).find((a) => !a.startsWith("-")) ?? "";
  const target = pushTarget(url, environment);
  try {
    const c = classify({ tool: "Bash", input: { command: ["git", ...args].map((a) => shellQuote(a, "darwin")).join(" ") } }, { project: top, cwd: top, ...(branch ? { branch } : {}) });
    if (c.class === "R") return { verdict: "refuse", reason: `${c.reasons.join("; ")} — reserved (D4): ship never does it`, code: "reserved", target };
    const protectedBranch = c.effects.some((e) => e.target === "production" || e.target === "unknown");
    const effects = c.effects.map((e) => ({ ...e, target: worstTarget([e.target, target.class]) }));
    const v = decide({ classification: { ...c, effects } });
    const where = `the push goes to ${targetWords(target)}`;
    if (v.verdict === "run") return { verdict: "run", reason: `${c.reasons.join("; ")}; ${where}`, code: "run", target };
    const code: FloorCode = target.class === "unknown" || target.class === "production" ? target.class : protectedBranch ? "protected" : "other";
    return { verdict: v.verdict, reason: `${c.reasons.join("; ")}; ${where} — ${v.reason}`, code, target };
  } catch (e) {
    return { verdict: "ask", reason: `the push could not be classified (${e instanceof Error ? e.message : String(e)}): the owner answers`, code: "unclassified", target };
  }
}

const DIFF = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--unified=0"];
const READ_WHOLE = 4 << 20;
/**
 * An untracked file as an all-added change, read from the blob git commits for it (its stamp from
 * `worktreeStamps(…, true)`: clean filters applied), never from the working tree. Binary or too big to
 * read whole is said so; a blob that cannot be read is null.
 */
function newFile(top: string, run: PrRunner, p: string, stamp: string | undefined): ChangedFile | null {
  if (stamp?.startsWith("link:")) return { path: p, status: "A", added: [], removed: [] };
  const id = stamp?.startsWith("file:") ? stamp.split(":")[2] : undefined;
  if (!id) return null;
  const size = Number(line(run("git", top, ["cat-file", "-s", id]).out));
  if (!Number.isFinite(size) || size < 0) return null;
  if (size > READ_WHOLE) return { path: p, status: "A", added: [], removed: [], truncated: true };
  const r = run("git", top, ["cat-file", "blob", id]);
  if (!r.ok) return null;
  const binary = r.out.slice(0, 8000).includes("\0");
  const text = binary ? "" : r.out;
  return { path: p, status: "A", added: text ? text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [], removed: [], ...(binary ? { binary } : {}) };
}

/** More tips than this are not passed on one command line (Windows' limit); the remote's tracking refs stand in. */
const MAX_TIPS = 200;

/**
 * What the push destination already has, as `git log` arguments that leave it out: the commits its
 * branches and tags point at (`ls-remote` of the push URL, the remote itself), else the remote's own
 * tracking refs when it fetches from where it pushes. Null when neither can be read.
 */
function onDestination(top: string, run: PrRunner, remote: string, pushUrl: string): string[] | null {
  const ls = run("git", top, ["ls-remote", "--heads", "--tags", pushUrl]);
  if (ls.ok) {
    const tips = [...new Set(ls.out.split("\n").map((l) => l.split("\t")[0]?.trim() ?? ""))].filter((x) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(x));
    if (tips.length <= MAX_TIPS) return ["--ignore-missing", "--not", ...tips];
  }
  const fetchUrl = line(run("git", top, ["remote", "get-url", remote]).out);
  const tracking = run("git", top, ["for-each-ref", "--format=%(refname)", `refs/remotes/${remote}/`]);
  if (fetchUrl === pushUrl && tracking.ok && line(tracking.out)) return ["--not", `--remotes=${remote}`];
  return null;
}

/**
 * The outgoing change as files: every commit on HEAD the push destination does not have yet (merges by
 * their first parent, so nothing a merge brings is hidden), and what the commit takes (the tree's
 * changes in a tree the session owns, the index elsewhere). Throws when git cannot answer or what the
 * destination has cannot be read; the caller counts that as an effect.
 */
function outgoing(
  top: string,
  run: PrRunner,
  head: string | null,
  exclude: string[] | null,
  pending: readonly ShipFile[],
  owned: boolean,
  stamps: Map<string, string>,
): { files: ChangedFile[]; unreadable: string[] } {
  const files: ChangedFile[] = [];
  const unreadable: string[] = [];
  const take = (r: ReturnType<PrRunner>, what: string) => {
    if (!r.ok) throw new Error(`${what}: ${line(r.err) || "git failed"}`);
    const d = parseDiff(r.out);
    files.push(...d.files);
    unreadable.push(...d.unreadable);
  };
  if (head) {
    if (!exclude) throw new Error("what the push destination already has could not be read (neither the remote nor a tracking ref of it)");
    take(run("git", top, ["log", "-p", "--format=", "--diff-merges=first-parent", ...DIFF, head, ...exclude]), "the commits the destination does not have");
  }
  if (pending.length) {
    const paths = pending.map((f) => f.path);
    const args = owned ? (head ? ["diff", ...DIFF, head] : null) : ["diff", "--cached", ...DIFF];
    if (args) take(run("git", top, ["--literal-pathspecs", ...args, "--", ...paths]), "the changes the commit takes");
    if (owned) {
      const seen = new Set(files.map((f) => f.path));
      for (const f of pending) {
        if (f.status !== "A" || seen.has(f.path)) continue;
        const nf = newFile(top, run, f.path, stamps.get(f.path));
        if (nf) files.push(nf);
        else unreadable.push(`${printable(f.path)}: the blob git would commit could not be read`);
      }
    }
  }
  return { files, unreadable };
}

/** `later` and `floor` (verdict, why and where) as the value a confirmation binds; "" when nothing needs the owner. */
function effectsHash(later: readonly LaterEffect[], floor: ShipFloor): string {
  if (!later.length && floor.verdict === "run") return "";
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ later: later.map((e) => [e.kind, e.file, e.show]), floor: [floor.verdict, floor.code, floor.target.class, floor.target.host] }))
    .digest("hex")
    .slice(0, 16);
}

/**
 * Who runs this `ship`: an agent's session (start-mode's host facts and the agent programs' markers), the
 * owner (the process table was read and shows neither), or unknown — where the process table cannot be read
 * (Windows, no `ps`), nothing tells the owner's terminal or the app from an agent that dropped its markers,
 * so nobody counts as the owner there. The app's own call is the owner's by the same test: its process has
 * no agent above it, which an agent's shell cannot change by copying the preview's values.
 */
export function shipProvenance(env: Record<string, string | undefined> = process.env, facts: HostFacts | null = readHostFacts()): ShipProvenance {
  if (startersFrom(env, facts ?? NO_FACTS).length > 0) return { by: "agent", why: "it runs inside an agent's session" };
  if (facts === null) return { by: "unknown", why: process.platform === "win32" ? "on Windows the process ancestry cannot be read" : "the process table could not be read" };
  return { by: "owner", why: "no agent session is among its parents" };
}

/** What `ship` would do for the session in `ctx`, and where each stage stands. Changes nothing. */
export function shipPlan(ctx: ShipContext, run: PrRunner = runPr, opts: ShipOptions = {}): ShipPlan {
  const t = run("git", ctx.cwd, ["rev-parse", "--show-toplevel"]);
  if (!t.ok || !line(t.out)) return emptyPlan({ message: "the session does not work in a git repository", fix: "ship works in a git checkout" }, opts);
  const top = line(t.out);
  const own = ownership(ctx, top, run);
  const set = own.owned ? { files: treeChanges(top, run), left: 0 } : stagedChanges(top, run);
  const paths = set.files.map((f) => f.path);
  const stamps = own.owned ? worktreeStamps(top, run, paths, true) : indexStamps(top, run, paths);
  const content = hashStamps(stamps);
  const pending = paths.length > 0;
  const b = run("git", top, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const current = b.ok ? line(b.out) : "";
  const to = opts.rename?.trim();
  const rename = to && current && to !== current ? { from: current, to } : null;
  // A rename is checked first: a refused one leaves the plan on the branch as it is.
  let refusal: ShipPlan["problem"] = null;
  if (rename) {
    if (!run("git", top, ["check-ref-format", "--branch", rename.to]).ok) refusal = { message: `${rename.to} is not a valid branch name`, fix: "pick another name" };
    else if (run("git", top, ["show-ref", "--verify", "--quiet", `refs/heads/${rename.to}`]).ok) refusal = { message: `a branch named ${rename.to} already exists`, fix: "pick another name" };
    else if (line(run("git", top, ["config", "--get", `branch.${current}.merge`]).out)) refusal = { message: `${current} is already pushed; a branch is renamed only before its first push`, fix: "ship without --rename" };
  }
  const pp = prPlan(top, run, { base: opts.base, title: opts.title, pendingCommit: pending, pushOnly: !!opts.noPr, branchAs: refusal ? undefined : rename?.to });
  if (rename && !refusal && pp.pushUrl && remoteSha(top, run, pp.pushUrl, `refs/heads/${current}`))
    refusal = { message: `${current} is already pushed; a branch is renamed only before its first push`, fix: "ship without --rename" };
  const title = opts.title?.trim() || pp.title || line(opts.message ?? "");
  let problem = refusal ?? (pp.existing ? null : pp.problem);
  let push: StageState = "not done";
  if (!pending && pp.head && pp.ref && pp.pushUrl) {
    const there = remoteSha(top, run, pp.pushUrl, pp.ref);
    push = there === null ? "unknown" : there === pp.head ? "done" : "not done";
  }
  // `prPlan` reads a failed PR lookup as "none open"; here it is unknown, so a lost answer is never repeated.
  let pr: StageState = opts.noPr ? "skipped" : pp.existing ? "done" : "not done";
  if (pr === "not done" && !problem && pp.repo && pp.ref && openPr(top, run, pp.repo, short(pp.ref)) === undefined) pr = "unknown";
  // An outward stage whose outcome cannot be read is not run again until it can (ADR-012 decision 8).
  problem ??=
    push === "unknown"
      ? { message: `whether ${short(pp.ref!)} is on ${pp.remote} could not be read (${pp.pushUrl} did not answer)`, fix: "ship again once the remote can be reached; nothing is pushed until then" }
      : pr === "unknown"
        ? { message: `whether a PR is open for ${short(pp.ref!)} could not be read (gh pr list failed)`, fix: "ship again once GitHub answers; no PR is opened until then" }
        : null;
  const stages: ShipStages = { commit: pending ? "not done" : "done", push, pr };
  // What the push sends: computed only when one is to run; any failure is an effect, never none.
  let later: LaterEffect[] = [];
  let floor: ShipFloor = NOTHING_PUSHED;
  if (todo(push) && pp.ref && pp.pushUrl) {
    try {
      const out = outgoing(top, run, pp.head, pp.head ? onDestination(top, run, pp.remote, pp.pushUrl) : [], set.files, own.owned, stamps);
      later = laterEffects({ files: out.files, unreadable: out.unreadable, tags: pp.ref.startsWith("refs/tags/") ? [pp.ref] : [] });
    } catch (e) {
      later = [{ kind: "unreadable", file: "", show: [], reason: printable(`the outgoing change could not be read (${e instanceof Error ? e.message : String(e)})`) }];
    }
    floor = pushFloor(top, rename?.to ?? current ?? null, ["push", "--no-follow-tags", "--no-recurse-submodules", pp.pushUrl, `HEAD:${pp.ref}`], opts.environment);
    if (floor.verdict === "refuse") problem ??= { message: `the push is refused: ${floor.reason}`, fix: "push it yourself if it is really meant" };
  }
  return {
    owned: own.owned,
    reason: own.reason,
    shared: own.shared,
    others: own.shared === "others" ? ctx.others : [],
    files: set.files,
    left: set.left,
    content,
    message: opts.message ?? null,
    branch: pp.branch,
    rename,
    head: pp.head,
    remote: pp.remote,
    ref: pp.ref,
    pushUrl: pp.pushUrl,
    repo: pp.repo,
    base: pp.base,
    prHead: pp.prHead,
    title,
    setsUpstream: pp.setsUpstream,
    ahead: pp.ahead,
    noPr: !!opts.noPr,
    stages,
    next: nextOf(stages, !!pp.existing),
    existing: pp.existing,
    problem,
    later,
    floor,
    effects: effectsHash(later, floor),
  };
}

const LABELS: Record<keyof ShipConfirmed, string> = { branch: "the branch", head: "HEAD", remote: "the remote", ref: "the destination", pushUrl: "the push URL", repo: "the PR repository", content: "the changes", base: "the base", stages: "the stages", effects: "what the push carries" };

/** Check what was confirmed against the plan now, then do each stage not done yet: commit (hooks run), push, PR. */
export function ship(
  ctx: ShipContext,
  run: PrRunner = runPr,
  opts: ShipOptions & {
    expect?: Partial<ShipConfirmed>;
    /** Who runs it (`shipProvenance`, read from this process when absent): what needs the owner runs only for the owner. */
    by?: ShipProvenance["by"] | ShipProvenance;
  } = {},
): { stages: ShipStages; url: string | null; commit: string | null; plan: ShipPlan; ran: ("commit" | "push" | "pr")[] } {
  const plan = shipPlan(ctx, run, opts);
  const now: Record<Exclude<keyof ShipConfirmed, "effects">, string | null> = { branch: plan.branch, head: plan.head, remote: plan.remote, ref: plan.ref, pushUrl: plan.pushUrl, repo: plan.repo, content: plan.content, base: plan.base, stages: shipRuns(plan.stages) };
  for (const k of ["branch", "head", "remote", "ref", "pushUrl", "repo", "content", "base", "stages"] as const) {
    const was = opts.expect?.[k];
    if (was === undefined || was === now[k]) continue;
    const show = (v: string | null) => (k === "head" && v ? v.slice(0, 7) : v || "none");
    throw new ShipRefused(`${LABELS[k]} changed since the preview: was ${show(was)}, now ${show(now[k])} — look at Ship again`, plan, plan.stages);
  }
  if (plan.problem) throw new ShipRefused(`${plan.problem.message} — ${plan.problem.fix}`, plan, plan.stages, plan.existing?.url);
  // D10 and D4: what the owner must answer is answered by the owner, bound to exactly this set.
  const said = opts.expect?.effects;
  if (plan.effects) {
    const what = laterSummary(plan);
    const who: ShipProvenance = typeof opts.by === "string" ? { by: opts.by, why: "it was not established" } : (opts.by ?? shipProvenance());
    if (who.by === "agent") throw new ShipRefused(`this push needs the owner (${what}): a command from inside an agent's session cannot confirm it — ship it from the Agent Nexus app or your own terminal`, plan, plan.stages);
    if (who.by !== "owner")
      throw new ShipRefused(
        `this push needs the owner (${what}), and whether this command comes from the owner or from an agent's session cannot be established here (${who.why}), so it is refused; on this machine the Agent Nexus app cannot confirm it either — push it yourself from your own terminal: git push ${shellQuote(plan.pushUrl ?? "")} ${shellQuote(`HEAD:${plan.ref ?? ""}`)}`,
        plan,
        plan.stages,
      );
    if (said === undefined || said === "") throw new ShipRefused(`this push carries what changes later in production or needs the owner (${what}) — look at the plan and confirm it with --expect-effects`, plan, plan.stages);
    if (said !== plan.effects) throw new ShipRefused(`what the push carries changed since the preview (${what}) — look at Ship again`, plan, plan.stages);
  } else if (said) throw new ShipRefused("what the push carries changed since the preview: nothing needs the owner now — look at Ship again", plan, plan.stages);
  const stages: ShipStages = { ...plan.stages };
  const ran: ("commit" | "push" | "pr")[] = [];
  const top = line(run("git", ctx.cwd, ["rev-parse", "--show-toplevel"]).out);
  const paths = plan.files.map((f) => f.path);
  if (todo(stages.commit) && !opts.message?.trim()) throw new ShipRefused("a commit needs a message — pass --message", plan, stages);
  let branch = plan.branch!;
  if (plan.rename) {
    const r = run("git", top, ["branch", "-m", plan.rename.from, plan.rename.to]);
    if (!r.ok) throw new ShipRefused(`could not rename ${plan.rename.from}: ${line(r.err) || "no reason given"}`, plan, stages);
    branch = plan.rename.to;
  }
  let head = plan.head;
  let commit: string | null = null;
  if (todo(stages.commit)) {
    const before = worktreeStamps(top, run, paths);
    if (plan.owned) {
      const add = run("git", top, ["--literal-pathspecs", "add", "-A", "--", ...paths]);
      if (!add.ok) throw new ShipRefused(`could not stage the changes: ${line(add.err) || "no reason given"}`, plan, stages);
    }
    // No --no-verify: the repository's hooks run as they would for the person.
    const c = run("git", top, ["commit", "-m", opts.message!]);
    if (!c.ok) throw new ShipRefused(`git commit failed: ${line(c.err || c.out) || "no reason given"}`, plan, stages);
    ran.push("commit");
    stages.commit = "done";
    head = line(run("git", top, ["rev-parse", "HEAD"]).out);
    commit = head;
    // What the commit holds must be what the preview showed, and the tree must be as the commit left it.
    const changed = (plan.head ? run("git", top, ["diff", "--name-only", "-z", "--no-renames", plan.head, head]) : run("git", top, ["ls-tree", "-r", "-z", "--name-only", head])).out.split("\0").filter(Boolean);
    const extra = changed.some((p) => !paths.includes(p));
    const held = hashStamps(commitStamps(top, run, head, paths)) !== plan.content;
    const after = worktreeStamps(top, run, paths);
    const moved = paths.some((p) => before.get(p) !== after.get(p)) || (plan.owned && treeChanges(top, run).length > 0);
    if (extra || held || moved) {
      const now = shipPlan(ctx, run, { ...opts, rename: undefined });
      throw new ShipRefused(`a commit hook changed files after the preview; the commit ${head.slice(0, 7)} stays, nothing was pushed — look at the plan again`, now, now.stages);
    }
  }
  if (todo(stages.push)) {
    // Exactly the one shown refspec: config never adds tags (push.followTags) or submodule pushes.
    const p = run("git", top, ["push", "--no-follow-tags", "--no-recurse-submodules", plan.pushUrl!, `${head}:${plan.ref}`]);
    if (!p.ok) {
      // Lost answer: the remote says whether it arrived.
      const there = remoteSha(top, run, plan.pushUrl!, plan.ref!);
      if (there !== head) {
        stages.push = there === null ? "unknown" : "not done";
        const after = there === null ? "; whether it arrived could not be read — ship again to look it up" : "";
        throw new ShipRefused(`git push failed: ${line(p.err) || "no reason given"}${after}`, undefined, stages);
      }
    } else ran.push("push");
    stages.push = "done";
    if (plan.ref!.startsWith("refs/heads/")) run("git", top, ["update-ref", `refs/remotes/${plan.remote}/${short(plan.ref!)}`, head!]);
    if (plan.setsUpstream) {
      run("git", top, ["config", `branch.${branch}.remote`, plan.remote]);
      run("git", top, ["config", `branch.${branch}.merge`, plan.ref!]);
    }
  }
  let url = plan.existing?.url ?? null;
  if (todo(stages.pr)) {
    const pr = run("gh", top, ["pr", "create", "--repo", plan.repo!, "--head", plan.prHead!, "--base", plan.base!, "--title", plan.title, ...(opts.body?.trim() ? ["--body", opts.body] : ["--fill"])]);
    if (pr.ok) {
      ran.push("pr");
      url = urlIn(pr.out) ?? pr.out.trim();
    } else {
      // Lost answer: the PRs for the head say whether it was opened.
      const listed = openPr(top, run, plan.repo!, short(plan.ref!));
      const found = listed || urlIn(`${pr.err}\n${pr.out}`) || null;
      if (!found) {
        stages.pr = listed === undefined ? "unknown" : "not done";
        const after = listed === undefined ? "; whether it was opened could not be read — ship again to look it up" : "";
        throw new ShipRefused(`gh pr create failed: ${line(pr.err) || "no reason given"}${after}`, undefined, stages);
      }
      url = found;
    }
    stages.pr = "done";
  }
  return { stages, url, commit, plan, ran };
}

/** The owner's ask in a few words: the effects by kind, and the floor's verdict. */
function laterSummary(p: ShipPlan): string {
  const n = (k: LaterEffect["kind"]) => p.later.filter((e) => e.kind === k).length;
  const parts = [
    n("migration") && `${n("migration")} destroying migration step(s)`,
    n("infra") && `${n("infra")} destroyed infrastructure resource(s)`,
    n("deploy-tag") && `${n("deploy-tag")} tag(s)`,
    n("unreadable") && `${n("unreadable")} part(s) that could not be read`,
    p.floor.verdict !== "run" && `the push itself: ${p.floor.reason}`,
  ].filter(Boolean);
  return parts.join(", ");
}

const urlIn = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^https?:\/\//.test(l));

/** The open PR's URL for `head` in `repo`, null when there is none, undefined when the lookup failed. */
function openPr(top: string, run: PrRunner, repo: string, head: string): string | null | undefined {
  const list = run("gh", top, ["pr", "list", "--repo", repo, "--head", head, "--state", "open", "--json", "number,url", "--limit", "1"]);
  if (!list.ok) return undefined;
  try {
    const open = JSON.parse(list.out || "[]") as { url?: unknown }[];
    if (!Array.isArray(open)) return undefined;
    const u = open.find((p) => typeof p.url === "string")?.url;
    return typeof u === "string" ? u : null;
  } catch {
    return undefined;
  }
}

/** Repository-supplied text (file and branch names, messages, git's own output) as it may reach a terminal: control, bidi and line characters shown as `\\uXXXX`. */
const terminalSafe = (s: string) => printable(s, Number.MAX_SAFE_INTEGER);

/** The plan, in words; every line terminal-safe. */
export function shipPreview(p: ShipPlan): string[] {
  return planLines(p).map(terminalSafe);
}

function planLines(p: ShipPlan): string[] {
  const out: string[] = [];
  const n = p.files.length;
  const names = p.files
    .slice(0, 8)
    .map((f) => f.path)
    .join(", ");
  const more = n > 8 ? `, and ${n - 8} more` : "";
  if (todo(p.stages.commit)) {
    out.push(p.owned ? `Would commit every changed and new file in this tree (${n}): ${names}${more}.` : `Would commit only the staged set (${n} ${n === 1 ? "file" : "files"}: ${names}${more}) — ${p.reason}.`);
    out.push(p.message?.trim() ? `Message: "${line(p.message)}".` : "Needs a commit message: pass --message.");
  } else out.push(p.owned || !p.reason ? "Nothing left to commit." : `Nothing staged to commit — ${p.reason}.`);
  if (p.left) out.push(`${p.left} other changed ${p.left === 1 ? "file stays" : "files stay"} out of it.`);
  if (p.rename) out.push(`Renames ${p.rename.from} to ${p.rename.to} before the push.`);
  if (todo(p.stages.push)) {
    out.push(`Would push ${p.rename?.to ?? p.branch} to ${p.remote} (${p.pushUrl}) as ${p.ref}${p.setsUpstream ? ", setting it as the upstream" : ""}${p.stages.push === "unknown" ? " (whether an earlier push arrived could not be read)" : ""}.`);
    if (p.floor.code !== "none") out.push(`Target: ${targetWords(p.floor.target)}.`);
  }
  else out.push(`${p.remote} already has ${p.head?.slice(0, 7)} as ${p.ref}.`);
  if (p.noPr) out.push("No PR (--no-pr).");
  else if (p.existing) out.push(`PR #${p.existing.number} is open: ${p.existing.url}.`);
  else out.push(`Would open a PR into ${p.repo} ${p.base}: "${p.title}".`);
  if (p.floor.verdict !== "run") out.push(`The push needs the owner (D4): ${printable(p.floor.reason)}.`);
  if (p.later.length) {
    out.push("What this push carries that changes later in production:");
    for (const e of p.later) {
      const lines = e.show;
      out.push(`  ${e.kind}${e.file ? ` in ${e.file}` : ""}: ${e.reason}${lines.length ? "" : "."}`, ...lines.map((l) => `    ${l}`));
    }
  }
  out.push(`Stages: commit ${p.stages.commit} · push ${p.stages.push} · PR ${p.stages.pr}.`);
  if (p.next !== "view" && p.next !== "nothing") {
    const q = (v: string | null) => shellQuote(v ?? "");
    const flags = [["branch", p.branch], ["head", p.head], ["remote", p.remote], ["ref", p.ref], ["push-url", p.pushUrl], ["repo", p.repo], ["content", p.content], ["base", p.base], ["stages", shipRuns(p.stages)], ...(p.effects ? ([["effects", p.effects]] as const) : [])] as const;
    out.push(`Run again with --yes to do it (add ${flags.map(([k, v]) => `--expect-${k} ${q(v)}`).join(" ")} to refuse if any of this changes).`);
  }
  return out;
}

/** Where the session started and who else works in its checkout, from the launch record, the transcript and the live sessions. */
export function shipContext(t: Target, others?: string[]): ShipContext {
  const rec = t.sessionId ? (findLaunch(launchFile(), t.provider, t.account, t.sessionId) ?? carriedLaunch(`${t.provider}/${t.account}/${t.sessionId}`, defaultCarryDeps())?.record ?? null) : null;
  const startCwd = rec?.cwd ?? (t.transcript ? readSessionHeader(t.transcript).cwd : null);
  return { cwd: t.cwd, startCwd, others: others ?? sharedWorktree(t, sessionsWithGit(20).map((x) => ({ key: x.key, toplevel: x.git?.toplevel ?? null, live: x.row.live }))) };
}

/** The plan for one session, for a reader that must not exit (the MCP read tier): throws instead of dying. */
export function shipPlanFor(key: string, opts: ShipOptions = {}, resolved?: Target | { error: string }): ShipPlan {
  const t = resolved ?? findTarget(key);
  if ("error" in t) throw new Error(t.error);
  const repositories = repositoriesOf(sessionCheckouts({ cwd: t.cwd, reach: sessionReach(t) }), (top) => gitFacts(top));
  return { ...shipPlan(shipContext(t), runPr, opts), repositories };
}

const SHIP_USAGE =
  "usage: agent-nexus ship <session> [--repo TOPLEVEL | --repos TOPLEVELS [--expect-set HASH]] [--message M] [--rename B] [--no-pr] [--base B] [--title T] [--body TEXT] [--yes] [--json] [--expect-branch B --expect-head SHA --expect-remote R --expect-ref REF --expect-push-url URL --expect-repo OWNER/NAME --expect-content HASH --expect-base B --expect-stages commit,push,pr --expect-effects HASH]";

export function cmdShip(arg: string | undefined, flags: Record<string, string | boolean>): void {
  if (!arg) die(SHIP_USAGE);
  const found = target(arg);
  // `--repos`: a set over several reached checkouts, one confirmation for all (4.3).
  if (flags.repos !== undefined) return cmdShipSet(found, flags);
  // `--repo`: one of the checkouts the session reaches, refused before any git runs on anything else (4.1).
  const reached = scopeOrRefuse(found, repoFlag(flags, SHIP_USAGE), !!flags.json);
  if (!reached) return;
  const ctx = shipContext(reached.folder ? { ...found, cwd: reached.folder } : found);
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const opts: ShipOptions = { message: str("message"), rename: str("rename"), noPr: !!flags["no-pr"], base: str("base"), title: str("title"), body: str("body") };
  const expect: Partial<ShipConfirmed> = { branch: str("expect-branch"), head: str("expect-head"), remote: str("expect-remote"), ref: str("expect-ref"), pushUrl: str("expect-push-url"), repo: str("expect-repo"), content: str("expect-content"), base: str("expect-base"), stages: str("expect-stages"), effects: str("expect-effects") };
  const json = !!flags.json;
  if (!flags.yes) {
    const p = shipPlan(ctx, runPr, opts);
    if (json) return void console.log(JSON.stringify({ ...p, repositories: reached.repositories() }));
    if (p.problem) die(terminalSafe(`${p.problem.message}. Fix: ${p.problem.fix}`));
    return void console.log(shipPreview(p).join("\n"));
  }
  try {
    const r = ship(ctx, runPr, { ...opts, expect, by: shipProvenance() });
    const done = r.ran.length === 0 ? (r.url ? `Nothing left to do; the PR is ${r.url}` : "Nothing left to do") : `Did ${r.ran.join(", ")}${r.url ? `: ${r.url}` : ""}`;
    console.log(json ? JSON.stringify({ ok: true, stages: r.stages, ran: r.ran, commit: r.commit, url: r.url, done }) : terminalSafe(done));
  } catch (err) {
    if (!(err instanceof ShipRefused)) throw err;
    if (json) {
      console.log(JSON.stringify({ ok: false, error: err.message, ...(err.stages ? { stages: err.stages } : {}), ...(err.url ? { url: err.url } : {}), ...(err.plan ? { plan: err.plan } : {}) }));
      process.exitCode = 2;
      return;
    }
    if (err.plan && /commit hook|later in production|needs the owner|push carries/.test(err.message)) console.error(shipPreview(err.plan).join("\n"));
    die(terminalSafe(err.message));
  }
}
