// The canonical form of a Git remote, with agent-config's semantics
// (code_graph/repo_identity.ts canonicalOrigin), re-derived here because Space
// has no runtime dependency. A root parity test compares the two.
import * as path from "node:path";


/**
 * A `repos:` value that names no remote. Its own class, with no import of the
 * CLI's errors, so this file loads on its own (the root parity test imports it).
 */
export class RepoRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepoRefused";
  }
}

const refused = (message: string): RepoRefused => new RepoRefused(message);

const DEFAULT_PORTS: Readonly<Record<string, string>> = { "ssh:": "22", "git+ssh:": "22", "https:": "443", "http:": "80", "git:": "9418" };

function trimPath(p: string): string {
  return p
    .replace(/\/{2,}/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
}

/**
 * The credential-free form two spellings of one remote share: host (lower
 * case, non-default port kept) and path, without userinfo, query or fragment.
 * Anything that is no remote becomes `file:<path>`, resolved against `base`.
 */
export function canonicalOrigin(raw: string, base?: string): string {
  const url = raw.trim();
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/.exec(url);
  if (!url.includes("://") && scp && !/^[a-zA-Z]:[\\/]/.test(url)) {
    return `${(scp[1] as string).toLowerCase()}/${trimPath(scp[2] as string)}`;
  }
  try {
    const u = new URL(url);
    // The path of a URL, not of a file on this machine: a file: result is only ever refused.
    const urlPath = decodeURIComponent(u.pathname);
    if (u.protocol === "file:") return `file:${trimPath(urlPath)}`;
    const port = u.port && u.port !== DEFAULT_PORTS[u.protocol] ? `:${u.port}` : "";
    return `${u.hostname.toLowerCase()}${port}/${trimPath(urlPath)}`;
  } catch {
    return `file:${trimPath(base === undefined ? path.resolve(url) : path.resolve(base, url))}`;
  }
}

/**
 * One `repos:` value: the canonical origin of a remote. A local path, a
 * `file:` URL, a drive path or a 12-hex machine-keyed id (agent-config's
 * repoId) is refused, because none of them names the same repository on
 * another machine.
 */
/** Already canonical: `host[:port]/path`, host with a dot or a port, no credentials, no `.git`. */
export function isCanonicalOrigin(v: string): boolean {
  const m = /^([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(:\d+)?\/([^\s?#@\\]+)$/.exec(v);
  if (!m) return false;
  const [, host, port, rest] = m as unknown as [string, string, string | undefined, string];
  return (host.includes(".") || port !== undefined) && !rest.includes("//") && !rest.endsWith("/") && !/\.git$/i.test(rest);
}

export function repoValue(raw: string): string {
  const v = raw.trim();
  if (isCanonicalOrigin(v)) return v;
  if (/^[0-9a-f]{12}$/i.test(v)) throw refused(`repos: a value looks like a machine-keyed repository id; give the remote URL`);
  if (v === "" || /^[a-zA-Z]:[\\/]/.test(v) || v.startsWith("\\\\")) throw refused(`repos: a value is a local path; give the remote URL`);
  const c = canonicalOrigin(v);
  const host = c.split("/")[0] ?? "";
  if (c.startsWith("file:") || host === "" || !c.includes("/") || c.endsWith("/")) {
    throw refused(`repos: a value is a local path or no remote; give the remote URL`);
  }
  // The value is decoded (%20 becomes a space); what is stored must read back as canonical.
  if (/[\s\u0000-\u001f\u007f]/.test(c)) throw refused(`repos: this origin has a space after decoding (or a control character); Space cannot store it as a canonical origin`);
  if (!isCanonicalOrigin(c)) throw refused(`repos: a value gives no canonical origin (a host with a dot or a port, then a path without ?, #, @ or \\); give the remote URL`);
  return c;
}
