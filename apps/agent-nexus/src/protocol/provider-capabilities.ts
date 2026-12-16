/**
 * What a provider can do, as one flat record: each question the GUI used to
 * answer by comparing provider names is a key that is true or false.
 *
 * A sibling of the engine's `CAPABILITIES` map (1.2), not part of it: that map
 * names the contracts an engine serves, this one what a provider's sessions and
 * accounts support. Read the same way — a key a reader does not know is dropped,
 * a key it misses reads false, so a view shows a control only on a stated `true`.
 *
 * Pure (no node imports): the GUI reads the same keys and, for a CLI from
 * before the record, the same table.
 */

export const PROVIDER_CAPABILITY_KEYS = [
  /** A usage/quota readout exists (limits, auto-switch, near-limit). */
  "usage",
  /** A running session is seen on disk (`<config>/sessions/<pid>.json`). */
  "liveSessions",
  /** A session opens as a chat in the app (a bridge drives it). */
  "chat",
  /** A running session's account changes in place (`rebind`); without it, switching is a move. */
  "switchLive",
  /** A session can be moved or handed off to another account. */
  "move",
  /** A session in the user's terminal can be taken over into a hosted window (`host adopt`). */
  "takeover",
  /** The model is picked when a session starts. */
  "models",
  /** The app signs the account in and out. */
  "signIn",
  /** The browser a sign-in opens in can be chosen. */
  "browserChoice",
  /** The terminal a session runs in is named and can be brought up. */
  "terminalFocus",
  /** A session's transcript can be previewed and summarised. */
  "preview",
  /** A trashed session comes back without a trash handle. */
  "trashUndo",
  /** The plan's free usage reset can be checked. */
  "freeReset",
  /** An account can carry an agent-config root and share its settings. */
  "agentConfig",
  /** Remote control can be turned on per account. */
  "remoteControl",
  /** The prompt cache's warm/cold state is reported. */
  "promptCache",
  /** Protection can hold the host's waits. */
  "hostWaits",
  /** Deliberation runs on its sessions. */
  "deliberation",
  /** The plain `<cli>` start uses a chosen account. */
  "plainStart",
  /** A second model can advise the main one at start (Claude Code's `--advisor <model>`). */
  "advisor",
  /** A hosted session's running turn stops on a key its window names ("esc to interrupt": `host interrupt`). */
  "interrupt",
  /** A start can reach further folders (`--add-dir`): readable and writable, session id and hooks kept (0.2). */
  "addDir",
] as const;

export type ProviderCapability = (typeof PROVIDER_CAPABILITY_KEYS)[number];
export type ProviderCapabilities = Readonly<Record<ProviderCapability, boolean>>;

export const NO_PROVIDER_CAPABILITIES: ProviderCapabilities = Object.freeze(Object.fromEntries(PROVIDER_CAPABILITY_KEYS.map((k) => [k, false])) as Record<ProviderCapability, boolean>);

/** A record with exactly `on` true. Pure. */
export function providerCapabilities(on: readonly ProviderCapability[]): ProviderCapabilities {
  return Object.freeze(Object.fromEntries(PROVIDER_CAPABILITY_KEYS.map((k) => [k, on.includes(k)])) as Record<ProviderCapability, boolean>);
}

/** The built-in providers' records; `src/providers.ts` carries them. */
export const PROVIDER_CAPABILITIES = {
  claude: providerCapabilities([
    "usage", "liveSessions", "chat", "switchLive", "move", "takeover", "models", "signIn", "browserChoice", "terminalFocus",
    "preview", "freeReset", "agentConfig", "remoteControl", "promptCache", "hostWaits", "deliberation", "plainStart", "advisor", "interrupt", "addDir",
  ]),
  codex: providerCapabilities(["usage", "chat", "move", "takeover", "models", "signIn", "trashUndo", "plainStart", "interrupt"]),
  antigravity: providerCapabilities(["addDir"]),
} as const satisfies Record<string, ProviderCapabilities>;

/** A record as read from a readout: known keys only, `true` only when stated; null when it is not a record. Pure. */
export function parseProviderCapabilities(v: unknown): ProviderCapabilities | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  return providerCapabilities(PROVIDER_CAPABILITY_KEYS.filter((k) => o[k] === true));
}

/**
 * An ACP agent's record, from its `initialize` answer alone — it takes no name,
 * so two agents that answer alike read alike. An answer means the bridge can
 * drive it (`chat`); ACP v1 reports nothing that maps to the other keys, so they
 * stay false. null: not an initialize answer (no `protocolVersion`). Pure.
 */
export function capabilitiesFromAcpInitialize(init: unknown): ProviderCapabilities | null {
  if (!init || typeof init !== "object" || typeof (init as { protocolVersion?: unknown }).protocolVersion !== "number") return null;
  return providerCapabilities(["chat"]);
}
