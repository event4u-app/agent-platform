import { changeLifetime, type LifetimeChange, pickId } from "../environment.js";
import { usage } from "../errors.js";
import { isAbsoluteTime, previewShareFor } from "../share.js";
import { previewText } from "./share.js";
import { warningLead } from "../settings.js";
import { readState } from "../state.js";
import { warningsOf } from "../warnings.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";

const clockLine = (name: string, c: { value: string; source: string; deadline: string | null }, idle: string): string => `  ${name.padEnd(10)} ${c.value} (${c.source}), ${c.deadline ? `until ${c.deadline}` : idle}\n`;

/** lifetime [<env>]: the three clocks; --for, --extend, --keep and --share-for change them (roadmap 3.1, 3.7). */
export async function lifetimeCommand(c: Ctx): Promise<number> {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const change: LifetimeChange = { lifetime: c.a.one.get("for"), extend: c.a.one.get("extend"), retention: c.a.one.get("keep"), share: c.a.one.get("share-for") };
  if (change.lifetime !== undefined && change.extend !== undefined) throw usage("lifetime takes --for or --extend, not both");
  const preview = c.a.flags.has("preview");
  const fromWindow = c.a.flags.has("from-window");
  if (preview && fromWindow) throw usage("lifetime takes --preview or --from-window, not both");
  if ((preview || fromWindow) && (change.share === undefined || change.lifetime !== undefined || change.extend !== undefined || change.retention !== undefined)) {
    throw usage(`lifetime --${preview ? "preview" : "from-window"} goes only with --share-for and no other change`);
  }
  if (preview) {
    const p = previewShareFor(c.env, c.deps, id, change.share as string);
    return c.emit({ ...p }, previewText(p));
  }
  if (fromWindow && !isAbsoluteTime(change.share)) throw usage("lifetime --from-window takes the absolute deadline the window showed: --share-for <ISO time>");
  const v = await changeLifetime(c.env, c.deps, id, change, fromWindow ? { token: c.confirmToken } : undefined);
  const rec = readState(c.env, id);
  const warnings = rec ? warningsOf([rec], c.deps.now(), warningLead(c.env)) : [];
  const human = `${v.id}  ${v.state}${v.changed.length ? `  (changed: ${v.changed.join(", ")})` : ""}
${clockLine("lifetime", v.clocks.lifetime, "not running")}${clockLine("retention", v.clocks.retention, "starts when it stops")}${clockLine("share", v.clocks.share, "runs while shared")}  maximum    ${v.maximum ?? "none (an agent extends once, by at most the default lifetime)"}; default ${v.defaultLifetime}
${warnings.map((w) => `warning: ${w.message}\n`).join("")}`;
  return c.emit({ ...v, warnings }, human);
}
