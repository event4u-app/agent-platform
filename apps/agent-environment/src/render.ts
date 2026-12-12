// Values, not copies (D9): each service's env is rendered from a template in its
// repository, the environment's coordinates, the switches and named secrets.
// The result lives in the home, outside every tree, and reaches containers as
// container environment. Secrets are read here, by this process only, from the
// main checkout's .env; their values never leave the rendered files.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { effectPlaceholders, effectValues, envPrefix } from "./effects.js";
import { refused } from "./errors.js";
import type { GuardInput } from "./guard.js";
import { exists, writeGuarded, writeRendered } from "./home.js";
import type { EnvSpec, Manifest, Meaning } from "./manifest.js";

export interface Coordinates {
  id: string;
  project: string;
  tree: string;
  slot: number;
  port: number;
  url: string;
  composeProject: string;
}

export interface DbCoordinates {
  name: string;
  database: string;
  host: string;
  port: number;
}

export interface RenderContext {
  manifest: Manifest;
  coords: Coordinates;
  databases: DbCoordinates[];
  switches: Record<string, string>;
  /** service → KEY → value the switches' current states give a dependent part (selection.ts). */
  meanings?: Meaning;
  /** repository key → folder it runs from. */
  trees: Record<string, { dir: string }>;
}

/** KEY=value lines; `export`, quotes and comments as dotenv files use them. */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2] as string;
    if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
      const dq = v.startsWith('"');
      v = v.slice(1, -1);
      if (dq) v = v.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    } else {
      v = v.replace(/\s+#.*$/, "");
    }
    out[m[1] as string] = v;
  }
  return out;
}

/** The named keys of `<main checkout>/.env`; a missing key is refused by its name. */
export function readSecrets(mainDir: string, keys: readonly string[], where: string): Record<string, string> {
  if (!keys.length) return {};
  const file = path.join(mainDir, ".env");
  let all: Record<string, string>;
  try {
    all = parseDotenv(fs.readFileSync(file, "utf8"));
  } catch {
    throw refused(`${where} names secrets (${keys.join(", ")}), but ${file} cannot be read; put them there (it stays in the main checkout)`);
  }
  const out: Record<string, string> = {};
  for (const k of keys) {
    if (!(k in all) || all[k] === "") throw refused(`${where}: the secret ${k} is not set in ${file}`);
    out[k] = all[k] as string;
  }
  return out;
}

function placeholders(ctx: RenderContext): Record<string, string> {
  const c = ctx.coords;
  const p: Record<string, string> = {
    "env.id": c.id,
    "env.project": c.project,
    "env.tree": c.tree,
    "env.slot": String(c.slot),
    "env.port": String(c.port),
    "env.url": c.url,
    "env.compose_project": c.composeProject,
    "env.prefix": envPrefix(c.project, c.slot),
    ...effectPlaceholders(ctx.manifest),
  };
  for (const d of ctx.databases) {
    p[`db.${d.name}.name`] = d.database;
    p[`db.${d.name}.host`] = d.host;
    p[`db.${d.name}.port`] = String(d.port);
  }
  for (const [k, v] of Object.entries(ctx.switches)) p[`switch.${k}`] = v;
  return p;
}

export function substitute(value: string, values: Record<string, string>, where: string): string {
  return value.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_, name: string) => {
    if (!(name in values)) throw refused(`${where}: no placeholder {{${name}}} (known: ${Object.keys(values).sort().join(", ")})`);
    return values[name] as string;
  });
}

/**
 * Hosts a rendered value may not point at (S6): a browser-facing http(s)
 * address on loopback with any port but the environment's own, the engine's
 * host alias, and every host the manifest lists. The message names the key, never
 * the value.
 */
export function forbiddenHost(value: string, ownPort: number, listed: readonly string[]): string | null {
  if (/host\.docker\.internal|gateway\.docker\.internal/i.test(value)) return "the engine's host alias (another stack on this machine)";
  for (const m of value.matchAll(/https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::(\d+))?/gi)) {
    const port = m[2] ? Number(m[2]) : 80;
    if (port !== ownPort) return `${m[1]}:${port}, an address on the viewer's own machine; use {{env.url}} or a relative address`;
  }
  const tokens = value.toLowerCase().match(/[a-z0-9.-]+/g) ?? [];
  for (const h of listed) if (tokens.some((t) => t === h || t.endsWith(`.${h}`))) return `${h}, a host the manifest forbids`;
  return null;
}

export interface RenderedSpec {
  values: Record<string, string>;
  secretKeys: string[];
}

/** The spec of a service the manifest gives no env: entry but a switch or an effect gives values. */
export const EMPTY_SPEC: EnvSpec = { repository: null, template: null, values: {}, secrets: [], deliver: { kind: "environment" } };

/**
 * Template, then values, then secrets, then what the switches give (`extra`),
 * then the effects: a queue prefix, mail and outbound keys win over everything,
 * so no template value sends mail or money out of an environment.
 */
export function renderSpec(spec: EnvSpec, ctx: RenderContext, where: string, svc?: string): RenderedSpec {
  const m = ctx.manifest;
  const repoKey = spec.repository;
  const baseDir = repoKey ? (ctx.trees[repoKey]?.dir ?? (m.repositories[repoKey]?.path as string)) : m.dir;
  const values: Record<string, string> = {};
  if (spec.template) {
    const file = path.resolve(baseDir, spec.template);
    try {
      Object.assign(values, parseDotenv(fs.readFileSync(file, "utf8")));
    } catch {
      throw refused(`${where}.template: ${file} cannot be read`);
    }
  }
  const ph = placeholders(ctx);
  for (const [k, v] of Object.entries(spec.values)) values[k] = substitute(v, ph, `${where}.values.${k}`);
  const mainDir = repoKey ? (m.repositories[repoKey]?.path as string) : m.dir;
  const secrets = readSecrets(mainDir, spec.secrets, where);
  Object.assign(values, secrets);
  if (svc !== undefined) {
    for (const [k, v] of Object.entries(ctx.meanings?.[svc] ?? {})) values[k] = substitute(v, ph, `${where} (switch value ${k})`);
    for (const [k, v] of Object.entries(effectValues(m)[svc] ?? {})) values[k] = substitute(v, ph, `${where} (effect ${k})`);
  }
  for (const [k, v] of Object.entries(values)) {
    const bad = forbiddenHost(v, ctx.coords.port, m.forbiddenHosts);
    if (bad) throw refused(`${where}: ${k} points at ${bad}; nothing was started`, { key: k });
    if (/[\r\n]/.test(v) || v.includes("'")) throw refused(`${where}: ${k} holds a line break or a single quote, which an env file cannot carry unchanged`, { key: k });
  }
  return { values, secretKeys: [...spec.secrets] };
}

/** Single-quoted, so Compose interpolates nothing inside a rendered value. */
export const envFileText = (values: Record<string, string>): string =>
  Object.keys(values)
    .sort()
    .map((k) => `${k}='${values[k]}'\n`)
    .join("");

export interface RenderResult {
  /** service → the rendered env file in the home (container environment delivery). */
  envFiles: Record<string, string>;
  /** service → keys the rendered file sets (removed from the service's own environment:). */
  keys: Record<string, string[]>;
  composeEnvFile: string;
  treeFiles: { path: string; sha256: string }[];
  secretKeys: string[];
}

export const TREE_FILE_HEADER = (id: string): string => `# agent-environment ${id}: generated for this environment and removed with it; an edit is kept and reported\n`;

/** Writes every rendered file. `renderedDir` is the environment's env/ folder in the home. */
export function renderAll(ctx: RenderContext, renderedDir: string, previous: readonly { path: string; sha256: string }[], guard?: GuardInput): RenderResult {
  const m = ctx.manifest;
  const out: RenderResult = { envFiles: {}, keys: {}, composeEnvFile: path.join(renderedDir, "compose.env"), treeFiles: [], secretKeys: [] };
  const compose = m.compose.env ? renderSpec(m.compose.env, ctx, "compose.env") : { values: {}, secretKeys: [] };
  writeRendered(out.composeEnvFile, envFileText(compose.values));
  out.secretKeys.push(...compose.secretKeys);
  const services = [...new Set([...Object.keys(m.env), ...Object.keys(ctx.meanings ?? {}), ...Object.keys(effectValues(m))])];
  for (const svc of services) {
    const spec = m.env[svc] ?? EMPTY_SPEC;
    const r = renderSpec(spec, ctx, `env.${svc}`, svc);
    out.secretKeys.push(...r.secretKeys);
    if (spec.deliver.kind === "environment") {
      const file = path.join(renderedDir, `${svc}.env`);
      writeRendered(file, envFileText(r.values));
      out.envFiles[svc] = file;
      out.keys[svc] = Object.keys(r.values);
      continue;
    }
    const base = spec.repository ? (ctx.trees[spec.repository]?.dir as string) : m.dir;
    const target = path.join(base, spec.deliver.path);
    const text = TREE_FILE_HEADER(ctx.coords.id) + envFileText(r.values);
    if (exists(target)) {
      const was = previous.find((f) => f.path === target);
      if (!was || hashFile(target) !== was.sha256) {
        throw refused(`env.${svc}.deliver: ${target} exists and was not written by this environment (or was edited since); it is left as it is, nothing was started`, { file: target });
      }
    }
    writeGuarded("environment.tree-file", target, text, guard, false);
    out.treeFiles.push({ path: target, sha256: sha256(text) });
  }
  return out;
}

export const sha256 = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");
export const hashFile = (file: string): string => sha256(fs.readFileSync(file));

/** Removes the tree files this environment wrote and did not see edited; returns the ones left. */
export function removeTreeFiles(files: readonly { path: string; sha256: string }[]): { removed: string[]; kept: string[] } {
  const removed: string[] = [];
  const kept: string[] = [];
  for (const f of files) {
    if (!exists(f.path)) continue;
    if (hashFile(f.path) === f.sha256) {
      fs.rmSync(f.path, { force: true });
      removed.push(f.path);
    } else kept.push(f.path);
  }
  return { removed, kept };
}
