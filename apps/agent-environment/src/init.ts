// `init`: reads a project's repositories and proposes agent-environment.yml.
import * as fs from "node:fs";
import * as path from "node:path";

import { refused, usage } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import type { Env } from "./home.js";
import { MANIFEST_FILE, NAME, parseProjectFile, PROJECT_ID } from "./manifest.js";
import { findEnvironmentRepository } from "./project.js";
import { COMPOSE_BASE, envKeys, findComposeFiles, findDevContainer, findEnvTemplates, findPackageManifests, readCompose, rel, SECRET_KEY, type ComposeService } from "./sources.js";

export interface InitInput {
  readonly env: Env;
  readonly cwd: string;
  /** Repositories to read; none means the current folder. */
  readonly repos: readonly { readonly role?: string; readonly dir: string }[];
  readonly name?: string;
  /** The environment repository to write into; absent: the main (first) repository. */
  readonly into?: string;
  readonly write: boolean;
  readonly guard: GuardInput;
  readonly falsePositive: readonly number[];
}

export interface ProposalLine {
  /** 1-based line of the proposed YAML. */
  readonly line: number;
  /** `<repository role>:<relative path>:<line>` the line was read from; null for a line init decided itself. */
  readonly source: string | null;
}

export interface Undecided {
  /** The manifest key the decision belongs to. */
  readonly key: string;
  readonly reason: string;
  readonly sources: readonly string[];
}

export interface InitResult {
  readonly name: string;
  readonly target: string;
  readonly written: boolean;
  readonly yaml: string;
  readonly lines: readonly ProposalLine[];
  readonly undecided: readonly Undecided[];
  readonly read: readonly string[];
  /** The environment section was appended to an existing project file (`yaml` is still the proposal). */
  readonly appended?: boolean;
}

const DATABASE = /mariadb|mysql|postgres|redis|mongo|memcached|valkey/i;
const LINK_FALLBACK = new Set(["EPERM", "ENOTSUP", "ENOSYS", "EXDEV", "EOPNOTSUPP"]);

interface RepoIn {
  role: string;
  dir: string;
}

/** `${NAME:-word}` becomes `${NAME:-…}`: a default written in a Compose file may be a value that must not travel. */
export function maskInterpolations(text: string): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(:-|:\?|:\+|-|\?|\+)[^}]*\}/g, "${$1$2…}");
}

const sanitize = (s: string): string => s.toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/^-+|-+$/g, "");
const slash = (p: string): string => p.split(path.sep).join("/");

/** A scalar written plain when YAML reads it back as the same string, else quoted. */
function q(s: string): string {
  return /^[A-Za-z0-9_.][A-Za-z0-9_./:-]*$/.test(s) && !s.endsWith(":") && !/^(true|false|null|yes|no|on|off|~)$|^[0-9][0-9.]*$|^\.[0-9]+$/i.test(s) ? s : JSON.stringify(s);
}

function folder(dir: string, what: string): string {
  let real: string;
  try {
    real = fs.realpathSync.native(dir);
  } catch {
    throw refused(`${what} ${dir} does not exist`);
  }
  if (!fs.statSync(real).isDirectory()) throw refused(`${what} ${dir} is not a folder`);
  return real;
}

function resolveRepos(input: InitInput): { repos: RepoIn[]; prefix: string | null } {
  const given = input.repos.length ? input.repos : [{ dir: input.cwd }];
  const dirs = given.map((r) => folder(path.resolve(input.cwd, r.dir), "repository"));
  const bases = dirs.map((d) => sanitize(path.basename(d)));
  let prefix: string | null = null;
  if (given.length >= 2 && given.every((r) => r.role === undefined)) {
    let common = bases[0] as string;
    for (const b of bases) while (!b.startsWith(common)) common = common.slice(0, -1);
    const cut = common.lastIndexOf("-");
    const p = cut > 0 ? common.slice(0, cut + 1) : "";
    if (p && bases.every((b) => b.length > p.length)) prefix = p;
  }
  const repos = given.map((r, i) => ({ role: r.role ?? (prefix ? (bases[i] as string).slice(prefix.length) : (bases[i] as string)), dir: dirs[i] as string }));
  const seen = new Set<string>();
  for (const r of repos) {
    if (!NAME.test(r.role)) throw usage(`${JSON.stringify(r.role)} is no repository role (${NAME.source}); name it: --repo <role>=<dir>`);
    if (seen.has(r.role)) throw usage(`repository role ${r.role} is used twice; name them: --repo <role>=<dir>`);
    seen.add(r.role);
  }
  return { repos, prefix };
}

interface Line {
  readonly text: string;
  readonly source: string | null;
}

interface Svc {
  readonly svc: ComposeService;
  readonly source: string;
  /** Every published port of the service, with the file:line it came from. */
  readonly ports: { readonly value: string; readonly source: string }[];
}

export function init(input: InitInput): InitResult {
  const { repos, prefix } = resolveRepos(input);
  const name = input.name ?? (prefix ? prefix.slice(0, -1) : sanitize(path.basename((repos[0] as RepoIn).dir)));
  if (!PROJECT_ID.test(name)) throw usage(`${JSON.stringify(name)} is no project id (${PROJECT_ID.source}); name it: --name <id>`);
  const targetDir = input.into !== undefined ? folder(path.resolve(input.cwd, input.into), "--into folder") : (findEnvironmentRepository(input.cwd)?.dir ?? (repos[0] as RepoIn).dir);
  const target = path.join(targetDir, MANIFEST_FILE);

  const read: string[] = [];
  const undecided: Undecided[] = [];
  const compose: { ref: string; source: string }[] = [];
  const partLines: Line[] = [];
  const claimed = new Map<string, string>();
  const partOf = new Set<string>();
  const candidates: { service: string; port: number; source: string; role: string }[] = [];
  const secrets = new Map<string, string>();
  const values: { template: string; role: string; source: string }[] = [];

  for (const { role, dir } of repos) {
    const note = (file: string): void => void read.push(`${role}:${rel(dir, file)}`);
    const dev = findDevContainer(dir);
    const all = findComposeFiles(dir);
    const baseFiles = all.filter((f) => COMPOSE_BASE.includes(path.basename(f)));
    const devFiles: string[] = [];
    let devAt = 1;
    if (dev) {
      note(dev.file);
      const text = fs.readFileSync(dev.file, "utf8").split(/\r?\n/);
      devAt = Math.max(1, text.findIndex((l) => l.includes("dockerComposeFile")) + 1);
      for (const c of dev.composeFiles) {
        const inside = !path.relative(dir, c).startsWith("..") && !path.isAbsolute(path.relative(dir, c));
        if (inside && fs.existsSync(c) && !devFiles.includes(c)) devFiles.push(c);
      }
    }
    // The devcontainer's order is the stack for this repository; base files it does not name come first.
    const included: { file: string }[] = [...baseFiles.filter((f) => !devFiles.includes(f)), ...devFiles].map((file) => ({ file }));
    for (const { file } of included) {
      const viaDev = devFiles.includes(file) && !baseFiles.includes(file);
      compose.push({ ref: `${role}:${rel(dir, file)}`, source: viaDev && dev ? `${role}:${rel(dir, dev.file)}:${devAt}` : `${role}:${rel(dir, file)}:1` });
    }

    const services: Svc[] = [];
    for (const { file } of included) {
      note(file);
      const c = readCompose(file);
      for (const e of c.errors) undecided.push({ key: "environment.compose", reason: `${rel(dir, file)} does not parse: ${e.value}`, sources: [`${role}:${rel(dir, file)}:${e.line}`] });
      for (const s of c.services) {
        const ports = s.ports.map((p) => ({ value: p.value, source: `${role}:${rel(dir, file)}:${p.line}` }));
        const at = services.findIndex((x) => x.svc.name === s.name);
        if (at < 0) services.push({ svc: s, source: `${role}:${rel(dir, file)}`, ports });
        else {
          // A service defined in several included files is one service: ports from any of them count.
          const have = services[at] as Svc;
          for (const p of ports) if (!have.ports.some((q2) => q2.value === p.value)) have.ports.push(p);
          if (!have.svc.image && s.image) services[at] = { ...have, svc: { ...have.svc, image: s.image } };
        }
      }
    }
    const includedSet = new Set(included.map((i) => i.file));
    for (const f of all) {
      if (!includedSet.has(f)) undecided.push({ key: "environment.compose", reason: `${rel(dir, f)} is an override file, not a base file: say whether it belongs to this environment`, sources: [`${role}:${rel(dir, f)}:1`] });
    }

    const kept: Svc[] = [];
    for (const x of services) {
      if (!NAME.test(x.svc.name)) {
        undecided.push({ key: `environment.parts.${role}.services`, reason: `service ${JSON.stringify(x.svc.name)} is no service name (${NAME.source})`, sources: [`${x.source}:${x.svc.line}`] });
      } else if (claimed.has(x.svc.name)) {
        undecided.push({ key: `environment.parts.${role}.services`, reason: `service ${x.svc.name} is already in part ${claimed.get(x.svc.name)}: a service belongs to one part`, sources: [`${x.source}:${x.svc.line}`] });
      } else kept.push(x);
    }
    if (kept.length) {
      partOf.add(role);
      partLines.push({ text: `    ${q(role)}:`, source: null }, { text: `      repository: ${q(role)}`, source: null }, { text: "      services:", source: null });
      for (const x of kept) {
        claimed.set(x.svc.name, role);
        partLines.push({ text: `        - ${q(x.svc.name)}`, source: `${x.source}:${x.svc.line}` });
        const db = x.svc.image && DATABASE.test(x.svc.image.value);
        if (!db) {
          for (const p of x.ports) {
            const last = (p.value.split(":").pop() as string).replace(/\/(tcp|udp)$/i, "");
            if (/^[0-9]+$/.test(last)) candidates.push({ service: x.svc.name, port: Number(last), source: p.source, role });
            else undecided.push({ key: "environment.entry.routes", reason: `port ${JSON.stringify(maskInterpolations(p.value))} of ${x.svc.name} names no fixed container port`, sources: [p.source] });
          }
        }
      }
    }

    for (const m of findPackageManifests(dir)) {
      note(m.file);
      if (!services.length) undecided.push({ key: "environment.parts", reason: `${rel(dir, m.file)} is here but ${role} has no Compose service: say how it runs`, sources: [`${role}:${rel(dir, m.file)}:1`] });
    }

    for (const t of findEnvTemplates(dir)) {
      note(t);
      const ref = `${role}:${rel(dir, t)}`;
      values.push({ template: ref, role, source: `${ref}:1` });
      for (const k of envKeys(t)) if (SECRET_KEY.test(k.key) && !secrets.has(k.key)) secrets.set(k.key, `${ref}:${k.line}`);
    }
  }

  const L: Line[] = [];
  const push = (text: string, source: string | null = null): void => void L.push({ text, source });
  push("schema: 1");
  push(`name: ${q(name)}`);
  push("environment:");
  push("  repositories:");
  for (const { role, dir } of repos) {
    const r = slash(path.relative(targetDir, dir)) || ".";
    if (path.isAbsolute(r) || /^[A-Za-z]:/.test(r)) throw refused(`repository ${dir} cannot be written relative to ${targetDir}`);
    push(`    ${q(role)}: ${q(r)}`);
  }
  if (compose.length) {
    push("  compose:");
    for (const c of compose) push(`    - ${q(c.ref)}`, c.source);
  } else {
    push("  compose: []");
    undecided.push({ key: "environment.compose", reason: "no Compose file was found in any repository", sources: [] });
  }
  if (partLines.length) {
    push("  parts:");
    for (const l of partLines) push(l.text, l.source);
  }
  if (candidates.length === 1) {
    const c = candidates[0] as (typeof candidates)[number];
    push("  entry:");
    push("    routes:");
    push(`      "/": ${q(`${c.service}:${c.port}`)}`, c.source);
  } else if (candidates.length > 1) {
    undecided.push({ key: "environment.entry.routes", reason: `${candidates.length} services publish a port and none is clearly the entry: ${candidates.map((c) => `${c.service}:${c.port}`).join(", ")}`, sources: candidates.map((c) => c.source) });
  }
  const vals = values.filter((v) => partOf.has(v.role));
  if (vals.length) {
    push("  values:");
    for (const v of vals) {
      push(`    - template: ${q(v.template)}`, v.source);
      push(`      parts: [${q(v.role)}]`);
    }
  }
  if (secrets.size) {
    push("  secrets:");
    push("    from: main-checkout");
    push("    keys:");
    for (const [k, src] of secrets) push(`      - ${q(k)}`, src);
  }
  push("  data:");
  push("    class: synthetic");
  undecided.push({ key: "environment.data.class", reason: "whether the local databases hold real data (synthetic is assumed)", sources: [] });
  undecided.push({ key: "environment.parts", reason: "which parts are switchable and what the other parts see while one is off", sources: [] });
  push("");
  push("# Undecided — init could not decide these:");
  for (const u of undecided) push(`# - ${u.key}: ${u.reason}${u.sources.length ? ` (${u.sources.join(", ")})` : ""}`);

  for (const u of undecided.splice(0)) undecided.push({ ...u, reason: maskInterpolations(u.reason) });
  const yaml = maskInterpolations(`${L.map((l) => (l.source ? `${l.text}  # from ${l.source}` : l.text)).join("\n")}\n`);
  const lines: ProposalLine[] = L.map((l, i) => ({ line: i + 1, source: l.source }));
  const result = (written: boolean, more: Partial<InitResult> = {}): InitResult => ({ name, target, written, yaml, lines, undecided, read: [...read].sort(), ...more });
  if (!input.write) return result(false);

  if (isLink(target)) throw refused(`${target} is a symlink; init never replaces a link`, { target });
  if (fs.existsSync(target)) {
    const file = appendEnvironment(target, targetDir, yaml, input.name, input.guard, input.falsePositive);
    return result(true, { name: file, appended: true });
  }
  if (fs.existsSync(target)) throw refused(`${target} exists; init never replaces a file`, { target });
  guardCheck("environment.manifest", yaml, input.guard, input.falsePositive);
  const tmp = path.join(targetDir, `.${MANIFEST_FILE}.${process.pid}.${Date.now().toString(36)}.tmp`);
  try {
    fs.writeFileSync(tmp, yaml, { flag: "wx" });
    publishExclusive(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return result(true);
}

function isLink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Appends the proposal's environment section to a project-only file; returns the file's name. Nothing is written unless the merged text is valid. */
function appendEnvironment(target: string, targetDir: string, proposal: string, wanted: string | undefined, guard: GuardInput, falsePositive: readonly number[]): string {
  const existing = fs.readFileSync(target);
  const parsed = parseProjectFile(existing.toString("utf8"), targetDir);
  if (!parsed.file?.project || parsed.file.environment) throw refused(`${target} exists; init never replaces a file`, { target });
  if (wanted !== undefined && wanted !== parsed.file.name) throw refused(`${target} names the project ${parsed.file.name}, not ${wanted}; init keeps the file's own name`, { target });
  const at = proposal.search(/^environment:/m);
  const addition = proposal.slice(at);
  const merged = Buffer.concat([existing, Buffer.from(`${existing.length && existing[existing.length - 1] !== 0x0a ? "\n" : ""}${addition}`)]);
  const check = parseProjectFile(merged.toString("utf8"), targetDir);
  if (!check.file?.environment) throw refused(`the merged ${MANIFEST_FILE} is not valid:\n${check.errors.map((e) => `  ${e.key ? `${e.key}: ` : ""}${e.message}`).join("\n")}`, { target, errors: check.errors });
  guardCheck("environment.manifest", merged.toString("utf8"), guard, falsePositive);
  const tmp = path.join(targetDir, `.${MANIFEST_FILE}.${process.pid}.${Date.now().toString(36)}.tmp`);
  try {
    fs.writeFileSync(tmp, merged, { flag: "wx" });
    if (!fs.readFileSync(target).equals(existing)) throw refused(`${target} changed while init was reading it; nothing is written, run again`, { target });
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return check.file.name;
}

/**
 * Put `tmp` at `target` without ever replacing a file: a hard link, else (where
 * links are unsupported) an exclusive copy. Either way an existing target is refused.
 */
export function publishExclusive(tmp: string, target: string, link: (from: string, to: string) => void = fs.linkSync): void {
  const exists = (): never => {
    throw refused(`${target} exists; init never replaces a file`, { target });
  };
  try {
    link(tmp, target);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "";
    if (code === "EEXIST") exists();
    if (!LINK_FALLBACK.has(code)) throw e;
    try {
      fs.copyFileSync(tmp, target, fs.constants.COPYFILE_EXCL);
    } catch (c) {
      if ((c as NodeJS.ErrnoException).code === "EEXIST") exists();
      throw c;
    }
  }
}

export function initText(r: InitResult): string {
  return `${r.yaml}${r.written ? `written ${r.target}` : `(nothing written; run again with --write to write ${r.target})`}\n`;
}
