/**
 * The window's reading of `agent-nexus space … --json` (road-to-a-memory-that-travels-with-its-owner 3.1–3.3), the
 * bridge to Agent Space (apps/agent-space/docs/contracts/space-items.md). Pure: the argument lists the window sends and
 * the answers reshaped for the Space page. Nothing here is kept: entry text lives in Agent Space only.
 */

export type SpaceBinding = { project: string } | { product: string } | { team: true };

/** Where one handed copy is now (`list --json`, per handoff id). */
export interface SpaceHanded {
  handoff: string;
  intent: string | null;
  repo: string | null;
  file: string | null;
  at: string | null;
  state: string;
}

export interface SpaceEntry {
  id: string;
  zone: string;
  kind: string;
  state: string;
  title: string;
  updated: string | null;
  due: string | null;
  binding: SpaceBinding | null;
  handed: SpaceHanded[];
}

export interface SpaceList {
  vault: string;
  entries: SpaceEntry[];
  /** Files whose header Agent Space could not read (`agent-space doctor` names them). */
  unreadable: number;
}

/** One entry as `space show` gives it: with its body, its taint and its binding. */
export interface SpaceShown {
  id: string;
  zone: string;
  kind: string;
  state: string;
  title: string;
  updated: string | null;
  due: string | null;
  body: string;
  taint: string | null;
  binding: SpaceBinding | null;
  handed: string[];
}

export interface SpaceFinding {
  rule: string;
  kind: string;
  line: number;
  column: number;
}

/** `space hand …`: the preview (written false) or the result of `--confirm`. */
export interface SpaceHand {
  /** The sha256 of the entry the preview was made from (`entry_hash`); "" when the answer carried none. A confirm sends it back as `--if-hash`. */
  entryHash: string;
  written: boolean;
  already: boolean;
  handoff: string;
  entry: string;
  intent: string;
  repo: string;
  file: string;
  binding: SpaceBinding | null;
  taint: string | null;
  guard: { ok: boolean; findings: SpaceFinding[] };
  preview: string;
}

export type SpaceStatus = { installed: false; install: string } | { installed: true; version: string | null };

/** Why a call gave no answer. `lacking`: the CLI predates `space` (older-cli.ts); `refused`: Agent Space said no. */
export type SpaceFailure =
  | { reason: "not-installed"; message: string; install: string }
  | { reason: "usage" | "timeout" | "failed" | "not-json" | "contract" | "lacking"; message: string }
  | { reason: "refused"; message: string; exit?: number; findings?: SpaceFinding[] };

export type SpaceAnswer<T> = { ok: true; value: T } | { ok: false; error: SpaceFailure };

export const SPACE_INSTALL = "npm install -g @event4u/agent-space";
export const SPACE_KINDS = ["note", "todo"] as const;
export type SpaceCaptureKind = (typeof SPACE_KINDS)[number];
export const SPACE_INTENTS = ["note", "knowledge", "todo"] as const;
export type SpaceIntent = (typeof SPACE_INTENTS)[number];
/** The taint the window sets: text filed from a session (D11). The bridge also takes mail and chat; nothing here files those. */
export type SpaceTaint = "session";

const str = (x: unknown): string => (typeof x === "string" ? x : "");
const strOrNull = (x: unknown): string | null => (typeof x === "string" && x !== "" ? x : null);
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const num = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) ? x : 0);

/** The one binding of an entry or a hand answer; none is private. Pure. */
export function bindingOf(o: Record<string, unknown>): SpaceBinding | null {
  if (typeof o.project === "string" && o.project) return { project: o.project };
  if (typeof o.product === "string" && o.product) return { product: o.product };
  if (o.team === true) return { team: true };
  return null;
}

function handedOf(x: unknown): SpaceHanded[] {
  if (!Array.isArray(x)) return [];
  return x.flatMap((h) => {
    const o = obj(h);
    if (typeof h === "string") return [{ handoff: h, intent: null, repo: null, file: null, at: null, state: "elsewhere" }];
    if (!str(o.handoff)) return [];
    return [{ handoff: str(o.handoff), intent: strOrNull(o.intent), repo: strOrNull(o.repo), file: strOrNull(o.file), at: strOrNull(o.at), state: str(o.state) || "elsewhere" }];
  });
}

export function parseStatus(json: unknown): SpaceStatus {
  const o = obj(json);
  if (o.installed === false) return { installed: false, install: str(o.install) || SPACE_INSTALL };
  return { installed: true, version: strOrNull(o.version) };
}

export function parseList(json: unknown): SpaceList {
  const o = obj(json);
  const entries = (Array.isArray(o.entries) ? o.entries : []).flatMap((x): SpaceEntry[] => {
    const e = obj(x);
    if (!str(e.id)) return [];
    return [{ id: str(e.id), zone: str(e.zone), kind: str(e.kind), state: str(e.state), title: str(e.title), updated: strOrNull(e.updated), due: strOrNull(e.due), binding: bindingOf(e), handed: handedOf(e.handed) }];
  });
  return { vault: str(o.vault), entries, unreadable: Array.isArray(o.unreadable) ? o.unreadable.length : 0 };
}

export function parseShown(json: unknown): SpaceShown {
  const o = obj(json);
  const h = obj(o.header);
  return {
    id: str(o.id) || str(h.id),
    zone: str(o.zone),
    kind: str(h.kind),
    state: str(h.state),
    title: str(h.title),
    updated: strOrNull(h.updated),
    due: strOrNull(h.due),
    body: str(o.body),
    taint: strOrNull(h.taint),
    binding: bindingOf(h),
    handed: Array.isArray(h.handed) ? h.handed.filter((x): x is string => typeof x === "string") : [],
  };
}

/** An entry `add`, `done` or `drop` gave back, as a list row: its handoff ids without a receipt read here. Pure. */
export function entryFromShown(s: SpaceShown): SpaceEntry {
  return { id: s.id, zone: s.zone, kind: s.kind, state: s.state, title: s.title, updated: s.updated, due: s.due, binding: s.binding, handed: handedOf(s.handed) };
}

function findingsOf(x: unknown): SpaceFinding[] {
  if (!Array.isArray(x)) return [];
  // Rule, kind and place only: a masked preview is never kept.
  return x.map((f) => {
    const o = obj(f);
    return { rule: str(o.rule), kind: str(o.kind), line: num(o.line), column: num(o.column) };
  });
}

export function parseHand(json: unknown): SpaceHand {
  const o = obj(json);
  const g = obj(o.guard);
  return {
    entryHash: typeof o.entry_hash === "string" && SHA256.test(o.entry_hash) ? o.entry_hash : "",
    written: o.written === true,
    already: o.already === true,
    handoff: str(o.handoff),
    entry: str(o.entry),
    intent: str(o.intent),
    repo: str(o.repo),
    file: str(o.file),
    binding: bindingOf(obj(o.binding)),
    taint: strOrNull(o.taint),
    guard: { ok: g.ok !== false, findings: findingsOf(g.findings) },
    preview: str(o.preview),
  };
}

const SHA256 = /^[0-9a-f]{64}$/;

const BRIDGE_REASONS = new Set(["usage", "timeout", "failed", "not-json", "contract"]);

/** The failure an answer carries: the bridge's own reason, or Agent Space's refusal with its exit and findings. Pure. */
export function spaceFailure(json: unknown): SpaceFailure {
  const o = obj(json);
  const e = obj(o.error);
  const message = str(e.message);
  if (e.reason === "not-installed" || o.installed === false) return { reason: "not-installed", message, install: str(o.install) || SPACE_INSTALL };
  if (typeof e.reason === "string" && BRIDGE_REASONS.has(e.reason)) return { reason: e.reason as "usage", message };
  if (!Object.keys(e).length) return { reason: "failed", message };
  const findings = findingsOf(e.findings);
  return { reason: "refused", message, ...(typeof e.exit === "number" ? { exit: e.exit } : {}), ...(findings.length ? { findings } : {}) };
}

/** `space add`: kind and title on argv, the body always on stdin (never argv); a taint for text from a session. */
export function spaceAddArgs(a: { kind: SpaceCaptureKind; title: string; taint?: SpaceTaint }): string[] {
  return ["space", "add", "--kind", a.kind, "--title", a.title, ...(a.taint ? ["--taint", a.taint] : []), "--body-file", "-", "--json"];
}

/** `space hand`: a preview without `confirm`; the copy with it, only for the entry the preview was made from (`--if-hash`). */
export function spaceHandArgs(id: string, repo: string, as: SpaceIntent, confirm?: { ifHash: string }): string[] {
  return ["space", "hand", id, "--repo", repo, "--as", as, ...(confirm ? ["--confirm", "--if-hash", confirm.ifHash] : []), "--json"];
}

/** A title the CLI takes: one line, not empty, never starting with "-" (it would read as an option). Pure. */
export function captureTitle(raw: string): string | null {
  const t = raw.replace(/\s+/g, " ").replace(/^[\s-]+/, "").trim();
  return t || null;
}

/** The first line of a text, as the title of what is filed from it. Pure. */
export function firstLine(text: string, max = 120): string {
  const line = text.split(/\r?\n/).map((l) => l.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
