// Effects that leave an environment (roadmap 7.3, 7.4): queue keys carry the
// environment's own prefix, mail goes to a catcher of this environment or
// nowhere, and outbound keys point at a catcher or are blocked. Each is a set of
// values per service, applied after the template, the values, the secrets and
// the switches, so nothing a template says can send mail or money out.
import type { Manifest, Meaning } from "./manifest.js";

/** `ae_<project>_<slot>`: the prefix every queue key of the environment gets. */
export const envPrefix = (project: string, slot: number): string => `ae_${project.replace(/-/g, "_")}_${slot}`;

export const BLOCKED = "";

export function effectPlaceholders(m: Manifest): Record<string, string> {
  const c = m.effects.mail?.catcher;
  return c ? { "mail.host": c.service, "mail.port": String(c.port) } : {};
}

/** service → KEY → value (placeholders not yet substituted) for queues, mail and outbound. */
export function effectValues(m: Manifest): Meaning {
  const out: Meaning = {};
  const put = (svc: string, k: string, v: string): void => {
    out[svc] = { ...(out[svc] ?? {}), [k]: v };
  };
  for (const [svc, keys] of Object.entries(m.effects.queues.prefix)) for (const k of keys) put(svc, k, "{{env.prefix}}_");
  const mail = m.effects.mail;
  if (mail) for (const [svc, kv] of Object.entries(mail.catcher ? mail.values : mail.off)) for (const [k, v] of Object.entries(kv)) put(svc, k, v);
  const ob = m.effects.outbound;
  for (const [svc, keys] of Object.entries(ob.keys)) for (const [k, how] of Object.entries(keys)) put(svc, k, how === "catcher" && ob.catcher ? ob.catcher.url : BLOCKED);
  return out;
}

/** What the effects look like in plan and status. */
export function effectsView(m: Manifest): { queuePrefixKeys: number; mail: string; outbound: { key: string; to: string }[] } {
  const ob = m.effects.outbound;
  return {
    queuePrefixKeys: Object.values(m.effects.queues.prefix).reduce((n, k) => n + k.length, 0),
    mail: m.effects.mail ? (m.effects.mail.catcher ? `catcher ${m.effects.mail.catcher.service}:${m.effects.mail.catcher.port}` : "off") : "not declared",
    outbound: Object.entries(ob.keys).flatMap(([svc, keys]) => Object.entries(keys).map(([k, how]) => ({ key: `${svc}.${k}`, to: how === "catcher" && ob.catcher ? `catcher ${ob.catcher.url}` : "blocked" }))),
  };
}
