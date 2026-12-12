// `plan`: what `up` would start, under which names, on which port, from which
// tree per part, with which clocks. Writes nothing.
import * as fs from "node:fs";
import * as path from "node:path";

import { refused, usage } from "./errors.js";
import type { Env } from "./home.js";
import { type Clock, formatClock, loadManifest, MANIFEST_FILE, parseClock, refPath, resolveRef } from "./manifest.js";
import { findEnvironmentRepository } from "./project.js";
import { readStore } from "./stores.js";

export interface PlanInput {
  readonly env: Env;
  readonly cwd: string;
  readonly manifest?: string;
  readonly tree: string;
  /** Part → folder given on the command line. */
  readonly treeDirs: Readonly<Record<string, string>>;
  readonly for?: string;
  /** Part → `on` | `off` for switchable parts. */
  readonly switches: Readonly<Record<string, string>>;
}

export type ClockSource = "flag" | "manifest" | "built-in";

export interface PlanClock {
  readonly value: string;
  readonly source: ClockSource;
}

export interface PlanPart {
  readonly name: string;
  readonly repository: string;
  readonly on: boolean;
  readonly switch: "on" | "off" | null;
  readonly source: { readonly kind: "flag" | "tree" | "checkout"; readonly dir: string };
  readonly mode: "development" | "built";
  readonly services: readonly string[];
}

export interface PlanProblem {
  readonly key: string;
  readonly message: string;
}

export interface PlanResult {
  readonly manifest: string;
  readonly environment: string;
  readonly project: string;
  readonly tree: string;
  readonly slot: { readonly number: number; readonly reserved: boolean };
  readonly compose_project: string;
  readonly entry: {
    readonly host: string;
    readonly port: number;
    readonly url: string;
    readonly routes: readonly { readonly path: string; readonly service: string; readonly port: number }[];
  };
  readonly compose_files: readonly string[];
  readonly parts: readonly PlanPart[];
  readonly clocks: { readonly lifetime: PlanClock; readonly retention: PlanClock; readonly share: PlanClock; readonly warning: PlanClock };
  readonly data: { readonly class: "synthetic" | "real" };
  readonly problems: readonly PlanProblem[];
  readonly written: false;
}

/** The built-in clock values: owner answers OQ-1 and OQ-3 of the roadmap, until the reading page (0.8) argues for others. */
export const BUILT_IN = {
  lifetime: "8h",
  retention: "7d",
  share: "2h",
  shareReal: "30m",
  warning: "15m",
  portBase: 41000,
} as const;

const TREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const clock = (text: string): Clock => parseClock(text) as Clock;

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The slot of `id` in the home's slots store, else the lowest free one. Never creates the home. */
function slotFor(env: Env, id: string): { slot: { number: number; reserved: boolean }; problems: PlanProblem[] } {
  const text = readStore(env, "slots", []);
  if (text === null) return { slot: { number: 1, reserved: false }, problems: [] };
  let used: Record<string, unknown> = {};
  const bad: string[] = [];
  try {
    const data = JSON.parse(text) as { slots?: unknown };
    if (typeof data.slots !== "object" || data.slots === null || Array.isArray(data.slots)) throw new Error("no `slots` map");
    for (const [k, v] of Object.entries(data.slots as Record<string, unknown>)) {
      if (/^[1-9][0-9]*$/.test(k) && Number.isSafeInteger(Number(k))) used[k] = v;
      else bad.push(k);
    }
  } catch (e) {
    return { slot: { number: 1, reserved: false }, problems: [{ key: "slots", message: `slots.json in the home cannot be read: ${(e as Error).message}` }] };
  }
  const problems: PlanProblem[] = bad.map((k) => ({ key: "slots", message: `slots.json has the key ${JSON.stringify(k)}, which is no slot number (a positive whole number); it is ignored` }));
  const held = Object.entries(used).find(([, v]) => v === id);
  if (held) return { slot: { number: Number(held[0]), reserved: true }, problems };
  let n = 1;
  while (String(n) in used) n++;
  return { slot: { number: n, reserved: false }, problems };
}

export function plan(input: PlanInput): PlanResult {
  let chosen = input.manifest;
  if (chosen === undefined && !fs.existsSync(path.join(input.cwd, MANIFEST_FILE))) {
    const repo = findEnvironmentRepository(input.cwd);
    if (repo !== null) {
      if (!repo.parsed.environment) throw refused(`${repo.file} has only a project section; agent-environment init proposes the environment section`, { file: repo.file });
      chosen = repo.file;
    }
  }
  const given = path.resolve(chosen ?? input.cwd);
  const m = loadManifest(given);
  const manifestFile = path.join(m.dir, isDir(given) ? MANIFEST_FILE : path.basename(given));
  if (!TREE_NAME.test(input.tree)) throw usage(`--tree ${JSON.stringify(input.tree)}: a tree name matches ${TREE_NAME.source}`);
  const parts = m.environment.parts;
  for (const [name, dir] of Object.entries(input.treeDirs)) {
    if (!(name in parts)) throw usage(`--tree-dir ${name}: no such part (parts: ${Object.keys(parts).join(", ")})`);
    if (!isDir(dir)) throw refused(`--tree-dir ${name}=${dir}: not a folder`);
  }
  for (const [name, value] of Object.entries(input.switches)) {
    const part = parts[name];
    if (!part) throw usage(`--switch ${name}: no such part (parts: ${Object.keys(parts).join(", ")})`);
    if (value !== "on" && value !== "off") throw usage(`--switch ${name}=${value}: expected on or off`);
    if (part.switch === undefined) throw refused(`--switch ${name}: part ${name} always runs; it has no switch in the manifest`);
  }
  let flagFor: Clock | undefined;
  if (input.for !== undefined) {
    const c = parseClock(input.for);
    if (c === null) throw usage(`--for ${JSON.stringify(input.for)}: expected <n>m, <n>h, <n>d or never`);
    flagFor = c;
  }

  const environment = `${m.name}@${input.tree}`;
  const outParts: PlanPart[] = Object.entries(parts).map(([name, p]) => {
    const switched = input.switches[name];
    const on = switched !== undefined ? switched === "on" : p.switch === undefined ? true : p.switch === "on";
    const main = m.environment.repositories[p.repository] as string;
    const flagDir = input.treeDirs[name];
    const treeDir = path.join(main, ".worktrees", input.tree);
    let source: PlanPart["source"];
    if (flagDir !== undefined) source = { kind: "flag", dir: flagDir };
    else if (input.tree === "main") source = { kind: "checkout", dir: main };
    else if (isDir(treeDir)) source = { kind: "tree", dir: treeDir };
    else source = { kind: "checkout", dir: main };
    const mode = source.kind === "checkout" && input.tree !== "main" ? "built" : "development";
    return { name, repository: p.repository, on, switch: p.switch ?? null, source, mode, services: p.services };
  });

  const problems: PlanProblem[] = [];
  const { slot, problems: slotProblems } = slotFor(input.env, environment);
  problems.push(...slotProblems);

  const composeFiles = m.environment.compose.map((ref, i) => {
    const file = refPath(m, ref);
    try {
      resolveRef(m, ref);
    } catch (e) {
      problems.push({ key: `environment.compose[${i}]`, message: (e as Error).message });
      return file;
    }
    if (!fs.existsSync(file)) problems.push({ key: `environment.compose[${i}]`, message: `${ref.repository}:${ref.path} does not exist at ${file}` });
    return file;
  });

  const port = (m.environment.entry.portBase ?? BUILT_IN.portBase) + slot.number;
  const routes = Object.entries(m.environment.entry.routes)
    .map(([p, r]) => ({ path: p, service: r.service, port: r.port }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const life = m.environment.lifetime;
  const pick = (flag: Clock | undefined, manifest: Clock | undefined, builtIn: string): PlanClock => {
    if (flag !== undefined) return { value: formatClock(flag), source: "flag" };
    if (manifest !== undefined) return { value: formatClock(manifest), source: "manifest" };
    return { value: builtIn, source: "built-in" };
  };
  const lifetime = pick(flagFor, life.default, BUILT_IN.lifetime);
  const retention = pick(undefined, life.retention, BUILT_IN.retention);
  const share = pick(undefined, life.share, m.environment.data.class === "real" ? BUILT_IN.shareReal : BUILT_IN.share);

  const max = life.maximum;
  if (max !== undefined) {
    const effective = flagFor ?? life.default ?? clock(BUILT_IN.lifetime);
    const longer = (c: Clock): boolean => (c === "never" ? max !== "never" : max !== "never" && c.ms > max.ms);
    if (longer(effective)) {
      const what = flagFor !== undefined ? `--for ${formatClock(flagFor)}` : `the manifest default ${formatClock(effective)}`;
      problems.push({ key: "environment.lifetime", message: `${what} is longer than the project's maximum ${formatClock(max)}; a person must allow it (an agent session may not)` });
    }
  }

  return {
    manifest: manifestFile,
    environment,
    project: m.name,
    tree: input.tree,
    slot,
    compose_project: `${m.name}-env${slot.number}`,
    entry: { host: "127.0.0.1", port, url: `http://127.0.0.1:${port}/`, routes },
    compose_files: composeFiles,
    parts: outParts,
    clocks: { lifetime, retention, share, warning: { value: BUILT_IN.warning, source: "built-in" } },
    data: { class: m.environment.data.class },
    problems,
    written: false,
  };
}

export function planText(r: PlanResult): string {
  const out: string[] = [];
  out.push(`environment: ${r.environment}`);
  out.push(`slot ${r.slot.number} (${r.slot.reserved ? "reserved" : "next free, not reserved"}), compose project ${r.compose_project}`);
  out.push(`url: ${r.entry.url}`);
  for (const route of r.entry.routes) out.push(`  ${route.path} -> ${route.service}:${route.port}`);
  out.push("parts:");
  for (const p of r.parts) out.push(`  ${p.name} ${p.on ? "on" : "off"}${p.switch ? ` (switch, default ${p.switch})` : ""}: ${p.source.kind} ${p.source.dir}, ${p.mode}, services ${p.services.join(", ")}`);
  out.push("clocks:");
  for (const [name, c] of Object.entries(r.clocks)) out.push(`  ${name} ${c.value} (${c.source})`);
  out.push(`data: ${r.data.class}`);
  if (r.problems.length) {
    out.push("problems:");
    for (const p of r.problems) out.push(`  ${p.key}: ${p.message}`);
  }
  out.push("nothing was written");
  return `${out.join("\n")}\n`;
}
