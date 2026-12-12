import { CACHE_LABEL, listResources } from "../compose.js";
import { must } from "../engine.js";
import type { Ctx } from "./context.js";

/** caches [--remove]: the shared download caches (roadmap 6.4) and the way out of them. */
export async function cachesCommand(c: Ctx): Promise<number> {
  const all = (await listResources(c.deps.engine, { owned: false })).filter((r) => r.kind === "volume" && CACHE_LABEL in r.labels);
  const caches = all.map((r) => ({ volume: r.name, manager: r.labels[CACHE_LABEL] as string }));
  if (!c.a.flags.has("remove")) {
    return c.emit({ caches, removed: [] }, caches.length ? `${caches.map((x) => `${x.volume}  (${x.manager} downloads, shared by every environment)\n`).join("")}agent-environment caches --remove removes them; the next up downloads again\n` : "no shared caches\n");
  }
  const removed: string[] = [];
  for (const x of caches) {
    await must(c.deps.engine, ["volume", "rm", x.volume], `removing ${x.volume} (a running environment still uses it?)`);
    removed.push(x.volume);
  }
  return c.emit({ caches, removed }, removed.length ? `removed ${removed.join(", ")}\n` : "no shared caches\n");
}
