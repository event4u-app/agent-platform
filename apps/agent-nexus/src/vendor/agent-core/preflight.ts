// Generated from packages/agent-core by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * Resume preflight (spec §8.4; road-to-agent-switch-v3-central Phase 4): before
 * an old session is resumed, check what changed since — folder, branch, commit,
 * the main checkout, the account — and suggest where to resume so the user's
 * open changes stay untouched. Every option ends in the exact command it runs.
 * Pure: the host probes git and passes its path rules (Agent Nexus: src/resume.ts).
 */

export type How = "continue" | "fork" | "account" | "brief";
export type Target = "same_cwd" | "worktree" | "new_worktree";

/** Which check a line is, stable across wording, so a host can say it in its own language. */
export type CheckId =
  | "folder.exists"
  | "folder.gone"
  | "branch.exists"
  | "branch.goneReachable"
  | "branch.goneLost"
  | "tree.cleanWorktree"
  | "tree.cleanMain"
  | "tree.dirtyWorktree"
  | "tree.dirtyMain"
  | "account.notSignedIn"
  | "account.ready"
  | "account.readyPct";

export interface Check {
  ok: boolean;
  /** One line, in English; `id` and `params` are what a host translates from. */
  text: string;
  id: CheckId;
  /** The values the line names (`cwd`, `branch`, `account`, `pct`). */
  params?: Record<string, string | number>;
}

export interface Preflight {
  checks: Check[];
  target: Target;
  /** The suggestion in words. */
  suggestion: string;
  /** Where the session will run. */
  cwd: string | null;
  /** The commands, in order. */
  commands: string[][];
}

export interface PreflightInput {
  sessionId: string;
  account: string;
  /** The folder the session last worked in. */
  cwd: string | null;
  branch: string | null;
  headSha: string | null;
  /** Was that folder a linked worktree? */
  worktree: boolean;
  how: How;
  toAccount?: string;
  /** Where `handoff extract` writes this session's brief (src/handoff.ts `writeBrief`). */
  briefPath: string;
  /** Account readiness, from the caller: signed in and how full its tightest window is. */
  account_ready: { signedIn: boolean; tightestPct: number | null };
}

export interface GitProbe {
  exists(dir: string): boolean;
  branchExists(dir: string, branch: string): boolean;
  commitReachable(dir: string, sha: string): boolean;
  dirty(dir: string): boolean;
}

/** How the host spells paths (Agent Nexus passes node:path, so a Windows path is joined the Windows way). */
export interface PathOps {
  join(...parts: string[]): string;
  dirname(p: string): string;
  basename(p: string): string;
}

/** Pure given the probe and the path rules: what to check, what to suggest, which commands run. */
export function preflight(i: PreflightInput, git: GitProbe, paths: PathOps): Preflight {
  const checks: Check[] = [];
  const cwd = i.cwd;
  const folder = !!cwd && git.exists(cwd);
  checks.push({ ok: folder, text: folder ? `Folder ${cwd} exists` : `Folder ${cwd ?? "(unknown)"} is gone`, id: folder ? "folder.exists" : "folder.gone", params: { cwd: cwd ?? "" } });
  let target: Target = "same_cwd";
  let base = cwd;
  let branchOk = true;
  let commitOk = true;
  let dirty = false;
  if (folder && i.branch) {
    branchOk = git.branchExists(cwd!, i.branch);
    commitOk = !i.headSha || git.commitReachable(cwd!, i.headSha);
    const bp = { branch: i.branch };
    checks.push(branchOk
      ? { ok: true, text: `Branch ${i.branch} still exists`, id: "branch.exists", params: bp }
      : { ok: commitOk, text: commitOk ? `Branch ${i.branch} is gone, its commit is still reachable` : `Branch ${i.branch} is gone and so is its commit`, id: commitOk ? "branch.goneReachable" : "branch.goneLost", params: bp });
    dirty = git.dirty(cwd!);
    const tree = i.worktree ? "Worktree" : "Main";
    checks.push({ ok: !dirty, text: dirty ? `${i.worktree ? "The worktree" : "The main checkout"} has changes that are not committed` : `${i.worktree ? "The worktree" : "The main checkout"} is clean`, id: `tree.${dirty ? "dirty" : "clean"}${tree}` });
  }
  const acct = i.how === "account" ? (i.toAccount ?? i.account) : i.account;
  const ready = i.account_ready.signedIn && (i.account_ready.tightestPct === null || i.account_ready.tightestPct < 100);
  const pct = i.account_ready.tightestPct;
  checks.push({
    ok: ready,
    text: !i.account_ready.signedIn ? `Account ${acct} is not signed in` : `Account ${acct} ready${pct !== null ? ` (${pct}% of its tightest window used)` : ""}`,
    id: !i.account_ready.signedIn ? "account.notSignedIn" : pct !== null ? "account.readyPct" : "account.ready",
    params: i.account_ready.signedIn && pct !== null ? { account: acct, pct } : { account: acct },
  });

  let suggestion = "Resume where it ran.";
  const commands: string[][] = [];
  // A session's own tree keeps its changes: they are its work, so it resumes there and no second tree is made (ADR-012 6).
  // Another account is a takeover, which takes no folder: a tree made for it would stay unused when the takeover is refused.
  if (folder && i.how !== "account" && !i.worktree && i.headSha && commitOk && (!branchOk || dirty)) {
    target = "new_worktree";
    base = paths.join(paths.dirname(cwd!), `${paths.basename(cwd!)}-resume-${i.sessionId.slice(0, 8)}`);
    suggestion = "A new worktree at the session's last commit, so your open changes stay untouched.";
    commands.push(["git", "-C", cwd!, "worktree", "add", "--detach", base, i.headSha]);
  } else if (folder && i.worktree) {
    target = "worktree";
    suggestion = "Resume in its worktree.";
  } else if (!folder) {
    suggestion = "The folder is gone: resume as a new session with a brief, or restore the folder first.";
  }
  const run = (account: string, args: string[]) => ["agent-nexus", "run", account, ...(base ? ["--cwd", base] : []), "--", ...args];
  if (i.how === "continue") commands.push(run(i.account, ["--resume", i.sessionId]));
  if (i.how === "fork") commands.push(run(i.account, ["--resume", i.sessionId, "--fork-session"]));
  if (i.how === "account") commands.push(["agent-nexus", "takeover", i.sessionId, "--to", acct]);
  if (i.how === "brief") {
    commands.push(["agent-nexus", "handoff", "extract", i.sessionId, "--from", i.account, "--to", "claude"], ["agent-nexus", "handoff", "seed", "--to", acct, "--brief", i.briefPath]);
  }
  return { checks, target, suggestion, cwd: base, commands };
}

/** How a Codex session resumes: `codex resume <id>` on its own account, in the
 *  folder it ran in. There is no fork, account move or brief here — a move to
 *  another account is `takeover --provider codex`. Pure. */
export function codexResumeCommand(account: string, sessionId: string, cwd: string | null): string[] {
  return ["agent-nexus", "run", "--provider", "codex", account, ...(cwd ? ["--cwd", cwd] : []), "--", "resume", sessionId];
}

/** A command as one copyable line, quoting what needs it. Pure. */
export function shellLine(argv: readonly string[]): string {
  return argv.map((a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`)).join(" ");
}
