/**
 * The runs a session's whole transcript names — bracket folders, council
 * response files, `/panel` invocations — read once and then only the bytes a
 * live session appends. A tail read misses a council started early in a long
 * session, and an ended session never paid for a read at all, so its finished
 * arenas and councils fell off the run pages (audit 83, 84, 86).
 */

import * as fs from "node:fs";

/** One `/panel decide|review` the session ran. `at`: its byte offset in the transcript. */
export interface PanelMark {
  command: string;
  args: string;
  at: number;
}

export interface Marks {
  /** `bracket/<name>` folders the transcript names. */
  brackets: string[];
  /** `responses/<name>` council files and folders the transcript names. */
  responses: string[];
  panels: PanelMark[];
  /** Offset of the newest Skill or slash-command invocation of any kind. */
  lastInvocation: number;
}

interface Entry extends Marks {
  size: number;
  mtimeMs: number;
  /** Bytes read so far: always the end of a whole line. */
  scanned: number;
}

const CHUNK = 8 * 1024 * 1024;
/** Bytes re-read before the scanned end, so a name split across two reads is still seen. */
const OVERLAP = 1024;

const BRACKET = /bracket\/([A-Za-z0-9._-]{1,80})/g;
const RESPONSE = /responses\/([A-Za-z0-9._-]{1,120})/g;
// The Skill tool's own input (a tool use also repeats it under wireToolInputs, which is not matched),
// and a slash command the user typed. A catalogue of skill names matches neither.
const PANEL_SKILL = /"name":"Skill","input":\{"skill":"(panel[:-](?:decide|review))"(?:,"args":"((?:[^"\\]|\\.){0,300}))?/g;
const PANEL_COMMAND = /<command-name>\/(panel(?:[: -](?:decide|review))?)<\/command-name>(?:(?:\s|\\n)*<command-args>([^<]{0,300})<\/command-args>)?/g;
const INVOCATION = /"name":"Skill","input":\{"skill":"|<command-name>\//g;

function unescape(s: string): string {
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return s;
  }
}

/** Every mark in `text`, which starts at byte `base` of the transcript. Pure. */
export function marksIn(text: string, base: number): Marks {
  const brackets = new Set<string>();
  const responses = new Set<string>();
  const panels: PanelMark[] = [];
  let lastInvocation = -1;
  const at = (i: number) => base + Buffer.byteLength(text.slice(0, i));
  for (const m of text.matchAll(BRACKET)) brackets.add(m[1]);
  for (const m of text.matchAll(RESPONSE)) responses.add(m[1]);
  for (const m of text.matchAll(PANEL_SKILL)) panels.push({ command: m[1].replace("-", ":"), args: unescape(m[2] ?? "").trim(), at: at(m.index) });
  for (const m of text.matchAll(PANEL_COMMAND)) panels.push({ command: m[1].replace(/[ -]/, ":"), args: (m[2] ?? "").trim(), at: at(m.index) });
  let last: RegExpMatchArray | undefined;
  for (const m of text.matchAll(INVOCATION)) last = m;
  if (last) lastInvocation = at(last.index!);
  panels.sort((a, b) => a.at - b.at);
  return { brackets: [...brackets], responses: [...responses], panels, lastInvocation };
}

/** Text a run lookup can search, built from the marks: `includes("runtime/bracket/x")` finds what the transcript named. Pure. */
export function marksText(m: Marks): string {
  return [...m.brackets.map((b) => `runtime/bracket/${b}/`), ...m.responses.map((r) => `responses/${r}`)].join("\n");
}

/**
 * Transcript marks remembered per file. Given a `file`, they survive across
 * calls (one `sessions --json` poll to the next), so a transcript is read whole
 * only once; without one they live for this process.
 */
export class MarkMemo {
  private entries: Record<string, Entry> = {};
  private dirty = false;

  constructor(private readonly file?: string) {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { v?: number; entries?: Record<string, Entry> };
      if (raw.v === 1 && raw.entries && typeof raw.entries === "object") this.entries = raw.entries;
    } catch {
      /* none yet, or unreadable: start empty */
    }
  }

  /** The marks of `transcript` now; an empty set when it cannot be read. */
  marks(transcript: string): Marks {
    let st: fs.Stats;
    try {
      st = fs.statSync(transcript);
    } catch {
      return { brackets: [], responses: [], panels: [], lastInvocation: -1 };
    }
    let e: Entry | undefined = this.entries[transcript];
    // A transcript only grows; a shorter one was replaced, so it is read again.
    if (e && st.size < e.scanned) e = undefined;
    if (!e) e = { brackets: [], responses: [], panels: [], lastInvocation: -1, size: 0, mtimeMs: 0, scanned: 0 };
    if (st.size > e.scanned) {
      e = this.scan(transcript, e, st.size);
      this.dirty = true;
    }
    e.size = st.size;
    e.mtimeMs = st.mtimeMs;
    this.entries[transcript] = e;
    return { brackets: e.brackets, responses: e.responses, panels: e.panels, lastInvocation: e.lastInvocation };
  }

  private scan(transcript: string, prev: Entry, size: number): Entry {
    const brackets = new Set(prev.brackets);
    const responses = new Set(prev.responses);
    const panels = [...prev.panels];
    let lastInvocation = prev.lastInvocation;
    let scanned = prev.scanned;
    let fd: number | undefined;
    try {
      fd = fs.openSync(transcript, "r");
      while (scanned < size) {
        const from = Math.max(0, scanned - OVERLAP);
        const buf = Buffer.alloc(Math.min(CHUNK, size - from));
        const n = fs.readSync(fd, buf, 0, buf.length, from);
        // Only whole lines: the last one may still be being written.
        const end = buf.lastIndexOf(0x0a, n - 1);
        if (end < 0 || from + end + 1 <= scanned) break;
        const m = marksIn(buf.subarray(0, end + 1).toString("utf8"), from);
        for (const b of m.brackets) brackets.add(b);
        for (const r of m.responses) responses.add(r);
        for (const p of m.panels) if (!panels.some((x) => x.at === p.at)) panels.push(p);
        if (m.lastInvocation > lastInvocation) lastInvocation = m.lastInvocation;
        scanned = from + end + 1;
      }
    } catch {
      /* unreadable now: keep what was read */
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    panels.sort((a, b) => a.at - b.at);
    return { brackets: [...brackets], responses: [...responses], panels, lastInvocation, size, mtimeMs: prev.mtimeMs, scanned };
  }

  /** Write the memo back, dropping transcripts that are gone. */
  save(): void {
    if (!this.file || !this.dirty) return;
    for (const k of Object.keys(this.entries)) if (!fs.existsSync(k)) delete this.entries[k];
    try {
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries: this.entries }));
      fs.renameSync(tmp, this.file);
    } catch {
      /* a memo that cannot be written is read again next time */
    }
  }
}
