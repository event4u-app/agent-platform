/**
 * The sibling folders an IDE already links to a project's members
 * (road-to-projects-that-know-their-repositories J15, 1.5): PhpStorm/IntelliJ
 * `.idea/modules.xml` and `.idea/vcs.xml`, VS Code `*.code-workspace` — the same
 * three sources agent-config's `linked_projects` reads. Nexus reads them only
 * to tell the person, once, that they differ from the stored project; nothing
 * is registered from them unasked (`project import-ide` does, on confirmation).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { Candidate } from "./attention.js";
import { normalizePath } from "./mappings.js";
import { setVersion, type Project } from "./projects.js";

export type IdeSource = "phpstorm_modules" | "phpstorm_vcs" | "vscode_workspace";

export interface IdeLink {
  path: string;
  source: IdeSource;
  /** The member whose IDE files name it. */
  from: string;
}

function read(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function attrs(xml: string, tag: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  for (const m of xml.matchAll(new RegExp(`<${tag}\\b([^>]*)/?>`, "g"))) {
    const a: Record<string, string> = {};
    for (const kv of m[1]!.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) a[kv[1]!] = kv[2]!.replace(/&amp;/g, "&").replace(/&quot;/g, '"');
    out.push(a);
  }
  return out;
}

function ideUrl(raw: string, root: string): string | null {
  let v = raw.trim().replace(/^file:\/\//, "").split("$PROJECT_DIR$").join(root);
  if (!v || v.includes("$")) return null;
  if (!path.isAbsolute(v)) v = path.resolve(root, v);
  return path.resolve(v);
}

/** JSON with comments and trailing commas, as VS Code writes it; null when it does not parse. */
export function parseJsonc(text: string): unknown {
  let out = "";
  let str = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (str) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') str = false;
    } else if (c === '"') {
      str = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return null;
  }
}

/** The folders `root`'s IDE files name, outside `root`, that exist and hold a `.git` entry (a worktree's file counts). */
export function ideLinksOf(root: string): IdeLink[] {
  const found: { path: string; source: IdeSource }[] = [];
  const modules = read(path.join(root, ".idea", "modules.xml"));
  if (modules)
    for (const a of attrs(modules, "module")) {
      const p = ideUrl(a.fileurl ?? a.filepath ?? "", root);
      if (p) found.push({ path: path.basename(path.dirname(p)) === ".idea" ? path.dirname(path.dirname(p)) : p, source: "phpstorm_modules" });
    }
  const vcs = read(path.join(root, ".idea", "vcs.xml"));
  if (vcs)
    for (const a of attrs(vcs, "mapping")) {
      const p = a.directory ? ideUrl(a.directory, root) : null;
      if (p) found.push({ path: p, source: "phpstorm_vcs" });
    }
  let names: string[] = [];
  try {
    names = fs.readdirSync(root).filter((n) => n.endsWith(".code-workspace")).sort();
  } catch {
    names = [];
  }
  for (const n of names) {
    const ws = parseJsonc(read(path.join(root, n)) ?? "");
    const folders = ws && typeof ws === "object" && Array.isArray((ws as { folders?: unknown }).folders) ? (ws as { folders: unknown[] }).folders : [];
    for (const f of folders) {
      const rel = f && typeof f === "object" ? (f as { path?: unknown }).path : undefined;
      if (typeof rel === "string" && rel.trim()) found.push({ path: path.resolve(root, rel), source: "vscode_workspace" });
    }
  }
  const realRoot = normalizePath(root);
  const out: IdeLink[] = [];
  const seen = new Set<string>();
  for (const f of found) {
    if (!fs.existsSync(f.path) || !fs.existsSync(path.join(f.path, ".git"))) continue;
    const p = normalizePath(f.path);
    const rel = path.relative(realRoot, p);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)) || !path.relative(p, realRoot).startsWith("..")) continue;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push({ path: p, source: f.source, from: realRoot });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export interface IdeDrift {
  /** Folders the members' IDE files link that are not members. */
  missing: IdeLink[];
  /** Changes when the IDE file set changes; "Later" holds until then. */
  version: string;
}

/** What the members' IDE files link beyond the project; null when they link nothing new. */
export function ideDrift(p: Project, linksOf: (root: string) => IdeLink[] = ideLinksOf): IdeDrift | null {
  const members = new Set(p.members.map((m) => m.path));
  const missing: IdeLink[] = [];
  for (const m of p.members) {
    if (!fs.existsSync(m.path)) continue;
    for (const l of linksOf(m.path)) if (!members.has(l.path) && !missing.some((x) => x.path === l.path)) missing.push(l);
  }
  if (!missing.length) return null;
  return { missing, version: setVersion(missing.map((l) => `${l.source}\t${l.path}`)) };
}

export const DRIFT_SUBJECT = "project-drift:";

/** Needs you › System: once per project and IDE file set (J15). */
export function driftCandidates(projects: readonly Project[], linksOf: (root: string) => IdeLink[] = ideLinksOf): Candidate[] {
  const out: Candidate[] = [];
  for (const p of projects) {
    if (p.archived) continue;
    const d = ideDrift(p, linksOf);
    if (!d) continue;
    out.push({
      kind: "update",
      subject: `${DRIFT_SUBJECT}${p.id}`,
      who: p.name,
      what: `IDE files link ${d.missing.length === 1 ? "a folder" : `${d.missing.length} folders`} that ${d.missing.length === 1 ? "is" : "are"} not in this project`,
      detail: `${d.missing.map((l) => path.basename(l.path)).join(", ")} · agent-nexus project import-ide ${p.id} --expect ${d.version}`,
      since: new Date(0).toISOString(),
      version: d.version,
      verb: "Import",
    });
  }
  return out;
}
