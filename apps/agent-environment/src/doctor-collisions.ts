// doctor, read-only: what the engine shows about Compose projects that meet. A service alias that
// more than one Compose project answers to on one network (U-D2), and a Compose project started by
// hand in a tree an environment runs from (one writer per Compose project). Nothing is started,
// stopped, connected or removed, and no credential is read.
import * as path from "node:path";

import { listContainers, L } from "./compose.js";
import type { Engine } from "./engine.js";
import type { Finding } from "./doctor.js";
import type { EnvRecord } from "./state.js";

const PROJECT = "com.docker.compose.project";
const SERVICE = "com.docker.compose.service";
const WORKDIR = "com.docker.compose.project.working_dir";

/** An inspect answer as a list; anything else throws, so doctor reports the engine (never a clean result). */
const inspected = (text: string, what: string): any[] => {
  try {
    const v = JSON.parse(text);
    if (Array.isArray(v)) return v;
  } catch {
    // falls through
  }
  throw new Error(`the engine could not ${what}: its answer is not a list`);
};

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const malformed = (what: string): Error => new Error(`the engine could not ${what}: an entry is not in the shape doctor reads`);

/** An engine call that failed: thrown, so doctor reports the engine instead of a clean result. */
const failed = (what: string, r: { code: number; stderr?: string }): Error => new Error(`the engine could not ${what}: ${(r.stderr ?? "").trim().split(/\r?\n/)[0] || `exit ${r.code}`}`);

/**
 * Aliases that two or more Compose projects hold on one network. Replicas of one project are not a collision.
 * A failed engine call throws: no answer is never reported as no collision.
 */
export async function aliasCollisions(engine: Engine): Promise<Finding[]> {
  const ls = await engine.run(["network", "ls", "--format", "{{json .}}"]);
  if (ls.code !== 0) throw failed("list its networks", ls);
  const networks = ls.stdout.split(/\r?\n/).filter((x) => x.trim()).map((x) => {
    let n: unknown;
    try {
      n = (JSON.parse(x) as { Name?: unknown }).Name;
    } catch {
      n = undefined;
    }
    if (typeof n !== "string" || !n) throw new Error("the engine could not list its networks: a line names no network");
    return n;
  });
  if (!networks.length) return [];
  const ins = await engine.run(["network", "inspect", ...networks]);
  if (ins.code !== 0) throw failed("read its networks", ins);
  const members = new Map<string, Set<string>>();
  for (const n of inspected(ins.stdout, "read its networks")) {
    // A network without containers may carry no `Containers`; one that is there must be a map, and every entry names its network.
    if (!isObj(n) || typeof n.Name !== "string" || !n.Name || (n.Containers != null && !isObj(n.Containers))) throw malformed("read its networks");
    for (const id of Object.keys(n.Containers ?? {})) {
      if (!members.has(id)) members.set(id, new Set());
      (members.get(id) as Set<string>).add(n.Name);
    }
  }
  if (!members.size) return [];
  const det = await engine.run(["inspect", ...members.keys()]);
  if (det.code !== 0) throw failed("read the containers on its networks", det);
  // network → alias → holder → services. A holder is a Compose project; a container outside every Compose
  // project (a `docker run --network-alias`) is a holder of its own: a client on the network reaches it all the same.
  const seen = new Map<string, Map<string, Map<string, Set<string>>>>();
  const envOf = new Map<string, string>();
  for (const c of inspected(det.stdout, "read the containers on its networks")) {
    // Labels may be null (a container started without any); the rest must be there to say what answers on which network.
    if (!isObj(c) || typeof c.Id !== "string" || !isObj(c.Config) || (c.Config.Labels != null && !isObj(c.Config.Labels)) || !isObj(c.NetworkSettings) || !isObj(c.NetworkSettings.Networks)) {
      throw malformed("read the containers on its networks");
    }
    const labels = (c.Config.Labels ?? {}) as Record<string, string>;
    const name = String(c.Name ?? "").replace(/^\//, "");
    const project = labels[PROJECT] || (name ? `container ${name}` : "");
    if (!project) continue;
    if (labels[L.id]) envOf.set(project, labels[L.id] as string);
    const service = labels[SERVICE] ?? "";
    const own = new Set<string>([name, String(c.Id ?? "").slice(0, 12)]);
    for (const [net, v] of Object.entries((c?.NetworkSettings?.Networks ?? {}) as Record<string, { Aliases?: string[] | null; DNSNames?: string[] | null }>)) {
      const names = new Set<string>([...(v?.Aliases ?? []), ...(v?.DNSNames ?? []), ...(service ? [service] : [])]);
      for (const a of names) {
        if (own.has(a) || a === String(c.Id ?? "") || /^[0-9a-f]{12}$/.test(a)) continue;
        const byAlias = seen.get(net) ?? new Map<string, Map<string, Set<string>>>();
        seen.set(net, byAlias);
        const byProject = byAlias.get(a) ?? new Map<string, Set<string>>();
        byAlias.set(a, byProject);
        (byProject.get(project) ?? byProject.set(project, new Set()).get(project) as Set<string>).add(service || a);
      }
    }
  }
  const out: Finding[] = [];
  for (const [net, byAlias] of [...seen].sort(([a], [b]) => a.localeCompare(b))) {
    for (const [alias, byProject] of [...byAlias].sort(([a], [b]) => a.localeCompare(b))) {
      if (byProject.size < 2) continue;
      const projects = [...byProject.keys()].sort();
      const services = [...new Set([...byProject.values()].flatMap((s) => [...s]))].sort();
      const environments = [...new Set(projects.flatMap((p) => (envOf.has(p) ? [envOf.get(p) as string] : [])))].sort();
      const what = projects.some((p) => p.startsWith("container ")) ? "Compose projects or containers" : "Compose projects";
      out.push({
        check: "alias-collision",
        file: "(engine)",
        line: 0,
        detail: `${alias} on network ${net} is answered by ${projects.length} ${what} (${projects.join(", ")}; service ${services.join(", ")}); a client on that network may reach either`,
        alias,
        network: net,
        projects,
        services,
        environments,
      });
    }
  }
  return out;
}

const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** Compose projects whose working folder is a tree an environment runs from, and that Agent Environment did not start. */
export async function foreignWriters(engine: Engine, states: readonly EnvRecord[]): Promise<Finding[]> {
  const trees = new Map<string, string>();
  for (const s of states) for (const t of Object.values(s.trees ?? {})) if (t.source !== "main") trees.set(norm(t.dir), s.id);
  if (!trees.size) return [];
  const byProject = new Map<string, { dir: string; ours: boolean }>();
  for (const c of await listContainers(engine, { owned: false })) {
    const project = c.labels[PROJECT];
    const dir = c.labels[WORKDIR];
    if (!project || !dir) continue;
    const cur = byProject.get(project) ?? { dir, ours: false };
    if (L.id in c.labels) cur.ours = true;
    byProject.set(project, cur);
  }
  const out: Finding[] = [];
  for (const [project, v] of [...byProject].sort(([a], [b]) => a.localeCompare(b))) {
    if (v.ours) continue;
    const d = norm(v.dir);
    const hit = [...trees].find(([t]) => d === t || d.startsWith(`${t}/`));
    if (hit) out.push({ check: "foreign-writer", file: "(engine)", line: 0, detail: `Compose project ${project} was started by hand from ${path.basename(hit[0])} (${v.dir}), the tree environment ${hit[1]} runs from; one writer per Compose project: stop it and start the stack through agent-environment up` });
  }
  return out;
}
