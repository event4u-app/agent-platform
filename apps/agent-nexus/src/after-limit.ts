/**
 * Carrying on after a limit (owner, 2026-12-01): once an account is free again,
 * the sessions the limit stopped go on — unless they already did by themselves.
 *
 * Which sessions: those the protection brake told to pause (guard.ts), and those
 * Claude Code ended on a `rate_limit` error (StopFailure hook) since the window
 * began. A session no longer live, or already working again (Claude's own
 * `autoContinueAtUsageLimit` resumed it), is left alone.
 *
 * How: a session Agent Nexus hosts in tmux is typed into here; for a chat in the
 * app a request is left in `<root>/resume-requests/`, which the app takes and
 * sends into the chat it holds. A session in the person's own terminal cannot be
 * typed into; the "free again" notice says it waits for a message.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { GuardState } from "./guard.js";
import type { HookEventRecord } from "./hooks.js";
import { ROOT } from "./profiles.js";

/** What a session is told when its account is free again. */
export const RESUME_TEXT = "The usage limit has reset. Continue where you left off.";
/** A request the app has not taken within this long is dropped: it would land long after the reset. */
export const RESUME_PICKUP_MS = 10 * 60_000;

/** The sessions a limit stopped, by session id. Pure. */
export function resumeCandidates(guard: GuardState | null, events: readonly HookEventRecord[], sinceMs: number): string[] {
  const out = new Set<string>(Object.keys(guard?.told ?? {}).filter(Boolean));
  for (const e of events) {
    if (e.event === "StopFailure" && e.error === "rate_limit" && e.sessionId && Date.parse(e.at) >= sinceMs) out.add(e.sessionId);
  }
  return [...out];
}

export type ResumeAction = "gone" | "working" | "typed" | "queued";

/**
 * What to do for one candidate. `type` throws when the session is not hosted
 * here or its input is taken; then the app gets a request (it may hold the
 * session as a chat). Decides and acts; returns what it did.
 */
export function resumeOne(
  key: string,
  facts: { live: boolean; working: boolean },
  act: { type: (key: string, text: string) => void; queue: (key: string, text: string) => void },
): ResumeAction {
  if (!facts.live) return "gone";
  if (facts.working) return "working";
  try {
    act.type(key, RESUME_TEXT);
    return "typed";
  } catch {
    act.queue(key, RESUME_TEXT);
    return "queued";
  }
}

// ---------- the app's requests ----------

export interface ResumeRequest {
  id: string;
  key: string;
  text: string;
  at: string;
  state: "open" | "taken" | "expired";
}

export function resumeDir(root: string = ROOT): string {
  return path.join(root, "resume-requests");
}

const KEY_RE = /^(claude|codex)\/[A-Za-z0-9._-]+\/[A-Za-z0-9-]+$/;

export function queueResume(key: string, text: string = RESUME_TEXT, now: number = Date.now(), root: string = ROOT): ResumeRequest | null {
  if (!KEY_RE.test(key)) return null;
  const req: ResumeRequest = { id: crypto.randomBytes(8).toString("hex"), key, text, at: new Date(now).toISOString(), state: "open" };
  fs.mkdirSync(resumeDir(root), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(resumeDir(root), `${req.id}.json`), JSON.stringify(req) + "\n", { mode: 0o600 });
  return req;
}

/** The app's side: every open request still inside the pick-up window, each once. */
export function takeResumes(now: number = Date.now(), root: string = ROOT): ResumeRequest[] {
  let names: string[];
  try {
    names = fs.readdirSync(resumeDir(root)).filter((f) => /^[0-9a-f]{16}\.json$/.test(f));
  } catch {
    return [];
  }
  const out: ResumeRequest[] = [];
  for (const f of names.sort()) {
    const file = path.join(resumeDir(root), f);
    let r: ResumeRequest;
    try {
      r = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (r.state !== "open" || !KEY_RE.test(r.key) || typeof r.text !== "string") continue;
    if (now - Date.parse(r.at) > RESUME_PICKUP_MS) {
      fs.rmSync(file, { force: true });
      continue;
    }
    fs.rmSync(file, { force: true });
    out.push({ ...r, state: "taken" });
  }
  return out;
}
