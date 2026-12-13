// `project init`: reads a project's checkouts and proposes the project section of agent-environment.yml
// (environment-repository roadmap 2.3). Reads Git's own files, starts no process, never copies a credential.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { isMap, type Node, parseDocument } from "yaml";

import { refused, usage } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { MANIFEST_FILE, parseProjectFile, PROJECT_ID, remoteProblem } from "./manifest.js";
import { NAME } from "./project-file.js";
import type { Env } from "./home.js";
import { checkFolderPin } from "./root-pin.js";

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
  /** An existing file gains the members it does not list (roadmap 4.1); everything else in it stays as written. */
  readonly update?: boolean;
  /** With `update` and `write`: the version the proposal was shown at; a file changed since is refused. */
  readonly expect?: string;
  /** Tests only: runs between the last version check and the replace, where another writer could land. */
  readonly beforeReplace?: () => void;
  /** The home whose pins the target folder is checked against (roadmap 5.5a); null: not checked. */
  readonly pins?: Env | null;
}

/** What `--update` would change: a member to add, or one whose checkout differs from the file (shown, never written). */
export type ProjectInitChange =
  | { readonly change: "add"; readonly member: string; readonly path: string }
  | { readonly change: "differs"; readonly member: string; readonly path: string; readonly key: "remote" | "branch"; readonly file: string | null; readonly disk: string };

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
  /** Only with `--update`: the existing file's version (what `--expect` takes) and the changes. */
  readonly update?: true;
  readonly version?: string;
  readonly changes?: readonly ProjectInitChange[];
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
  // A pinned environment repository that is another folder now is neither read nor written (roadmap 5.5a), checked
  // as spelled, before the folder's real path is taken.
  if (input.pins) checkFolderPin(input.pins, path.resolve(input.cwd, input.into ?? "."));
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

  if (input.update && input.name !== undefined) throw usage("project init --update keeps the file's name; it takes no --name");
  if (!input.update && input.expect !== undefined) throw usage("--expect is the version --update showed; it goes with --update --write");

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

  if (input.update) return projectUpdate(input, targetDir, target, members, undecided, read);

  const name = input.name ?? path.basename(targetDir).toLowerCase().replace(/-environment$/, "");
  if (!PROJECT_ID.test(name)) throw usage(`${JSON.stringify(name)} is no project id (${PROJECT_ID.source}); name it: --name <id>`);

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

/** The version `--update` shows and `--expect` checks: the file's bytes, nothing else. */
export function fileVersion(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** The existing file's text; a symlink, a missing file or one without a project section is refused. */
function existingProjectFile(target: string): string {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(target);
  } catch {
    const dir = path.dirname(target);
    const aside = fs.readdirSync(dir).filter((n) => n.startsWith(`.${MANIFEST_FILE}.`) && n.endsWith(".old"));
    if (aside.length)
      throw refused(`${target} is missing and an update that stopped half-way left it at ${aside.map((n) => path.join(dir, n)).join(", ")}; rename it back to ${MANIFEST_FILE}, then run again`, { target, kept: aside.map((n) => path.join(dir, n)) });
    throw usage(`no ${MANIFEST_FILE} to update in ${dir}; run project init without --update to propose one`);
  }
  if (st.isSymbolicLink()) throw refused(`${target} is a symlink; project init --update writes only a file of its own`, { target });
  if (!st.isFile()) throw refused(`${target} is not a file`, { target });
  return fs.readFileSync(target, "utf8");
}

/**
 * `--update`: the file as the person wrote it, with the members it does not list yet appended to
 * `project.members` as text (comments, order, quoting and line ends stay). A member whose checkout
 * differs from the file is reported, never rewritten; main, modules and the environment section are
 * never touched. Written only at the version shown, replacing the file in one rename.
 */
function projectUpdate(
  input: ProjectInitInput,
  targetDir: string,
  target: string,
  onDisk: readonly ProjectInitMember[],
  undecidedAll: readonly { key: string; reason: string }[],
  read: readonly string[],
): ProjectInitResult {
  const text = existingProjectFile(target);
  const version = fileVersion(text);
  const parsed = parseProjectFile(text.replace(/\r\n/g, "\n"), targetDir);
  if (!parsed.file) throw refused(`${target} is no valid project file: ${parsed.errors.map((e) => `${e.key}: ${e.message}`).join("; ")}`, { target, errors: parsed.errors });
  const project = parsed.file.project;
  if (!project) throw usage(`${target} has no project section to update; project init --update adds members to one`);

  const byPath = new Map(Object.entries(project.members).map(([n, m]) => [m.path, n] as const));
  const changes: ProjectInitChange[] = [];
  const added: ProjectInitMember[] = [];
  for (const m of onDisk) {
    const known = byPath.get(m.path);
    if (known !== undefined) {
      const f = project.members[known] as { remote?: string; branch?: string };
      if (m.remote !== null && (f.remote ?? null) !== m.remote) changes.push({ change: "differs", member: known, path: m.path, key: "remote", file: f.remote ?? null, disk: m.remote });
      if (m.branch !== null && (f.branch ?? null) !== m.branch) changes.push({ change: "differs", member: known, path: m.path, key: "branch", file: f.branch ?? null, disk: m.branch });
      continue;
    }
    if (Object.hasOwn(project.members, m.name)) throw usage(`member name ${m.name} is already used by ${target} for ${(project.members[m.name] as { path: string }).path}; name this one: --repo <name>=<dir>`);
    added.push(m);
    changes.push({ change: "add", member: m.name, path: m.path });
  }

  let yaml = text;
  if (added.length) {
    const doc = parseDocument(text, { prettyErrors: false });
    const section = doc.get("project", true);
    const members = isMap(section) ? section.get("members", true) : undefined;
    if (!isMap(members) || members.flow || !members.range || !members.items.length) throw refused(`${target}: project.members is not a block mapping; add the members by hand`, { target });
    const firstKey = members.items[0]?.key as Node | undefined;
    const keyAt = firstKey?.range?.[0] ?? members.range[0];
    const indent = " ".repeat(keyAt - (text.lastIndexOf("\n", keyAt - 1) + 1));
    const L: string[] = [];
    for (const m of added) {
      L.push(`${indent}${q(m.name)}:`, `${indent}  path: ${q(m.path)}`);
      if (m.remote !== null) L.push(`${indent}  remote: ${JSON.stringify(m.remote)}`);
      if (m.branch !== null) L.push(`${indent}  branch: ${q(m.branch)}`);
    }
    const at = members.range[1];
    const before = text.slice(0, at);
    // The line end of the members block's last line (a file may mix them; the block's own is kept).
    const nl = before.lastIndexOf("\n");
    const eol = nl > 0 && before[nl - 1] === "\r" ? "\r\n" : "\n";
    const lead = before.endsWith("\n") ? "" : eol;
    yaml = `${before}${lead}${L.join(eol)}${eol}${text.slice(at)}`;
    const check = parseProjectFile(yaml.replace(/\r\n/g, "\n"), targetDir);
    if (!check.file?.project) throw refused(`the updated file does not parse: ${check.errors.map((e) => `${e.key}: ${e.message}`).join("; ")}`, { target });
  }

  const addedNames = new Set(added.map((m) => m.name));
  const undecided = undecidedAll.filter((u) => addedNames.has(u.key.split(".")[2] as string));
  const result = (written: boolean): ProjectInitResult => ({ name: parsed.file!.name, target, written, yaml, members: added, undecided, read: [...read].sort(), update: true, version, changes });
  if (!input.write) return result(false);
  if (input.expect === undefined) throw usage(`project init --update --write writes only what was shown: pass --expect ${version}`);
  if (input.expect !== version) throw refused(`${target} changed since it was shown (version ${version}, not ${input.expect}); nothing was written. Run project init --update again`, { target, version });
  if (!added.length) return result(false);

  guardCheck("environment.manifest", yaml, input.guard, input.falsePositive);
  const tmp = path.join(targetDir, `.${MANIFEST_FILE}.${process.pid}.${Date.now().toString(36)}.tmp`);
  const old = path.join(targetDir, `.${MANIFEST_FILE}.${process.pid}.${Date.now().toString(36)}.old`);
  const changed = () => refused(`${target} changed while it was being updated; nothing was written`, { target });
  try {
    fs.writeFileSync(tmp, yaml, { flag: "wx" });
    if (fileVersion(existingProjectFile(target)) !== version) throw changed();
    input.beforeReplace?.();
    // Never a rename over the file: it is moved aside (taking whatever is there at that instant), checked
    // again, and the new text is published only where no file is. An edit that lands at any point stays.
    fs.renameSync(target, old);
    if (fileVersion(fs.readFileSync(old, "utf8")) !== version) {
      restore(old, target);
      throw changed();
    }
    try {
      publishExclusive(tmp, target);
    } catch (e) {
      restore(old, target);
      throw (e as { exit?: number }).exit === 2 ? changed() : e;
    }
    fs.rmSync(old, { force: true });
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return result(true);
}

/**
 * Put the moved-aside file back. When someone wrote a new file there meanwhile, theirs stays and the
 * moved-aside one is kept beside it, named in the error, never deleted.
 */
function restore(old: string, target: string): void {
  try {
    publishExclusive(old, target);
    fs.rmSync(old, { force: true });
  } catch {
    throw refused(`${target} was written by someone else while it was being updated; nothing of this update was written, and the file as it was is kept at ${old}`, { target, kept: old });
  }
}

const LINK_FALLBACK = new Set(["EPERM", "ENOTSUP", "ENOSYS", "EXDEV", "EOPNOTSUPP"]);

/**
 * Put `tmp` at `target` without ever replacing a file: a hard link, else (where
 * links are unsupported) an exclusive copy. Either way an existing target is refused.
 */
export function publishExclusive(
  tmp: string,
  target: string,
  link: (from: string, to: string) => void = fs.linkSync,
  copy: (from: string, to: string) => void = (from, to) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL),
): void {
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
      copy(tmp, target);
    } catch (c) {
      if ((c as NodeJS.ErrnoException).code === "EEXIST") exists();
      // The copy was exclusive, so a file at the target now is the half this copy wrote: it goes.
      fs.rmSync(target, { force: true });
      throw c;
    }
  }
}

export function projectInitText(r: ProjectInitResult): string {
  if (!r.update) return `${r.yaml}${r.written ? `written ${r.target}` : `(nothing written; run again with --write to write ${r.target})`}\n`;
  const lines = (r.changes ?? []).map((c) => (c.change === "add" ? `  add ${c.member} (${c.path})` : `  ${c.member} differs: ${c.key} is ${c.file ?? "not set"} in the file, ${c.disk} on disk (not changed)`));
  const adds = (r.changes ?? []).some((c) => c.change === "add");
  const tail = r.written
    ? `written ${r.target}; the change is yours to commit in the environment repository`
    : adds
      ? `(nothing written; to write it: project init --update --write --expect ${r.version})`
      : "(nothing to add)";
  return `${r.yaml}\n${r.target} (version ${r.version})\n${lines.length ? `${lines.join("\n")}\n` : ""}${tail}\n`;
}
