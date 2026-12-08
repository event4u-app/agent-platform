/**
 * The session a chat's agent runs as, `<provider>/<profile>/<sessionId>`. The Claude chat bridge
 * sets it on its own agent only (src/bridge/claude-bridge.ts): `claude -p` is not certain to list
 * itself in `<config>/sessions/`, so an MCP server the agent starts reads its session from here
 * (`whoami`, source "chat"). Kept apart from the bridge so the MCP server does not load it.
 */
export const CHAT_SESSION_ENV = "AGENT_NEXUS_CHAT_SESSION";

const PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** The key the variable names, or null when it is absent or not exactly three plain parts. Pure. */
export function chatSessionFromEnv(env: NodeJS.ProcessEnv): { account: string; session: string } | null {
  const v = env[CHAT_SESSION_ENV];
  if (!v) return null;
  const parts = v.split("/");
  if (parts.length !== 3 || !parts.every((p) => PART.test(p))) return null;
  return { account: `${parts[0]}/${parts[1]}`, session: v };
}
