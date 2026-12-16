/**
 * The MCP servers a Codex judge must not have (swarm 4.5, review H5). A server is
 * its own process and writes outside Codex's read-only sandbox, so a read-only
 * Codex start turns every configured one off with `-c mcp_servers.<name>.enabled=false`
 * (`-c 'mcp_servers={}'` merges and removes nothing; measured on codex-cli 0.172.0).
 * Servers come from `[mcp_servers.<name>]` tables in the account's `config.toml` and
 * a trusted project's `.codex/config.toml`. Anything naming a server that cannot be
 * read as a bare name fails closed: the start is refused, never run with it on.
 * Servers a Codex plugin or app brings are in neither file; the start turns plugins
 * and apps off as features instead (tmux-host.ts `readOnlyExtraArgs`).
 */

import * as fs from "node:fs";
import * as path from "node:path";

const BARE = /^[A-Za-z0-9_-]+$/;

/**
 * The server names a Codex `config.toml` configures, in order, each once. Throws
 * when a line names a server in a form this cannot read for sure (a quoted or
 * empty name, an array table, a bare `[mcp_servers]` table, a dotted or inline
 * `mcp_servers` key). Pure.
 */
export function codexMcpServers(toml: string): string[] {
  const names: string[] = [];
  let topLevel = true;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      topLevel = false;
      const header = /^\[\s*([^\]]*?)\s*\]\s*(?:#.*)?$/.exec(line);
      const body = header && !line.startsWith("[[") ? header[1]! : null;
      if (body === null) {
        if (/mcp_servers/.test(line)) throw new Error(`an MCP server entry cannot be read: ${line}`);
        continue;
      }
      const parts = body.split(".").map((p) => p.trim());
      const first = parts[0]!.replace(/^["']|["']$/g, "");
      if (first !== "mcp_servers") continue;
      // A quoted `"mcp_servers"` is the same table: refused like any name not read for sure.
      if (parts[0] !== "mcp_servers" || parts.length < 2 || !parts.slice(1).every((p) => BARE.test(p))) throw new Error(`an MCP server entry cannot be read: ${line}`);
      if (!names.includes(parts[1]!)) names.push(parts[1]!);
      continue;
    }
    // Before any table: a dotted or inline `mcp_servers` key configures servers too.
    if (topLevel && /^["']?mcp_servers["']?\s*[.=]/.test(line)) throw new Error(`an MCP server entry cannot be read: ${line}`);
  }
  return names;
}

/** One config file's servers; [] when there is none. Throws when it exists but cannot be read, or names a server unreadably. */
function serversIn(file: string): string[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`${file} cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}), so its MCP servers cannot be turned off`);
  }
  try {
    return codexMcpServers(text);
  } catch (err) {
    throw new Error(`${file}: ${(err as Error).message}`);
  }
}

/** The `-c mcp_servers.<name>.enabled=false` pairs for a read-only Codex start in `cwd` on the account at `configDir`; throws to refuse it. */
export function codexMcpOffArgs(configDir: string, cwd: string): string[] {
  const names = [...new Set([...serversIn(path.join(configDir, "config.toml")), ...serversIn(path.join(cwd, ".codex", "config.toml"))])];
  return names.flatMap((n) => ["-c", `mcp_servers.${n}.enabled=false`]);
}
