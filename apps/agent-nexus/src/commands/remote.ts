/**
 * `agent-nexus remote [--json]` — which remote stage is on, the doors and the remote-start settings.
 * `remote rc on|off <account>` — R1: new hosted Claude sessions of that account
 *   start with Claude Remote Control.
 * `remote ssh on|off` — R2: let `remote rpc` answer (doors included).
 * `remote clips on|off` — let `clip send` dial and `clip receive` take a clip.
 * `remote clip-drafts on|off` — let a paired machine's `clip send --draft` type a received clip into an empty input here.
 * `remote rpc [--door <name>.<id>]` — JSON lines on stdin/stdout for `ssh <host> agent-nexus remote rpc`;
 *   with `--door`, the methods that door's scopes name (the forced command of its key).
 * `remote door add <name> [--scope a,b] [--titles] | door list | door set <name> [--scope a,b] [--titles|--no-titles] | door rm <name>`.
 * `remote start allow|deny <project> [--production] | start unmark <project> | start production|unknown|elevated on|off`.
 * `remote notes [--json] | notes clear` — what a door was refused.
 *
 * A change that opens more needs a caller that is not an agent session and a
 * readable process table (remote.ts raiseGuard); closing works for every caller.
 * `needs allow|deny <session> <approval>` — answer an open approval of a chat
 *   the app runs, through that chat's bridge (one decision, spec §13.5).
 */

import * as readline from "node:readline";

import { readPending } from "../bridge/pending.js";
import { submitAnswer, takeBack, waitAck } from "../bridge/inbox.js";
import { die, ROOT } from "../profiles.js";
import { InputLeases } from "../host/lease.js";
import { interruptHosted } from "../host/interrupt.js";
import { HostUnavailable, TmuxHost, hostingMode } from "../host/tmux-host.js";
import { addDoor, DOOR_SCOPES, environmentReading, forcedCommand, forcedRequest, markProduction, parseDoorRef, parseScopes, raiseGuard, readRemote, REMOTE_FILE, removeDoor, rpc, RPC_LINE_MAX, setClipDrafts, setClips, setDoor, setRemoteControl, setSsh, setStartProject, setStartSwitch, START_SWITCHES, type RemoteSettings, type RpcDeps, type StartSwitch } from "../remote.js";
import { addNote, clearNotes, doorSendOnce, noteSentence, notesFile, readNotes, remoteStart } from "../remote-door.js";
import { loadProjects, type Project } from "../projects.js";
import type { Starter } from "../start-mode.js";
import { startersHere } from "../voice/deliver.js";
import { gatherCandidates } from "./needs.js";
import { attentionFile, buildQueue, itemId, readAttention, snooze, writeAttention } from "../attention.js";

/** Answer through the bridge that holds `key`; `no-bridge` when none runs. */
export async function answerApproval(key: string, approvalId: string, decision: "allow" | "deny", source: string, timeoutMs = 5_000, reason?: string): Promise<{ status: "applied" | "rejected" | "expired" | "no-bridge"; reason: string }> {
  if (!readPending(ROOT).some((f) => f.key === key)) return { status: "no-bridge", reason: "no chat holds this session right now" };
  const nonce = submitAnswer(ROOT, key, { approvalId, decision, source, ...(reason ? { reason } : {}) });
  const ack = await waitAck(ROOT, key, nonce, timeoutMs);
  if (ack) return ack;
  // Taken back so a bridge that wakes later never applies it; a bridge that claimed it first answers instead.
  const back = await takeBack(ROOT, key, nonce);
  if (back === "withdrawn") return { status: "rejected", reason: "the chat did not answer in time; nothing was applied by this request" };
  return back ?? { status: "rejected", reason: "the chat took the request but did not acknowledge it; check the chat for the outcome" };
}

/** Hide one Needs-you item until it changes, as `needs later <id>` does. */
async function laterItem(id: string): Promise<{ status: "applied" | "rejected"; reason: string }> {
  const file = attentionFile(ROOT);
  const c = gatherCandidates().find((x) => itemId(x.kind, x.subject) === id);
  if (!c) return { status: "rejected", reason: "nothing waits under that id" };
  if (!writeAttention(file, snooze(readAttention(file), { id, version: c.version }))) return { status: "rejected", reason: "the credential check is not working, so nothing was saved" };
  return { status: "applied", reason: "hidden until it changes" };
}

/** `session.interrupt` through a door: `host interrupt` as the door, its answer as the door's outcome. */
function doorInterrupt(key: string, door: string): { status: "applied" | "refused"; reason: string } {
  if (hostingMode(process.platform, TmuxHost.available()) === "ephemeral") return { status: "refused", reason: "nothing is hosted on this machine (no tmux)" };
  try {
    const r = interruptHosted(new TmuxHost(ROOT), new InputLeases(ROOT), key, { id: `door-${door}-${process.pid}`, pid: process.pid, kind: "door" });
    return { status: r.status === "refused" ? "refused" : "applied", reason: r.reason };
  } catch (err) {
    if (err instanceof HostUnavailable) return { status: "refused", reason: err.message };
    throw err;
  }
}

/** What `remote rpc` acts through; `starters` is added per connection. */
export const rpcDeps: RpcDeps = {
  needs: () => ({ items: buildQueue(gatherCandidates(), readAttention(attentionFile(ROOT))) }),
  answer: (key, id, d) => answerApproval(key, id, d, "ssh"),
  later: laterItem,
  // The bridge inbox carries approval answers, messages and drafts; a question's options are chosen in its chat.
  answerQuestion: async () => ({ status: "rejected", reason: "a question's options are chosen in its chat; from outside it can only be skipped (approval.deny with its id)" }),
  send: (key, text, ctx) => doorSendOnce(key, text, ctx),
  interrupt: async (key, ctx) => doorInterrupt(key, ctx.door),
  start: (req, ctx) => remoteStart(req, ctx, readRemote().start!),
  capacity: async () => (await import("../capacity/index.js")).capacityStatus(),
  environments: () => environmentReading(),
  note: (n) => {
    try {
      addNote(n);
    } catch {
      /* a note that cannot be written never turns a refusal into an error */
    }
  },
};

/** What the management commands read and write; tests give their own files, caller and output. */
export interface RemoteCliDeps {
  file?: string;
  notes?: string;
  /** Who runs this process; read only for a change that opens more. Default: the host's process table. */
  startedBy?: () => Starter[] | null;
  projects?: () => Project[];
  print?: (line: string) => void;
  fail?: (message: string) => never;
}

type Cli = Required<RemoteCliDeps>;

function cliOf(d: RemoteCliDeps): Cli {
  return {
    file: d.file ?? REMOTE_FILE,
    notes: d.notes ?? notesFile(),
    startedBy: d.startedBy ?? startersHere,
    projects: d.projects ?? loadProjects,
    print: d.print ?? ((l) => console.log(l)),
    fail: d.fail ?? die,
  };
}

const PROJECT_ID = /^p-[0-9a-f]{8}$/;

/**
 * A project id, or a stored project's exact name (case-insensitive) when only one has it.
 * `registered` also takes an id remote.json holds whose project is gone, so deny and unmark can clear it.
 */
function projectId(c: Cli, arg: string | undefined, registered: readonly string[] = []): string {
  if (!arg) c.fail("name a project (agent-nexus project list)");
  if (PROJECT_ID.test(arg) && registered.includes(arg)) return arg;
  const hit = projectsSafe(c).filter((p) => p.id === arg || p.name.toLowerCase() === arg.toLowerCase());
  if (hit.length !== 1) c.fail(hit.length ? `${hit.length} projects are called ${arg}; use its id (agent-nexus project list)` : `no project ${arg} (agent-nexus project list)`);
  return hit[0]!.id;
}

function statusLines(c: Cli, s: RemoteSettings): string[] {
  const st = s.start!;
  const names = new Map(projectsSafe(c).map((p) => [p.id, p.name]));
  const doors = s.doors!.length ? s.doors!.map((d) => `  ${d.name}: ${d.scopes.join(", ") || "no scope"}${d.titles ? ", titles" : ", numbers only"} (since ${d.createdAt.slice(0, 10)})`) : ["  none (agent-nexus remote door add <name>)"];
  const projects = st.projects.length ? st.projects.map((id) => `${names.get(id) ?? id}${st.productionProjects.includes(id) ? " (production)" : ""}`).join(", ") : "none";
  const marked = st.productionProjects.filter((id) => !st.projects.includes(id));
  return [
    `Doors (one SSH key each, forced to remote rpc --door; ${s.ssh ? "answering" : "closed while R2 is off"}):`,
    ...doors,
    `Remote start into: ${projects}`,
    ...(marked.length ? [`  also marked as production: ${marked.map((id) => names.get(id) ?? id).join(", ")}`] : []),
    `  production targets: ${st.production ? "on" : "off"} · unregistered projects: ${st.unknown ? "on" : "off"} · elevated modes: ${st.elevated ? "on" : "off"}`,
  ];
}

function projectsSafe(c: Cli): Project[] {
  try {
    return c.projects();
  } catch {
    return [];
  }
}

const onOff = (v: string | undefined): v is "on" | "off" => v === "on" || v === "off";
const USAGE =
  "usage: agent-nexus remote [status] [--json] | remote rc on|off <account> | remote ssh on|off | remote clips on|off | remote clip-drafts on|off | remote rpc [--door <name>.<id>] | remote door add <name> [--scope a,b] [--titles] | remote door list [--json] | remote door set <name> [--scope a,b] [--titles|--no-titles] | remote door rm <name> | remote start allow|deny <project> [--production] | remote start unmark <project> | remote start production|unknown|elevated on|off | remote notes [--json] | remote notes clear";

async function cmdDoor(c: Cli, op: string | undefined, name: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  const scopes = typeof flags.scope === "string" ? parseScopes(flags.scope) : flags.scope === true ? c.fail(`--scope needs a list (${DOOR_SCOPES.join(",")})`) : undefined;
  const guard = raiseGuard(c.startedBy);
  switch (op) {
    case undefined:
    case "list": {
      const doors = readRemote(c.file).doors!;
      if (flags.json) return void c.print(JSON.stringify({ doors }));
      if (!doors.length) return void c.print("No doors. Add one per device: agent-nexus remote door add <name> --scope view,later");
      for (const d of doors) c.print(`${d.name}  ${d.scopes.join(",") || "-"}  ${d.titles ? "titles" : "numbers only"}  ${d.createdAt}`);
      return;
    }
    case "add": {
      if (!name) c.fail("usage: agent-nexus remote door add <name> [--scope a,b] [--titles]");
      const d = addDoor(name, { ...(scopes ? { scopes } : {}), titles: flags.titles === true }, c.file, new Date(), guard);
      if (flags.json) return void c.print(JSON.stringify({ door: d, authorizedKeys: forcedCommand(d) }));
      c.print(`Door ${d.name}: ${d.scopes.join(", ")}${d.titles ? ", session titles allowed" : ", numbers only"}.`);
      c.print("Make a key on the device, then add this line with its public key at the end to ~/.ssh/authorized_keys on this machine:");
      c.print(`${forcedCommand(d)} <public key of the device>`);
      if (!readRemote(c.file).ssh) c.print("Doors answer only while remote over SSH is on: agent-nexus remote ssh on");
      c.print(`To close it: agent-nexus remote door rm ${d.name}, and remove the line from authorized_keys. A door added again under this name gets a new line.`);
      return;
    }
    case "set": {
      if (!name || (scopes === undefined && flags.titles !== true && flags["no-titles"] !== true)) c.fail("usage: agent-nexus remote door set <name> [--scope a,b] [--titles|--no-titles]");
      const d = setDoor(name, { ...(scopes ? { scopes } : {}), ...(flags.titles === true ? { titles: true } : flags["no-titles"] === true ? { titles: false } : {}) }, c.file, guard);
      return void c.print(flags.json ? JSON.stringify({ door: d }) : `Door ${d.name}: ${d.scopes.join(", ") || "no scope"}${d.titles ? ", session titles allowed" : ", numbers only"}.`);
    }
    case "rm": {
      if (!name) c.fail("usage: agent-nexus remote door rm <name>");
      const had = removeDoor(name, c.file);
      if (flags.json) return void c.print(JSON.stringify({ removed: had }));
      return void c.print(had ? `Door ${name} is closed: its key is refused from the next request. Remove its line from ~/.ssh/authorized_keys too.` : `No door called ${name}.`);
    }
    default:
      c.fail(USAGE);
  }
}

function cmdStart(c: Cli, op: string | undefined, arg: string | undefined, flags: Record<string, string | boolean>): void {
  const guard = raiseGuard(c.startedBy);
  const st0 = readRemote(c.file).start!;
  if (op === "allow" || op === "deny") {
    const id = projectId(c, arg, op === "deny" ? st0.projects : []);
    const st = setStartProject(id, op === "allow", { production: flags.production === true }, c.file, guard);
    if (flags.json) return void c.print(JSON.stringify({ start: st }));
    return void c.print(
      op === "allow"
        ? `${arg} may be started through a door with the start scope${st.productionProjects.includes(id) ? " — as a production target, so only while production starts are on" : ""}.`
        : `${arg} can no longer be started from outside${st.productionProjects.includes(id) ? "; it stays marked as production (agent-nexus remote start unmark <project>)" : ""}.`,
    );
  }
  if (op === "unmark") {
    const id = projectId(c, arg, st0.productionProjects);
    const st = markProduction(id, false, c.file, guard);
    if (flags.json) return void c.print(JSON.stringify({ start: st }));
    return void c.print(`${arg} is no longer marked as production for remote starts; a production marker in its name or folder still counts.`);
  }
  if ((START_SWITCHES as readonly string[]).includes(op ?? "")) {
    if (!onOff(arg)) c.fail(`usage: agent-nexus remote start ${op} on|off`);
    setStartSwitch(op as StartSwitch, arg === "on", c.file, guard);
    return void c.print(`Remote start of ${op === "production" ? "production targets" : op === "unknown" ? "unregistered projects" : "elevated modes"}: ${arg}`);
  }
  c.fail("usage: agent-nexus remote start allow|deny <project> [--production] | remote start unmark <project> | remote start production|unknown|elevated on|off");
}

export async function cmdRemote(sub: string | undefined, a: string | undefined, b: string | undefined, flags: Record<string, string | boolean>, deps: RemoteCliDeps = {}): Promise<void> {
  const c: Cli = cliOf(deps);
  const guard = raiseGuard(c.startedBy);
  try {
    switch (sub) {
      case undefined:
      case "status": {
        const s = readRemote(c.file);
        if (flags.json) return void c.print(JSON.stringify({ ...s, notes: readNotes(c.notes) }));
        c.print(`R1 Claude Remote Control: ${s.remoteControlAccounts.length ? `on for ${s.remoteControlAccounts.join(", ")}` : "off"} — Anthropic's channel decides devices and revocation`);
        c.print(`R2 SSH (agent-nexus remote rpc): ${s.ssh ? "on" : "off"} — an SSH login is the owner`);
        c.print("R3 end-to-end relay: not available");
        c.print(`Clips over SSH (clip send/receive): ${s.clips ? "on" : "off"} — your own ssh, nothing listens`);
        c.print(`Drafts from paired machines (clip send --draft): ${s.clipDrafts ? "on" : "off"} — only into an empty input of a hosted session, never sent`);
        for (const l of statusLines(c, s)) c.print(l);
        const notes = readNotes(c.notes);
        if (notes.length) c.print(`Refused remote requests: ${notes.length} (agent-nexus remote notes)`);
        return;
      }
      case "rc":
        if ((a !== "on" && a !== "off") || !b) c.fail("usage: agent-nexus remote rc on|off <account>");
        setRemoteControl(b, a === "on", c.file, guard);
        return void c.print(`Remote Control ${a} for new hosted Claude sessions of ${b}`);
      case "ssh":
        if (a !== "on" && a !== "off") c.fail("usage: agent-nexus remote ssh on|off");
        setSsh(a === "on", c.file, guard);
        return void c.print(`remote rpc over SSH ${a}`);
      case "clips":
        if (a !== "on" && a !== "off") c.fail("usage: agent-nexus remote clips on|off");
        setClips(a === "on", c.file, guard);
        return void c.print(`clip send and clip receive over SSH ${a}`);
      case "clip-drafts":
        if (a !== "on" && a !== "off") c.fail("usage: agent-nexus remote clip-drafts on|off");
        setClipDrafts(a === "on", c.file, guard);
        return void c.print(`drafts from paired machines into sessions here ${a}`);
      case "rpc": {
        const door = flags.door;
        if (door !== undefined && (typeof door !== "string" || !parseDoorRef(door))) {
          process.stdout.write(JSON.stringify({ id: null, ok: false, error: { code: "bad_request", message: "--door names a door as <name>.<id>, the line agent-nexus remote door add printed" } }) + "\n");
          process.exitCode = 2;
          return;
        }
        // Who runs this process does not change during a connection: read once. An agent session is never a caller.
        const starters = startersHere();
        const deps: RpcDeps = { ...rpcDeps, starters: () => starters };
        const asked = door !== undefined ? forcedRequest(process.env) : null;
        if (asked !== null) return void process.stdout.write(JSON.stringify(await rpc(asked.slice(0, RPC_LINE_MAX + 1), deps, readRemote(c.file), door)) + "\n");
        const rl = readline.createInterface({ input: process.stdin });
        for await (const line of rl) {
          if (!line.trim()) continue;
          // Read the settings per request: SSH off, a door removed or a scope taken away stops an open connection too.
          process.stdout.write(JSON.stringify(await rpc(line.slice(0, RPC_LINE_MAX + 1), deps, readRemote(c.file), door)) + "\n");
        }
        return;
      }
      case "door":
        return await cmdDoor(c, a, b, flags);
      case "start":
        return cmdStart(c, a, b, flags);
      case "notes": {
        if (a === "clear") {
          clearNotes(c.notes);
          return void c.print(flags.json ? JSON.stringify({ cleared: true }) : "The notes of refused remote requests are cleared.");
        }
        if (a !== undefined) c.fail("usage: agent-nexus remote notes [--json] | remote notes clear");
        const notes = readNotes(c.notes);
        if (flags.json) return void c.print(JSON.stringify({ notes }));
        if (!notes.length) return void c.print("No remote request was refused.");
        for (const n of notes) c.print(noteSentence(n));
        return void c.print("Clear them: agent-nexus remote notes clear");
      }
      default:
        c.fail(USAGE);
    }
  } catch (e) {
    c.fail(e instanceof Error ? e.message : String(e));
  }
}

export async function cmdNeedsAnswer(decision: "allow" | "deny", key: string | undefined, approvalId: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if (!key || !approvalId) die(`usage: agent-nexus needs ${decision} <session> <approval>`);
  let r;
  try {
    r = await answerApproval(key, approvalId, decision, "cli");
  } catch (e) {
    die(e instanceof Error ? e.message : String(e));
  }
  if (flags.json) console.log(JSON.stringify(r));
  else console.log(r.status === "applied" ? `${decision === "allow" ? "Allowed once" : "Denied"}.` : `Not applied: ${r.reason}`);
  if (r.status !== "applied") process.exitCode = 2;
}
