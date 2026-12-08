/**
 * The CLI's view of the ear without starting one: its lease (`voice/owner.json`,
 * read only), the mute flag (`voice/mute`, which the ear reads on every
 * heartbeat), and the stored models. Device and microphone permission are known
 * only to the app that opens the microphone, so nothing here claims them.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { callerRefusal, startersHere } from "./deliver.js";
import { listModels, type StoredModel } from "./models.js";
import type { Starter } from "../start-mode.js";

export const MUTE_FILE = "mute";
const MUTE_REL = "voice/mute";
const OWNER_FILE = "owner.json";
/** The ear's lease goes stale after this long without a beat (docs/contracts/voice.md). */
export const STALE_MS = 5_000;

export interface VoiceOwner {
  pid: number;
  kind: string;
  since: number;
  beat: number;
  fresh: boolean;
}

const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0;

/** The ear's lease as written, or null when there is none or it does not read as one. */
export function readOwner(root: string, now: number = Date.now()): VoiceOwner | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(fs.readFileSync(path.join(root, "voice", OWNER_FILE), "utf8"));
  } catch {
    return null;
  }
  if (!o || !num(o.pid) || typeof o.kind !== "string" || !num(o.since) || !num(o.beat)) return null;
  return { pid: o.pid, kind: o.kind.slice(0, 16), since: o.since, beat: o.beat, fresh: now - o.beat <= STALE_MS };
}

/** Present means muted, whatever it holds: the ear reads it the same way. */
export function isMuted(root: string): boolean {
  try {
    fs.lstatSync(path.join(root, ...MUTE_REL.split("/")));
    return true;
  } catch {
    return false;
  }
}

/** <root>/voice, created when missing; refused when it is a symlink, so the flag stays under the root. */
function voiceDir(root: string): string {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = path.join(fs.realpathSync.native(root), "voice");
  let st: fs.Stats | undefined;
  try {
    st = fs.lstatSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (st?.isSymbolicLink()) throw new Error(`${dir} is a symlink; the mute flag stays inside the root`);
  if (st && !st.isDirectory()) throw new Error(`${dir} is not a folder`);
  if (!st) fs.mkdirSync(dir, { mode: 0o700 });
  return dir;
}

/**
 * Raises or lifts the mute flag. Raised by any caller; lifted only by the
 * person, never from inside an agent session, which would reopen their microphone.
 */
export function setMute(root: string, on: boolean, startedBy: () => Starter[] | null = startersHere): void {
  if (!on) {
    const refused = callerRefusal(startedBy());
    if (refused) throw new Error(refused.replace("nothing was sent or started", "the mute stays on"));
    if (fs.existsSync(path.join(root, "voice"))) fs.rmSync(path.join(voiceDir(root), MUTE_FILE), { force: true });
    return;
  }
  const dir = voiceDir(root);
  const tmp = path.join(dir, `.mute.${crypto.randomBytes(8).toString("hex")}.tmp`);
  fs.writeFileSync(tmp, "on", { mode: 0o600, flag: "wx" });
  try {
    // rename replaces a planted link itself instead of writing through it.
    fs.renameSync(tmp, path.join(path.dirname(dir), ...MUTE_REL.split("/")));
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export interface VoiceStatus {
  v: 1;
  owner: VoiceOwner | null;
  muted: boolean;
  models: StoredModel[];
}

export async function voiceStatus(root: string, now: number = Date.now()): Promise<VoiceStatus> {
  return { v: 1, owner: readOwner(root, now), muted: isMuted(root), models: await listModels(root) };
}

export interface DoctorCheck {
  name: "device" | "permission" | "model" | "owner" | "mute";
  /** `app`: only the app that opens the microphone can tell. */
  status: "ok" | "blocks" | "app";
  detail: string;
}

export interface VoiceDoctor {
  v: 1;
  ok: boolean;
  checks: DoctorCheck[];
}

export async function voiceDoctor(root: string, now: number = Date.now()): Promise<VoiceDoctor> {
  const s = await voiceStatus(root, now);
  const verified = s.models.filter((m) => m.verified);
  const o = s.owner;
  const checks: DoctorCheck[] = [
    { name: "device", status: "app", detail: "checked by the app: the CLI does not open the microphone" },
    { name: "permission", status: "app", detail: "checked by the app: microphone permission belongs to the app that asks for it" },
    verified.length
      ? { name: "model", status: "ok", detail: verified.map((m) => m.id).join(", ") }
      : {
          name: "model",
          status: "blocks",
          detail: s.models.length
            ? `stored but not verified against the catalogue: ${s.models.map((m) => m.id).join(", ")}`
            : "no speech model stored; none can be downloaded until the engine is chosen",
        },
    {
      name: "owner",
      status: "ok",
      detail: o ? `${o.kind} ear, pid ${o.pid}, since ${new Date(o.since).toISOString()}, ${o.fresh ? "beating" : "stale (a new ear takes it over)"}` : "no ear running",
    },
    s.muted ? { name: "mute", status: "blocks", detail: "muted from the CLI; agent-nexus voice mute off lifts it" } : { name: "mute", status: "ok", detail: "not muted from the CLI" },
  ];
  return { v: 1, ok: checks.every((c) => c.status !== "blocks"), checks };
}
