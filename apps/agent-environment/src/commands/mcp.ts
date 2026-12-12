import { usage } from "../errors.js";
import { serveStdio } from "../mcp.js";
import type { Ctx } from "./context.js";

/** mcp serve [--read-only]: the MCP door (roadmap 5.1, 5.4). `run` is the CLI's main, handed in by cli.ts. */
export async function mcpCommand(c: Ctx, run: Parameters<typeof serveStdio>[0]["run"], version: string): Promise<number> {
  if (c.a.positional[1] !== "serve") throw usage("usage: agent-environment mcp serve [--read-only]");
  return serveStdio({ env: c.env, version, deps: c.deps, readOnly: c.a.flags.has("read-only"), run });
}
