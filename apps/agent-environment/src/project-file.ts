// The project section of agent-environment.yml (environment-repository roadmap 1.1): the
// members of an environment repository, its main member and the modules that carry agent
// material. Read with line numbers so every error names the key and its line; the
// environment section beside it is the manifest of src/manifest.ts, checked there.
import * as path from "node:path";
import { isMap, isScalar, isSeq, LineCounter, type Node, parseDocument } from "yaml";

export const SCHEMA = 1;
/** A project id: the same rule as the manifest's `project` (src/manifest.ts PROJECT_ID). */
export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A member or role name. */
export const NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export interface Member {
  /** Relative to the manifest's folder, forward slashes; `..` only for a main repository's siblings. */
  readonly path: string;
  /** What `setup` clones: a URL or scp-like address, never a credential. */
  readonly remote?: string;
  /** The default branch `setup` clones. */
  readonly branch?: string;
  /** A free label for the member's kind (backend, frontend, library). */
  readonly role?: string;
  readonly optional: boolean;
}

/** A folder inside a member that carries agent material (a module or a package). */
export interface ModuleRef {
  readonly member: string;
  readonly path: string;
}

export interface Project {
  readonly main?: string;
  readonly members: Readonly<Record<string, Member>>;
  readonly modules: readonly ModuleRef[];
}


export interface ManifestError {
  /** Dotted key path, e.g. `environment.parts.gps.switch`. */
  readonly key: string;
  /** 1-based line in the manifest; 0 when the key is missing. */
  readonly line: number;
  readonly message: string;
}

export class Reader {
  readonly errors: ManifestError[] = [];
  private readonly lines = new LineCounter();
  readonly root: Node | null;

  constructor(text: string) {
    const doc = parseDocument(text, { lineCounter: this.lines, uniqueKeys: true, prettyErrors: false });
    for (const e of doc.errors) this.errors.push({ key: "", line: this.lines.linePos(e.pos[0]).line, message: e.message.split("\n")[0] as string });
    this.root = (doc.contents as Node | null) ?? null;
  }

  line(node: Node | null | undefined): number {
    const at = node?.range?.[0];
    return at === undefined ? 0 : this.lines.linePos(at).line;
  }

  fail(key: string, node: Node | null | undefined, message: string): void {
    this.errors.push({ key, line: this.line(node), message });
  }

  /** The entries of a map node, checking keys against `known` (and `x-` extensions). */
  map(key: string, node: Node | null | undefined, known?: readonly string[]): [string, Node | null, Node][] {
    if (!isMap(node)) {
      this.fail(key, node, "expected a map");
      return [];
    }
    const out: [string, Node | null, Node][] = [];
    for (const pair of node.items) {
      const k = isScalar(pair.key) ? String(pair.key.value) : "";
      const at = key ? `${key}.${k}` : k;
      if (k.startsWith("x-")) continue;
      if (known && !known.includes(k)) {
        this.fail(at, pair.key as Node, `unknown key ${JSON.stringify(k)} (known: ${known.join(", ")})`);
        continue;
      }
      out.push([k, (pair.value as Node | null) ?? null, pair.key as Node]);
    }
    return out;
  }

  get(entries: [string, Node | null, Node][], name: string): Node | null | undefined {
    return entries.find(([k]) => k === name)?.[1];
  }

  str(key: string, node: Node | null | undefined, re?: RegExp): string | undefined {
    if (!isScalar(node) || typeof node.value !== "string" || node.value === "") {
      this.fail(key, node, "expected a non-empty string");
      return undefined;
    }
    if (re && !re.test(node.value)) {
      this.fail(key, node, `${JSON.stringify(node.value)} does not match ${re.source}`);
      return undefined;
    }
    return node.value;
  }

  strings(key: string, node: Node | null | undefined, re?: RegExp): string[] {
    if (!isSeq(node)) {
      this.fail(key, node, "expected a list");
      return [];
    }
    return node.items.flatMap((n, i) => this.str(`${key}[${i}]`, n as Node, re) ?? []);
  }
}

/** A Win32 device name (`con`, `nul.txt`, `COM1`…): Windows opens the device, not a file. */
export const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$/i;

/** A file-name segment every platform reads as written: no device name, no trailing dot or space. */
export function portableSegment(seg: string): boolean {
  return !WINDOWS_DEVICE.test(seg) && !/[. ]$/.test(seg) && !/[<>:"|?*\x00-\x1f]/.test(seg);
}

/** A path segment that names a Git directory in any case: setup would clone into it. */
const gitSegment = (p: string): boolean => p.split("/").some((s) => s.toLowerCase() === ".git");

/** A relative path inside a repository: forward slashes, no `..`, not absolute, no `:` (an NTFS stream), portable segments. */
function cleanRelative(p: string): boolean {
  if (p.startsWith("/") || p.includes(":") || p.includes("\\")) return false;
  return p.split("/").every((s) => s !== "" && s !== "." && s !== ".." && portableSegment(s));
}

/** Sets an own, enumerable property, even one named `__proto__`. */
function put<T>(rec: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(rec, key, { value, enumerable: true, writable: true, configurable: true });
}

/** URL schemes a committed remote may use; every other transport (`ext::`, a local path) is refused. */
const REMOTE_SCHEMES = new Set(["https:", "http:", "ssh:", "git:", "file:"]);
/** `user@host:path`, the scp-like address Git reads as SSH. */
const SCP_LIKE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-][^\s]*$/;
/** A branch name `setup` may pass to Git: no leading dash, no `..`, no `//`, no trailing `/`, `.` or `.lock`. */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)[A-Za-z0-9._/-]+(?<![/.])$/;

/** Why `remote` is refused, or null. A remote reaches `git clone` as an argument, so it is checked like one. */
export function remoteProblem(remote: string): string | null {
  if (/[\s\x00-\x1f\x7f]/.test(remote)) return "a remote has no whitespace or control character";
  if (remote.startsWith("-")) return "a remote never starts with -, Git would read it as an option";
  if (/[?#]/.test(remote)) return "a remote never carries a query or fragment; tokens hide there";
  if (remote.includes("::")) return "a remote helper (<transport>::<address>) is refused; use an https, ssh, git or file URL or user@host:path";
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(remote)) {
    let u: URL;
    try {
      u = new URL(remote);
    } catch {
      return "no valid URL";
    }
    if (!REMOTE_SCHEMES.has(u.protocol)) return `the scheme ${u.protocol} is refused; https, http, ssh, git or file`;
    if (u.password !== "" || ((u.protocol === "https:" || u.protocol === "http:") && u.username !== "")) return "a remote never carries a credential (user or token in the URL); Git asks its credential helper";
    return null;
  }
  return SCP_LIKE.test(remote) ? null : "expected an https, http, ssh, git or file URL, or user@host:path";
}

/** A member path: relative, forward slashes, `..` only as leading segments (a main repository's siblings). */
function memberPath(p: string): boolean {
  if (p.startsWith("/") || p.startsWith("~") || /^[A-Za-z]:/.test(p) || p.includes("\\") || p.includes(":")) return false;
  const segs = p.split("/");
  let leading = true;
  for (const s of segs) {
    if (s === "..") {
      if (!leading) return false;
      continue;
    }
    leading = false;
    if (s === "" || s === "." || !portableSegment(s)) return false;
  }
  return !leading;
}

/** `b` is `a` or below it. */
function within(a: string, b: string): boolean {
  const rel = path.relative(a, b);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** Two folders are the same, or one holds the other. */
function overlaps(a: string, b: string): boolean {
  return within(a, b) || within(b, a);
}

/** The project section (environment-repository roadmap 1.1); every problem lands in `r.errors`. */
function parseProject(r: Reader, node: Node | null, dir: string): Project {
  const p = r.map("project", node, ["main", "members", "modules"]);
  const members: Record<string, Member> = {};
  const membersNode = r.get(p, "members");
  const seen: [string, string][] = [];
  if (membersNode === undefined) r.fail("project.members", node, "missing: a project names at least one member");
  else {
    const entries = r.map("project.members", membersNode);
    if (isMap(membersNode) && entries.length === 0) r.fail("project.members", membersNode, "a project names at least one member");
    for (const [m, mnode] of entries) {
      const k = `project.members.${m}`;
      if (!NAME.test(m)) r.fail(k, mnode, `${JSON.stringify(m)} is no member name`);
      else if (/^[0-9]+$/.test(m)) r.fail(k, mnode, `${JSON.stringify(m)} is no member name: a member name needs a letter`);
      const f = r.map(k, mnode, ["path", "remote", "branch", "optional", "role"]);
      const pathNode = r.get(f, "path");
      let mp = r.str(`${k}.path`, pathNode);
      if (mp !== undefined && (!memberPath(mp) || gitSegment(mp))) {
        r.fail(`${k}.path`, pathNode, `${JSON.stringify(mp)} is no member path: relative to the manifest, forward slashes, .. only at the start, no ~, no colon, no device name, no .git segment, no segment ending in a dot or space`);
        mp = undefined;
      }
      if (mp !== undefined) {
        const abs = path.resolve(dir, ...mp.split("/"));
        const other = seen.find(([, o]) => overlaps(o, abs));
        if (other) r.fail(`${k}.path`, pathNode, `${JSON.stringify(mp)} is the folder of member ${other[0]}, or inside it, or holds it`);
        seen.push([m, abs]);
      }
      const remoteNode = r.get(f, "remote");
      let remote = remoteNode === undefined ? undefined : r.str(`${k}.remote`, remoteNode);
      const why = remote === undefined ? null : remoteProblem(remote);
      if (why) {
        r.fail(`${k}.remote`, remoteNode, why);
        remote = undefined;
      }
      const branchNode = r.get(f, "branch");
      const branch = branchNode === undefined ? undefined : r.str(`${k}.branch`, branchNode, BRANCH);
      const roleNode = r.get(f, "role");
      const role = roleNode === undefined ? undefined : r.str(`${k}.role`, roleNode, NAME);
      const optNode = r.get(f, "optional");
      if (optNode !== undefined && !(isScalar(optNode) && typeof optNode.value === "boolean")) r.fail(`${k}.optional`, optNode, "expected true or false");
      if (mp !== undefined) put(members, m, { path: mp, ...(remote ? { remote } : {}), ...(branch ? { branch } : {}), ...(role ? { role } : {}), optional: isScalar(optNode) && optNode.value === true });
    }
  }
  const mainNode = r.get(p, "main");
  const main = mainNode === undefined ? undefined : r.str("project.main", mainNode, NAME);
  if (main !== undefined && !Object.hasOwn(members, main)) r.fail("project.main", mainNode, `main ${JSON.stringify(main)} is no member`);
  const modules: ModuleRef[] = [];
  const modulesNode = r.get(p, "modules");
  if (modulesNode !== undefined) {
    if (!isSeq(modulesNode)) r.fail("project.modules", modulesNode, "expected a list of <member>:<path>");
    else modulesNode.items.forEach((n, i) => {
      const k = `project.modules[${i}]`;
      const s = r.str(k, n as Node);
      if (s === undefined) return;
      const at = s.indexOf(":");
      const member = at > 0 ? s.slice(0, at) : "";
      const rel = at > 0 ? s.slice(at + 1) : "";
      if (!member || !cleanRelative(rel) || gitSegment(rel)) r.fail(k, n as Node, `${JSON.stringify(s)} is no <member>:<relative path> (forward slashes, no .., no colon, no device name, no .git segment)`);
      else if (!Object.hasOwn(members, member)) r.fail(k, n as Node, `member ${JSON.stringify(member)} is not one of project.members`);
      else if (modules.some((x) => x.member === member && x.path === rel)) r.fail(k, n as Node, `${s} is listed twice`);
      else modules.push({ member, path: rel });
    });
  }
  return { ...(main ? { main } : {}), members, modules };
}

/** The sections of a project file before the environment section is checked: that is src/manifest.ts's. */
export interface ProjectSections {
  readonly name: string | undefined;
  readonly project: Project | undefined;
  /** The environment section as plain data, when the file has one. */
  readonly environment: Record<string, unknown> | undefined;
  /** The line the environment section starts on, for its errors. */
  readonly environmentLine: number;
  readonly errors: ManifestError[];
}

/** Reads `schema`, `name` and the project section; the environment section comes back as data. */
export function readProjectSections(text: string, dir: string): ProjectSections {
  const r = new Reader(text.replace(/\r\n/g, "\n"));
  if (r.errors.length) return { name: undefined, project: undefined, environment: undefined, environmentLine: 0, errors: r.errors };
  const top = r.map("", r.root, ["schema", "name", "project", "environment"]);
  const schemaNode = r.get(top, "schema");
  if (!isScalar(schemaNode) || schemaNode.value !== SCHEMA) r.fail("schema", schemaNode, `schema must be ${SCHEMA}`);
  const name = r.str("name", r.get(top, "name"), PROJECT_ID);
  const projectNode = r.get(top, "project");
  const project = projectNode === undefined ? undefined : parseProject(r, projectNode, dir);
  const environmentNode = r.get(top, "environment");
  let environment: Record<string, unknown> | undefined;
  if (environmentNode !== undefined) {
    if (!isMap(environmentNode)) r.fail("environment", environmentNode, "expected a map");
    else environment = environmentNode.toJSON() as Record<string, unknown>;
  } else if (project === undefined) r.fail("environment", null, "missing: a file has an environment section, a project section, or both");
  return { name, project, environment, environmentLine: r.line(environmentNode), errors: r.errors };
}

/** Whether a parsed YAML document is a project file (`schema`, a project mapping, or an environment section) rather than a flat manifest. */
export function isProjectFileData(doc: unknown): boolean {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return false;
  const o = doc as Record<string, unknown>;
  return "schema" in o || "environment" in o || (o.project !== null && typeof o.project === "object");
}
