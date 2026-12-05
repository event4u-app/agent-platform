/**
 * `agent-nexus ship <session> [--message M] [--rename B] [--no-pr] [--base B] [--title T] [--body TEXT]
 * [--yes --expect-branch B --expect-head SHA --expect-remote R --expect-ref REF --expect-push-url URL
 * --expect-repo OWNER/NAME --expect-content HASH --expect-base B --expect-stages commit,push,pr] [--json]` — commit, push and open the PR in one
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
 * A lost answer is looked up, never repeated: after a failed push the remote ref is read, after a failed
 * `gh pr create` the PRs for the head; each stage is reported `done`, `not done` or `unknown`, and the
 * next run starts at the first stage not done. A stage still `unknown` (the lookup fails again) is not
 * run again until it can be read. Every git and gh argument is passed as argv.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { findLaunch } from "../launches.js";
import { die } from "../profiles.js";
import { readSessionHeader } from "../sessions.js";
import { findTarget, target, type Target } from "./bridge.js";
import { sharedWorktree } from "./diff.js";
import { launchFile } from "./launches.js";
import { prPlan, runPr, type PrConfirmed, type PrRunner } from "./pr-create.js";
import { sessionsWithGit } from "./pr.js";
import { fetched } from "../provenance.js";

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
}

export interface ShipOptions {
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

/** Each path in the working tree as git would commit it: `file:<mode>:<blob>` (clean filters applied), `link:<blob>`, `gone`. */
function worktreeStamps(top: string, run: PrRunner, paths: readonly string[]): Map<string, string> {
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
    const r = run("git", top, ["hash-object", "--", ...files]);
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
  };
}

/** What `ship` would do for the session in `ctx`, and where each stage stands. Changes nothing. */
export function shipPlan(ctx: ShipContext, run: PrRunner = runPr, opts: ShipOptions = {}): ShipPlan {
  const t = run("git", ctx.cwd, ["rev-parse", "--show-toplevel"]);
  if (!t.ok || !line(t.out)) return emptyPlan({ message: "the session does not work in a git repository", fix: "ship works in a git checkout" }, opts);
  const top = line(t.out);
  const own = ownership(ctx, top, run);
  const set = own.owned ? { files: treeChanges(top, run), left: 0 } : stagedChanges(top, run);
  const paths = set.files.map((f) => f.path);
  const content = hashStamps(own.owned ? worktreeStamps(top, run, paths) : indexStamps(top, run, paths));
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
  };
}

const LABELS: Record<keyof ShipConfirmed, string> = { branch: "the branch", head: "HEAD", remote: "the remote", ref: "the destination", pushUrl: "the push URL", repo: "the PR repository", content: "the changes", base: "the base", stages: "the stages" };

/** Check what was confirmed against the plan now, then do each stage not done yet: commit (hooks run), push, PR. */
export function ship(
  ctx: ShipContext,
  run: PrRunner = runPr,
  opts: ShipOptions & { expect?: Partial<ShipConfirmed> } = {},
): { stages: ShipStages; url: string | null; commit: string | null; plan: ShipPlan; ran: ("commit" | "push" | "pr")[] } {
  const plan = shipPlan(ctx, run, opts);
  const now: Record<keyof ShipConfirmed, string | null> = { branch: plan.branch, head: plan.head, remote: plan.remote, ref: plan.ref, pushUrl: plan.pushUrl, repo: plan.repo, content: plan.content, base: plan.base, stages: shipRuns(plan.stages) };
  for (const k of ["branch", "head", "remote", "ref", "pushUrl", "repo", "content", "base", "stages"] as const) {
    const was = opts.expect?.[k];
    if (was === undefined || was === now[k]) continue;
    const show = (v: string | null) => (k === "head" && v ? v.slice(0, 7) : v || "none");
    throw new ShipRefused(`${LABELS[k]} changed since the preview: was ${show(was)}, now ${show(now[k])} — look at Ship again`, plan, plan.stages);
  }
  if (plan.problem) throw new ShipRefused(`${plan.problem.message} — ${plan.problem.fix}`, plan, plan.stages, plan.existing?.url);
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

/** The plan, in words. */
export function shipPreview(p: ShipPlan): string[] {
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
  if (todo(p.stages.push)) out.push(`Would push ${p.rename?.to ?? p.branch} to ${p.remote} (${p.pushUrl}) as ${p.ref}${p.setsUpstream ? ", setting it as the upstream" : ""}${p.stages.push === "unknown" ? " (whether an earlier push arrived could not be read)" : ""}.`);
  else out.push(`${p.remote} already has ${p.head?.slice(0, 7)} as ${p.ref}.`);
  if (p.noPr) out.push("No PR (--no-pr).");
  else if (p.existing) out.push(`PR #${p.existing.number} is open: ${p.existing.url}.`);
  else out.push(`Would open a PR into ${p.repo} ${p.base}: "${p.title}".`);
  out.push(`Stages: commit ${p.stages.commit} · push ${p.stages.push} · PR ${p.stages.pr}.`);
  if (p.next !== "view" && p.next !== "nothing") {
    const q = (v: string | null) => shellQuote(v ?? "");
    const flags = [["branch", p.branch], ["head", p.head], ["remote", p.remote], ["ref", p.ref], ["push-url", p.pushUrl], ["repo", p.repo], ["content", p.content], ["base", p.base], ["stages", shipRuns(p.stages)]] as const;
    out.push(`Run again with --yes to do it (add ${flags.map(([k, v]) => `--expect-${k} ${q(v)}`).join(" ")} to refuse if any of this changes).`);
  }
  return out;
}

/** Where the session started and who else works in its checkout, from the launch record, the transcript and the live sessions. */
export function shipContext(t: Target, others?: string[]): ShipContext {
  const rec = t.sessionId ? findLaunch(launchFile(), t.provider, t.account, t.sessionId) : null;
  const startCwd = rec?.cwd ?? (t.transcript ? readSessionHeader(t.transcript).cwd : null);
  return { cwd: t.cwd, startCwd, others: others ?? sharedWorktree(t, sessionsWithGit(20).map((x) => ({ key: x.key, toplevel: x.git?.toplevel ?? null, live: x.row.live }))) };
}

/** The plan for one session, for a reader that must not exit (the MCP read tier): throws instead of dying. */
export function shipPlanFor(key: string, opts: ShipOptions = {}): ShipPlan {
  const t = findTarget(key);
  if ("error" in t) throw new Error(t.error);
  return shipPlan(shipContext(t), runPr, opts);
}

export function cmdShip(arg: string | undefined, flags: Record<string, string | boolean>): void {
  if (!arg)
    die(
      "usage: agent-nexus ship <session> [--message M] [--rename B] [--no-pr] [--base B] [--title T] [--body TEXT] [--yes] [--json] [--expect-branch B --expect-head SHA --expect-remote R --expect-ref REF --expect-push-url URL --expect-repo OWNER/NAME --expect-content HASH --expect-base B --expect-stages commit,push,pr]",
    );
  const ctx = shipContext(target(arg));
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const opts: ShipOptions = { message: str("message"), rename: str("rename"), noPr: !!flags["no-pr"], base: str("base"), title: str("title"), body: str("body") };
  const expect: Partial<ShipConfirmed> = { branch: str("expect-branch"), head: str("expect-head"), remote: str("expect-remote"), ref: str("expect-ref"), pushUrl: str("expect-push-url"), repo: str("expect-repo"), content: str("expect-content"), base: str("expect-base"), stages: str("expect-stages") };
  const json = !!flags.json;
  if (!flags.yes) {
    const p = shipPlan(ctx, runPr, opts);
    if (json) return void console.log(JSON.stringify(p));
    if (p.problem) die(`${p.problem.message}. Fix: ${p.problem.fix}`);
    return void console.log(shipPreview(p).join("\n"));
  }
  try {
    const r = ship(ctx, runPr, { ...opts, expect });
    const done = r.ran.length === 0 ? (r.url ? `Nothing left to do; the PR is ${r.url}` : "Nothing left to do") : `Did ${r.ran.join(", ")}${r.url ? `: ${r.url}` : ""}`;
    console.log(json ? JSON.stringify({ ok: true, stages: r.stages, ran: r.ran, commit: r.commit, url: r.url, done }) : done);
  } catch (err) {
    if (!(err instanceof ShipRefused)) throw err;
    if (json) {
      console.log(JSON.stringify({ ok: false, error: err.message, ...(err.stages ? { stages: err.stages } : {}), ...(err.url ? { url: err.url } : {}), ...(err.plan ? { plan: err.plan } : {}) }));
      process.exitCode = 2;
      return;
    }
    if (err.plan && /commit hook/.test(err.message)) console.error(shipPreview(err.plan).join("\n"));
    die(err.message);
  }
}
