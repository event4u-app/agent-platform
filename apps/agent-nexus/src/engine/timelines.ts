/**
 * The engine's parsed transcripts (road-to-views-that-are-told 1.3): per Claude
 * transcript the incremental reader (src/timeline/claude-incremental.ts) and the
 * file it read, so a session that grows while it is shown costs its new bytes,
 * not its whole history. Memory only, never written anywhere: an engine restart
 * forgets it, and the next read parses the file once more.
 *
 * Bounded: at most `maxEntries` transcripts and `maxBytes` of transcript taken in
 * all; the least recently read goes first, and a transcript larger than the whole
 * budget is answered without being kept.
 *
 * A reader is trusted only for the same file: same device and inode, not shorter
 * than what was taken, and the same first and last bytes before the offset. A
 * rewrite that keeps both ends and the inode but changes the middle is not seen;
 * Claude Code only appends.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { advanceClaude, claudeReader, claudeReaderResult, type ClaudeReader } from "../timeline/claude-incremental.js";
import { page, redactEvents, type Page } from "../timeline/page.js";

export interface TimelineQuery {
  limit: number;
  before?: number;
  from?: number;
}

/** The page and what `timeline --json` prints beside it; `rev` is the size and mtime of the bytes read. */
export interface TimelineAnswer {
  rev: string;
  version: string | null;
  newerThanFixtures: boolean;
  page: Page;
}

export interface TimelineCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
  /** Read and parse at most this much at a time, letting the engine answer others between. */
  chunkBytes?: number;
}

export const TIMELINE_ENTRIES = 8;
export const TIMELINE_BYTES = 192 * 1024 * 1024;
const CHUNK_BYTES = 4 * 1024 * 1024;
/** How much of each end of the taken bytes is compared before a reader is trusted again. */
const EDGE = 64;

interface Entry {
  reader: ClaudeReader;
  dev: bigint;
  ino: bigint;
  head: Buffer;
  tail: Buffer;
}

async function readAt(fd: fs.promises.FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await fd.read(buf, got, length - got, position + got);
    if (bytesRead === 0) break;
    got += bytesRead;
  }
  return got === length ? buf : buf.subarray(0, got);
}

const nextTick = () => new Promise<void>((r) => setImmediate(r));

export class TimelineCache {
  private readonly entries = new Map<string, Entry>();
  private readonly queue = new Map<string, Promise<unknown>>();
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly chunkBytes: number;
  private starts = 0;
  private bytesRead = 0;

  constructor(opts: TimelineCacheOptions = {}) {
    this.maxEntries = opts.maxEntries ?? TIMELINE_ENTRIES;
    this.maxBytes = opts.maxBytes ?? TIMELINE_BYTES;
    this.chunkBytes = Math.max(1, opts.chunkBytes ?? CHUNK_BYTES);
  }

  /** The newest (or asked-for) page of a Claude transcript. Reads of one file run one after another. */
  read(file: string, q: TimelineQuery): Promise<TimelineAnswer> {
    const key = path.resolve(file);
    const prev = this.queue.get(key) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(() => this.readNow(key, q));
    this.queue.set(key, run);
    void run.finally(() => {
      if (this.queue.get(key) === run) this.queue.delete(key);
    }).catch(() => {});
    return run;
  }

  /** For tests and logs: what is held, and how much was read since the cache began. */
  stats(): { entries: number; bytes: number; files: string[]; starts: number; bytesRead: number } {
    return { entries: this.entries.size, bytes: this.heldBytes(), files: [...this.entries.keys()], starts: this.starts, bytesRead: this.bytesRead };
  }

  clear(): void {
    this.entries.clear();
  }

  private heldBytes(): number {
    let n = 0;
    for (const e of this.entries.values()) n += e.reader.offset;
    return n;
  }

  private async readNow(key: string, q: TimelineQuery): Promise<TimelineAnswer> {
    const fd = await fs.promises.open(key, "r");
    try {
      const st = await fd.stat({ bigint: true });
      if (!st.isFile()) throw new Error(`${key} is not a regular file`);
      const size = Number(st.size);
      let entry = this.entries.get(key);
      this.entries.delete(key);
      if (entry && !(await this.trusted(entry, fd, st.dev, st.ino, size))) entry = undefined;
      if (!entry) {
        entry = { reader: claudeReader(), dev: st.dev, ino: st.ino, head: Buffer.alloc(0), tail: Buffer.alloc(0) };
        this.starts++;
      }
      // Up to the size taken with the rev: a line written meanwhile waits for the next read, whose rev differs.
      for (let at = entry.reader.offset; at < size; ) {
        const chunk = await readAt(fd, at, Math.min(this.chunkBytes, size - at));
        if (!chunk.length) break;
        advanceClaude(entry.reader, chunk);
        this.bytesRead += chunk.length;
        at += chunk.length;
        if (at < size) await nextTick();
      }
      const taken = entry.reader.offset;
      entry.head = await readAt(fd, 0, Math.min(EDGE, taken));
      entry.tail = await readAt(fd, Math.max(0, taken - EDGE), Math.min(EDGE, taken));
      const r = claudeReaderResult(entry.reader);
      const p = page(r.events, q.limit, q.before, q.from);
      p.events = redactEvents(p.events);
      this.keep(key, entry);
      return { rev: `${st.size}-${st.mtimeNs}`, version: r.version, newerThanFixtures: r.newerThanFixtures, page: p };
    } finally {
      await fd.close();
    }
  }

  private async trusted(e: Entry, fd: fs.promises.FileHandle, dev: bigint, ino: bigint, size: number): Promise<boolean> {
    const taken = e.reader.offset;
    if (e.dev !== dev || e.ino !== ino || size < taken) return false;
    const head = await readAt(fd, 0, e.head.length);
    const tail = await readAt(fd, Math.max(0, taken - e.tail.length), e.tail.length);
    return head.equals(e.head) && tail.equals(e.tail);
  }

  /** Most recent last; the oldest go while the cache is over either bound. */
  private keep(key: string, entry: Entry): void {
    if (entry.reader.offset > this.maxBytes) return;
    this.entries.set(key, entry);
    let bytes = this.heldBytes();
    for (const [k, e] of this.entries) {
      if (this.entries.size <= this.maxEntries && bytes <= this.maxBytes) break;
      this.entries.delete(k);
      bytes -= e.reader.offset;
    }
  }
}
