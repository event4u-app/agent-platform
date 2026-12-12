// `project init`: reads a project's checkouts and proposes the project section of agent-environment.yml
// (environment-repository roadmap 2.3). Reads Git's own files, starts no process, never copies a credential.
import * as fs from "node:fs";
import * as path from "node:path";

import { refused, usage } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { MANIFEST_FILE, parseProjectFile, PROJECT_ID, remoteProblem } from "./manifest.js";
import { NAME } from "./project-file.js";

export interface ProjectInitInput {
  readonly cwd: string;
  /** Repositories to take as members; none means every direct subfolder of the target folder that holds `.git`. */
  readonly repos: readonly { readonly role?: string; readonly dir: string }[];
  readonly name?: string;
  /** The folder the file is written into; absent: the current folder. */
  readonly into?: string;
  readonly write: boolean;
  readonly guard: GuardInput;
  readonly falsePositive: readonly number[];
}

export interface ProjectInitMember {
  readonly name: string;
  readonly path: string;
  readonly remote: string | null;
  readonly branch: string | null;
}

export interface ProjectInitResult {
  readonly name: string;
  /** The file the proposal is (or would be) written to. */
  readonly target: string;
  readonly written: boolean;
  readonly yaml: string;
  readonly members: readonly ProjectInitMember[];
  readonly undecided: readonly { readonly key: string; readonly reason: string }[];
  readonly read: readonly string[];
}

/** The branch names `setup` may pass to Git (the manifest's own rule). */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)[A-Za-z0-9._/-]+(?<![/.])$/;

const slash = (p: string): string => p.split(path.sep).join("/");

/**
 * `dir` relative to `from`, with forward slashes. Asked before any slash conversion: a folder on another
 * drive or share has no relative path (path.relative returns an absolute one), and is told apart from one
 * that is simply outside (`..`).
 */
export function memberRelative(from: string, dir: string, pm: typeof path = path): { rel: string } | { elsewhere: true } {
  const rel = pm.relative(from, dir);
  if (pm.isAbsolute(rel)) return { elsewhere: true };
  return { rel: rel.split(pm.sep).join("/") };
}
const sanitize = (s: string): string => s.toLowerCase().replace(/[^a-z0-9_-]/g, "-");

function q(s: string): string {
  return /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/.test(s) && !/^(true|false|null|yes|no|on|off|~)$|^[0-9][0-9.]*$|^\.[0-9]+$/i.test(s) ? s : JSON.stringify(s);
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

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

interface GitDirs {
  /** Holds HEAD. */
  readonly git: string;
  /** Holds config and refs/remotes (the same folder unless `.git` is a worktree's file). */
  readonly common: string;
}

function gitDirs(repo: string): GitDirs | null {
  const dot = path.join(repo, ".git");
  let st: fs.Stats;
  try {
    st = fs.statSync(dot);
  } catch {
    return null;
  }
  if (st.isDirectory()) return { git: dot, common: dot };
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dot) ?? "");
  if (!m) return null;
  const git = path.resolve(repo, m[1] as string);
  const c = readText(path.join(git, "commondir"))?.trim();
  return { git, common: c ? path.resolve(git, c) : git };
}

/** `url` of `[remote "origin"]`; INI with `#` / `;` comments. */
function originUrl(config: string): string | null {
  let inOrigin = false;
  for (const raw of config.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const section = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"([^"]*)")?\s*\]/.exec(line);
    if (section) {
      inOrigin = (section[1] as string).toLowerCase() === "remote" && section[2] === "origin";
      continue;
    }
    if (!inOrigin) continue;
    const kv = /^url\s*=\s*(.*)$/i.exec(line);
    if (kv) return (kv[1] as string).replace(/\s+[#;].*$/, "").replace(/^"(.*)"$/, "$1");
  }
  return null;
}

function branchOf(d: GitDirs): string | null {
  const head = readText(path.join(d.common, "refs", "remotes", "origin", "HEAD"))?.trim();
  const fromOrigin = head ? /^ref:\s*refs\/remotes\/origin\/(.+)$/.exec(head)?.[1] : undefined;
  if (fromOrigin) return fromOrigin;
  const local = readText(path.join(d.git, "HEAD"))?.trim();
  return (local ? /^ref:\s*refs\/heads\/(.+)$/.exec(local)?.[1] : undefined) ?? null;
}

export function projectInit(input: ProjectInitInput): ProjectInitResult {
  const targetDir = folder(path.resolve(input.cwd, input.into ?? "."), input.into !== undefined ? "--into folder" : "folder");
  const target = path.join(targetDir, MANIFEST_FILE);

  let given: { role?: string; dir: string }[];
  if (input.repos.length) given = input.repos.map((r) => ({ ...(r.role !== undefined ? { role: r.role } : {}), dir: folder(path.resolve(input.cwd, r.dir), "repository") }));
  else {
    given = fs
      .readdirSync(targetDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(targetDir, e.name, ".git")))
      .map((e) => e.name)
      .sort()
      .map((n) => ({ dir: path.join(targetDir, n) }));
    if (!given.length) throw usage(`no repository below ${targetDir}: name them with --repo <name>=<dir>`);
  }

  const names = given.map((r) => r.role ?? sanitize(path.basename(r.dir)));
  const seen = new Set<string>();
  names.forEach((n) => {
    if (!NAME.test(n)) throw usage(`${JSON.stringify(n)} is no member name (${NAME.source}); name it: --repo <name>=<dir>`);
    if (seen.has(n)) throw usage(`member name ${n} is used twice; name them: --repo <name>=<dir>`);
    seen.add(n);
  });

  const name = input.name ?? path.basename(targetDir).toLowerCase().replace(/-environment$/, "");
  if (!PROJECT_ID.test(name)) throw usage(`${JSON.stringify(name)} is no project id (${PROJECT_ID.source}); name it: --name <id>`);

  const undecided: { key: string; reason: string }[] = [];
  const read: string[] = [];
  const members: ProjectInitMember[] = given.map((r, i) => {
    const n = names[i] as string;
    const where = memberRelative(targetDir, r.dir);
    if ("elsewhere" in where) throw usage(`member ${n} is on another drive or share than ${targetDir}; it cannot be written relative to it`);
    const rel = where.rel;
    if (rel === "") throw usage(`member ${n} is the environment repository's own folder; it cannot be written relative to ${targetDir}`);
    if (rel === ".." || rel.startsWith("../")) undecided.push({ key: `project.members.${n}.path`, reason: `${n} lies outside the environment repository; setup will not place it` });
    const dirs = gitDirs(r.dir);
    let remote: string | null = null;
    let branch: string | null = null;
    if (dirs === null) undecided.push({ key: `project.members.${n}.remote`, reason: `${n} has no readable .git; its remote and branch are unknown` });
    else {
      const configFile = path.join(dirs.common, "config");
      const config = readText(configFile);
      if (config !== null) read.push(`${n}:${slash(path.relative(r.dir, configFile))}`);
      const url = config === null ? null : originUrl(config);
      if (url === null) undecided.push({ key: `project.members.${n}.remote`, reason: `${n} has no remote named origin` });
      else {
        const why = remoteProblem(url);
        if (why) undecided.push({ key: `project.members.${n}.remote`, reason: `the origin remote of ${n} is not copied: ${why}` });
        else remote = url;
      }
      branch = branchOf(dirs);
      if (branch !== null && !BRANCH.test(branch)) {
        undecided.push({ key: `project.members.${n}.branch`, reason: `the branch of ${n} is no name setup may pass to Git` });
        branch = null;
      }
      if (branch === null && !undecided.some((u) => u.key === `project.members.${n}.branch`)) undecided.push({ key: `project.members.${n}.branch`, reason: `no default branch of ${n} could be read` });
    }
    return { name: n, path: rel, remote, branch };
  });

  const L: string[] = ["schema: 1", `name: ${q(name)}`, "project:", `  main: ${q((members[0] as ProjectInitMember).name)}`, "  members:"];
  for (const m of members) {
    L.push(`    ${q(m.name)}:`, `      path: ${q(m.path)}`);
    if (m.remote !== null) L.push(`      remote: ${JSON.stringify(m.remote)}`);
    if (m.branch !== null) L.push(`      branch: ${q(m.branch)}`);
  }
  if (undecided.length) {
    L.push("", "# Undecided — project init could not decide these:");
    for (const u of undecided) L.push(`# - ${u.key}: ${u.reason}`);
  }
  const yaml = `${L.join("\n")}\n`;
  const check = parseProjectFile(yaml, targetDir);
  if (!check.file) throw refused(`the proposal does not parse: ${check.errors.map((e) => `${e.key}: ${e.message}`).join("; ")}`);

  const result = (written: boolean): ProjectInitResult => ({ name, target, written, yaml, members, undecided, read: [...read].sort() });
  if (!input.write) return result(false);

  if (fs.existsSync(target)) throw refused(`${target} exists; project init never replaces a file`, { target });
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

const LINK_FALLBACK = new Set(["EPERM", "ENOTSUP", "ENOSYS", "EXDEV", "EOPNOTSUPP"]);

/**
 * Put `tmp` at `target` without ever replacing a file: a hard link, else (where
 * links are unsupported) an exclusive copy. Either way an existing target is refused.
 */
export function publishExclusive(tmp: string, target: string, link: (from: string, to: string) => void = fs.linkSync): void {
  const exists = (): never => {
    throw refused(`${target} exists; project init never replaces a file`, { target });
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

export function projectInitText(r: ProjectInitResult): string {
  return `${r.yaml}${r.written ? `written ${r.target}` : `(nothing written; run again with --write to write ${r.target})`}\n`;
}
