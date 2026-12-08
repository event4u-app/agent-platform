/**
 * The shot group of the MCP door: `shot_request` only. The caller is the
 * session `whoami` resolves from the environment and the parent process, never
 * an argument; the ask is refused unless that session has a chat composer that
 * attaches images, because that composer is the only way an answer comes back,
 * and unless that composer's bridge is this server's own grandparent (bridge →
 * claude → mcp serve): the environment names a session, the process tree proves it.
 * There is no `shot_get`: nothing image-shaped, no id and no path is returned.
 */

import { execFileSync } from "node:child_process";

import { InputLeases } from "../host/lease.js";
import { ROOT } from "../profiles.js";
import { SESSION_KEY } from "./proposals.js";
import { ShotRefused, type ShotStore } from "./shots.js";
import { obj, str, type Json, type Tool } from "./tool.js";

export interface ShotDeps {
  store: () => ShotStore;
  whoami: () => { account: string | null; session: string | null };
  /** The pid of the chat bridge whose composer attaches images in the session now, or null; absent: none has. */
  composer?: (session: string) => number | null;
  /** This server's process and how to find a parent; absent: never bound. */
  ancestry?: Ancestry;
}

/** A process and the lookup of a process's parent (null: unknown). */
export interface Ancestry {
  pid: number;
  parentOf: (pid: number) => number | null;
}

/**
 * The parent of a process: `process.ppid` for this one, `ps -o ppid=` on macOS
 * and Linux for another, null on Windows and on any failure. Null never binds.
 */
export function psParent(pid: number): number | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (pid === process.pid) return process.ppid > 0 ? process.ppid : null;
  if (process.platform === "win32") return null;
  try {
    const out = execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    const n = /^\d+$/.test(out) ? Number(out) : NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export const PROCESS_ANCESTRY: Ancestry = { pid: process.pid, parentOf: psParent };

/** The caller's grandparent, where a chat's bridge sits (bridge → claude → this server); null when unknown. */
export function callerBridgePid(a: Ancestry | undefined): number | null {
  if (!a) return null;
  try {
    const parent = a.parentOf(a.pid);
    return parent === null ? null : a.parentOf(parent);
  } catch {
    return null;
  }
}

export const SHOT_ASKED =
  "Asked. If the person sends a picture it arrives as their next message in this session. Do not poll; nothing about the ask comes back over MCP.";

/**
 * A Claude session open in an Agent Nexus chat: its input lease is held, fresh,
 * by a chat bridge (`bridge:<pid>`). Only the Claude bridge turns an attached
 * picture into an image block; the Codex and ACP bridges send text only.
 */
export function chatComposerOpen(session: string, root: string = ROOT, leases: InputLeases = new InputLeases(root)): boolean {
  return chatBridgePid(session, root, leases) !== null;
}

/** The pid of the chat bridge holding the session's composer ({@link chatComposerOpen}), or null. */
export function chatBridgePid(session: string, root: string = ROOT, leases: InputLeases = new InputLeases(root)): number | null {
  if (!session.startsWith("claude/") || !SESSION_KEY.test(session)) return null;
  const l = leases.read(session);
  if (!l || l.key !== session || typeof l.holder?.id !== "string" || !Number.isInteger(l.holder.pid)) return null;
  if (l.holder.id !== `bridge:${l.holder.pid}` || leases.stale(l)) return null;
  return l.holder.pid;
}

export function shotTools(d: ShotDeps): Tool[] {
  return [
    {
      name: "shot_request",
      title: "Ask for a screenshot",
      description:
        "Ask the person for a screenshot in this chat. They see your reason in Agent Nexus; if they send a picture it arrives as their next message here. Nothing comes back from this tool; do not poll.",
      inputSchema: obj({ reason: str(`What the picture should show: one plain line, at most 300 characters, no links.`) }, ["reason"]),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      tier: 1,
      group: "shot",
      call: (a: Json, client: string) => {
        const me = d.whoami();
        if (!me.account || !me.session || !SESSION_KEY.test(me.session) || !me.session.startsWith(`${me.account}/`)) {
          throw new ShotRefused("no-session", "this server cannot tell which session it serves, so it cannot ask in it");
        }
        const bridge = d.composer?.(me.session) ?? null;
        if (bridge === null) throw new ShotRefused("no-composer", "this session is not open in an Agent Nexus chat that can attach a picture");
        if (callerBridgePid(d.ancestry) !== bridge) throw new ShotRefused("not-bound", "this server is not the one that chat started, so it cannot ask in it");
        d.store().ask({ account: me.account, session: me.session, client, reason: a.reason as string });
        return { asked: true, message: SHOT_ASKED };
      },
    },
  ];
}
