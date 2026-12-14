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

const json = (text: string): any[] => {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** Aliases that two or more Compose projects hold on one network. Replicas of one project are not a collision. */
export async function aliasCollisions(engine: Engine): Promise<Finding[]> {
  const ls = await engine.run(["network", "ls", "--format", "{{json .}}"]);
  if (ls.code !== 0) return [];
  const networks = ls.stdout.split(/\r?\n/).filter((x) => x.trim()).flatMap((x) => {
    try {
      const n = String((JSON.parse(x) as { Name?: unknown }).Name ?? "");
      return n ? [n] : [];
    } catch {
      return [];
    }
  });
  if (!networks.length) return [];
  const ins = await engine.run(["network", "inspect", ...networks]);
  if (ins.code !== 0) return [];
  const members = new Map<string, Set<string>>();
  for (const n of json(ins.stdout)) {
    for (const [id, c] of Object.entries((n?.Containers ?? {}) as Record<string, { Name?: string }>)) {
      if (!members.has(id)) members.set(id, new Set());
      (members.get(id) as Set<string>).add(String(n.Name));
      void c;
    }
  }
  if (!members.size) return [];
  const det = await engine.run(["inspect", ...members.keys()]);
  if (det.code !== 0) return [];
  // network → alias → project → services
  const seen = new Map<string, Map<string, Map<string, Set<string>>>>();
  for (const c of json(det.stdout)) {
    const labels = (c?.Config?.Labels ?? {}) as Record<string, string>;
    const project = labels[PROJECT];
    if (!project) continue;
    const service = labels[SERVICE] ?? "";
    const own = new Set<string>([String(c.Name ?? "").replace(/^\//, ""), String(c.Id ?? "").slice(0, 12)]);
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
      out.push({ check: "alias-collision", file: "(engine)", line: 0, detail: `${alias} on network ${net} is answered by ${projects.length} Compose projects (${projects.join(", ")}; service ${services.join(", ")}); a client on that network may reach either` });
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
