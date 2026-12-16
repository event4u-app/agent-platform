/**
 * Which comparison modes a swarm may offer (road-to-a-swarm-judged-by-its-work
 * 4.1). A mode is a command of agent-config (`/council:default`, `/arena`,
 * `/panel:review`) that the evaluating session runs, so it exists only where
 * that session's profile has the command file: in the profile's config folder,
 * where agent-config projects its commands. Nothing is `enforced` yet.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { profileDir } from "./profiles.js";
import type { ProviderId } from "./providers.js";
import type { EvaluationMode } from "./swarms.js";

export const EVALUATION_MODES: readonly EvaluationMode[] = ["council", "arena", "panel"];

/** The command file each mode needs, relative to the profile's config folder. */
export const MODE_FILES: Record<EvaluationMode, string> = {
  council: "commands/council/default.md",
  arena: "commands/arena.md",
  panel: "commands/panel/review.md",
};

export type ModeStatus = "enforced" | "advisory" | "unavailable";

/**
 * Why a mode is unavailable, as data (review 9): the GUI builds the sentence in
 * the person's language from it; `modeReasons` keeps the English for older
 * readers. `account` and `file` are identifiers, never translated.
 */
export type ModeMissing =
  | { code: "no-account"; tool: ProviderId }
  | { code: "missing-file" | "not-findable"; tool: ProviderId; account: string; file: string };

/** The probe of one profile: a status per mode, and why for each one that is unavailable. */
export interface ModeCheck {
  tool: ProviderId;
  account: string | null;
  modes: Record<EvaluationMode, ModeStatus>;
  modeReasons: Partial<Record<EvaluationMode, string>>;
  modeMissing: Partial<Record<EvaluationMode, ModeMissing>>;
}

/** A regular file, a symlink to one included; a folder of that name is no command. */
function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** What the evaluating session would run on: the tool and account `swarm evaluate` starts. */
export interface EvaluatingProfile {
  tool: ProviderId;
  account: string | null;
}

type Resolver = (tool: ProviderId, plain: boolean, cwd: string) => { name: string | null };

/**
 * The profile `swarm evaluate` starts its session on: `--provider` when given,
 * else Claude when an account resolves for the folder, else Codex. One choice,
 * used by the probe and by the start.
 */
export function evaluatingProfile(folder: string, provider: unknown, resolve: Resolver): EvaluatingProfile {
  const tool: ProviderId = provider === "codex" || provider === "claude" ? provider : resolve("claude", false, folder).name ? "claude" : "codex";
  return { tool, account: resolve(tool, false, folder).name };
}

/** Whether the judge's family also ran as a member (swarm 4.5): `competed` when a started member's tool is the judge's. */
export type JudgeFamily = "outside" | "competed";

/** The families a judge can come from; only these can be held read-only (src/host/tmux-host.ts). */
const JUDGE_TOOLS: readonly ProviderId[] = ["claude", "codex"];

/**
 * The profile `swarm evaluate` starts its judge on (swarm 4.5): `--provider`
 * when given; else a family no started member uses, when an account resolves
 * for it and its probe offers the mode (`offers`), so the judge is not a
 * contestant where that is avoidable; else {@link evaluatingProfile}. Pure over
 * its arguments.
 */
export function judgingProfile(folder: string, provider: unknown, resolve: Resolver, startedTools: readonly string[], offers: (tool: ProviderId, account: string) => boolean): EvaluatingProfile & { family: JudgeFamily } {
  const family = (tool: ProviderId): JudgeFamily => (startedTools.includes(tool) ? "competed" : "outside");
  if (provider !== "codex" && provider !== "claude") {
    for (const tool of JUDGE_TOOLS) {
      if (startedTools.includes(tool)) continue;
      const account = resolve(tool, false, folder).name;
      if (account && offers(tool, account)) return { tool, account, family: "outside" };
    }
  }
  const p = evaluatingProfile(folder, provider, resolve);
  return { ...p, family: family(p.tool) };
}

/** The started members cover both judge families (swarm 4.5): no judge could have come from outside. */
export function everyFamilyCompeted(startedTools: readonly string[]): boolean {
  return JUDGE_TOOLS.every((t) => startedTools.includes(t));
}

/**
 * Which modes the profile can run. A found command keeps `advisory`; a missing
 * one is `unavailable`, naming the file and the profile. Never throws: a name
 * that is no profile name is a profile with nothing in it.
 */
export function probeModes(tool: ProviderId, account: string | null, exists: (file: string) => boolean = isFile): ModeCheck {
  const modes = { council: "advisory", arena: "advisory", panel: "advisory" } as Record<EvaluationMode, ModeStatus>;
  const modeReasons: Partial<Record<EvaluationMode, string>> = {};
  const modeMissing: Partial<Record<EvaluationMode, ModeMissing>> = {};
  let config: string | null = null;
  // profileDir ends the process on a name that is no profile name; here that is a profile with nothing in it.
  if (account && /^[A-Za-z0-9_-]+$/.test(account)) config = path.join(profileDir(tool, account), "config");
  for (const mode of EVALUATION_MODES) {
    const file = MODE_FILES[mode];
    if (!account) {
      modes[mode] = "unavailable";
      modeReasons[mode] = `no ${tool} account to run the comparison on`;
      modeMissing[mode] = { code: "no-account", tool };
    } else if (!config || !exists(path.join(config, ...file.split("/")))) {
      modes[mode] = "unavailable";
      modeReasons[mode] = tool === "codex" ? `the codex profile ${account} has no ${file} command Agent Nexus can find` : `the ${tool} profile ${account} has no ${file}`;
      modeMissing[mode] = { code: tool === "codex" ? "not-findable" : "missing-file", tool, account, file };
    }
  }
  return { tool, account, modes, modeReasons, modeMissing };
}
