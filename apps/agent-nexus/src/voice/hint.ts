/**
 * The voice hint (3.10, OQ-V5): with the `hint` voice setting on, a session
 * started by voice gets one fixed sentence as an instruction, never as part of
 * the person's prompt, which reaches the agent byte for byte.
 *
 * `voice start` sets {@link VOICE_HINT_ENV} to "1" for its `run -p`, beside the
 * turn label `voice`; `run -p` turns that into Claude's `--append-system-prompt`
 * for a new session only. The flag carries no text: whoever sets it can only add
 * this sentence. Codex gets none: its only instruction override
 * (`-c developer_instructions=…`) replaces the account's own instructions from
 * its config.toml rather than adding to them.
 */
import type { TurnInput } from "../approvals.js";

export const VOICE_HINT = "The person speaks and listens: ask short questions and offer numbered options.";
export const VOICE_HINT_ENV = "AGENT_NEXUS_VOICE_HINT";
export const CODEX_NO_HINT = "Codex gets no voice hint: its only instruction override replaces the account's own instructions instead of adding to them";

/** The extra arguments `run -p` gives the tool for the hint; empty unless a voice start asked for it on a new Claude session. */
export function voiceHintArgs(provider: string, flag: string | undefined, input: TurnInput, resumed: boolean): string[] {
  if (flag !== "1" || input.mode !== "voice" || resumed || provider !== "claude") return [];
  return ["--append-system-prompt", VOICE_HINT];
}
