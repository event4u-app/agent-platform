// doctor: what in a project's Compose files keeps environments from running
// side by side (read from the files, nothing run), and what on the engine this
// product does not own. It deletes nothing.
import * as path from "node:path";

import { CACHE_LABEL, DEPENDENCY_DIRS, L, listResources, type Resource } from "./compose.js";
import type { Engine } from "./engine.js";
import { EnvError } from "./errors.js";
import type { Manifest } from "./manifest.js";
import { readYamlSource, variablesWithoutDefault } from "./sources.js";
import type { EnvRecord } from "./state.js";

export interface Finding {
  check: "fixed-container-name" | "published-port" | "external-network" | "external-volume" | "absolute-host-path" | "privileged" | "variable-without-source" | "dependency-mount" | "outbound-without-catcher" | "orphaned" | "unreadable";
  file: string;
  line: number;
  detail: string;
}

export interface DoctorResult {
  manifest: string | null;
  findings: Finding[];
  /** Engine resources without this product's label: sweep never touches them. */
  notOwned: { kind: string; name: string }[] | null;
  engine: string | null;
}

const DEFAULT_NETWORKS = new Set(["bridge", "host", "none"]);

/** The rows read from the Compose files the manifest names. */
export function fileFindings(m: Manifest, composeDir: string): Finding[] {
  const out: Finding[] = [];
  const known = new Set<string>([...Object.keys(m.compose.env?.values ?? {}), ...(m.compose.env?.secrets ?? [])]);
  const roots = Object.values(m.repositories).map((r) => r.path);
  for (const f of m.compose.files) {
    const file = path.resolve(composeDir, f);
    const s = readYamlSource(file);
    if (!s || !s.data) {
      out.push({ check: "unreadable", file, line: 1, detail: s ? "not valid YAML" : "cannot be read" });
      continue;
    }
    for (const [name, svc] of Object.entries((s.data.services ?? {}) as Record<string, any>)) {
      if (!svc || typeof svc !== "object") continue;
      if (svc.container_name) out.push({ check: "fixed-container-name", file, line: s.line(["services", name, "container_name"]), detail: `${name} is always named ${svc.container_name}; a second environment cannot start beside it (the overlay drops it)` });
      if (Array.isArray(svc.ports) && svc.ports.length) out.push({ check: "published-port", file, line: s.line(["services", name, "ports"]), detail: `${name} publishes ${svc.ports.map(String).join(", ")}; only the gateway publishes a port in an environment (the overlay drops these)` });
      if (svc.privileged === true) out.push({ check: "privileged", file, line: s.line(["services", name, "privileged"]), detail: `${name} runs privileged` });
      if (svc.network_mode === "host" || svc.pid === "host") out.push({ check: "privileged", file, line: s.line(["services", name, svc.network_mode === "host" ? "network_mode" : "pid"]), detail: `${name} shares this machine's ${svc.network_mode === "host" ? "network" : "process table"}; an environment refuses network_mode: host` });
      for (const v of Array.isArray(svc.volumes) ? svc.volumes : []) {
        const src = typeof v === "string" ? v.split(":")[0] : v?.type === "bind" ? v.source : null;
        if (typeof src !== "string") continue;
        const abs = src.startsWith("/") || src.startsWith("~") || /^[A-Za-z]:[\\/]/.test(src);
        if (abs && !roots.some((r) => src.startsWith(r))) out.push({ check: "absolute-host-path", file, line: s.line(["services", name, "volumes"]), detail: `${name} mounts ${src}, a path outside the project's repositories; every environment would share it` });
        const last = src.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
        if (DEPENDENCY_DIRS.includes(last) && !(name in m.dependencies)) out.push({ check: "dependency-mount", file, line: s.line(["services", name, "volumes"]), detail: `${name} mounts installed dependencies from the host (${src}); a tree's environment would use the main checkout's or none: declare dependencies.${name} so each environment installs its own` });
      }
    }
    for (const [name, n] of Object.entries((s.data.networks ?? {}) as Record<string, any>)) {
      if (n?.external) out.push({ check: "external-network", file, line: s.line(["networks", name]), detail: `network ${name} is external and shared by everything on it; the overlay leaves it out` });
    }
    for (const [name, v] of Object.entries((s.data.volumes ?? {}) as Record<string, any>)) {
      if (v?.external) out.push({ check: "external-volume", file, line: s.line(["volumes", name]), detail: `volume ${name} is external: every environment would share its data` });
    }
    const seen = new Set<string>();
    for (const v of variablesWithoutDefault(file)) {
      if (known.has(v.name) || seen.has(v.name)) continue;
      seen.add(v.name);
      out.push({ check: "variable-without-source", file, line: v.line, detail: `\${${v.name}} has no default and no source in the manifest (compose.env.values or compose.env.secrets)` });
    }
  }
  const ob = m.effects.outbound;
  for (const [svc, keys] of Object.entries(ob.keys)) {
    for (const [k, how] of Object.entries(keys)) {
      if (how === "catcher" && !ob.catcher) out.push({ check: "outbound-without-catcher", file: m.file, line: 1, detail: `outbound.keys.${svc}.${k} goes to a catcher, but outbound.catcher names none, so it is blocked instead; add outbound.catcher (a service that records every request)` });
    }
  }
  return out;
}

/** Labelled resources without a state here, and resources without the label at all. */
export async function engineFindings(engine: Engine, states: readonly EnvRecord[]): Promise<{ orphans: Finding[]; notOwned: { kind: string; name: string }[] }> {
  const all: Resource[] = await listResources(engine, { owned: false });
  const known = new Set(states.map((s) => s.id));
  const orphans: Finding[] = [];
  const notOwned: { kind: string; name: string }[] = [];
  for (const r of all) {
    const id = r.labels[L.id];
    if (CACHE_LABEL in r.labels) continue;
    if (id === undefined) {
      if (!(r.kind === "network" && DEFAULT_NETWORKS.has(r.name))) notOwned.push({ kind: r.kind, name: r.name });
    } else if (!known.has(id)) orphans.push({ check: "orphaned", file: "(engine)", line: 0, detail: `${r.kind} ${r.name} carries the label of ${id}, which has no state in this home` });
  }
  return { orphans, notOwned };
}

export const engineError = (e: unknown): string => (e instanceof EnvError ? e.message : (e as Error).message);
