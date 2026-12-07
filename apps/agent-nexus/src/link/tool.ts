/** One MCP tool as the product servers define it (docs/contracts/mcp.md). */

import type { Group, Tier } from "./door.js";

export type Json = Record<string, unknown>;

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  annotations: Json;
  /** The tool's row in the contract's tool register. */
  tier: Tier;
  group: Group;
  /** The lowest tier at which some call of it is allowed, when lower than `tier` (switch_decide: decline and snooze). */
  listTier?: Tier;
  /** The tier this call needs, when it depends on the arguments; defaults to `tier`. */
  callTier?: (args: Json) => Tier;
  call: (args: Json, client: string) => unknown;
}

// All four hints, always: an absent hint falls back to the MCP default (docs/contracts/mcp.md § Annotations).
export const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export const obj = (properties: Json = {}, required: string[] = []): Json => ({ type: "object", properties, required, additionalProperties: false });
export const str = (description: string, extra: Json = {}): Json => ({ type: "string", description, ...extra });
export const int = (description: string, minimum: number, maximum?: number): Json => ({ type: "integer", description, minimum, ...(maximum === undefined ? {} : { maximum }) });
