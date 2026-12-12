/**
 * Another machine's verdict over the owner's own SSH login, read only
 * (road-to-a-capacity-measured-from-another-machine 2.1; the reader the spawn
 * roadmap's 6.1 reuses for a remote host).
 *
 * It runs `ssh -o BatchMode=yes -- <host> agent-nexus remote rpc` and sends one line,
 * `{"id":1,"method":"capacity.status"}`, on stdin: the one method plain `remote rpc`
 * answers that reads the machine verdict (docs/contracts/remote.md). Nothing is
 * installed or started there, and the far side answers only while its owner turned
 * `remote ssh on`.
 *
 * Every failure is an answer, never a throw: no ssh, a login that fails or hangs, no
 * agent-nexus on the far PATH, remote rpc off, or a reply this side does not read all
 * read as "not seen" with a code. A reading never waits longer than its timeout, even
 * when the killed `ssh` leaves something holding its output open.
 */

import { sshCall, validHost } from "./commands/clip-remote.js";
import { REASONS, type VerdictKind } from "./vendor/capacity/verdict.js";

export const RPC_COMMAND: readonly string[] = Object.freeze(["agent-nexus", "remote", "rpc"]);
export const REMOTE_CAPACITY_REQUEST = JSON.stringify({ id: 1, method: "capacity.status" });
/** How long one reading may take, login included. */
export const REMOTE_CAPACITY_TIMEOUT_MS = 10_000;
/**
 * A read opens nothing: no forwarding the owner's ssh config names for that host (a RemoteForward would open a
 * listener there), no agent or X11 forwarding, no tty.
 */
export const READ_ONLY_OPTIONS: readonly string[] = Object.freeze(["ClearAllForwardings=yes", "ForwardAgent=no", "ForwardX11=no", "RequestTTY=no"]);

/** A reason the verdict defines, else `other`: nothing the far side chose (a machine name) reaches a record. */
export const verdictReason = (v: unknown): string => ((REASONS as readonly unknown[]).includes(v) ? (v as string) : "other");

/** The reply is one JSON line of a few KiB; a login banner before it is dropped first. */
const STDOUT_CAP = 64 * 1024;

/** Why another machine's room was not seen. */
export type NotSeenReason = "bad-host" | "no-ssh" | "ssh-failed" | "timeout" | "too-large" | "no-nexus" | "off" | "not-answered" | "bad-reply";

export type RemoteCapacityReading =
  | {
      seen: true;
      verdict: VerdictKind;
      /** A code (`memory-low`); free text reads `other`. */
      reason: string;
      /** Epoch ms of the far side's sample, by its clock; null when it had none. */
      sampledAt: number | null;
      /** Epoch ms on this machine when the answer came. */
      readAt: number;
      cpu: "known" | "unknown";
      source: "file" | "live";
    }
  | { seen: false; reason: NotSeenReason };

export interface RemoteCapacityOptions {
  timeoutMs?: number;
  now?: () => number;
  /** Tests only: what stands in for `ssh`. */
  ssh?: { command: string; args: string[] };
  /** The PATH `ssh` is looked up on; default this process's. */
  path?: string;
}

const VERDICTS: readonly VerdictKind[] = ["go", "hold", "unknown"];
const notSeen = (reason: NotSeenReason): RemoteCapacityReading => ({ seen: false, reason });

/** The last non-empty line of `out` as a JSON object, or undefined. */
function lastObject(out: string): Record<string, unknown> | undefined {
  const line = out.split(/\r?\n/).filter((l) => l.trim()).at(-1);
  if (!line) return undefined;
  try {
    const v = JSON.parse(line);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Reads `host`'s `capacity.status`. Never throws; never waits past `timeoutMs` (plus a short grace). */
export async function readRemoteCapacity(host: string, o: RemoteCapacityOptions = {}): Promise<RemoteCapacityReading> {
  if (!validHost(host)) return notSeen("bad-host");
  const timeoutMs = o.timeoutMs ?? REMOTE_CAPACITY_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  // sshCall kills `ssh` at the timeout and then waits for its pipes to close; a child that keeps them open would hold
  // that wait, so this side stops waiting a little later on its own. Not unref'd: it may be all that settles the wait.
  const hung = new Promise<null>((r) => {
    timer = setTimeout(() => r(null), timeoutMs + 250);
  });
  try {
    const call = sshCall({ host, command: RPC_COMMAND, stdin: REMOTE_CAPACITY_REQUEST + "\n", timeoutMs, stdoutCap: STDOUT_CAP, options: READ_ONLY_OPTIONS, ...(o.ssh ? { ssh: o.ssh } : {}), ...(o.path !== undefined ? { path: o.path } : {}) }).catch(() => null);
    const r = await Promise.race([call, hung]);
    if (!r) return notSeen("timeout");
    if (r.error) return notSeen(r.error.code === "ENOENT" ? "no-ssh" : "ssh-failed");
    if (r.overflow) return notSeen("too-large");
    if (r.timedOut) return notSeen("timeout");
    // The exit decides before the output: a wrapper can print a success-shaped line and still fail.
    if (r.code === 255) return notSeen("ssh-failed");
    if (r.code === 127) return notSeen("no-nexus");
    const reply = lastObject(r.stdout);
    if (!reply) return notSeen("bad-reply");
    if (reply.id !== 1) return notSeen("bad-reply");
    if (reply.ok === false) {
      const code = (reply.error as { code?: unknown } | undefined)?.code;
      return notSeen(code === "off" ? "off" : "not-answered");
    }
    const res = reply.result as Record<string, unknown> | undefined;
    if (r.code !== 0 || reply.ok !== true || !res || typeof res !== "object" || !VERDICTS.includes(res.verdict as VerdictKind)) return notSeen("bad-reply");
    const sample = res.sample as { cpu?: unknown } | null | undefined;
    return {
      seen: true,
      verdict: res.verdict as VerdictKind,
      reason: verdictReason(res.reason),
      sampledAt: typeof res.sampledAt === "number" && Number.isFinite(res.sampledAt) ? res.sampledAt : null,
      readAt: (o.now ?? Date.now)(),
      cpu: sample && typeof sample === "object" && sample.cpu === "known" ? "known" : "unknown",
      source: res.source === "file" ? "file" : "live",
    };
  } finally {
    clearTimeout(timer);
  }
}
