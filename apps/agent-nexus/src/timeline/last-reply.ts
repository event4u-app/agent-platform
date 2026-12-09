/**
 * The session list's last-reply line (road-to-the-workbench-second-pass 6.3): the
 * newest assistant text of a Claude transcript, read through the ADR-010 timeline
 * reader (`fromClaudeLine`) on a bounded tail — no parser of its own.
 *
 * Same discipline as the session preview (ADR-002): a capped read (the last
 * LAST_REPLY_TAIL bytes, whole lines only), every parse fenced, any failure →
 * null. Only the session's own assistant text: tool calls and their output,
 * thinking, prompts and a subagent's sidechain lines never reach it. Secrets are
 * masked before the cap — the activity log's patterns plus a stricter pass for a
 * value named after a credential word ("the password is …"), because a reply
 * reaches `sessions --json`, the sidebar and its tooltip. Local and read-only.
 */

import * as fs from "node:fs";

import { redactSecrets } from "../activity.js";
import { claudeState, fromClaudeLine } from "./claude.js";

/** Bytes read from the END of a transcript. A reply not in this window shows no preview. */
export const LAST_REPLY_TAIL = 64 * 1024;
/** Characters a preview carries at most, the ellipsis included. */
export const LAST_REPLY_CAP = 140;

export interface LastReply {
  text: string;
  /** Epoch ms of the message; null when its line has none. Not the file's mtime: a prompt appended
   *  after the reply would move that and make an old reply look new. A null reply is never unread. */
  at: number | null;
}

// A credential word (English and German; inside an env name like DB_PASSWORD too), a separator, and the value after it.
const CREDENTIAL_VALUE =
  /(?<![A-Za-z])((?:password|passwort|passwd|pwd|kennwort|secret|token|api[ _-]?key|apikey|private[ _-]?key|credentials?)(?:_[A-Za-z0-9]+)*s?)(\s*[:=]\s*|\s+(?:is|ist|are|sind|lautet)\s+)(?:"[^"]*"|'[^']*'|`[^`]*`|\S+)/gi;

/** The activity log's secret patterns plus the value after a credential word. Pure. */
export function redactPreview(s: string): string {
  return redactSecrets(s.replace(CREDENTIAL_VALUE, "$1$2[redacted]"));
}

/** At most `cap` code points, the ellipsis included; a surrogate pair is never split. Pure. */
function capText(s: string, cap: number): string {
  const cps = Array.from(s);
  return cps.length <= cap ? s : `${cps.slice(0, cap - 1).join("").trimEnd()}…`;
}

/** Transcript text (whole lines) → its newest assistant text, or null. Pure. */
export function lastReplyFromText(text: string): LastReply | null {
  const st = claudeState();
  let last: LastReply | null = null;
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    let said = "";
    try {
      for (const e of fromClaudeLine(parsed, st)) if (e.t === "message" && e.role === "assistant" && e.text.trim()) said = e.text;
    } catch {
      continue;
    }
    if (!said) continue;
    const stamp = Date.parse(String((parsed as { timestamp?: unknown })?.timestamp ?? ""));
    last = { text: said, at: Number.isFinite(stamp) ? stamp : null };
  }
  if (!last) return null;
  const clean = redactPreview(last.text.replace(/\s+/g, " ").trim());
  if (!clean) return null;
  return { text: capText(clean, LAST_REPLY_CAP), at: last.at };
}

/** What identifies one version of a file: a replaced file (new inode) or a rewrite with its mtime put back (ctime moves) reads again. */
interface FileStamp {
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}
const sameStamp = (a: FileStamp, b: FileStamp) => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const cache = new Map<string, FileStamp & { reply: LastReply | null }>();
const CACHE_MAX = 512;

/** A transcript's newest assistant text, from its tail. Codex and anything unreadable → null. Cached per file until it changes (inode, size, mtime, ctime). */
export function readLastReply(provider: string, file: string): LastReply | null {
  if (provider !== "claude") return null;
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    const stamp: FileStamp = { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs };
    const hit = cache.get(file);
    if (hit && sameStamp(hit, stamp)) return hit.reply;
    const len = Math.min(st.size, LAST_REPLY_TAIL);
    // One byte before the window too: it says whether the window starts on a line start.
    const start = st.size - len;
    const lead = start > 0 ? 1 : 0;
    const buf = Buffer.alloc(len + lead);
    const got = fs.readSync(fd, buf, 0, len + lead, start - lead);
    let text = buf.subarray(lead, got).toString("utf8");
    // A window that starts mid-line: that first piece is not a line.
    if (lead && buf[0] !== 0x0a) {
      const nl = text.indexOf("\n");
      text = nl < 0 ? "" : text.slice(nl + 1);
    }
    const reply = lastReplyFromText(text);
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(file, { ...stamp, reply });
    return reply;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}
