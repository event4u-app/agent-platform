import { usage } from "../errors.js";
import { listSettings, setSetting, settingRow } from "../settings.js";
import type { Ctx } from "./context.js";

const line = (r: { key: string; value: string; source: string }): string => `${r.key.padEnd(16)} ${r.value.padEnd(8)} (${r.source})\n`;

/**
 * settings: every global default; settings get <key>; settings set <key>
 * <value>; settings unset <key>. A running environment keeps what it resolved.
 */
export async function settingsCommand(c: Ctx): Promise<number> {
  const [, verb, key, value] = c.a.positional;
  if (verb === undefined) {
    const rows = listSettings(c.env);
    return c.emit({ settings: rows }, `${rows.map(line).join("")}a change reaches environments started afterwards; running ones keep what they resolved\n`);
  }
  if (verb === "get" && key !== undefined && value === undefined) {
    const r = settingRow(c.env, key);
    return c.emit({ setting: r }, `${r.value}\n`);
  }
  if (verb === "set" && key !== undefined && value !== undefined) {
    const r = await setSetting(c.env, key, value, c.deps.caller, c.deps.guard);
    return c.emit({ setting: r }, `${r.key} = ${r.value}; environments started from now on use it, running ones keep theirs\n`);
  }
  if (verb === "unset" && key !== undefined && value === undefined) {
    const r = await setSetting(c.env, key, null, c.deps.caller, c.deps.guard);
    return c.emit({ setting: r }, `${r.key} is back to its built-in value ${r.value}\n`);
  }
  throw usage("usage: agent-environment settings [get <key> | set <key> <value> | unset <key>]");
}
