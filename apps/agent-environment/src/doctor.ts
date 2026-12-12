// `doctor`: what in a project's Compose files keeps two environments from
// running side by side. Reads; never changes or removes anything.
import * as fs from "node:fs";
import * as path from "node:path";

import { refused } from "./errors.js";
import { maskInterpolations as mask } from "./init.js";
import { loadManifest, MANIFEST_FILE, parseProjectFile, resolveRef } from "./manifest.js";
import { findEnvironmentRepository } from "./project.js";
import { envKeys, findComposeFiles, findEnvTemplates, readCompose } from "./sources.js";

export interface DoctorInput {
  readonly cwd: string;
  readonly manifest?: string;
  readonly repos: readonly string[];
}

export type Check = "container-name" | "published-port" | "external-network" | "absolute-host-path" | "privileged" | "variable-without-source";

export interface Finding {
  readonly check: Check;
  readonly file: string;
  readonly line: number;
  readonly service?: string;
  readonly detail: string;
}

export interface DoctorResult {
  readonly files: readonly string[];
  readonly findings: readonly Finding[];
}

interface Source {
  readonly file: string;
  /** The repository whose env templates name the variables that have a source; null in manifest mode, where the manifest's `values` and `secrets` do. */
  readonly repo: string | null;
}

/** A project-only file in the folder is an environment repository's own file: doctor reads the folder's Compose files, as from a member below it. */
function projectOnly(file: string): boolean {
  const { file: parsed } = parseProjectFile(fs.readFileSync(file, "utf8"), path.dirname(file));
  return parsed !== null && parsed.project !== undefined && parsed.environment === undefined;
}

function sources(input: DoctorInput): { list: Source[]; known: ReadonlySet<string> } {
  const cwdManifest = path.join(input.cwd, MANIFEST_FILE);
  let manifestFile = input.manifest ?? (input.repos.length === 0 && fs.existsSync(cwdManifest) && !projectOnly(cwdManifest) ? cwdManifest : undefined);
  if (manifestFile === undefined && input.repos.length === 0) {
    const repo = findEnvironmentRepository(input.cwd);
    if (repo?.parsed.environment) manifestFile = repo.file;
  }
  if (manifestFile !== undefined) {
    const m = loadManifest(manifestFile);
    const names = new Set<string>(m.environment.secrets.keys);
    // Only what supplies a value while its part is on: the templates `values` declares and the secret keys.
    for (const v of m.environment.values) {
      const t = resolveRef(m, v.template);
      if (fs.existsSync(t)) for (const e of envKeys(t)) names.add(e.key);
    }
    const list = m.environment.compose.map((ref) => {
      const file = resolveRef(m, ref);
      if (!fs.existsSync(file)) throw refused(`${ref.repository}:${ref.path} does not exist at ${file}`, { file });
      return { file, repo: null };
    });
    return { list, known: names };
  }
  const repos = input.repos.length ? input.repos : [input.cwd];
  return { list: repos.flatMap((repo) => findComposeFiles(repo).map((file) => ({ file, repo }))), known: new Set() };
}

/** The host side of a `ports` entry: none for a bare container port (Compose picks a free one, no clash). */
function hostPort(entry: string): string {
  const parts = entry.split(":");
  return parts.length === 2 ? (parts[0] as string) : parts.length >= 3 ? (parts[parts.length - 2] as string) : "";
}

const templateKeys = new Map<string, Set<string>>();

function keysOf(repo: string): Set<string> {
  let k = templateKeys.get(repo);
  if (!k) {
    k = new Set(findEnvTemplates(repo).flatMap((f) => envKeys(f).map((e) => e.key)));
    templateKeys.set(repo, k);
  }
  return k;
}

export function doctor(input: DoctorInput): DoctorResult {
  templateKeys.clear();
  const { list, known } = sources(input);
  const files: string[] = [];
  const findings: Finding[] = [];
  for (const { file, repo } of list) {
    if (files.includes(file)) continue;
    files.push(file);
    const c = readCompose(file);
    if (c.errors.length) throw refused(`${file}:${c.errors[0]?.line ?? 0}: not a Compose file: ${c.errors[0]?.value ?? "unreadable"}`, { file });
    const add = (check: Check, line: number, detail: string, service?: string): void => {
      findings.push({ check, file, line, ...(service === undefined ? {} : { service }), detail });
    };
    for (const s of c.services) {
      if (s.containerName) add("container-name", s.containerName.line, `fixed container name ${JSON.stringify(mask(s.containerName.value))}: a second environment cannot create a container with the same name; drop container_name, Compose names containers per project`, s.name);
      for (const p of s.ports) if (hostPort(p.value)) add("published-port", p.line, `published port ${JSON.stringify(mask(p.value))}: a second environment cannot bind the same host port; publish only the container port (or none) and let the environment's entry route to it`, s.name);
      for (const mnt of s.absoluteMounts) add("absolute-host-path", mnt.line, `host path ${JSON.stringify(mask(mnt.value))} is bound to one machine and shared by every environment; use a path relative to the project or a named volume`, s.name);
      if (s.privileged) add("privileged", s.privileged.line, `privileged service ${JSON.stringify(mask(s.name))}: it reaches the whole host, so environments are not kept apart; drop privileged or grant only the capabilities it needs`, s.name);
    }
    for (const n of c.externalNetworks) add("external-network", n.line, `external network ${JSON.stringify(mask(n.value))}: every environment would join the same network and see each other's services; let Compose create a network per project`);
    const have = repo === null ? new Set<string>() : keysOf(repo);
    const seen = new Set<string>();
    for (const v of c.variables) {
      if (v.hasDefault || seen.has(v.name) || have.has(v.name) || known.has(v.name)) continue;
      seen.add(v.name);
      add("variable-without-source", v.line, `variable \${${v.name}} has no default and is no key of an env template or of the manifest's secrets: an environment cannot fill it; add it to the template or give it a default`);
    }
  }
  findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  return { files, findings };
}

export function doctorText(r: DoctorResult): string {
  const lines = r.findings.map((f) => `${f.check}: ${f.file}:${f.line}${f.service === undefined ? "" : ` (${f.service})`}: ${f.detail}`);
  lines.push(`doctor: ${r.files.length} file(s), ${r.findings.length} finding(s)`);
  return `${lines.join("\n")}\n`;
}
