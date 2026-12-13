/**
 * `agent-nexus project …` — the stored projects (src/projects.ts; J1, J16;
 * docs/contracts/project.md). Every write takes `--revision N` (the revision
 * the caller read) and refuses a stale one. `remove` takes the record and
 * nothing on disk.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { die } from "../profiles.js";
import { ideDrift } from "../ide-links.js";
import { projectGit } from "../project-git.js";
import { resolveFolder, resolveStart } from "../project-resolve.js";
import {
  addMember,
  createProject,
  findProject,
  memberFor,
  ProjectError,
  readProjects,
  relinkMember,
  relinkOffers,
  relinkVersion,
  removeMember,
  removeProject,
  renameProject,
  scanForRepos,
  setFlag,
  setMain,
  setStartDefaults,
  type StartDefaultsPatch,
  type StartTool,
  type StartWhere,
  type Project,
  type WriteOpts,
} from "../projects.js";
import { StoreRefused } from "../store-guard.js";
import { importEnvironment, shareEnvironment } from "../environment-import.js";
import { setupEnvironment, setupFolder, setupText, undoText } from "../environment-setup.js";

const USAGE = [
  "usage: agent-nexus project list [--all] [--json]",
  "       agent-nexus project show <project> [--json]",
  "       agent-nexus project add <dir> [--name N] [--main DIR] [--one|--separate] [--json]",
  "       agent-nexus project rename <project> <name> [--revision N] [--json]",
  "       agent-nexus project set-main <project> <dir> [--start-folder D] [--revision N] [--json]",
  "       agent-nexus project add-repo|add-folder|remove-member <project> <dir> [--revision N] [--json]",
  "       agent-nexus project pin|archive <project> [--off] [--revision N] [--json]",
  "       agent-nexus project relink <project> (<member> <dir> | --auto --expect V) [--json]",
  "       agent-nexus project import-ide <project> --expect V [--json]",
  "       agent-nexus project import-environment [<dir>] [--project P] [--name N] [--expect V] [--json]",
  "       agent-nexus project share-environment <project> [--write --expect V] [--json]",
  "       agent-nexus project setup [<dir> | --project P] [--with M,… | --undo] [--json]",
  "       agent-nexus project resolve [<dir>] [--project P] [--repo R] [--start] [--json]",
  "       agent-nexus project git <project> [--fetch <member>] [--json]",
  "       agent-nexus project set-default <project> [--repo R] [--tool T [--model M] [--effort E] [--advisor A] [--account A] [--tree on|off]] [--where terminal|hosted] [--clear] [--revision N] [--json]",
  "       agent-nexus project remove <project> [--revision N] [--json]",
].join("\n");

const present = (p: string) => fs.existsSync(p);

function view(p: Project) {
  return { ...p, members: p.members.map((m) => ({ ...m, present: present(m.path) })) };
}

function out(json: boolean, value: unknown, text: string): void {
  console.log(json ? JSON.stringify(value, null, 2) : text);
}

function revisionOf(flags: Record<string, string | boolean>): WriteOpts {
  if (flags.revision === undefined) return {};
  const n = Number(flags.revision);
  if (!Number.isInteger(n) || n < 1) die("--revision takes the project's revision (a whole number from `project show`)");
  return { expect: n };
}

function line(p: Project): string {
  const main = p.members.find((m) => m.main);
  const marks = [p.pinned ? "pinned" : "", p.archived ? "archived" : ""].filter(Boolean).join(", ");
  return `${p.name}  (${p.id}, ${p.members.length} member${p.members.length === 1 ? "" : "s"}, main ${main ? path.basename(main.path) : "none"}${marks ? `, ${marks}` : ""})`;
}

function memberLines(p: Project): string[] {
  return p.members.map((m) => `  ${m.main ? "main " : "     "}${m.kind === "repo" ? "repo  " : "folder"} ${m.path}${m.startFolder ? ` (starts in ${m.startFolder})` : ""}${m.remote ? `  ${m.remote}` : ""}${present(m.path) ? "" : "  — not there"}`);
}

function cmdList(flags: Record<string, string | boolean>): void {
  const r = readProjects();
  const shown = r.projects.filter((p) => flags.all === true || !p.archived).sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.order - b.order);
  if (flags.json) return out(true, { schema: 1, state: r.state, ...(r.state === "unreadable" ? { reason: r.reason } : {}), projects: shown.map(view) }, "");
  if (r.state === "unreadable") return void console.log(`projects.json cannot be read (${r.reason}); no project is used until it is repaired or removed.`);
  if (!shown.length) return void console.log("No projects. A repository in no project is its own project. Add one: agent-nexus project add <dir>");
  for (const p of shown) console.log(line(p));
}

function cmdShow(ref: string | undefined, flags: Record<string, string | boolean>): void {
  if (!ref) die(USAGE);
  const p = findProject(readProjects().projects, ref);
  const relink = relinkOffers(p);
  const drift = ideDrift(p);
  if (flags.json) return out(true, { schema: 1, project: view(p), relink, ide: drift ? { version: drift.version, missing: drift.missing } : null }, "");
  console.log(line(p));
  for (const l of memberLines(p)) console.log(l);
  for (const o of relink) console.log(o.candidates.length ? `Moved? ${o.member} — clone${o.candidates.length === 1 ? "" : "s"} of ${o.remote}: ${o.candidates.join(", ")}. Re-link: agent-nexus project relink ${p.id} ${o.member} <dir>` : `Not there: ${o.member} (${o.remote}); no clone of it was found nearby.`);
  if (drift) console.log(`IDE files link ${drift.missing.map((l) => l.path).join(", ")}, not in this project. Import: agent-nexus project import-ide ${p.id} --expect ${drift.version}`);
}

function cmdAdd(dir: string | undefined, flags: Record<string, string | boolean>): void {
  if (!dir) die(USAGE);
  const json = !!flags.json;
  const abs = path.resolve(dir);
  const name = typeof flags.name === "string" ? flags.name : undefined;
  const main = typeof flags.main === "string" ? flags.main : undefined;
  if (flags.one === true && flags.separate === true) die("--one and --separate exclude each other");
  if (flags.separate === true && name) die("--separate makes one project per repository, each named by its folder; it takes no --name");
  const self = memberFor(abs);
  if (self.kind === "repo") {
    const p = createProject(name ?? path.basename(self.path), [self.path]);
    return out(json, { ok: true, written: true, projects: [view(p)] }, `Added project ${line(p)}.`);
  }
  const scan = scanForRepos(abs);
  if (!scan.repos.length) {
    const p = createProject(name ?? path.basename(abs), [abs]);
    return out(json, { ok: true, written: true, projects: [view(p)] }, `Added project ${line(p)} (a plain folder: no repository found below it).`);
  }
  if (flags.one !== true && flags.separate !== true) {
    const note = `${scan.repos.length} repositor${scan.repos.length === 1 ? "y" : "ies"}${scan.truncated ? " (the scan stopped at its cap; more may exist)" : ""}${scan.worktrees ? `; ${scan.worktrees} linked worktree${scan.worktrees === 1 ? "" : "s"} passed over` : ""}`;
    return out(json, { ok: true, written: false, offer: { folder: abs, ...scan } }, [`Found ${note} below ${abs}:`, ...scan.repos.map((r) => `  ${r}`), "Nothing was added. Choose:", `  one project:          agent-nexus project add ${JSON.stringify(abs)} --one [--name N] [--main DIR]`, `  one per repository:   agent-nexus project add ${JSON.stringify(abs)} --separate`].join("\n"));
  }
  if (flags.one === true) {
    const p = createProject(name ?? path.basename(abs), scan.repos, main ? { main } : {});
    return out(json, { ok: true, written: true, projects: [view(p)] }, `Added project ${line(p)}.`);
  }
  const made = scan.repos.map((r) => createProject(path.basename(r), [r]));
  out(json, { ok: true, written: true, projects: made.map(view) }, made.map((p) => `Added project ${line(p)}.`).join("\n"));
}

function cmdRelink(positional: string[], flags: Record<string, string | boolean>): void {
  const [ref, member, to] = positional;
  if (!ref) die(USAGE);
  const json = !!flags.json;
  if (flags.auto === true) {
    if (typeof flags.expect !== "string") die("--auto relinks what the offer showed: pass its --expect VERSION");
    const p = findProject(readProjects().projects, ref);
    const offers = relinkOffers(p).filter((o) => o.candidates.length === 1);
    if (!offers.length || relinkVersion(offers) !== flags.expect) throw new ProjectError("changed", `what "${p.name}" offers to re-link changed since it was shown; nothing was written. See: agent-nexus project show ${p.id}`);
    let now = p;
    for (const o of offers) now = relinkMember(p.id, o.member, o.candidates[0]!);
    return out(json, { ok: true, project: view(now), relinked: offers.map((o) => ({ from: o.member, to: o.candidates[0] })) }, offers.map((o) => `Re-linked ${o.member} → ${o.candidates[0]}`).join("\n"));
  }
  if (!member || !to) die(USAGE);
  const p = relinkMember(ref, member, to, revisionOf(flags));
  out(json, { ok: true, project: view(p) }, `Re-linked ${member} → ${path.resolve(to)} in ${p.name}.`);
}

function cmdImportIde(ref: string | undefined, flags: Record<string, string | boolean>): void {
  if (!ref) die(USAGE);
  if (typeof flags.expect !== "string") die("import-ide adds what the offer showed: pass its --expect VERSION (agent-nexus project show <project>)");
  const p = findProject(readProjects().projects, ref);
  const drift = ideDrift(p);
  if (!drift || drift.version !== flags.expect) throw new ProjectError("changed", `the IDE files of "${p.name}" changed since the offer was shown; nothing was written. See: agent-nexus project show ${p.id}`);
  let now = p;
  for (const l of drift.missing) now = addMember(p.id, l.path, "auto");
  out(!!flags.json, { ok: true, project: view(now), added: drift.missing.map((l) => l.path) }, `Added to ${now.name}: ${drift.missing.map((l) => l.path).join(", ")}`);
}

function cmdImportEnvironment(dir: string | undefined, flags: Record<string, string | boolean>): void {
  const str = (k: string): string | undefined => {
    if (flags[k] === true) throw new ProjectError("bad-value", `--${k} needs a value`);
    return typeof flags[k] === "string" ? (flags[k] as string) : undefined;
  };
  const project = str("project");
  if (dir === undefined && project === undefined) die(USAGE);
  const name = str("name");
  const expect = str("expect");
  const r = importEnvironment({ ...(dir !== undefined ? { dir } : {}), ...(project !== undefined ? { project } : {}), ...(name !== undefined ? { name } : {}), ...(expect !== undefined ? { expect } : {}) });
  const missing = r.missing.length ? `\nNot checked out (agent-nexus project setup ${r.repository} clones them): ${r.missing.map((m) => `${m.name} (${m.path}, ${m.state})`).join(", ")}` : "";
  const text = r.written ? `${line(r.project)} — from ${r.repository}${r.added.length ? `\nAdded: ${r.added.join(", ")}` : ""}` : `${line(r.project)} already holds every checked-out member of ${r.repository}`;
  out(!!flags.json, { ...r, project: view(r.project) }, `${text}${missing}`);
}

function cmdShareEnvironment(ref: string | undefined, flags: Record<string, string | boolean>): void {
  if (!ref) die(USAGE);
  if (flags.expect === true) throw new ProjectError("bad-value", "--expect needs the version shown");
  const expect = typeof flags.expect === "string" ? flags.expect : undefined;
  const r = shareEnvironment(ref, { write: flags.write === true, ...(expect !== undefined ? { expect } : {}) });
  const adds = r.changes.filter((c): c is { change: "add"; member: string; path: string } => typeof c === "object" && c !== null && (c as { change?: unknown }).change === "add");
  const text = !adds.length
    ? `${r.repository}: its agent-environment.yml lists every member of this project below it; nothing to change.`
    : r.written
      ? `Written to ${r.repository}/agent-environment.yml: ${adds.map((c) => c.member).join(", ")}. The change is yours to commit there (git checkout -- agent-environment.yml drops it).`
      : `${r.repository}/agent-environment.yml would gain: ${adds.map((c) => `${c.member} (${c.path})`).join(", ")}. Write it: agent-nexus project share-environment ${ref} --write --expect ${r.version}`;
  out(!!flags.json, r, text);
}

function cmdSetup(dir: string | undefined, flags: Record<string, string | boolean>): void {
  for (const k of ["project", "with"]) if (flags[k] === true) throw new ProjectError("bad-value", `--${k} needs a value`);
  const project = typeof flags.project === "string" ? flags.project : undefined;
  if (dir === undefined && project === undefined) die(USAGE);
  const undo = flags.undo === true;
  const withs = typeof flags.with === "string" ? flags.with.split(",").map((w) => w.trim()).filter(Boolean) : [];
  const input = { ...(dir !== undefined ? { dir } : {}), ...(project !== undefined ? { project } : {}), with: withs, undo };
  const json = !!flags.json;
  // The product answers only at the end; a person at a terminal learns at once what the wait is for.
  if (!json) console.error(undo ? `Removing what setup cloned in ${setupFolder(input)}…` : `Cloning the missing members of ${setupFolder(input)} and fetching the others; this can take minutes…`);
  const r = setupEnvironment(input);
  out(json, r.json, undo ? undoText(r.json) : setupText(r.json));
  if (r.exit !== 0) process.exit(r.exit);
}

function cmdSetDefault(ref: string | undefined, flags: Record<string, string | boolean>): void {
  if (!ref) die(USAGE);
  const str = (k: string): string | undefined => {
    const v = flags[k];
    if (v === true) throw new ProjectError("bad-value", `--${k} needs a value`);
    return typeof v === "string" ? v : undefined;
  };
  const tree = str("tree");
  if (tree !== undefined && tree !== "on" && tree !== "off") throw new ProjectError("bad-value", "--tree is on or off");
  const patch: StartDefaultsPatch = {
    ...(str("repo") !== undefined ? { repo: str("repo")! } : {}),
    ...(str("tool") !== undefined ? { tool: str("tool") as StartTool } : {}),
    ...(str("where") !== undefined ? { where: str("where") as StartWhere } : {}),
    ...(str("model") !== undefined ? { model: str("model")! } : {}),
    ...(str("effort") !== undefined ? { effort: str("effort")! } : {}),
    ...(str("advisor") !== undefined ? { advisor: str("advisor")! } : {}),
    ...(str("account") !== undefined ? { account: str("account")! } : {}),
    ...(tree !== undefined ? { tree: tree === "on" } : {}),
    ...(flags.clear === true ? { clear: true } : {}),
  };
  const p = setStartDefaults(ref, patch, revisionOf(flags));
  const d = p.startDefaults;
  out(!!flags.json, { ok: true, project: view(p) }, d ? `Start defaults of ${p.name}: ${JSON.stringify(d)}` : `${p.name} has no start defaults.`);
}

function cmdGit(ref: string | undefined, flags: Record<string, string | boolean>): void {
  if (!ref) die(USAGE);
  if (flags.fetch === true) die("--fetch takes a member: its path, its folder name, or main");
  const p = findProject(readProjects().projects, ref);
  const g = projectGit(p, typeof flags.fetch === "string" ? { fetch: flags.fetch } : {});
  if (flags.json) return out(true, g, "");
  const lines = g.members.map((m) => {
    const label = `${m.main ? "main " : "     "}${m.name.padEnd(20)}`;
    if (m.state === "no-git") return `${label} not in a repository`;
    if (m.state === "unknown") return `${label} unknown (${m.reason === "missing" ? "the folder is not there" : m.reason === "not-a-repository" ? "no repository there" : "git did not answer"})`;
    const track = m.upstream ? `${m.ahead}↑ ${m.behind}↓ ${m.upstream}` : "no upstream";
    return `${label} ${m.branch ?? `detached ${m.headSha?.slice(0, 8) ?? ""}`}  ${m.dirty ? `${m.changed} changed` : "clean"}  ${track}${m.lastCommit ? `  ${m.lastCommit.subject}` : ""}`;
  });
  const fetched = g.fetched ? [g.fetched.ok ? `Fetched ${g.fetched.member}.` : `Fetch in ${g.fetched.member} failed: ${g.fetched.error}`] : [];
  console.log([...fetched, `${p.name} (${p.id})`, ...lines].join("\n"));
}

function cmdResolve(dir: string | undefined, flags: Record<string, string | boolean>): void {
  const projects = readProjects().projects;
  const json = !!flags.json;
  if (typeof flags.project === "string" || typeof flags.repo === "string" || flags.start === true) {
    // The same resolution `run` and `host start` use (2.2): what this prints is where they land.
    const project = typeof flags.project === "string" ? { project: flags.project } : {};
    const repo = typeof flags.repo === "string" ? { repo: flags.repo } : dir && typeof flags.project === "string" ? { repo: dir } : {};
    const cwd = dir && !("repo" in repo && repo.repo === dir) ? { cwd: dir } : {};
    const t = resolveStart({ ...project, ...repo, ...cwd }, projects);
    return out(json, { schema: 1, kind: t.project ? "stored" : "derived", cwd: t.cwd, project: t.project ? { id: t.project.id, name: t.project.name, revision: t.project.revision } : null, member: t.member?.path ?? null }, `${t.cwd}${t.project ? `  (${t.project.name})` : ""}`);
  }
  const r = resolveFolder(path.resolve(dir ?? process.cwd()), projects);
  if (json) {
    const brief = (p: Project) => ({ id: p.id, name: p.name, revision: p.revision });
    return out(true, r.kind === "stored" ? { schema: 1, kind: r.kind, project: brief(r.project), member: r.member.path } : r.kind === "ambiguous" ? { schema: 1, kind: r.kind, root: r.root, projects: r.projects.map((x) => brief(x.project)) } : { schema: 1, kind: r.kind, root: r.root }, "");
  }
  console.log(r.kind === "stored" ? `${r.project.name} (${r.project.id}), member ${r.member.path}` : r.kind === "ambiguous" ? `In ${r.projects.length} projects: ${r.projects.map((x) => `${x.project.name} (${x.project.id})`).join(", ")}. A start here names one with --project.` : `In no project: its own, ${r.root}`);
}

export function cmdProject(positional: string[], flags: Record<string, string | boolean>): void {
  const [sub = "list", ...rest] = positional;
  const json = !!flags.json;
  try {
    switch (sub) {
      case "list":
        return cmdList(flags);
      case "show":
        return cmdShow(rest[0], flags);
      case "add":
        return cmdAdd(rest[0], flags);
      case "rename": {
        if (!rest[0] || !rest[1]) die(USAGE);
        const p = renameProject(rest[0], rest.slice(1).join(" "), revisionOf(flags));
        return out(json, { ok: true, project: view(p) }, `Renamed: ${line(p)}`);
      }
      case "set-main": {
        if (!rest[0] || !rest[1]) die(USAGE);
        const start = typeof flags["start-folder"] === "string" ? { startFolder: flags["start-folder"] } : {};
        const p = setMain(rest[0], rest[1], { ...revisionOf(flags), ...start });
        return out(json, { ok: true, project: view(p) }, `${line(p)}\n${memberLines(p).join("\n")}`);
      }
      case "add-repo":
      case "add-folder": {
        if (!rest[0] || !rest[1]) die(USAGE);
        const p = addMember(rest[0], rest[1], sub === "add-repo" ? "repo" : "folder", revisionOf(flags));
        return out(json, { ok: true, project: view(p) }, `${line(p)}\n${memberLines(p).join("\n")}`);
      }
      case "remove-member": {
        if (!rest[0] || !rest[1]) die(USAGE);
        const p = removeMember(rest[0], rest[1], revisionOf(flags));
        return out(json, { ok: true, project: view(p) }, `${line(p)}\n${memberLines(p).join("\n")}\nThe folder itself is left as it is.`);
      }
      case "pin":
      case "archive": {
        if (!rest[0]) die(USAGE);
        const p = setFlag(rest[0], sub === "pin" ? "pinned" : "archived", flags.off !== true, revisionOf(flags));
        return out(json, { ok: true, project: view(p) }, line(p));
      }
      case "relink":
        return cmdRelink(rest, flags);
      case "import-ide":
        return cmdImportIde(rest[0], flags);
      case "import-environment":
        return cmdImportEnvironment(rest[0], flags);
      case "share-environment":
        return cmdShareEnvironment(rest[0], flags);
      case "setup":
        return cmdSetup(rest[0], flags);
      case "resolve":
        return cmdResolve(rest[0], flags);
      case "git":
        return cmdGit(rest[0], flags);
      case "set-default":
        return cmdSetDefault(rest[0], flags);
      case "remove": {
        if (!rest[0]) die(USAGE);
        const p = removeProject(rest[0], revisionOf(flags));
        return out(json, { ok: true, removed: p.id }, `Removed project ${p.name} (${p.id}). No folder was touched.`);
      }
      default:
        die(USAGE);
    }
  } catch (e) {
    if (e instanceof ProjectError || e instanceof StoreRefused) {
      const code = e instanceof ProjectError ? e.code : "refused";
      if (json) console.log(JSON.stringify({ ok: false, error: code, message: e.message }));
      else console.error(`error: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}
