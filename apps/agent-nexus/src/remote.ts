/**
 * Reaching sessions from elsewhere (v3.2 Phases 2–3). Every stage is off until
 * the user turns it on, and each stage says who enforces what — the council
 * review of 2026-11-03 asked for that split instead of one promise for all:
 *
 *  - R1 Claude Remote Control: AS only adds `--remote-control <name>` when a
 *    hosted Claude session starts. Anthropic's channel decides which devices
 *    connect and how they are revoked; AS opens nothing and cannot limit it.
 *  - R2 own tunnel over SSH: `ssh <host> agent-nexus remote rpc`. SSH is the
 *    authentication, and an SSH login is the owner — it could run any command.
 *    Plain `remote rpc` is a narrow convenience surface, not a sandbox, and
 *    answers only OWNER_METHODS.
 *  - Doors (voice roadmap Phase 6, owner answer OQ-V1 of 2026-12-09): one SSH
 *    key per device, whose authorized_keys line forces `remote rpc --door
 *    <name>.<id>` with no pty, forwarding or user rc. The id is drawn when the
 *    door is added, so a door removed and added again under its name is a new
 *    door and the old key line is refused. A door answers only the methods its
 *    scopes name (RPC_METHODS), and it is read from remote.json on every
 *    request, so removing it or a scope refuses the next call. Here a door with
 *    the `start` scope may start a session: only in a project registered for
 *    it, never in a production or unregistered project and never in an elevated
 *    mode while that switch is off (all three default off), never when the
 *    caller is an agent session, once per request id (docs/contracts/remote.md).
 *  - A change that opens more (ssh on, a door, a scope, titles, a registered
 *    project, a start switch, a production mark taken off) needs a caller that
 *    is not an agent session, and is refused where the process table cannot be
 *    read; closing something is open to every caller.
 *  - R3 relay, and the phone web client inside the tailnet: not built.
 *  - Clips over SSH: `agent-nexus clip send <host>` dials the owner's own `ssh`,
 *    the other side runs `agent-nexus clip receive`; both refuse while `clips`
 *    is off (docs/contracts/clips.md § "To another machine").
 *    The same flag gates `clip devices show|sync` with a paired host (its live
 *    clip list, and collections merged by their op log; § "Devices and
 *    collection merge (C9)").
 *
 * What no remote path offers: changing a permission mode, model, setting,
 * agent or account; "always allow"; ending a session; starting one outside a
 * door with the `start` scope and the start settings above.
 */

import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { MESSAGE_MAX } from "./bridge/inbox.js";
import { callEnvironment, READ_TIMEOUT_MS, type EnvironmentDeps, type EnvironmentReply, type Unavailable } from "./environment.js";
import { environmentsOf } from "./environment-session.js";
import { ROOT, ensureRoot } from "./profiles.js";
import { normalMode, type Starter } from "./start-mode.js";

export const REMOTE_FILE = path.join(ROOT, "remote.json");

export interface RemoteSettings {
  /** R1: accounts whose new hosted Claude sessions start with Remote Control. */
  remoteControlAccounts: string[];
  /** R2: `remote rpc` answers over SSH. */
  ssh: boolean;
  /** `clip send` dials and `clip receive` takes a clip. */
  clips: boolean;
  /** A paired machine's `clip send --draft` may type a received clip into an empty input here; `readRemote` always fills it. */
  clipDrafts?: boolean;
  /** One per device key; `readRemote` always fills it (absent in a hand-built value: none). */
  doors?: Door[];
  /** What a door with the `start` scope may start; `readRemote` always fills it (absent: everything off). */
  start?: RemoteStartSettings;
}

/** Ordered from least to most a door can do. `approve` is allow-once; `answer` is deny and question answers. */
export const DOOR_SCOPES = ["view", "later", "answer", "approve", "interrupt", "send", "start"] as const;
export type DoorScope = (typeof DOOR_SCOPES)[number];

export interface Door {
  name: string;
  /** Drawn at `door add` (16 hex): the forced command carries it, so a door added again under the same name is another door. */
  id: string;
  scopes: DoorScope[];
  /** Session titles may leave through this door (OQ-V4: a vendor cloud gets numbers only unless this is on). */
  titles: boolean;
  createdAt: string;
}

export interface RemoteStartSettings {
  /** Project ids a door may start in. */
  projects: string[];
  /** Registered projects the owner marked as production (`remote start allow <p> --production`). */
  productionProjects: string[];
  /** A production target may start. */
  production: boolean;
  /** A known project that is not registered may start. A name matching no known project never starts. */
  unknown: boolean;
  /** A mode above the tool's default may be asked for. */
  elevated: boolean;
}

export const START_SWITCHES = ["production", "unknown", "elevated"] as const;
export type StartSwitch = (typeof START_SWITCHES)[number];

/**
 * A door's name goes into an authorized_keys forced command and onto argv:
 * lowercase letters, digits, `_` and `-`, starting with a letter or digit, at
 * most 32. No quote, space, shell character or path separator can appear.
 */
export const DOOR_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const DOOR_ID = /^[0-9a-f]{16}$/;
/** What the forced command passes as `--door`: `<name>.<id>`. `.` is in neither grammar, so the split is unambiguous. */
const DOOR_REF = /^([a-z0-9][a-z0-9_-]{0,31})\.([0-9a-f]{16})$/;
const PROJECT_ID = /^p-[0-9a-f]{8}$/;
const ACCOUNT = /^[A-Za-z0-9._-]{1,64}$/;

const emptyStart = (): RemoteStartSettings => ({ projects: [], productionProjects: [], production: false, unknown: false, elevated: false });

function readDoors(v: unknown): Door[] {
  if (!Array.isArray(v)) return [];
  const out: Door[] = [];
  for (const d of v as Record<string, unknown>[]) {
    if (!d || typeof d.name !== "string" || !DOOR_NAME.test(d.name) || typeof d.id !== "string" || !DOOR_ID.test(d.id) || out.some((x) => x.name === d.name)) continue;
    const scopes = Array.isArray(d.scopes) ? DOOR_SCOPES.filter((s) => (d.scopes as unknown[]).includes(s)) : [];
    out.push({ name: d.name, id: d.id, scopes, titles: d.titles === true, createdAt: typeof d.createdAt === "string" ? d.createdAt.slice(0, 40) : "" });
  }
  return out;
}

function readStart(v: unknown): RemoteStartSettings {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const ids = (x: unknown) => (Array.isArray(x) ? [...new Set(x.filter((p): p is string => typeof p === "string" && PROJECT_ID.test(p)))] : []);
  // The production mark is the owner's, apart from the registration: a denied project keeps it.
  return { projects: ids(o.projects), productionProjects: ids(o.productionProjects), production: o.production === true, unknown: o.unknown === true, elevated: o.elevated === true };
}

export function readRemote(file: string = REMOTE_FILE): RemoteSettings {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8")) ?? {};
  } catch {
    /* absent → everything off */
  }
  const accts = Array.isArray(raw.remoteControlAccounts) ? raw.remoteControlAccounts.filter((a): a is string => typeof a === "string" && ACCOUNT.test(a)) : [];
  return { remoteControlAccounts: [...new Set(accts)], ssh: raw.ssh === true, clips: raw.clips === true, clipDrafts: raw.clipDrafts === true, doors: readDoors(raw.doors), start: readStart(raw.start) };
}

/** The settings read from the file again on every access: a switch turned off mid-call is seen at the next check. */
export function liveRemote(file: string = REMOTE_FILE): RemoteSettings {
  return {
    get remoteControlAccounts() {
      return readRemote(file).remoteControlAccounts;
    },
    get ssh() {
      return readRemote(file).ssh;
    },
    get clips() {
      return readRemote(file).clips;
    },
    get clipDrafts() {
      return readRemote(file).clipDrafts;
    },
    get doors() {
      return readRemote(file).doors;
    },
    get start() {
      return readRemote(file).start;
    },
  };
}

/** A temp file of its own (pid and a random part), then one rename: a reader never sees half a file. */
export function writeRemote(s: RemoteSettings, file: string = REMOTE_FILE): void {
  if (file === REMOTE_FILE) ensureRoot();
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const saved = { remoteControlAccounts: s.remoteControlAccounts, ssh: s.ssh, clips: s.clips, clipDrafts: s.clipDrafts === true, doors: s.doors ?? [], start: s.start ?? emptyStart() };
  fs.writeFileSync(tmp, JSON.stringify(saved, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  replaceRetrying(tmp, file);
}

/** Rename `tmp` over `file`; a reader holding `file` open (the daemon's liveRemote) blocks it on Windows for a moment. */
export function replaceRetrying(tmp: string, file: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (!windowsBusy(e) || attempt >= 15) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      pause(Math.min(20 * attempt, 100));
    }
  }
}

const LOCK_WAIT_MS = 5_000;
/** A lock older than this is a writer that died without its `finally`; a write takes milliseconds. */
const LOCK_STALE_MS = 10_000;
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Windows answers EPERM/EACCES/EBUSY while a file is open elsewhere or deleted but not yet closed:
 * a lock the previous holder just unlinked refuses a new O_EXCL create with EPERM, not EEXIST.
 */
export function windowsBusy(e: unknown, platform: NodeJS.Platform = process.platform): boolean {
  const code = (e as NodeJS.ErrnoException)?.code;
  return platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
}

/** The lock's holder is gone: its pid no longer runs, or the lock is older than any write takes. */
function staleLock(lock: string): string | undefined {
  try {
    const body = fs.readFileSync(lock, "utf8");
    const pid = Number(body.split(" ")[0]);
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid) {
      try {
        process.kill(pid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH") return body;
      }
    }
    return Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS ? body : undefined;
  } catch {
    return undefined; // gone already, or not readable yet: try to take it again
  }
}

/**
 * Serializes read-modify-write of remote.json across processes: `<file>.lock`, created O_CREAT|O_EXCL,
 * holds the writer's pid; removed in `finally`, and a lock whose pid is gone or that is older than
 * LOCK_STALE_MS is cleared. Without it `remote ssh on` could restore `clips: true` over a concurrent
 * `remote clips off`. `clip devices add|rm` serialize `clip-devices.json` the same way.
 */
export function withRemoteLock<T>(file: string, fn: () => T): T {
  if (file === REMOTE_FILE) ensureRoot();
  const lock = `${file}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    let fd: number;
    try {
      fd = fs.openSync(lock, "wx", 0o600);
    } catch (e) {
      if (windowsBusy(e)) {
        if (Date.now() > deadline) throw new Error(`${path.basename(file)} is being changed by another agent-nexus; try again`);
        pause(2 + Math.floor(Math.random() * 8));
        continue;
      }
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const stale = staleLock(lock);
      if (stale !== undefined) {
        // Only the lock that was judged stale is removed, not one a third writer took meanwhile.
        try {
          if (fs.readFileSync(lock, "utf8") === stale) fs.unlinkSync(lock);
        } catch {
          /* someone else cleared it */
        }
        continue;
      }
      if (Date.now() > deadline) throw new Error(`${path.basename(file)} is being changed by another agent-nexus; try again`);
      pause(2 + Math.floor(Math.random() * 8));
      continue;
    }
    try {
      fs.writeSync(fd, `${process.pid} ${Date.now()} ${randomUUID()}\n`);
    } finally {
      fs.closeSync(fd);
    }
    try {
      return fn();
    } finally {
      try {
        fs.unlinkSync(lock);
      } catch {
        /* already gone */
      }
    }
  }
}

/** Checks a change before it is written; throws to refuse it (nothing is written then). */
export type RemoteGuard = (before: RemoteSettings, after: RemoteSettings) => void;

/** One read-modify-write of remote.json under the writer lock; `guard` sees the change before it is written. */
function updateRemote(file: string, change: (s: RemoteSettings) => RemoteSettings, guard?: RemoteGuard): RemoteSettings {
  return withRemoteLock(file, () => {
    const before = readRemote(file);
    const s = change(before);
    guard?.(before, s);
    writeRemote(s, file);
    return s;
  });
}

/**
 * What `after` opens that `before` did not, one phrase each; empty when the
 * change only closes or keeps. Opening: ssh, clips, a Remote Control account,
 * a door, a scope or titles on a door, a registered project, a production mark
 * taken off, a start switch turned on. Pure.
 */
export function raised(before: RemoteSettings, after: RemoteSettings): string[] {
  const out: string[] = [];
  if (!before.ssh && after.ssh) out.push("turning remote ssh on");
  if (!before.clips && after.clips) out.push("turning remote clips on");
  if (!before.clipDrafts && after.clipDrafts) out.push("letting paired machines draft into sessions here");
  for (const a of after.remoteControlAccounts) if (!before.remoteControlAccounts.includes(a)) out.push(`turning Remote Control on for ${a}`);
  for (const d of after.doors ?? []) {
    const was = (before.doors ?? []).find((x) => x.name === d.name && x.id === d.id);
    if (!was) out.push(`adding door ${d.name}`);
    else {
      for (const sc of d.scopes) if (!was.scopes.includes(sc)) out.push(`giving door ${d.name} the ${sc} scope`);
      if (d.titles && !was.titles) out.push(`letting session titles through door ${d.name}`);
    }
  }
  const b = before.start ?? emptyStart();
  const a = after.start ?? emptyStart();
  for (const p of a.projects) if (!b.projects.includes(p)) out.push(`allowing remote starts into ${p}`);
  for (const p of b.productionProjects) if (!a.productionProjects.includes(p)) out.push(`taking the production mark off ${p}`);
  for (const w of START_SWITCHES) if (!b[w] && a[w]) out.push(`turning remote starts of ${w === "production" ? "production targets" : w === "unknown" ? "unregistered projects" : "elevated modes"} on`);
  return out;
}

/**
 * Why a change that opens more is refused for this caller, or null. Agent
 * output never opens remote access (D14), and where the process table cannot be
 * read nobody can tell an agent's call from the owner's, so it is refused there
 * too (as the voice settings do). Closing is open to every caller. Pure.
 */
export function raiseRefusal(starters: readonly Starter[] | null): string | null {
  if (starters === null) return "Agent Nexus cannot read this machine's process table, so it cannot tell an agent's call from yours; nothing that opens remote access is changed here (turning things off still works)";
  if (starters.length === 0) return null;
  const named = starters.find((s) => s.kind === "session" && s.key);
  return `agent output never opens remote access; this runs inside an agent session${named && named.kind === "session" ? ` (${named.key})` : ""}, so nothing was changed (turning things off still works)`;
}

/** A guard that lets every closing change through and asks `starters` (read only then) about one that opens more. */
export function raiseGuard(starters: () => Starter[] | null): RemoteGuard {
  return (before, after) => {
    const what = raised(before, after);
    if (!what.length) return;
    const why = raiseRefusal(starters());
    if (why) throw new Error(`${what[0]} opens more from outside: ${why}`);
  };
}

export function setRemoteControl(account: string, on: boolean, file: string = REMOTE_FILE, guard?: RemoteGuard): RemoteSettings {
  if (!ACCOUNT.test(account)) throw new Error(`not an account name: ${account}`);
  return updateRemote(file, (s) => ({ ...s, remoteControlAccounts: on ? [...new Set([...s.remoteControlAccounts, account])] : s.remoteControlAccounts.filter((a) => a !== account) }), guard);
}

export function setSsh(on: boolean, file: string = REMOTE_FILE, guard?: RemoteGuard): RemoteSettings {
  return updateRemote(file, (s) => ({ ...s, ssh: on }), guard);
}

export function setClips(on: boolean, file: string = REMOTE_FILE, guard?: RemoteGuard): RemoteSettings {
  return updateRemote(file, (s) => ({ ...s, clips: on }), guard);
}

export function setClipDrafts(on: boolean, file: string = REMOTE_FILE, guard?: RemoteGuard): RemoteSettings {
  return updateRemote(file, (s) => ({ ...s, clipDrafts: on }), guard);
}

function checkDoorName(name: string): void {
  if (!DOOR_NAME.test(name)) throw new Error(`not a door name: ${JSON.stringify(name.slice(0, 40))} (lowercase letters, digits, _ and -, at most 32)`);
}

/** `a,b` → scopes; an unknown one throws. */
export function parseScopes(list: string): DoorScope[] {
  const want = list.split(",").map((s) => s.trim()).filter(Boolean);
  const bad = want.filter((s) => !(DOOR_SCOPES as readonly string[]).includes(s));
  if (bad.length) throw new Error(`unknown scope ${bad.join(", ")} (scopes: ${DOOR_SCOPES.join(", ")})`);
  return DOOR_SCOPES.filter((s) => want.includes(s));
}

/** A new door: `view` only unless more is named, and a fresh id. Its key line is {@link forcedCommand} plus the device's public key. */
export function addDoor(name: string, o: { scopes?: DoorScope[]; titles?: boolean }, file: string = REMOTE_FILE, now: Date = new Date(), guard?: RemoteGuard): Door {
  checkDoorName(name);
  const door: Door = { name, id: randomBytes(8).toString("hex"), scopes: DOOR_SCOPES.filter((s) => (o.scopes ?? ["view"]).includes(s)), titles: o.titles === true, createdAt: now.toISOString() };
  updateRemote(
    file,
    (s) => {
      if ((s.doors ?? []).some((d) => d.name === name)) throw new Error(`a door called ${name} already exists (agent-nexus remote door set ${name} …)`);
      return { ...s, doors: [...(s.doors ?? []), door] };
    },
    guard,
  );
  return door;
}

export function setDoor(name: string, o: { scopes?: DoorScope[]; titles?: boolean }, file: string = REMOTE_FILE, guard?: RemoteGuard): Door {
  checkDoorName(name);
  let out: Door | undefined;
  updateRemote(file, (s) => {
    const doors = (s.doors ?? []).map((d) => (d.name === name ? (out = { ...d, ...(o.scopes ? { scopes: DOOR_SCOPES.filter((x) => o.scopes!.includes(x)) } : {}), ...(o.titles !== undefined ? { titles: o.titles } : {}) }) : d));
    if (!out) throw new Error(`no door called ${name} (agent-nexus remote door list)`);
    return { ...s, doors };
  }, guard);
  return out!;
}

/** The way out of a door: the next request through its key is refused. False when there was none. */
export function removeDoor(name: string, file: string = REMOTE_FILE): boolean {
  checkDoorName(name);
  let had = false;
  updateRemote(file, (s) => {
    had = (s.doors ?? []).some((d) => d.name === name);
    return { ...s, doors: (s.doors ?? []).filter((d) => d.name !== name) };
  });
  return had;
}

/** What a door's forced command passes as `--door`: `<name>.<id>`. */
export function doorRef(d: Pick<Door, "name" | "id">): string {
  checkDoorName(d.name);
  if (!DOOR_ID.test(d.id)) throw new Error(`not a door id: ${JSON.stringify(d.id.slice(0, 40))}`);
  return `${d.name}.${d.id}`;
}

/** `--door`'s value as name and id, or null when it breaks the grammar. Pure. */
export function parseDoorRef(v: string): { name: string; id: string } | null {
  const m = DOOR_REF.exec(v);
  return m ? { name: m[1]!, id: m[2]! } : null;
}

/** The authorized_keys options for a door's key: this one command, no pty, no forwarding, no user rc. */
export function forcedCommand(d: Pick<Door, "name" | "id">): string {
  return `command="agent-nexus remote rpc --door ${doorRef(d)}",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-user-rc`;
}

/**
 * The request a door's key asked for as its SSH command (`ssh host '{"id":1,…}'`,
 * as Shortcuts and Home Assistant send it), or null: then stdin carries the
 * lines. sshd puts the asked command in SSH_ORIGINAL_COMMAND and runs only the
 * forced one; the text goes through `rpc` like any other line.
 */
export function forcedRequest(env: Record<string, string | undefined>): string | null {
  const asked = env.SSH_ORIGINAL_COMMAND?.trim();
  return asked && asked.startsWith("{") ? asked : null;
}

/**
 * Register (or deregister) a project for remote start; `production` marks it too.
 * Neither ever takes a production mark away: that is {@link markProduction}, so a
 * project denied and then reached through `unknown` is still production.
 */
export function setStartProject(id: string, on: boolean, o: { production?: boolean }, file: string = REMOTE_FILE, guard?: RemoteGuard): RemoteStartSettings {
  if (!PROJECT_ID.test(id)) throw new Error(`not a project id: ${id.slice(0, 40)}`);
  return updateRemote(
    file,
    (s) => {
      const st = s.start ?? emptyStart();
      const projects = on ? [...new Set([...st.projects, id])] : st.projects.filter((p) => p !== id);
      const marked = on && o.production ? [...new Set([...st.productionProjects, id])] : st.productionProjects;
      return { ...s, start: { ...st, projects, productionProjects: marked } };
    },
    guard,
  ).start!;
}

/** Mark a project as production for remote starts, or take the mark off (`remote start unmark`: opening more, so guarded). */
export function markProduction(id: string, on: boolean, file: string = REMOTE_FILE, guard?: RemoteGuard): RemoteStartSettings {
  if (!PROJECT_ID.test(id)) throw new Error(`not a project id: ${id.slice(0, 40)}`);
  return updateRemote(
    file,
    (s) => {
      const st = s.start ?? emptyStart();
      return { ...s, start: { ...st, productionProjects: on ? [...new Set([...st.productionProjects, id])] : st.productionProjects.filter((p) => p !== id) } };
    },
    guard,
  ).start!;
}

export function setStartSwitch(which: StartSwitch, on: boolean, file: string = REMOTE_FILE, guard?: RemoteGuard): RemoteStartSettings {
  if (!(START_SWITCHES as readonly string[]).includes(which)) throw new Error(`no start switch ${which}`);
  return updateRemote(file, (s) => ({ ...s, start: { ...(s.start ?? emptyStart()), [which]: on } }), guard).start!;
}

/** A Remote Control name from a title: letters, digits, space, `._-`, 1–60. Pure. */
export function remoteControlName(title: string): string {
  const n = title.replace(/[^A-Za-z0-9 ._-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  return n || "agent-nexus";
}

/**
 * Extra argv for a hosted start: `--remote-control <name>` for Claude when the
 * session asked for it or its account has it on; nothing otherwise. Never a
 * permission mode. Pure.
 */
export function remoteControlArgs(provider: string, account: string, perSession: boolean, name: string, s: RemoteSettings): string[] {
  if (provider !== "claude") return [];
  if (!perSession && !s.remoteControlAccounts.includes(account)) return [];
  return ["--remote-control", remoteControlName(name)];
}

/**
 * Every method `remote rpc` answers, with the scope a door needs for it. Anything
 * else does not exist (`not_implemented`). `approval.deny` is `answer` and
 * `approval.allow_once` needs `approve`: a door that may say no is not thereby
 * one that may say yes.
 */
export const RPC_METHODS = {
  "needs.list": "view",
  "needs.summary": "view",
  "needs.later": "later",
  "question.answer": "answer",
  "approval.deny": "answer",
  "approval.allow_once": "approve",
  send: "send",
  // Esc in a hosted session's window (host interrupt): its own scope, so no door has it unless given (default off).
  "session.interrupt": "interrupt",
  "session.start": "start",
  "capacity.status": "view",
  "environment.status": "view",
} as const satisfies Record<string, DoorScope>;
export type RpcMethod = keyof typeof RPC_METHODS;

/**
 * What plain `remote rpc` answers, without `--door`: an SSH login that is the
 * owner's own, with these methods (the machine's capacity readout and the
 * environments' status are among them: they read only). Everything else,
 * starts and sends above all, needs a door that names its scope.
 */
export const OWNER_METHODS: readonly RpcMethod[] = ["needs.list", "approval.allow_once", "approval.deny", "capacity.status", "environment.status"];

/** A request line longer than this is refused whole, never cut and read. */
export const RPC_LINE_MAX = 64 * 1024;

export interface RpcRequest {
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export type RpcErrorCode = "bad_request" | "not_implemented" | "rejected" | "off" | "forbidden";
export type RpcResponse = { id: string | number | null; ok: true; result: unknown } | { id: string | number | null; ok: false; error: { code: RpcErrorCode; message: string } };

/** Why a remote request was refused, as a code: notes keep codes and ids, never what a caller wrote. */
export const NOTE_CODES = ["no-scope", "agent-caller", "no-project", "not-registered", "production", "elevated", "mode", "ambiguous", "not-startable"] as const;
export type RemoteNoteCode = (typeof NOTE_CODES)[number];

export interface DoorStartRequest {
  project: string;
  prompt: string;
  agent?: string;
  mode?: string;
}

export type DoorStartResult =
  | { status: "started"; key: string | null; replay: boolean; project?: { id: string; name: string }; agent?: string; account?: string }
  | { status: "pending"; key: string | null; reason: string }
  | { status: "failed"; key: string | null; reason: string }
  | { status: "refused"; code: RemoteNoteCode; reason: string; project?: string };

type Outcome = { status: "applied" | "rejected" | "expired" | "no-bridge" | "refused" | "queued"; reason: string; replay?: boolean };

/** The door a request came through (its name, and `<name>.<id>`) and the request's id. */
export interface DoorCtx {
  door: string;
  ref: string;
  id: string | number;
}

export interface RpcDeps {
  needs: () => unknown;
  answer: (key: string, approvalId: string, decision: "allow" | "deny") => Promise<{ status: "applied" | "rejected" | "expired" | "no-bridge"; reason: string }>;
  /** Who runs this process (start-mode's starters): an agent session is never a caller; null: cannot tell. Absent: nobody. */
  starters?: () => Starter[] | null;
  later?: (itemId: string) => Promise<Outcome>;
  answerQuestion?: (key: string, questionId: string, option: number) => Promise<Outcome>;
  /** `ctx.ref` is the door's `<name>.<id>`: with the request id, the key that makes a replay answer the first result. */
  send?: (key: string, text: string, ctx: DoorCtx) => Promise<Outcome>;
  /** Stop the running turn of a hosted session (`host interrupt`); never ends it. */
  interrupt?: (key: string, ctx: DoorCtx) => Promise<Outcome>;
  start?: (req: DoorStartRequest, ctx: DoorCtx) => Promise<DoorStartResult>;
  /** Records a refused start where the owner sees it (Needs you, Settings › Remote). */
  note?: (n: { door: string; code: RemoteNoteCode; project?: string }) => void;
  /** The machine-capacity readout (`capacity status --json`), read only. */
  capacity?: () => Promise<unknown>;
  /** One read-only reading of Agent Environment (environmentReading); never a start, share, stop or sweep. */
  environments?: () => EnvironmentReply;
}

/** One `agent-environment status --json --read-only`: no sweep, nothing written, nothing kept. */
export function environmentReading(deps: EnvironmentDeps = {}): EnvironmentReply {
  return callEnvironment(["status", "--json", "--read-only"], { timeoutMs: READ_TIMEOUT_MS, ...deps });
}

const SESSION_KEY = /^(claude|codex|antigravity|acp)\/[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._:-]{1,128}$/;
const REF = /^[A-Za-z0-9._:-]{1,128}$/;
const ITEM_ID = /^[0-9a-f]{12}$/;
const REQUEST_KEYS = new Set(["id", "method", "params"]);
/** Free text a caller names (a project or agent as spoken): one line, no control characters. */
const SPOKEN = /^[^\u0000-\u001f\u007f]{1,200}$/;

type Params = Record<string, unknown>;
type Check = (p: Params) => string | null;

const only = (p: Params, keys: string[]): string | null => {
  const extra = Object.keys(p).filter((k) => !keys.includes(k));
  return extra.length ? `unknown field ${extra[0]!.slice(0, 40)}` : null;
};
const text = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max && !v.includes("\u0000");

/** Each method's params: exactly these fields, each of its shape. Pure. */
const PARAMS: Record<RpcMethod, Check> = {
  "needs.list": (p) => only(p, []),
  "needs.summary": (p) => only(p, []),
  "needs.later": (p) => only(p, ["id"]) ?? (typeof p.id === "string" && ITEM_ID.test(p.id) ? null : "id must be a Needs-you item id"),
  "question.answer": (p) =>
    only(p, ["session", "question", "option"]) ??
    (typeof p.session === "string" && SESSION_KEY.test(p.session) && typeof p.question === "string" && REF.test(p.question) ? null : "session and question must be valid ids") ??
    (Number.isInteger(p.option) && (p.option as number) >= 1 && (p.option as number) <= 99 ? null : "option is the number of a choice, from 1"),
  "approval.deny": (p) => only(p, ["session", "approval"]) ?? approvalIds(p),
  "approval.allow_once": (p) => only(p, ["session", "approval"]) ?? approvalIds(p),
  send: (p) => only(p, ["session", "text"]) ?? (typeof p.session === "string" && SESSION_KEY.test(p.session) ? null : "session must be a valid id") ?? (text(p.text, MESSAGE_MAX) ? null : `text must be 1 to ${MESSAGE_MAX} characters`),
  "session.interrupt": (p) => only(p, ["session"]) ?? (typeof p.session === "string" && SESSION_KEY.test(p.session) ? null : "session must be a valid id"),
  "session.start": (p) =>
    only(p, ["project", "prompt", "agent", "mode"]) ??
    (typeof p.project === "string" && SPOKEN.test(p.project) ? null : "project must be one line of at most 200 characters") ??
    (text(p.prompt, MESSAGE_MAX) ? null : `prompt must be 1 to ${MESSAGE_MAX} characters`) ??
    (p.agent === undefined || (typeof p.agent === "string" && SPOKEN.test(p.agent)) ? null : "agent must be one line") ??
    (p.mode === undefined || normalMode(p.mode) !== null ? null : "mode must be a known permission mode"),
  "capacity.status": (p) => only(p, []),
  "environment.status": (p) => only(p, []),
};

function approvalIds(p: Params): string | null {
  return typeof p.session === "string" && SESSION_KEY.test(p.session) && typeof p.approval === "string" && REF.test(p.approval) ? null : "session and approval must be valid ids";
}

interface NeedLike {
  id?: unknown;
  kind?: unknown;
  subject?: unknown;
  who?: unknown;
  since?: unknown;
  version?: unknown;
}

const itemsOf = (v: unknown): NeedLike[] => {
  const items = (v as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? (items as NeedLike[]) : [];
};

/** Counts per kind; the titles only when the door carries them (OQ-V4). Pure. */
export function needsSummary(v: unknown, titles: boolean): { total: number; kinds: Record<string, number>; titles?: { kind: string; title: string }[] } {
  const items = itemsOf(v);
  const kinds: Record<string, number> = {};
  for (const i of items) if (typeof i.kind === "string") kinds[i.kind] = (kinds[i.kind] ?? 0) + 1;
  return { total: items.length, kinds, ...(titles ? { titles: items.map((i) => ({ kind: String(i.kind), title: String(i.who ?? "") })) } : {}) };
}

/** The Needs-you list for a door without titles: ids, kinds and what an answer needs, no title, detail or text. Pure. */
export function needsNumbersOnly(v: unknown): { items: { id: string; kind: string; session?: string; ref?: string; since: string }[] } {
  return {
    items: itemsOf(v).map((i) => {
      const bridged = (i.kind === "approval" || i.kind === "question") && typeof i.subject === "string" && SESSION_KEY.test(i.subject);
      return { id: String(i.id ?? ""), kind: String(i.kind ?? ""), ...(bridged ? { session: i.subject as string, ref: String(i.version ?? "") } : {}), since: String(i.since ?? "") };
    }),
  };
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Why Agent Environment gave no reading, as a sentence: the reason only, never its output. */
const ENVIRONMENT_UNAVAILABLE: Record<Unavailable, string> = {
  timeout: "Agent Environment did not answer in time",
  failed: "Agent Environment could not read its environments",
  "not-json": "Agent Environment did not answer with JSON",
  contract: "Agent Environment speaks another contract than this Agent Nexus (update the older one)",
};

export type EnvironmentStatusAnswer =
  | { installed: false }
  | { installed: true; total: number; states: Record<string, number> }
  | { installed: true; environments: { id: string; state: string; url: string | null; lifetimeDeadline: string | null }[] };

/**
 * What `environment.status` answers (5.3), or the sentence of a refusal. Pure. A whitelist: without titles the
 * counts per state (a vendor cloud gets numbers, OQ-V4); with them each environment's id, state, loopback address
 * and lifetime deadline. Never a secret name, a share address, a bind address, a folder, a database or a warning.
 */
export function environmentStatusAnswer(reply: EnvironmentReply, titles: boolean): { ok: true; result: EnvironmentStatusAnswer } | { ok: false; message: string } {
  if (reply.kind === "absent") return { ok: true, result: { installed: false } };
  if (reply.kind === "unavailable") return { ok: false, message: ENVIRONMENT_UNAVAILABLE[reply.reason] };
  if (reply.exit !== 0) return { ok: false, message: ENVIRONMENT_UNAVAILABLE.failed };
  // A list answer always carries the array (the product's contract § `--json` shapes); without it this is not an empty machine.
  if (!Array.isArray((reply.json as { environments?: unknown }).environments)) return { ok: false, message: ENVIRONMENT_UNAVAILABLE["not-json"] };
  const envs = environmentsOf(reply.json);
  if (!titles) {
    const states: Record<string, number> = {};
    for (const e of envs) states[e.state] = (states[e.state] ?? 0) + 1;
    return { ok: true, result: { installed: true, total: envs.length, states } };
  }
  const raw = new Map<string, unknown>();
  const list = (reply.json as { environments?: unknown }).environments;
  if (Array.isArray(list)) for (const e of list) if (e && typeof e === "object" && typeof (e as { id?: unknown }).id === "string") raw.set((e as { id: string }).id, e);
  const deadline = (id: string): string | null => {
    const d = (raw.get(id) as { clocks?: { lifetime?: { deadline?: unknown } } } | undefined)?.clocks?.lifetime?.deadline;
    return typeof d === "string" && ISO_TIME.test(d) && !Number.isNaN(Date.parse(d)) ? d : null;
  };
  return { ok: true, result: { installed: true, environments: envs.map((e) => ({ id: e.id, state: e.state, url: e.url, lifetimeDeadline: deadline(e.id) })) } };
}

/**
 * Why `remote rpc` refuses this caller for `method`, or null. Pure. Where the
 * process table cannot be read (Windows today) every method that acts is
 * refused, with or without a door: a local agent could reach it through `ssh
 * localhost` with any key that logs in. Viewing stays.
 */
export function callerBlock(starters: readonly Starter[] | null, method: RpcMethod): string | null {
  if (starters === null)
    return RPC_METHODS[method] === "view" ? null : `Agent Nexus cannot read this machine's process table, so it cannot tell an agent's call from yours; here remote rpc only shows (needs.list, needs.summary, capacity.status, environment.status), so ${method} was not done`;
  if (starters.length === 0) return null;
  const named = starters.find((s) => s.kind === "session" && s.key);
  return `agent output is never a remote caller; this call runs inside an agent session${named && named.kind === "session" ? ` (${named.key})` : ""}, so nothing was done`;
}

const fail = (id: string | number | null, code: RpcErrorCode, message: string): RpcResponse => ({ id, ok: false, error: { code, message } });

/**
 * One request line → one response. Pure over `deps`. `door` is the forced
 * command's `--door` (`<name>.<id>`): the door is looked up by both in `settings`
 * here, so a caller that reads remote.json per request sees a removed door or
 * scope at the next call, and a door added again under its name is not this one.
 */
export async function rpc(line: string, deps: RpcDeps, settings: RemoteSettings, door?: string): Promise<RpcResponse> {
  if (line.length > RPC_LINE_MAX) return fail(null, "bad_request", `a request is at most ${RPC_LINE_MAX} characters`);
  let req: RpcRequest;
  try {
    req = JSON.parse(line);
  } catch {
    return fail(null, "bad_request", "not JSON");
  }
  if (!req || typeof req !== "object" || Array.isArray(req)) return fail(null, "bad_request", "a request is a JSON object");
  const id = (typeof req.id === "string" && REF.test(req.id)) || (typeof req.id === "number" && Number.isSafeInteger(req.id)) ? req.id : null;
  if (id === null || typeof req.method !== "string") return fail(id, "bad_request", "id and method are required (id: a number, or letters, digits and ._:- up to 128)");
  const extra = Object.keys(req).find((k) => !REQUEST_KEYS.has(k));
  if (extra !== undefined) return fail(id, "bad_request", `unknown field ${extra.slice(0, 40)}`);
  if (!settings.ssh) return fail(id, "off", "remote over SSH is off (agent-nexus remote ssh on)");
  if (!Object.hasOwn(RPC_METHODS, req.method)) return fail(id, "not_implemented", `no remote method ${req.method.slice(0, 60)}`);
  const m = req.method as RpcMethod;
  const scope = RPC_METHODS[m];
  const asked = door === undefined ? null : parseDoorRef(door);
  const noteStart = (code: RemoteNoteCode, project?: string) => {
    if (m === "session.start" && asked) deps.note?.({ door: asked.name, code, ...(project ? { project } : {}) });
  };

  const blocked = callerBlock(deps.starters ? deps.starters() : [], m);
  if (blocked) {
    noteStart("agent-caller");
    return fail(id, "forbidden", blocked);
  }
  let d: Door | undefined;
  if (door === undefined) {
    if (!OWNER_METHODS.includes(m)) return fail(id, "forbidden", `${m} needs a door with the "${scope}" scope (agent-nexus remote door add <name> --scope ${scope})`);
  } else {
    d = asked ? (settings.doors ?? []).find((x) => x.name === asked.name && x.id === asked.id) : undefined;
    if (!d) return fail(id, "forbidden", `door ${asked ? asked.name : "(not a door)"} is not open: it was removed, added again with a new key line, or never added (agent-nexus remote door list)`);
    if (!d.scopes.includes(scope)) {
      noteStart("no-scope");
      return fail(id, "forbidden", `door ${d.name} has no "${scope}" scope for ${m} (agent-nexus remote door set ${d.name} --scope …)`);
    }
  }

  if (req.params !== undefined && (typeof req.params !== "object" || req.params === null || Array.isArray(req.params))) return fail(id, "bad_request", "params is a JSON object");
  const p: Params = req.params ?? {};
  const bad = PARAMS[m](p);
  if (bad) return fail(id, "bad_request", bad);

  const outcome = (r: Outcome): RpcResponse => (r.status === "applied" || r.status === "queued" ? { id, ok: true, result: r } : fail(id, "rejected", r.status === "no-bridge" ? "no chat holds this session right now" : r.reason));
  const missing = (what: string) => fail(id, "rejected", `${what} is not offered on this machine`);
  const ctx = (): DoorCtx => ({ door: d!.name, ref: doorRef(d!), id });
  switch (m) {
    case "needs.list":
      return { id, ok: true, result: d && !d.titles ? needsNumbersOnly(deps.needs()) : deps.needs() };
    case "needs.summary":
      return { id, ok: true, result: needsSummary(deps.needs(), d?.titles === true) };
    case "capacity.status":
      return deps.capacity ? { id, ok: true, result: await deps.capacity() } : missing("capacity.status");
    case "environment.status": {
      if (!deps.environments) return missing("environment.status");
      const a = environmentStatusAnswer(deps.environments(), !d || d.titles === true);
      return a.ok ? { id, ok: true, result: a.result } : fail(id, "rejected", a.message);
    }
    case "needs.later":
      return deps.later ? outcome(await deps.later(p.id as string)) : missing("needs.later");
    case "question.answer":
      return deps.answerQuestion ? outcome(await deps.answerQuestion(p.session as string, p.question as string, p.option as number)) : missing("question.answer");
    case "send":
      return deps.send ? outcome(await deps.send(p.session as string, p.text as string, ctx())) : missing("send");
    case "session.interrupt":
      return deps.interrupt ? outcome(await deps.interrupt(p.session as string, ctx())) : missing("session.interrupt");
    case "session.start": {
      if (!deps.start) return missing("session.start");
      const r = await deps.start({ project: p.project as string, prompt: p.prompt as string, ...(p.agent !== undefined ? { agent: p.agent as string } : {}), ...(p.mode !== undefined ? { mode: p.mode as string } : {}) }, ctx());
      if (r.status === "refused") {
        noteStart(r.code, r.project);
        return fail(id, "rejected", r.reason);
      }
      if (r.status === "failed") return fail(id, "rejected", r.reason);
      // A door's start is outside input: its first prompt is a `remote` turn nobody saw (6.4).
      return { id, ok: true, result: r.status === "started" ? { ...r, start: "remote", seen: false } : r };
    }
    default: {
      const r = await deps.answer(p.session as string, p.approval as string, m === "approval.deny" ? "deny" : "allow");
      return r.status === "applied" ? { id, ok: true, result: r } : fail(id, "rejected", r.status === "no-bridge" ? "no chat holds this session right now" : r.reason);
    }
  }
}
