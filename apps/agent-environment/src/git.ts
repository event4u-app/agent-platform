// The one place Agent Environment starts Git (environment-repository roadmap 2.1): never
// through a shell, never asking on a terminal, and only over the transports a committed
// remote may name, so a remote that slipped past the manifest check still cannot reach a
// remote helper.
import { spawnSync } from "node:child_process";

import { EnvironmentError, EXIT } from "./errors.js";
import { type Env, exists } from "./home.js";

export interface GitResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export const GIT_ALLOW_PROTOCOL = "https:http:ssh:git:file";

/** Runs `git <args>` in `cwd`. Git missing from PATH is exit 1; a Git error is the caller's to read. */
export function runGit(args: readonly string[], opts: { cwd: string; env: Env }): GitResult {
  if (!exists(opts.cwd)) throw new EnvironmentError(EXIT.findings, `${opts.cwd} does not exist; git was not started`);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.env)) if (v !== undefined) env[k] = v;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_ALLOW_PROTOCOL = GIT_ALLOW_PROTOCOL;
  const r = spawnSync("git", [...args], { cwd: opts.cwd, env, shell: false, encoding: "utf8", input: "", windowsHide: true });
  if (r.error) {
    if ((r.error as NodeJS.ErrnoException).code === "ENOENT") throw new EnvironmentError(EXIT.notFound, "git is not installed or not on PATH; setup needs it to clone and fetch members");
    throw new EnvironmentError(EXIT.findings, `git could not be started: ${r.error.message}`);
  }
  return { status: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** Hides what may be a credential in Git's output: the userinfo of a URL and every query string. */
export function maskCredentials(text: string): string {
  return text.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/\s@'"]+@/g, "$1<masked>@").replace(/\?[^\s'"]+/g, "?<masked>");
}

/** The first non-empty line of Git's error output, credentials masked, for a one-line reason. */
export function firstLine(text: string): string {
  return maskCredentials(
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "git failed without a message",
  );
}
