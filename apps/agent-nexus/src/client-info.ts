/**
 * How Agent Nexus names itself to a host it drives (the Codex app-server, an ACP
 * agent): the package's unscoped name and its version. A host may store or report
 * the name — Codex builds its user agent from name and version and keeps the name as
 * a thread's originator, an ACP agent may put it in its user agent — so it must never
 * be the other product's. Unscoped: a scope's slash would split the user agent's
 * product token (`agent-nexus/<codex version> … (agent-nexus; <version>)`).
 */

import { PACKAGE_NAME, currentVersion } from "./updates.js";

export const CLIENT_NAME = PACKAGE_NAME.replace(/^@[^/]+\//, "");

export function clientInfo(): { name: string; version: string } {
  return { name: CLIENT_NAME, version: currentVersion() };
}
