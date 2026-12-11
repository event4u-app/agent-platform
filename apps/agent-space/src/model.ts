// What an entry's header may say (D3, docs/contracts/space-items.md § Fields).
import { randomBytes } from "node:crypto";

import { refused, usage } from "./errors.js";
import type { Value } from "./entry.js";
import { RepoRefused, repoValue } from "./origin.js";
import type { Zone } from "./vault.js";

export const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
/** File names Windows reserves for devices; a chosen id never names one. */
export const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
export const KINDS = ["note", "todo", "project", "product", "knowledge"] as const;
export const STATES = ["open", "done", "dropped"] as const;
/** Who may read is the vault, never a header field (F16). */
export const FORBIDDEN_KEYS = ["scope", "visibility", "private"] as const;
/** Set by the CLI only. */
export const MANAGED_KEYS = ["schema", "id", "created", "updated"] as const;
/** Every entry has them; they cannot be unset. */
export const REQUIRED_KEYS = ["schema", "id", "kind", "state", "title", "created", "updated"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const LINK = /^[^#\s]+#\S+$/;
const HANDOFF = /^h-[0-9a-f]{12}$/;

export function newId(now = Date.now()): string {
  return `${now.toString(36)}-${randomBytes(3).toString("hex")}`;
}

export function checkId(id: string): string {
  if (!ID.test(id)) throw usage(`${JSON.stringify(id)} is no entry id (lower-case letters, digits and -, 3 to 64)`);
  return id;
}

export function checkSetKey(key: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) throw usage(`${JSON.stringify(key)} is no valid key`);
  if ((FORBIDDEN_KEYS as readonly string[]).includes(key)) {
    throw refused(`no field named ${key}: who may read an entry is decided by its vault, not by a header field`);
  }
  if ((MANAGED_KEYS as readonly string[]).includes(key)) throw refused(`${key} is set by agent-space and cannot be changed`);
  return key;
}

const strings = (v: Value | undefined): v is readonly string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** `repos:` from a list or a comma-separated string, each value canonical. */
export function canonicalRepos(v: Value): string[] {
  const list = typeof v === "string" ? v.split(",") : Array.isArray(v) ? v.map(String) : null;
  if (list === null) throw refused("repos: must be a list of remote URLs");
  try {
    return [...new Set(list.map((s) => s.trim()).filter(Boolean).map(repoValue))];
  } catch (e) {
    if (e instanceof RepoRefused) throw refused(e.message);
    throw e;
  }
}

export interface Context {
  readonly zone: Zone;
  readonly vaultTeam: boolean;
}

/** Problems with a header, each a sentence; `links` problems are kept apart for doctor. */
export function problems(fields: Readonly<Record<string, Value>>, ctx: Context): { other: string[]; links: string[] } {
  const other: string[] = [];
  const links: string[] = [];
  const f = fields;
  for (const k of REQUIRED_KEYS) if (f[k] === undefined || f[k] === "") other.push(`${k} is missing`);
  if (f.schema !== undefined && String(f.schema) !== "1") other.push(`schema ${String(f.schema)} is not 1`);
  if (typeof f.id === "string" && !ID.test(f.id)) other.push("id is not valid");
  if (f.kind !== undefined && !(KINDS as readonly unknown[]).includes(f.kind)) other.push(`kind must be one of ${KINDS.join(", ")}`);
  if (f.state !== undefined && !(STATES as readonly unknown[]).includes(f.state)) other.push(`state must be one of ${STATES.join(", ")}`);
  if (f.title !== undefined && typeof f.title !== "string") other.push("title must be text");
  for (const k of ["created", "updated"]) if (f[k] !== undefined && !(typeof f[k] === "string" && ISO.test(f[k] as string))) other.push(`${k} must be an ISO UTC time`);
  for (const k of ["due", "review_after"]) if (f[k] !== undefined && !(typeof f[k] === "string" && DATE.test(f[k] as string))) other.push(`${k} must be YYYY-MM-DD`);
  for (const k of ["paths", "answers", "repos"]) if (f[k] !== undefined && !strings(f[k])) other.push(`${k} must be a list of strings`);
  for (const k of FORBIDDEN_KEYS) if (f[k] !== undefined) other.push(`no field named ${k}: who may read an entry is decided by its vault`);
  if (f.handed !== undefined && !(strings(f.handed) && f.handed.every((h) => HANDOFF.test(h)))) other.push("handed must be a list of handoff ids (h- and 12 hex digits), never a path");
  if (f.by !== undefined && f.by !== "owner" && f.by !== "agent") other.push("by must be owner or agent");
  if (strings(f.repos)) {
    for (const r of f.repos) {
      let canon: string | null = null;
      try {
        canon = repoValue(r);
      } catch {
        canon = null;
      }
      if (canon !== r) other.push("repos: every value is a remote in canonical origin form, never a local path or a machine-keyed id");
    }
  }
  const bindings = (["project", "product", "team"] as const).filter((k) => f[k] !== undefined);
  if (bindings.length > 1) other.push(`an entry has at most one binding (project, product or team); this one has ${bindings.join(" and ")}`);
  for (const k of ["project", "product"] as const) if (f[k] !== undefined && !(typeof f[k] === "string" && ID.test(f[k] as string))) other.push(`${k} must be an id`);
  if (f.team !== undefined && f.team !== true) other.push("team can only be true");
  if (f.team === true && !ctx.vaultTeam) other.push("team: true needs a team vault; team vaults come with Phase 7 of the roadmap");
  if (ctx.zone === "shared" && bindings.length === 0) other.push("a private entry (no project, product or team binding) cannot be in shared/");
  if (f.links !== undefined) {
    if (!strings(f.links)) links.push("links must be a list of origin#path values");
    else for (const l of f.links) if (!LINK.test(l)) links.push(`link ${JSON.stringify(l)} is not origin#path`);
  }
  return { other, links };
}

/** Refuses a header with any problem (exit 2). */
export function validate(fields: Readonly<Record<string, Value>>, ctx: Context): void {
  const p = problems(fields, ctx);
  const all = [...p.other, ...p.links];
  if (all.length) throw refused(all.join("; "));
}
