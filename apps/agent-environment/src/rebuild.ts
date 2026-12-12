// A lost state file rebuilt from the engine (roadmap 3.4). Every container,
// network and volume an environment creates carries its id, key, slot, clock
// values and deadlines as labels, so sweep can write the record again and
// then enforce its clocks as usual. Enough labels or nothing: a resource
// missing one stays an orphan that sweep lists and never removes.
import { composeProjectName, L, listResources, type Resource } from "./compose.js";
import { databaseName } from "./data.js";
import type { Deps } from "./environment.js";
import { GATEWAY_SERVICE } from "./gateway.js";
import type { Env } from "./home.js";
import { BUILT_IN, type Clocks, deadlineOf, past } from "./lifetime.js";
import { loadManifest, type Manifest } from "./manifest.js";
import { urlFor } from "./share.js";
import { claimSlot, portOf } from "./slots.js";
import { ENV_ID, type EnvRecord, listStates, type TreeSource, writeState } from "./state.js";

export interface RebuildResult {
  rebuilt: string[];
  /** Labelled resources with no state that could not be rebuilt. */
  orphans: Resource[];
}

const deadline = (v: string | undefined): string | null => (v && v !== "none" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

function manifestOr(file: string | undefined): Manifest | null {
  if (!file) return null;
  try {
    return loadManifest(file);
  } catch {
    return null;
  }
}

/** The gateway's published port, from the engine's ports text (127.0.0.1:47100->80/tcp). */
/** The gateway's listener on container port `target` (80: loopback, open; 81: the share, behind a credential). */
function publishedPort(ports: string | undefined, target = 80): { address: string; port: number } | null {
  const m = new RegExp(`(\\d+\\.\\d+\\.\\d+\\.\\d+|\\[[^\\]]+\\]|::):(\\d+)->${target}/tcp`).exec(ports ?? "");
  return m ? { address: (m[1] as string).replace(/^\[|\]$/g, ""), port: Number(m[2]) } : null;
}

function isGateway(r: Resource): boolean {
  return r.labels["com.docker.compose.service"] === GATEWAY_SERVICE || r.name.includes(`-${GATEWAY_SERVICE}-`);
}

export async function rebuildLost(env: Env, deps: Deps): Promise<RebuildResult> {
  const known = new Set(listStates(env).map((s) => s.id));
  const byId = new Map<string, Resource[]>();
  for (const r of await listResources(deps.engine, { owned: true })) {
    const id = r.labels[L.id] ?? "";
    if (known.has(id)) continue;
    byId.set(id, [...(byId.get(id) ?? []), r]);
  }
  const out: RebuildResult = { rebuilt: [], orphans: [] };
  const now = deps.now();
  for (const [id, rs] of byId) {
    const containers = rs.filter((r) => r.kind === "container");
    // The gateway is recreated on every lifetime change, so its labels are the newest.
    const src = containers.find(isGateway) ?? containers[0] ?? rs[0];
    const l = src?.labels ?? {};
    const slot = Number(l[L.slot]);
    const project = l[L.project];
    const tree = l[L.tree];
    if (!ENV_ID.test(id) || !project || !tree || !Number.isInteger(slot) || slot < 0 || !(await claimSlot(env, id, slot, now, deps.guard))) {
      out.orphans.push(...rs);
      continue;
    }
    const running = containers.some((c) => c.state === "running");
    const life = deadline(l[L.lifetime]);
    const lifeValue = l[L.lifetimeValue] ?? (life ?? "never");
    const retValue = l[L.retentionValue] ?? BUILT_IN.retention;
    // Stopped since the labels were written: the retention ran from when the lifetime struck, or from now.
    const stoppedAt = life && past(life, now) ? new Date(life) : now;
    const clocks: Clocks = {
      lifetime: { value: lifeValue, source: "labels", deadline: running ? life : null, started: null, extensions: 0 },
      retention: { value: retValue, source: "labels", deadline: running ? null : deadlineOf(retValue, stoppedAt) },
      share: { value: l[L.shareValue] ?? BUILT_IN.share, source: "labels", deadline: null },
    };
    const gwPorts = containers.find(isGateway)?.ports;
    // A gateway that also listens off loopback (container port 81) was shared; its
    // share-deadline label says until when. Without a deadline, sweep takes it back.
    const sharedOn = running ? publishedPort(gwPorts, 81) : null;
    const shareUntil = sharedOn ? deadline(l[L.share]) : null;
    if (shareUntil) clocks.share = { ...clocks.share, deadline: shareUntil };
    const m = manifestOr(l[L.manifest]);
    const gw = publishedPort(gwPorts);
    const port = gw?.port ?? sharedOn?.port ?? portOf(env, slot);
    const trees: Record<string, { dir: string; source: TreeSource }> = m ? Object.fromEntries(Object.entries(m.repositories).map(([k, r]) => [k, { dir: r.path, source: "main" as const }])) : {};
    const server = m?.data.server;
    const rec: EnvRecord = {
      schema: 1,
      id,
      project,
      tree,
      slot,
      port,
      composeProject: l["com.docker.compose.project"] ?? composeProjectName(project, slot),
      manifest: l[L.manifest] ?? "",
      url: `http://127.0.0.1:${port}/`,
      state: running ? "degraded" : containers.length ? "stopped" : "parked",
      reason: `rebuilt from the engine's labels at ${now.toISOString()}; ${running ? `agent-environment up ${id} probes it again` : "its containers were not running"}`,
      trees,
      clocks,
      databases: server && m ? m.data.databases.map((d) => ({ name: d.name, database: databaseName(project, slot, d.name), engine: server.engine, server: server.container })) : [],
      files: [],
      secretKeys: [],
      links: [],
      switches: m ? Object.fromEntries(Object.entries(m.switches).map(([k, v]) => [k, v.default])) : {},
      bind: sharedOn ? { address: sharedOn.address, shared: true } : { address: gw?.address ?? "127.0.0.1", shared: gw !== null && gw.address !== "127.0.0.1" },
      share: sharedOn && shareUntil
        ? { address: sharedOn.address, interface: null, url: urlFor(sharedOn.address, port), by: "unknown (rebuilt from labels)", since: now.toISOString(), until: shareUntil, dataClass: "real", dataClassDeclared: false, user: "ae" }
        : null,
      op: null,
      rebuilt: now.toISOString(),
      created: now.toISOString(),
      updated: now.toISOString(),
    };
    writeState(env, rec, now, deps.guard);
    out.rebuilt.push(id);
  }
  return out;
}
