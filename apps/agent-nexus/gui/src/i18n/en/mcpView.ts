/** English copy — `mcpView` namespace: the MCP view (v3/mcp.tsx, v3/adapter/McpHost.tsx). Keys are "mcpView.<name>"; `{param}` interpolates;
 *  plural sets use the suffixes _one / _other. */
export const mcpView = {
  "mcpView.loading": "Reading each account's configuration…",
  "mcpView.none": "No Claude or Codex account yet.",
  "mcpView.intro": "Read from each tool's own configuration. To add or change a server or plugin, edit that file or use the tool's own command (claude mcp add, codex mcp add) — Agent Nexus installs nothing.",
  "mcpView.reveal": "Reveal config",
  "mcpView.empty": "No MCP servers or plugins configured.",
  "mcpView.scope.user": "every project",
  "mcpView.plugin": "plugin",
  "mcpView.pluginOff": "plugin · off",
  "mcpView.readFailed": "Could not read the MCP configuration: {reason}",
} as const;
