// Values, not copies (D9): each service's env is rendered from a template in its
// repository, the environment's coordinates, the switches and named secrets.
// The result lives in the home, outside every tree, and reaches containers as
// container environment. Secrets are read here, by this process only, from the
// main checkout's .env; their values never leave the rendered files.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { effectPlaceholders, effectValues, envPrefix } from "./effects.js";
import { refused } from "./errors.js";
import { exists, writeRendered } from "./home.js";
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

/** Untouched 1.2: a rendered file meant for a path of a tree; where it goes (a mount or the tree) is decided against the model. */
export interface FileDelivery {
  service: string;
  /** The path in the tree the file stands for. */
  treePath: string;
  /** The rendered copy in the home. */
  homeFile: string;
  text: string;
  /** Asked for as a tree file for a host-side tool. */
  host: boolean;
}

/** Untouched 1.3: a rendered file in the home and the container path it is mounted at. */
export interface RenderedMount {
  source: string;
  target: string;
}

/**
 * A file this environment keeps in a tree (untouched 1.2): a tree file it wrote (`file`, with its hash), or an empty
 * mount point it made before the engine could (`stub-file`, `stub-dir`). `remove` takes each back only while it is
 * unchanged. Older records carry no kind: a written file.
 */
export interface TreeFile {
  path: string;
  sha256: string;
  kind?: "file" | "stub-file" | "stub-dir";
}

export interface RenderResult {
  /** service → the rendered env file in the home (container environment delivery). */
  envFiles: Record<string, string>;
  /** service → keys the rendered file sets (removed from the service's own environment:). */
  keys: Record<string, string[]>;
  composeEnvFile: string;
  /** File deliveries, rendered into the home; placed by `placeDeliveries`. */
  deliveries: FileDelivery[];
  /** service → files of the manifest's `mounts`, rendered into the home. */
  mounts: Record<string, RenderedMount[]>;
  secretKeys: string[];
}

export const TREE_FILE_HEADER = (id: string): string => `# agent-environment ${id}: generated for this environment and removed with it; an edit is kept and reported\n`;

/** Writes every rendered file into the home; nothing into a tree. `renderedDir` is the environment's env/ folder in the home. */
export function renderAll(ctx: RenderContext, renderedDir: string): RenderResult {
  const m = ctx.manifest;
  const out: RenderResult = { envFiles: {}, keys: {}, composeEnvFile: path.join(renderedDir, "compose.env"), deliveries: [], mounts: {}, secretKeys: [] };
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
    const text = TREE_FILE_HEADER(ctx.coords.id) + envFileText(r.values);
    const homeFile = path.join(renderedDir, "files", svc, ...spec.deliver.path.split(/[\\/]/));
    writeRendered(homeFile, text);
    out.deliveries.push({ service: svc, treePath: path.join(base, spec.deliver.path), homeFile, text, host: spec.deliver.host });
  }
  const ph = placeholders(ctx);
  for (const [svc, list] of Object.entries(m.mounts)) {
    out.mounts[svc] = list.map((mt, i) => {
      const where = `mounts.${svc}[${i}]`;
      let raw = mt.text;
      if (mt.template !== null) {
        const baseDir = mt.repository ? (ctx.trees[mt.repository]?.dir ?? (m.repositories[mt.repository]?.path as string)) : m.dir;
        const file = path.resolve(baseDir, mt.template);
        try {
          raw = fs.readFileSync(file, "utf8");
        } catch {
          throw refused(`${where}.template: ${file} cannot be read`);
        }
      }
      const text = substitute(raw as string, ph, where);
      const bad = forbiddenHost(text, ctx.coords.port, m.forbiddenHosts);
      if (bad) throw refused(`${where}: the file for ${mt.target} points at ${bad}; nothing was started`);
      const source = path.join(renderedDir, "mounts", svc, `${i}-${path.posix.basename(mt.target)}`);
      writeRendered(source, text);
      return { source, target: mt.target };
    });
  }
  return out;
}

/** Hides nothing: asks git which of `paths` (absolute, in `tree`) it ignores. Null when git cannot answer. */
export function ignoredByGit(tree: string, paths: readonly string[]): Set<string> | null {
  if (!paths.length) return new Set();
  // Relative, slash-separated paths in and out: git echoes what it was given, and an absolute Windows path comes back
  // in another spelling (drive case, separators, a short temp folder name) that would never match.
  const rel = paths.map((p) => path.relative(tree, p).split(path.sep).join("/"));
  const r = spawnSync("git", ["-C", tree, "check-ignore", "-z", "--stdin"], { encoding: "utf8", shell: false, windowsHide: true, input: rel.map((x) => `${x}\0`).join(""), env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (r.error || (r.status !== 0 && r.status !== 1)) return null;
  const said = new Set((r.stdout ?? "").split("\0").filter(Boolean));
  const out = new Set<string>();
  rel.forEach((x, i) => {
    if (said.has(x)) out.add(path.resolve(paths[i] as string));
  });
  return out;
}

/**
 * Untouched 1.2: whether a tree file may be written for a host-side tool: git ignores it, and it is not a file this
 * environment did not write (ignored is a git classification, not a licence to overwrite). Returns the refusal, or null.
 */
export function treeFileRefusal(where: string, target: string, tree: string, previous: readonly TreeFile[]): string | null {
  if (exists(target)) {
    const was = previous.find((f) => f.path === target && (f.kind ?? "file") === "file");
    if (!was || hashFile(target) !== was.sha256) return `${where}: ${target} exists and was not written by this environment (or was edited since); it is left as it is`;
  }
  const ignored = ignoredByGit(tree, [target]);
  if (ignored === null) return `${where}: git cannot say whether ${target} is ignored (is ${tree} a git checkout?); a file is written into a tree only where git ignores it, so it is not written`;
  if (!ignored.has(path.resolve(target))) return `${where}: git does not ignore ${target}, so it would show in git status; mount it instead (a bind mount of the service holding the path, or mounts:), or ignore it in the project yourself`;
  return null;
}

export const sha256 = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");
export const hashFile = (file: string): string => sha256(fs.readFileSync(file));

/**
 * Removes the tree files this environment wrote and did not see edited, and the empty mount points it made (deepest
 * first, each only while still empty); returns the ones left.
 */
export function removeTreeFiles(files: readonly TreeFile[]): { removed: string[]; kept: string[] } {
  const removed: string[] = [];
  const kept: string[] = [];
  const order = [...files].sort((a, b) => b.path.length - a.path.length);
  for (const f of order) {
    if (!exists(f.path)) continue;
    const kind = f.kind ?? "file";
    let st: fs.Stats;
    try {
      st = fs.lstatSync(f.path);
    } catch {
      continue;
    }
    // Recorded through real paths: a folder on the way that is a link now (or another folder) is not touched.
    let parentReal: string | null = null;
    try {
      parentReal = fs.realpathSync.native(path.dirname(f.path));
    } catch {
      parentReal = null;
    }
    const untouched = parentReal === path.dirname(f.path) && (kind === "stub-dir" ? st.isDirectory() && fs.readdirSync(f.path).length === 0 : st.isFile() && hashFile(f.path) === f.sha256);
    if (!untouched) {
      kept.push(f.path);
      continue;
    }
    try {
      if (kind === "stub-dir") fs.rmdirSync(f.path);
      else fs.rmSync(f.path, { force: true });
      removed.push(f.path);
    } catch {
      // A mount point the engine made as another user (Linux) cannot be removed by this process: named, never forced.
      kept.push(f.path);
    }
  }
  return { removed, kept };
}
