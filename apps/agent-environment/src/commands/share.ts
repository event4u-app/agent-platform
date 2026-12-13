import * as os from "node:os";

import { pickId } from "../environment.js";
import { usage } from "../errors.js";
import { isAbsoluteTime, previewShare, type SharePreview, shareEnv, unshareEnv } from "../share.js";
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

/** The human text of a preview: the same facts the JSON answer names. */
export function previewText(v: SharePreview): string {
  const what = v.operation === "share" ? "share" : "lengthening of the share";
  return `${v.id}: preview of a ${what} (nothing was changed)
  data      ${v.dataClass}${v.dataClassDeclared ? "" : " (derived: the manifest declares no data.class)"}
  address   ${v.address}${v.interface ? ` (${v.interface})` : ""}, ${v.url} over plain HTTP
  until     ${v.until}${v.capped ? " (the environment's lifetime ends then)" : ""}
  current   ${v.current ? `shared until ${v.current}` : "not shared"}
  for       ${v.operation === "share" ? `the run started ${v.instance}` : `the share since ${v.instance}`}
  confirm   a window writes its proof into ${v.confirm.dir}, valid for ${v.confirm.maxAgeMs / 1000} s
`;
}

export async function shareCommand(c: Ctx): Promise<number> {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const preview = c.a.flags.has("preview");
  const fromWindow = c.a.flags.has("from-window");
  if (preview && fromWindow) throw usage("share takes --preview or --from-window, not both");
  if (preview) {
    const v = previewShare(c.env, c.deps, id, { forFlag: c.a.one.get("for"), iface: c.a.one.get("interface") });
    return c.emit({ ...v }, previewText(v));
  }
  if (fromWindow) {
    // The act carries the facts the window showed, so nothing is recomputed after the dialog.
    if (!isAbsoluteTime(c.a.one.get("for"))) throw usage("share --from-window takes the absolute deadline the window showed: --for <ISO time>");
    if (!c.a.one.get("interface")) throw usage("share --from-window takes the resolved address the window showed: --interface <address>");
  }
  const r = await shareEnv(c.env, c.deps, id, { forFlag: c.a.one.get("for"), iface: c.a.one.get("interface"), by: who(c), ...(fromWindow ? { fromWindow, token: c.confirmToken } : {}) });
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
