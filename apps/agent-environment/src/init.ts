// init: reads a project's Compose files, env templates, package manifests and
// development-container file, runs nothing, and proposes agent-environment.yml
// with the source of every line and a list of what it could not decide. The
// proposal goes into the project's environment repository (the one above this folder,
// else <main>-environment beside the main checkout) when there is one, else into the
// main checkout. An environment repository's file that holds only a project section
// gets the proposal appended as its environment section.
import * as fs from "node:fs";
import * as path from "node:path";

import { refused, usage } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { type Env, exists, writeGuarded } from "./home.js";
import { MANIFEST_NAME, MANIFEST_VERSION, mainCheckoutOf, parseProjectFile, PROJECT_ID } from "./manifest.js";
import { findEnvironmentRepository } from "./project.js";
import { checkFolderPin } from "./root-pin.js";
import { defaultComposeFiles, ENV_TEMPLATES, maskInterpolation, otherComposeFiles, readJsonc, readTemplate, readYamlSource, type SourceFile } from "./sources.js";

export interface Proposal {
  file: string;
  text: string;
  project: string;
  undecided: string[];
  read: string[];
}

const WEB_PORTS = [80, 8080, 3000, 5173, 8000, 4200, 4000, 5000];
const DB_IMAGE = { postgres: /(^|\/)(postgres|postgis)[:@]?/i, mysql: /(^|\/)(mysql|mariadb|percona)[:@]?/i };
const CACHE_IMAGE = /(^|\/)(redis|valkey|memcached|keydb)[:@]?/i;
const SECRETISH = /(SECRET|TOKEN|PASSWORD|PASSWD|_KEY|APIKEY|PRIVATE|CREDENTIAL)/i;

function findCheckout(cwd: string): string {
  let dir = path.resolve(cwd);
  for (;;) {
    if (exists(path.join(dir, ".git"))) return mainCheckoutOf(dir);
    const up = path.dirname(dir);
    if (up === dir) return mainCheckoutOf(path.resolve(cwd));
    dir = up;
  }
}

function containerPorts(ports: unknown): number[] {
  if (!Array.isArray(ports)) return [];
  return ports
    .map((p) => {
      if (typeof p === "number") return p;
      if (p && typeof p === "object") return Number((p as { target?: unknown }).target);
      const s = String(p).split("/")[0] as string;
      return Number(s.split(":").pop());
    })
    .filter((n) => Number.isInteger(n) && n > 0);
}

const q = (s: string): string => (/^[A-Za-z0-9_./-]+$/.test(s) ? s : JSON.stringify(s));

/** Builds the proposal; writes nothing. */
export function propose(cwd: string, out: string | undefined, env: Env | null): Proposal {
  const main = findCheckout(cwd);
  const envRepo = path.join(path.dirname(main), `${path.basename(main)}-environment`);
  const file = out ? (path.extname(out) ? path.resolve(cwd, out) : path.join(path.resolve(cwd, out), MANIFEST_NAME)) : path.join(findEnvironmentRepository(cwd, env)?.dir ?? (exists(envRepo) ? envRepo : main), MANIFEST_NAME);
  const dir = path.dirname(file);
  // The folder written into, given, found or beside the main checkout: a pinned one that is another folder now is refused (5.5a).
  if (env) checkFolderPin(env, dir);
  const rel = (p: string): string => path.relative(dir, p).split(path.sep).join("/") || ".";
  const fromMain = (p: string): string => path.relative(main, p).split(path.sep).join("/");
  const read: string[] = [];
  const undecided: string[] = [];
  const lines: string[] = [];
  const line = (text: string, source?: string): void => {
    lines.push(source ? `${text.padEnd(56)} # from: ${source}` : text);
  };

  let project = path.basename(main).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  let projectSource = `the folder name ${path.basename(main)}`;
  const pkg = readJsonc(path.join(main, "package.json"));
  if (pkg) read.push(fromMain(path.join(main, "package.json")));
  const composer = readJsonc(path.join(main, "composer.json"));
  if (composer) read.push(fromMain(path.join(main, "composer.json")));
  if (!PROJECT_ID.test(project)) {
    const name = String(pkg?.name ?? composer?.name ?? "project").split("/").pop() as string;
    project = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";
    projectSource = pkg?.name ? "package.json name" : composer?.name ? "composer.json name" : "a default";
  }

  let composeFiles = defaultComposeFiles(main);
  let composeSource = "the files Compose reads on its own in the main checkout";
  const dcFile = [path.join(main, ".devcontainer", "devcontainer.json"), path.join(main, ".devcontainer.json")].find((f) => exists(f));
  if (dcFile) {
    read.push(fromMain(dcFile));
    const dc = readJsonc(dcFile);
    const listed = dc?.dockerComposeFile;
    const files = (Array.isArray(listed) ? listed : listed ? [listed] : []).map((f: string) => path.resolve(path.dirname(dcFile), f));
    if (files.length && !composeFiles.length) {
      composeFiles = files.map((f: string) => fromMain(f));
      composeSource = `${fromMain(dcFile)} dockerComposeFile`;
    } else if (files.length) undecided.push(`${fromMain(dcFile)} names ${files.map((f: string) => fromMain(f)).join(", ")} as its Compose files; this proposal uses ${composeFiles.join(", ")} (one container per repository is a development container, not this product's target)`);
  }
  for (const o of otherComposeFiles(main, composeFiles)) undecided.push(`${o} exists beside ${composeFiles.join(", ") || "no Compose file"}; add it to compose.files if one environment needs it`);
  if (!composeFiles.length) throw refused(`no Compose file in ${main} (looked for compose.yaml, docker-compose.yml and the development-container file); write one, then run init again`);

  const sources: SourceFile[] = [];
  const services: Record<string, { image: string; ports: number[]; line: number; file: string }> = {};
  for (const f of composeFiles) {
    const s = readYamlSource(path.join(main, f));
    if (!s) {
      undecided.push(`${f} cannot be read`);
      continue;
    }
    read.push(f);
    sources.push(s);
    if (!s.data) {
      undecided.push(`${f} is not valid YAML`);
      continue;
    }
    for (const [name, svc] of Object.entries((s.data.services ?? {}) as Record<string, any>)) {
      const prev = services[name];
      services[name] = { image: String(svc?.image ?? prev?.image ?? ""), ports: [...(prev?.ports ?? []), ...containerPorts(svc?.ports)], line: prev?.line ?? s.line(["services", name]), file: prev?.file ?? f };
    }
  }

  line(`# Proposed by agent-environment init. Nothing was run; review every line, then agent-environment plan.`);
  line(`version: ${MANIFEST_VERSION}`);
  line(`project: ${project}`, projectSource);
  line(`repositories:`);
  line(`  main: { path: ${q(rel(main))}, main: true }`, `the checkout ${main}`);
  line(`compose:`);
  line(`  repository: main`);
  line(`  files: [${composeFiles.map(q).join(", ")}]`, composeSource);

  const web = Object.entries(services).find(([, s]) => s.ports.some((p) => WEB_PORTS.includes(p))) ?? Object.entries(services).find(([, s]) => s.ports.length);
  line(`gateway:`);
  line(`  routes:`);
  if (web) {
    const [name, s] = web;
    const port = s.ports.find((p) => WEB_PORTS.includes(p)) ?? (s.ports[0] as number);
    line(`    - { path: /, service: ${q(name)}, port: ${port} }`, `${s.file}:${s.line} (${name} publishes container port ${port})`);
    for (const [other, o] of Object.entries(services)) if (other !== name && o.ports.length && !DB_IMAGE.postgres.test(o.image) && !DB_IMAGE.mysql.test(o.image) && !CACHE_IMAGE.test(o.image)) undecided.push(`${other} (${o.file}:${o.line}) publishes a port too: give it a path route (e.g. /${other}/) if the browser reaches it`);
  } else {
    line(`    - { path: /, service: CHOOSE, port: 80 }`);
    undecided.push("no service publishes a port: name the service and container port the browser enters through (gateway.routes)");
  }

  // The project's own checks (road-to-an-environment-that-says-what-it-runs 2.1): without them an environment is reachable, never verified.
  line(`# checks:`);
  line(`#   - { path: /, status: [200], text: CHOOSE, timeout: 10 }`);
  undecided.push("checks: name what a route must answer (status, a text only the right service prints, a login redirect's location); until then status says \"not checked\"");

  const template = ENV_TEMPLATES.map((t) => path.join(main, t)).find((f) => exists(f));
  const envService = web?.[0];
  const debugKeys = template ? readTemplate(template).filter((t) => /(^|_)DEBUG$/i.test(t.key)) : [];
  if (template && envService) {
    read.push(fromMain(template));
    const tl = readTemplate(template);
    line(`env:`);
    line(`  ${q(envService)}:`);
    line(`    repository: main`);
    line(`    template: ${q(fromMain(template))}`, fromMain(template));
    const urls = tl.filter((t) => /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(t.value));
    if (urls.length) {
      line(`    values:`);
      for (const u of urls) line(`      ${u.key}: "{{env.url}}"`, `${fromMain(template)}:${u.line} (${u.key} points at loopback)`);
    }
    const secrets = tl.filter((t) => SECRETISH.test(t.key) && t.value === "");
    if (secrets.length) undecided.push(`${fromMain(template)} has empty keys that look like secrets (${secrets.map((s) => s.key).join(", ")}): list the ones the environment needs under env.${envService}.secrets; their values are read from the main checkout's .env, never copied`);
    undecided.push(`${fromMain(template)} was given to ${envService} only; other services that read env need an env entry of their own`);
  } else if (!template) undecided.push("no env template (.env.example, .env.dist, …): values per environment go under env.<service>.values");

  const dbs = Object.entries(services).filter(([, s]) => DB_IMAGE.postgres.test(s.image) || DB_IMAGE.mysql.test(s.image));
  const caches = Object.entries(services).filter(([, s]) => CACHE_IMAGE.test(s.image));
  if (dbs.length || caches.length) line(`data:`);
  if (caches.length) line(`  caches: [${caches.map(([n]) => q(n)).join(", ")}]`, caches.map(([n, s]) => `${s.file}:${s.line} (${s.image})`).join(", "));
  if (dbs.length) {
    const [name, s] = dbs[0] as [string, { image: string; file: string; line: number }];
    const engine = DB_IMAGE.postgres.test(s.image) ? "postgres" : "mysql";
    line(`  # server: { engine: ${engine}, container: CHOOSE, template: CHOOSE }`, `${s.file}:${s.line} (${name} runs ${s.image})`);
    line(`  # databases: [ { name: main, replaces: ${q(name)} } ]`);
    undecided.push(`${name} runs ${s.image}: as it stands every environment starts its own database server. To share one server with a database per environment, uncomment data.server (its running container and a template database) and data.databases`);
  }

  undecided.push("data.class: synthetic (made-up data) or real (a copy of customer data); until it is set, sharing treats the environment as real");
  if (debugKeys.length) line(`debug_keys: [${debugKeys.map((d) => q(d.key)).join(", ")}]`, debugKeys.map((d) => `${fromMain(template as string)}:${d.line}`).join(", "));
  undecided.push("links: which service calls which, and the command that proves it from inside the caller (links[].probe, e.g. wget -q -O- http://api/health)");
  if (pkg?.scripts?.dev) undecided.push(`package.json has a dev script (${String(pkg.scripts.dev).slice(0, 60)}); whether a tree runs it as a watcher comes with dev-server modes (roadmap 6.3)`);

  line(`lifetime: { lifetime: 8h }`, "the built-in default; remove the line to follow the global setting");
  lines.push("");
  lines.push("# Undecided — init could not tell:");
  for (const u of undecided) lines.push(`#  - ${u}`);
  // A Compose default or error word may be a value: the proposal never carries one.
  return { file, text: maskInterpolation(`${lines.join("\n")}\n`), project, undecided: undecided.map(maskInterpolation), read: [...new Set(read)] };
}

/** Writes the proposal unless a manifest is already there (then only with `force`). */
/**
 * Writes the proposal. An environment repository's file with only a project section
 * is never replaced: the proposal is appended as its environment section (returns
 * the file's project name then). Never through a symlink.
 */
export function writeProposal(p: Proposal, force: boolean, guard?: GuardInput): { appended: boolean; project: string } {
  if (isLink(p.file)) throw refused(`${p.file} is a symlink; init never replaces a link`, { file: p.file });
  if (exists(p.file)) {
    const existing = fs.readFileSync(p.file);
    const parsed = parseProjectFile(existing.toString("utf8"), path.dirname(p.file), p.file);
    if (parsed.file?.project && !parsed.file.environment) return { appended: true, project: appendEnvironment(p, existing, guard) };
    if (parsed.file?.project) throw refused(`${p.file} holds the project section of an environment repository; init never replaces it, also not with --force: edit its environment section (--print shows the proposal)`, { file: p.file });
    if (!force) throw refused(`${p.file} exists; nothing written (--force replaces it, --print shows the proposal)`);
  }
  if (!exists(path.dirname(p.file))) throw usage(`${path.dirname(p.file)} does not exist`);
  writeGuarded("environment.manifest", p.file, p.text, guard, false);
  return { appended: false, project: p.project };
}

function isLink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * The proposal as an environment section: without its version and project lines (the
 * file's schema and name stand for them), every other line indented below `environment:`.
 */
export function environmentSection(proposal: string): string {
  const out: string[] = ["environment:"];
  for (const l of proposal.split("\n")) {
    if (/^(version|project):/.test(l) || /^# Proposed by agent-environment init/.test(l)) continue;
    out.push(l === "" ? "" : `  ${l}`);
  }
  while (out[out.length - 1] === "") out.pop();
  return `${out.join("\n")}\n`;
}

/** Appends the environment section to a project-only file; nothing is written unless the merged text is valid. Returns the file's project name. */
function appendEnvironment(p: Proposal, existing: Buffer, guard?: GuardInput): string {
  const addition = `# Environment section proposed by agent-environment init. Nothing was run; review every line, then agent-environment plan.\n${environmentSection(p.text)}`;
  const merged = Buffer.concat([existing, Buffer.from(`${existing.length && existing[existing.length - 1] !== 0x0a ? "\n" : ""}${addition}`)]);
  const check = parseProjectFile(merged.toString("utf8"), path.dirname(p.file), p.file);
  if (!check.file?.environment) throw refused(`the merged ${MANIFEST_NAME} is not valid; nothing written (--print shows the proposal):\n${check.errors.map((e) => `  ${e.key ? `${e.key}: ` : ""}${e.message}`).join("\n")}`, { file: p.file, errors: check.errors });
  guardCheck("environment.manifest", merged.toString("utf8"), guard);
  const tmp = path.join(path.dirname(p.file), `.${MANIFEST_NAME}.${process.pid}.${Date.now().toString(36)}.tmp`);
  try {
    fs.writeFileSync(tmp, merged, { flag: "wx" });
    if (!fs.readFileSync(p.file).equals(existing)) throw refused(`${p.file} changed while init was reading it; nothing is written, run again`, { file: p.file });
    fs.renameSync(tmp, p.file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return check.file.name;
}
