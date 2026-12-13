// The one place Agent Environment starts Git (environment-repository roadmap 2.1): never
// through a shell, never asking on a terminal, and only over the transports a committed
// remote may name, so a remote that slipped past the manifest check still cannot reach a
// remote helper.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";

import { EnvError, EXIT } from "./errors.js";
import { type Env, exists } from "./home.js";
import { type ConfinedDir, inConfined } from "./vendor/app-support/plain-dir.js";

export interface GitResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Set when `guard` refused the call: git did not start. */
  readonly refused?: string;
}

export const GIT_ALLOW_PROTOCOL = "https:http:ssh:git:file";

/**
 * Runs `git <args>` in `cwd`, or with `held` held as the working directory (environment-repository 5.5c: started in
 * the checked folder, so a folder swapped for a link meanwhile redirects nothing; throws when `held` changed before it
 * was held). Git missing from PATH is exit 1; a Git error is the caller's to read.
 *
 * `ext` is never in the default list: it runs a command named by the URL. A push to a simulated machine
 * (road-to-environments-wherever-they-run 2.1) names its own `ext::` URL and adds it for that one call.
 */
export function runGit(
  args: readonly string[],
  opts: ({ cwd: string; env: Env } | { held: ConfinedDir; env: Env; guard?: () => string | null }) & { alsoProtocol?: "ext" },
): GitResult {
  if ("cwd" in opts && !exists(opts.cwd)) throw new EnvError(EXIT.failed, `${opts.cwd} does not exist; git was not started`);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.env)) if (v !== undefined) env[k] = v;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_ALLOW_PROTOCOL = opts.alsoProtocol ? `${GIT_ALLOW_PROTOCOL}:${opts.alsoProtocol}` : GIT_ALLOW_PROTOCOL;
  const spawn = (cwd?: string) => spawnSync("git", [...args], { ...(cwd === undefined ? {} : { cwd }), env, shell: false, encoding: "utf8", input: "", windowsHide: true });
  // `guard` runs in the same hold, right before git starts (environment-repository 5.5d): a reason refuses the call.
  let refused: string | null = null;
  const held = "held" in opts ? opts.held : null;
  const r =
    "cwd" in opts
      ? spawn(opts.cwd)
      : inConfined(opts.held, () => {
          refused = opts.guard?.() ?? null;
          // After the check the working directory must still be the held folder (a hold inside it came back to it).
          if (refused === null && opts.guard && held) {
            const here = fs.lstatSync(".", { bigint: true });
            if (here.dev !== held.dev || here.ino !== held.ino) refused = `${held.dir} changed before git started`;
          }
          return refused === null ? spawn() : null;
        });
  if (r === null) return { status: 1, stdout: "", stderr: refused ?? "", refused: refused ?? "" };
  if (r.error) {
    if ((r.error as NodeJS.ErrnoException).code === "ENOENT") throw new EnvError(EXIT.failed, "git is not installed or not on PATH; setup needs it to clone and fetch members");
    throw new EnvError(EXIT.failed, `git could not be started: ${r.error.message}`);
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
