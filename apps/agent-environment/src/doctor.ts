// doctor: what in a project's Compose files keeps environments from running
// side by side (read from the files, nothing run), and what on the engine this
// product does not own. It deletes nothing.
import * as path from "node:path";

import { CACHE_LABEL, DEPENDENCY_DIRS, L, listContainers, listResources, type Resource } from "./compose.js";
import type { Engine } from "./engine.js";
import { EnvError } from "./errors.js";
import type { Manifest } from "./manifest.js";
import { fixesHostPort, maskInterpolation, readTemplate, readYamlSource, variablesWithoutDefault } from "./sources.js";
import type { EnvRecord } from "./state.js";

export interface Finding {
  check: "fixed-container-name" | "published-port" | "external-network" | "external-volume" | "absolute-host-path" | "privileged" | "variable-without-source" | "dependency-mount" | "outbound-without-catcher" | "orphaned" | "unreadable" | "share-address" | "share-open" | "share-unreachable" | "exposed-main-port" | "alias-collision" | "foreign-writer";
  file: string;
  line: number;
  detail: string;
  /** alias-collision only: what `detail` says, as fields a window or Nexus can match on. */
  alias?: string;
  network?: string;
  /** The holders: Compose project names, and `container <name>` for one outside every Compose project. */
  projects?: string[];
  services?: string[];
  /** The environments (ids) among the holders. */
  environments?: string[];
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
      const fixed = Array.isArray(svc.ports) ? svc.ports.filter(fixesHostPort) : [];
      if (fixed.length) out.push({ check: "published-port", file, line: s.line(["services", name, "ports"]), detail: `${name} publishes ${fixed.map((p: unknown) => (typeof p === "object" ? `${(p as { published: unknown }).published}->${(p as { target?: unknown }).target}` : String(p))).join(", ")}; only the gateway publishes a port in an environment (the overlay drops these)` });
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
      if (n?.external) out.push({ check: "external-network", file, line: s.line(["networks", name]), detail: `network ${name} is external and shared by everything on it; the overlay gives each environment its own network ${name} with the same aliases` });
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
  // A Compose default may be a value: no detail carries one.
  for (const f of out) f.detail = maskInterpolation(f.detail);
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

const MAIN_PORTS: Record<number, string> = { 5432: "postgres", 3306: "mysql", 6379: "redis", 11211: "memcached", 27017: "mongodb" };
const EVERY_INTERFACE = new Set(["", "0.0.0.0", "::", "[::]"]);

/** Containers outside Agent Environment that publish a database or cache port on every interface. */
export async function exposedMainPorts(engine: Engine): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const c of await listContainers(engine, { owned: false })) {
    if (L.id in c.labels || CACHE_LABEL in c.labels) continue;
    const seen = new Set<string>();
    for (const entry of (c.ports ?? "").split(",")) {
      const m = /^\s*(?:(.*):)?(\d+)(?:-\d+)?->(\d+)(?:-\d+)?\//.exec(entry);
      if (!m) continue;
      const address = m[1] ?? "";
      const kind = MAIN_PORTS[Number(m[3])];
      if (!kind || !EVERY_INTERFACE.has(address) || seen.has(m[2] as string)) continue;
      seen.add(m[2] as string);
      out.push({ check: "exposed-main-port", file: "(engine)", line: 0, detail: `${c.name} publishes ${kind} ${m[2]} on ${address || "0.0.0.0"} (every interface); anyone on the network reaches it` });
    }
  }
  return out;
}

export const engineError = (e: unknown): string => (e instanceof EnvError ? e.message : (e as Error).message);

/** A row about sharing (roadmap 8.3) or about what the manifest leaves open (9.2); same shape as a finding. */
export interface Row {
  check: "absolute-address" | "fixed-origin" | "default-session-cookie" | "cookie-domain" | "no-links" | "data-class" | "debug-keys" | "env-file-in-tree" | "builds-image";
  file: string;
  line: number;
  detail: string;
}

interface Value {
  service: string;
  key: string;
  value: string;
  file: string;
  line: number;
  /** A value from the manifest (it may hold placeholders); else literal text from a template or a Compose file. */
  manifest: boolean;
}

/** Per service, the value each key ends up with: the Compose file's own, then the template, then the manifest's. */
function effectiveValues(m: Manifest, composeDir: string): Value[] {
  const by = new Map<string, Map<string, Value>>();
  const put = (v: Value): void => {
    if (!by.has(v.service)) by.set(v.service, new Map());
    (by.get(v.service) as Map<string, Value>).set(v.key, v);
  };
  for (const f of m.compose.files) {
    const file = path.resolve(composeDir, f);
    const s = readYamlSource(file);
    for (const [name, svc] of Object.entries((s?.data?.services ?? {}) as Record<string, any>)) {
      const e = svc?.environment;
      const pairs: [string, unknown][] = Array.isArray(e) ? e.map((x: string) => [String(x).split("=")[0] as string, String(x).includes("=") ? String(x).slice(String(x).indexOf("=") + 1) : ""]) : Object.entries((e ?? {}) as Record<string, unknown>);
      for (const [k, v] of pairs) put({ service: name, key: k, value: String(v ?? ""), file, line: s?.line(["services", name, "environment"]) ?? 1, manifest: false });
    }
  }
  for (const [svc, spec] of Object.entries(m.env)) {
    const base = spec.repository ? (m.repositories[spec.repository]?.path as string) : m.dir;
    if (spec.template) {
      const file = path.resolve(base, spec.template);
      for (const t of readTemplate(file)) put({ service: svc, key: t.key, value: t.value, file, line: t.line, manifest: false });
    }
    for (const [k, v] of Object.entries(spec.values)) put({ service: svc, key: k, value: v, file: m.file, line: 1, manifest: true });
  }
  return [...by.values()].flatMap((x) => [...x.values()]);
}

const ABSOLUTE = /https?:\/\/(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?/i;
const ORIGIN_KEY = /(ORIGIN|CORS|ALLOWED_HOSTS|TRUSTED_HOSTS|STATEFUL)/i;
const SESSION_NAME_KEY = /(SESSION_COOKIE|SESSION_NAME|COOKIE_NAME)$/i;
const DOMAIN_KEY = /(SESSION|COOKIE)_DOMAIN$/i;
const DEFAULT_COOKIES = new Set(["laravel_session", "phpsessid", "connect.sid", "session", "sessionid", "_session"]);
const DEBUG_KEY = /(^|_)DEBUG$/i;

/** What the product must read from its environment before a colleague can use a share (roadmap 8.3, G2). */
export function shareReadiness(m: Manifest, composeDir: string): Row[] {
  const out: Row[] = [];
  const values = effectiveValues(m, composeDir);
  for (const v of values) {
    const where = `${v.service}: ${v.key}`;
    const literal = !v.value.includes("{{");
    if (literal && ABSOLUTE.test(v.value)) out.push({ check: "absolute-address", file: v.file, line: v.line, detail: `${where} is an absolute address on one machine (${(ABSOLUTE.exec(v.value) as RegExpExecArray)[0]}); a colleague's browser that follows it reaches its own machine. Use a relative path, or build it from the request's host` });
    else if (v.manifest && /\{\{\s*env\.url\s*\}\}/.test(v.value)) out.push({ check: "absolute-address", file: v.file, line: v.line, detail: `${where} renders {{env.url}}, an address on 127.0.0.1: fine for the server, broken where a colleague's browser follows it. Where the browser uses it, prefer a relative path or the request's host` });
    if (ORIGIN_KEY.test(v.key) && literal && v.value.trim() && v.value.trim() !== "*") out.push({ check: "fixed-origin", file: v.file, line: v.line, detail: `${where} lists fixed hosts (${v.value.slice(0, 80)}); behind the gateway there is one origin, so derive it from env (a value in the manifest) or drop the list` });
    if (SESSION_NAME_KEY.test(v.key) && literal) out.push({ check: "default-session-cookie", file: v.file, line: v.line, detail: `${where} is the same name in every environment${DEFAULT_COOKIES.has(v.value.trim().toLowerCase()) ? " (a framework default)" : ""}; cookies are scoped by host, not port, so two environments on one address share a login. Set it in the manifest, e.g. ${v.key}: "${m.project.replace(/-/g, "_")}_{{env.slot}}"` });
    if (DOMAIN_KEY.test(v.key) && v.value.trim() && !/^(null|none)$/i.test(v.value.trim())) out.push({ check: "cookie-domain", file: v.file, line: v.line, detail: `${where} is ${v.value}; a cookie bound to a domain does not reach a colleague on an address. Leave it empty (host-only)` });
  }
  const services = new Set(values.map((v) => v.service));
  for (const svc of services) {
    const keys = values.filter((v) => v.service === svc);
    if (keys.some((v) => /^SESSION_/i.test(v.key)) && !keys.some((v) => SESSION_NAME_KEY.test(v.key))) {
      const first = keys.find((v) => /^SESSION_/i.test(v.key)) as Value;
      out.push({ check: "default-session-cookie", file: first.file, line: first.line, detail: `${svc} uses sessions but sets no session cookie name, so the framework's default is the same in every environment on one host; give it one per environment in the manifest (e.g. SESSION_COOKIE: "${m.project.replace(/-/g, "_")}_{{env.slot}}")` });
    }
  }
  return out;
}

/** What the manifest leaves open that init could not decide (roadmap 9.2). Not counted in doctor's ok. */
export function undecidedRows(m: Manifest, composeDir: string): Row[] {
  const out: Row[] = [];
  if (!m.links.length) out.push({ check: "no-links", file: m.file, line: 1, detail: "no links: ready proves only that the gateway answers. Name which service calls which and the command that proves it from inside the caller (links[].probe)" });
  if (m.data.class === null) out.push({ check: "data-class", file: m.file, line: 1, detail: "no data.class: the class is derived (synthetic when built from the seed or without databases, else real: a typed confirmation per share, 30 minutes). Say data: { class: synthetic } when its data is made up" });
  const debugLike = [...new Set(effectiveValues(m, composeDir).filter((v) => DEBUG_KEY.test(v.key)).map((v) => v.key))];
  const undeclared = debugLike.filter((k) => !m.debugKeys.includes(k));
  if (undeclared.length) out.push({ check: "debug-keys", file: m.file, line: 1, detail: `${undeclared.join(", ")} look like debug switches; list them under debug_keys so a share warns while they are on` });
  for (const f of m.compose.files) {
    const file = path.resolve(composeDir, f);
    const s = readYamlSource(file);
    for (const [name, svc] of Object.entries((s?.data?.services ?? {}) as Record<string, any>)) {
      const files = (Array.isArray(svc?.env_file) ? svc.env_file : svc?.env_file ? [svc.env_file] : []).map((x: any) => (typeof x === "string" ? { path: x, required: true } : { path: String(x?.path ?? ""), required: x?.required !== false }));
      for (const e of files) {
        const base = path.basename(e.path);
        if (e.required && /^\.env(\.local)?$/.test(base)) out.push({ check: "env-file-in-tree", file, line: s?.line(["services", name, "env_file"]) ?? 1, detail: `${name} requires ${e.path}, a file a fresh tree does not have (and a copy brings the main checkout's values); give its values through env.${name} in the manifest, or make it required: false` });
      }
      if (svc?.build && !svc?.image) out.push({ check: "builds-image", file, line: s?.line(["services", name, "build"]) ?? 1, detail: `${name} has a build and no image: up builds it in every environment that lacks it. Give it an image tag the main checkout builds once` });
    }
  }
  return out;
}
