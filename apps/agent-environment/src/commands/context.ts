// What every command receives: its arguments, the process's I/O, the home's
// environment variables and the dependencies a test replaces.
import type { Args } from "../args.js";
import type { Deps } from "../environment.js";
import type { Env } from "../home.js";
import { splitTreeFlags } from "../trees.js";

export const CONTRACT = 1;

export interface Io {
  readonly env: Env;
  /** stdin and stdout are terminals (a person may be at them). */
  readonly tty: boolean;
  out(text: string): void;
  err(text: string): void;
}

export interface Ctx {
  a: Args;
  io: Io;
  env: Env;
  deps: Deps;
  json: boolean;
  /** AGENT_ENVIRONMENT_SHARE_CONFIRM as it was at start (already deleted from the environment); only --from-window reads it. */
  confirmToken?: string;
  /** One JSON answer (with --json) or the human text; returns exit 0. */
  emit(data: Record<string, unknown>, human: string): number;
}

/** --manifest and --tree as the environment functions take them. */
export function targetOptions(c: Ctx): { manifest?: string; tree: string | null; treeDirs: Record<string, string> } {
  const t = splitTreeFlags(c.a.many.get("tree") ?? []);
  return { manifest: c.a.one.get("manifest"), tree: t.name, treeDirs: t.dirs };
}
