import * as os from "node:os";

import { pickId } from "../environment.js";
import { shareEnv, unshareEnv } from "../share.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";

/** The login name of whoever runs this; never an agent, since share refuses those first. */
function who(c: Ctx): string {
  const n = c.env.USER ?? c.env.USERNAME ?? c.env.LOGNAME;
  if (n) return n;
  try {
    return os.userInfo().username;
  } catch {
    return "unknown";
  }
}

export async function shareCommand(c: Ctx): Promise<number> {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const r = await shareEnv(c.env, c.deps, id, { forFlag: c.a.one.get("for"), iface: c.a.one.get("interface"), by: who(c) });
  const human = `${id} shared at ${r.url} until ${r.until}
  user      ${r.user}
  password  ${r.password}
  (shown once; a new share makes a new one, agent-environment unshare ${id} ends it)
  data      ${r.dataClass}${r.dataClassDeclared ? "" : " (derived: the manifest declares no data.class)"}
${r.notices.map((n) => `note: ${n}\n`).join("")}${r.warnings.map((w) => `warning: ${w}\n`).join("")}`;
  return c.emit({ ...r }, human);
}

export async function unshareCommand(c: Ctx): Promise<number> {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const r = await unshareEnv(c.env, c.deps, id);
  return c.emit({ ...r }, r.was ? `${id} is no longer shared; back on ${r.url}, its credential deleted\n` : `${id} was not shared; it listens on ${r.url}\n`);
}
