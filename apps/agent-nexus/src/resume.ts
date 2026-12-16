/**
 * Resume preflight (spec §8.4; road-to-agent-switch-v3-central Phase 4): before
 * an old session is resumed, check what changed since — folder, branch, commit,
 * the main checkout, the account — and suggest where to resume so the user's
 * open changes stay untouched. Every option ends in the exact command it runs.
 * The decision is the session core's (packages/agent-core, step 3.1, bundled as
 * src/vendor/agent-core); this file holds the real git probe and node:path.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { preflight as corePreflight, type GitProbe, type Preflight, type PreflightInput } from "./vendor/agent-core/index.js";

export { codexResumeCommand, shellLine, type Check, type GitProbe, type How, type Preflight, type PreflightInput, type Target } from "./vendor/agent-core/index.js";

/** Resume runs on request, not on a hot path: a busy Windows machine needs more than 1 s for a cold `git status`. */
const PROBE_TIMEOUT_MS = 5000;

export const realGit: GitProbe = {
  exists: (d) => fs.existsSync(d),
  branchExists: (d, b) => spawnSync("git", ["-C", d, "rev-parse", "--verify", "--quiet", `refs/heads/${b}`], { timeout: PROBE_TIMEOUT_MS }).status === 0,
  commitReachable: (d, sha) => spawnSync("git", ["-C", d, "cat-file", "-e", `${sha}^{commit}`], { timeout: PROBE_TIMEOUT_MS }).status === 0,
  // No answer is not "clean": resuming into unseen changes is the outcome this check exists to prevent.
  dirty: (d) => {
    const r = spawnSync("git", ["-C", d, "status", "--porcelain"], { encoding: "utf8", timeout: PROBE_TIMEOUT_MS, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    return r.status !== 0 || (r.stdout ?? "").trim().length > 0;
  },
};

/** Pure given the probe: what to check, what to suggest, which commands run. */
export function preflight(i: PreflightInput, git: GitProbe = realGit): Preflight {
  return corePreflight(i, git, path);
}
