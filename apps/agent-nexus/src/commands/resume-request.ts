/** `resume-request take --json`: the app's half of carrying on after a limit (after-limit.ts) — the chats it holds get the message. */
import { die } from "../profiles.js";
import { takeResumes } from "../after-limit.js";

const USAGE = "usage: agent-nexus resume-request take --json";

export function cmdResumeRequest(sub: string | undefined, flags: Record<string, string | boolean>): void {
  if (sub !== "take" || !flags.json) die(USAGE);
  console.log(JSON.stringify(takeResumes().map(({ id, key, text }) => ({ id, key, text }))));
}
