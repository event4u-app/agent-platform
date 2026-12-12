// What a project's repositories already say: Compose files, env templates,
// package manifests and a development-container file. Read only; nothing here
// runs a command. An env template is read for its key names: the value half of
// every line is dropped while parsing, so no value leaves this module.
import * as fs from "node:fs";
import * as path from "node:path";
import { type Document, isAlias, isMap, isPair, isScalar, isSeq, LineCounter, type Node, parseDocument, type YAMLMap } from "yaml";

/** Base Compose files in the order Compose itself looks for them. */
export const COMPOSE_BASE = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
const COMPOSE_ANY = /^(docker-)?compose(\.[A-Za-z0-9_-]+)*\.ya?ml$/;
const ENV_TEMPLATE = /^(?:[A-Za-z0-9_-]+)?\.env\.(example|dist|sample|template)$|^[A-Za-z0-9_-]+\.env\.(example|dist|sample|template)$/;
/** Folders below a repository root that commonly hold Compose files and env templates. */
export const SOURCE_DIRS = ["", "docker", ".docker"];

/** Repository-relative paths with forward slashes, the form the manifest uses. */
export const rel = (repo: string, file: string): string => path.relative(repo, file).split(path.sep).join("/");

function within(root: string, real: string): boolean {
  const r = path.relative(root, real);
  return r === "" || (r !== ".." && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
}

/**
 * The real path of `file` when it lies inside the real path of `root`, else null.
 * Every existing part is resolved through symlinks; a part that does not exist
 * yet is appended as written. A dangling link, or a root that cannot be
 * resolved, answers null. Use it before reading any file a repository names.
 */
export function insideReal(root: string, file: string): string | null {
  let realRoot: string;
  try {
    realRoot = fs.realpathSync.native(root);
  } catch {
    return null;
  }
  let probe = path.resolve(file);
  const rest: string[] = [];
  for (;;) {
    try {
      fs.lstatSync(probe);
      break;
    } catch {
      const up = path.dirname(probe);
      if (up === probe) return null;
      rest.unshift(path.basename(probe));
      probe = up;
    }
  }
  let real: string;
  try {
    real = path.join(fs.realpathSync.native(probe), ...rest);
  } catch {
    return null;
  }
  return within(realRoot, real) ? real : null;
}

/** Regular files of `dir` whose real path stays inside `repo`; a symlink that stays inside counts. */
function listFiles(repo: string, dir: string): string[] {
  if (insideReal(repo, dir) === null) return [];
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => {
        if (e.isFile()) return true;
        if (!e.isSymbolicLink()) return false;
        const real = insideReal(repo, path.join(dir, e.name));
        try {
          return real !== null && fs.statSync(real).isFile();
        } catch {
          return false;
        }
      })
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** A file of `repo` that exists and whose real path stays inside it. */
function readable(repo: string, file: string): boolean {
  const real = insideReal(repo, file);
  try {
    return real !== null && fs.statSync(real).isFile();
  } catch {
    return false;
  }
}

/** Compose files of a repository: base files first, then overrides, per source folder. */
export function findComposeFiles(repo: string): string[] {
  const out: string[] = [];
  for (const sub of SOURCE_DIRS) {
    const dir = path.join(repo, sub);
    const names = listFiles(repo, dir).filter((n) => COMPOSE_ANY.test(n));
    const base = COMPOSE_BASE.filter((n) => names.includes(n));
    out.push(...base.map((n) => path.join(dir, n)), ...names.filter((n) => !base.includes(n)).map((n) => path.join(dir, n)));
  }
  return out;
}

export function findEnvTemplates(repo: string): string[] {
  return SOURCE_DIRS.flatMap((sub) => listFiles(repo, path.join(repo, sub)).filter((n) => ENV_TEMPLATE.test(n)).map((n) => path.join(repo, sub, n)));
}

export interface KeyAt {
  readonly key: string;
  readonly line: number;
}

/** The key names of an env file, with their lines. Values are never kept. */
export function envKeys(file: string): KeyAt[] {
  const out: KeyAt[] = [];
  fs.readFileSync(file, "utf8")
    .split(/\r?\n/)
    .forEach((l, i) => {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l);
      if (m) out.push({ key: m[1] as string, line: i + 1 });
    });
  return out;
}

/** Whether a key name says it holds a credential. A name check only: no value is read. */
export const SECRET_KEY = /(PASSWORD|PASSWD|SECRET|TOKEN|PRIVATE_KEY|API_KEY|ACCESS_KEY|CLIENT_SECRET|DSN|CREDENTIAL)/i;

export interface At<T> {
  readonly value: T;
  readonly line: number;
}

export interface ComposeService {
  readonly name: string;
  readonly line: number;
  readonly image?: At<string>;
  readonly build?: At<string>;
  readonly containerName?: At<string>;
  /** Each `ports:` entry as written (short form) or as `published:target` (long form). */
  readonly ports: readonly At<string>[];
  readonly expose: readonly At<string>[];
  /** Bind mounts whose host side is absolute, home-relative or `$HOME`-based. */
  readonly absoluteMounts: readonly At<string>[];
  readonly privileged?: At<true>;
  readonly networkMode?: At<string>;
  readonly dependsOn: readonly string[];
  readonly envFiles: readonly At<string>[];
}

export interface Variable {
  readonly name: string;
  readonly line: number;
  /** `${X:-d}`, `${X-d}` give a default; `${X:?e}` and `${X?e}` require a value. */
  readonly hasDefault: boolean;
}

export interface ComposeFile {
  readonly file: string;
  readonly services: readonly ComposeService[];
  readonly externalNetworks: readonly At<string>[];
  readonly variables: readonly Variable[];
  readonly errors: readonly At<string>[];
}

/** `${NAME…}` and `$NAME` in Compose text; `$$` is a literal dollar. Comment lines are skipped. */
export function composeVariables(text: string): Variable[] {
  const out: Variable[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*#/.test(l)) return;
    const re = /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(:?[-?+][^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
    for (const m of l.matchAll(re)) {
      if (m[0] === "$$") continue;
      const name = (m[1] ?? m[3]) as string;
      const op = m[2] ?? "";
      out.push({ name, line: i + 1, hasDefault: /^:?-/.test(op) || /^:?\+/.test(op) });
    }
  });
  return out;
}

/** The host side of a bind mount is machine-bound when it is absolute or starts at the home folder. */
export function absoluteHost(source: string): boolean {
  return /^(\/|~|[A-Za-z]:[\\/]|\\\\|\$\{?HOME\b|\$\{?USERPROFILE\b)/.test(source);
}

function scalarText(n: unknown): string | undefined {
  return isScalar(n) && (typeof n.value === "string" || typeof n.value === "number") ? String(n.value) : undefined;
}

/** `${NAME<op>word}` → `${NAME<op>…}`, nested braces included: a default or error word never leaves this module. */
export function maskInterpolation(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(:?[-?+])/.exec(text.slice(i));
    if (!m) {
      out += text[i++];
      continue;
    }
    let depth = 1;
    let j = i + m[0].length;
    for (; j < text.length && depth > 0; j++) {
      if (text[j] === "{" && text[j - 1] === "$") depth++;
      else if (text[j] === "}") depth--;
    }
    out += `\${${m[1]}${m[2]}…}`;
    i = j;
  }
  return out;
}

/** Splits a short volume or port on the colons outside `${…}`. */
function splitOutside(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "$" && text[i + 1] === "{") {
      depth++;
      cur += "${";
      i++;
      continue;
    }
    if (c === "}" && depth > 0) depth--;
    if (c === ":" && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out;
}

/** A host side that is machine-bound as written, or an interpolation whose default is. */
function machineBoundHost(host: string): boolean {
  if (absoluteHost(host)) return true;
  const m = /^\$\{[A-Za-z_][A-Za-z0-9_]*:?-(.*)\}$/.exec(host);
  return m ? machineBoundHost(m[1] as string) : false;
}

type Deref = (n: unknown) => Node | undefined;

/** A key of a Compose map: its own entries first, then those merged in by `<<`, in order. */
function mapGet(m: YAMLMap, key: string, deref: Deref, depth = 0): Node | undefined {
  for (const p of m.items) if (isPair(p) && isScalar(p.key) && p.key.value === key) return deref(p.value);
  if (depth > 16) return undefined;
  for (const p of m.items) {
    if (!isPair(p) || !isScalar(p.key) || (p.key.value !== "<<" && typeof p.key.value !== "symbol")) continue;
    const v = deref(p.value);
    const sources = isSeq(v) ? v.items.map((x) => deref(x)) : [v];
    for (const src of sources) {
      if (!isMap(src)) continue;
      const found = mapGet(src, key, deref, depth + 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Reads one Compose file. A file that does not parse yields its errors and no services. */
export function readCompose(file: string): ComposeFile {
  const text = fs.readFileSync(file, "utf8");
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, prettyErrors: false, merge: true });
  const deref: Deref = (n) => {
    let cur = n;
    for (let i = 0; i < 16 && isAlias(cur); i++) cur = cur.resolve(doc as Document);
    return isAlias(cur) ? undefined : ((cur as Node | null) ?? undefined);
  };
  const get = (m: YAMLMap, key: string): Node | undefined => mapGet(m, key, deref);
  const masked = (n: unknown): string | undefined => {
    const t = scalarText(n);
    return t === undefined ? undefined : maskInterpolation(t);
  };
  const line = (n: Node | null | undefined): number => (n?.range ? lc.linePos(n.range[0]).line : 0);
  const at = <T>(value: T, n: Node | null | undefined): At<T> => ({ value, line: line(n) });
  const errors = doc.errors.map((e) => ({ value: e.message.split("\n")[0] as string, line: lc.linePos(e.pos[0]).line }));
  const services: ComposeService[] = [];
  const externalNetworks: At<string>[] = [];
  const root = deref(doc.contents);
  if (!errors.length && isMap(root)) {
    const svc = get(root, "services");
    if (isMap(svc)) {
      for (const pair of svc.items) {
        if (!isPair(pair) || !isScalar(pair.key) || typeof pair.key.value === "symbol" || pair.key.value === "<<") continue;
        const name = String(pair.key.value);
        const body = deref(pair.value);
        const s = {
          name,
          line: line(pair.key as Node),
          ports: [] as At<string>[],
          expose: [] as At<string>[],
          absoluteMounts: [] as At<string>[],
          dependsOn: [] as string[],
          envFiles: [] as At<string>[],
        } as { -readonly [K in keyof ComposeService]: ComposeService[K] } & { ports: At<string>[]; expose: At<string>[]; absoluteMounts: At<string>[]; dependsOn: string[]; envFiles: At<string>[] };
        if (isMap(body)) {
          const image = get(body, "image");
          if (masked(image)) s.image = at(masked(image) as string, image);
          const build = get(body, "build");
          if (masked(build)) s.build = at(masked(build) as string, build);
          else if (isMap(build)) s.build = at(masked(get(build, "context")) ?? ".", build);
          const cn = get(body, "container_name");
          if (masked(cn)) s.containerName = at(masked(cn) as string, cn);
          const ports = get(body, "ports");
          if (isSeq(ports)) for (const item of ports.items) {
            const p = deref(item);
            if (masked(p)) s.ports.push(at(masked(p) as string, p));
            else if (isMap(p)) s.ports.push(at(`${masked(get(p, "published")) ?? ""}:${masked(get(p, "target")) ?? ""}`, p));
          }
          const expose = get(body, "expose");
          if (isSeq(expose)) for (const item of expose.items) {
            const p = deref(item);
            if (masked(p)) s.expose.push(at(masked(p) as string, p));
          }
          const vols = get(body, "volumes");
          if (isSeq(vols)) for (const item of vols.items) {
            const v = deref(item);
            const short = scalarText(v);
            if (short !== undefined) {
              const parts = splitOutside(short);
              // A Windows drive letter is the one colon that belongs to the host side.
              const hostSide = /^[A-Za-z]$/.test(parts[0] as string) && parts.length > 2 ? `${parts[0]}:${parts[1]}` : (parts[0] as string);
              if (parts.length > 1 && machineBoundHost(hostSide)) s.absoluteMounts.push(at(maskInterpolation(short), v));
            } else if (isMap(v)) {
              const src = scalarText(get(v, "source"));
              const type = scalarText(get(v, "type"));
              if (src && (type === undefined || type === "bind") && machineBoundHost(src)) s.absoluteMounts.push(at(maskInterpolation(src), v));
            }
          }
          const priv = get(body, "privileged");
          if (isScalar(priv) && priv.value === true) s.privileged = at(true as const, priv);
          const nm = get(body, "network_mode");
          if (masked(nm)) s.networkMode = at(masked(nm) as string, nm);
          const dep = get(body, "depends_on");
          if (isSeq(dep)) for (const d of dep.items) { const t = scalarText(deref(d)); if (t) s.dependsOn.push(t); }
          else if (isMap(dep)) for (const d of dep.items) if (isPair(d) && isScalar(d.key)) s.dependsOn.push(String(d.key.value));
          const ef = get(body, "env_file");
          if (masked(ef)) s.envFiles.push(at(masked(ef) as string, ef));
          else if (isSeq(ef)) for (const item of ef.items) {
            const f = deref(item);
            const t = masked(f) ?? (isMap(f) ? masked(get(f, "path")) : undefined);
            if (t) s.envFiles.push(at(t, f));
          }
        }
        services.push(s);
      }
    }
    const nets = get(root, "networks");
    if (isMap(nets)) {
      for (const pair of nets.items) {
        if (!isPair(pair) || !isScalar(pair.key)) continue;
        const pv = deref(pair.value);
        if (!isMap(pv)) continue;
        const ext = get(pv, "external");
        if (isScalar(ext) && ext.value === true) externalNetworks.push(at(String(pair.key.value), pair.key as Node));
        else if (isMap(ext)) externalNetworks.push(at(String(pair.key.value), pair.key as Node));
      }
    }
  }
  return { file, services, externalNetworks, variables: errors.length ? [] : composeVariables(text), errors };
}

/** JSON with comments (`//`, `/* *\/`) and trailing commas, as development-container files allow. String contents are never touched. */
export function parseJsonc(text: string): unknown {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) out += text[i++] === "\n" ? "\n" : "";
      i++;
    } else if (c === "}" || c === "]") {
      // A trailing comma: the last non-blank character written outside a string.
      const trimmed = out.replace(/\s+$/, "");
      if (trimmed.endsWith(",")) out = trimmed.slice(0, -1) + out.slice(trimmed.length);
      out += c;
    } else out += c;
  }
  return JSON.parse(out);
}

export interface DevContainer {
  readonly file: string;
  /** Compose files it names, absolute. */
  readonly composeFiles: readonly string[];
  readonly service?: string;
  readonly runServices: readonly string[];
  readonly forwardPorts: readonly (number | string)[];
  /** Compose files it names whose real path leaves the repository; never read. */
  readonly outside?: readonly string[];
  readonly error?: string;
}

export function findDevContainer(repo: string): DevContainer | null {
  for (const cand of [path.join(repo, ".devcontainer", "devcontainer.json"), path.join(repo, ".devcontainer.json")]) {
    if (!readable(repo, cand)) continue;
    try {
      const j = parseJsonc(fs.readFileSync(cand, "utf8")) as Record<string, unknown>;
      const dcf = j.dockerComposeFile;
      const list = typeof dcf === "string" ? [dcf] : Array.isArray(dcf) ? dcf.filter((x): x is string => typeof x === "string") : [];
      const named = list.map((f) => path.resolve(path.dirname(cand), f));
      const outside = named.filter((f) => insideReal(repo, f) === null);
      return {
        file: cand,
        composeFiles: named.filter((f) => !outside.includes(f)),
        ...(outside.length ? { outside } : {}),
        ...(typeof j.service === "string" ? { service: j.service } : {}),
        runServices: Array.isArray(j.runServices) ? j.runServices.filter((x): x is string => typeof x === "string") : [],
        forwardPorts: Array.isArray(j.forwardPorts) ? j.forwardPorts.filter((x): x is number | string => typeof x === "number" || typeof x === "string") : [],
      };
    } catch (e) {
      return { file: cand, composeFiles: [], runServices: [], forwardPorts: [], error: (e as Error).message };
    }
  }
  return null;
}

export interface PackageManifest {
  readonly file: string;
  readonly kind: "npm" | "composer";
  readonly name?: string;
  /** npm script names (never their command text). */
  readonly scripts: readonly string[];
  readonly error?: string;
}

export function findPackageManifests(repo: string): PackageManifest[] {
  const out: PackageManifest[] = [];
  for (const [name, kind] of [["package.json", "npm"], ["composer.json", "composer"]] as const) {
    const file = path.join(repo, name);
    if (!readable(repo, file)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      const scripts = j.scripts && typeof j.scripts === "object" ? Object.keys(j.scripts as object).sort() : [];
      out.push({ file, kind, ...(typeof j.name === "string" ? { name: j.name } : {}), scripts });
    } catch (e) {
      out.push({ file, kind, scripts: [], error: (e as Error).message });
    }
  }
  return out;
}

