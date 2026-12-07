/**
 * A Claude transcript read in pieces (road-to-views-that-are-told 1.3): the
 * reader keeps the mapper's state, the events so far, how many bytes it has
 * taken and the unfinished last line, so a grown transcript costs only its new
 * bytes. The answer equals `fromClaudeText` of the same bytes, wherever they were
 * cut (tests/timeline-incremental.test.ts): lines are cut at the byte 0x0A, which
 * never occurs inside a UTF-8 character, and each line goes through the same
 * `takeClaudeLine` a whole read uses. A later line never changes an earlier
 * event; it only changes the state (tool names by id, usage told once).
 *
 * Pure and in memory: the caller hands in bytes and decides when to start over.
 */

import { claudeResult, claudeState, takeClaudeLine, type ClaudeState } from "./claude.js";
import type { AsEvent } from "./events.js";

export interface ClaudeReader {
  /** Bytes taken so far, the unfinished line included. */
  offset: number;
  st: ClaudeState;
  /** Events of every finished line. */
  events: AsEvent[];
  /** The bytes after the last newline, in the pieces they came in. */
  carry: Buffer[];
}

export function claudeReader(opts: { sidechain?: boolean } = {}): ClaudeReader {
  return { offset: 0, st: { ...claudeState(), sidechain: opts.sidechain === true }, events: [], carry: [] };
}

const NEWLINE = 0x0a;
const asBuffer = (b: Uint8Array): Buffer => (Buffer.isBuffer(b) ? b : Buffer.from(b.buffer, b.byteOffset, b.byteLength));

/** Take the next bytes of the transcript: every line they finish is mapped; the rest waits for its newline. */
export function advanceClaude(r: ClaudeReader, bytes: Uint8Array): void {
  const b = asBuffer(bytes);
  let start = 0;
  for (let nl = b.indexOf(NEWLINE, start); nl >= 0; nl = b.indexOf(NEWLINE, start)) {
    let line = b.subarray(start, nl);
    if (r.carry.length) {
      line = Buffer.concat([...r.carry, line]);
      r.carry = [];
    }
    takeClaudeLine(line.toString("utf8"), r.st, r.events);
    start = nl + 1;
  }
  // A copy: the caller may reuse its buffer for the next read.
  if (start < b.length) r.carry.push(Buffer.from(b.subarray(start)));
  r.offset += b.length;
}

function copyState(st: ClaudeState): ClaudeState {
  return { ...st, tools: new Map(st.tools), ...(st.usage ? { usage: new Set(st.usage) } : {}) };
}

/**
 * What a whole read of the bytes taken so far answers. An unfinished last line is
 * mapped as a whole read maps it (often `unparsable`), on a copy of the state, so
 * it is mapped again, finished, when its newline comes. The events array is the
 * reader's own when there is no unfinished line: read it, do not change it.
 */
export function claudeReaderResult(r: ClaudeReader): { events: AsEvent[]; version: string | null; newerThanFixtures: boolean } {
  if (!r.carry.length) return claudeResult(r.events, r.st);
  const st = copyState(r.st);
  const tail: AsEvent[] = [];
  takeClaudeLine(Buffer.concat(r.carry).toString("utf8"), st, tail);
  return claudeResult(tail.length ? [...r.events, ...tail] : r.events, st);
}
