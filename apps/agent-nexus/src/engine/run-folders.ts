/**
 * The `runs` notice (road-to-boards-that-show-what-the-run-recorded 1.5, F8). A
 * council seat line or a bracket match file is written by the agent itself, not
 * through a hook, so no `sessions` notice follows it and an open board would wait
 * for its slow poll. While at least one watcher asked for `runs`, the engine
 * watches `agents/runtime/bracket` and `agents/runtime/council` in the folders of
 * the sessions it knows, and any change there is published as `runs` through the
 * same hub (no data: the board re-reads through `workflows --json`). When the last
 * watcher of `runs` leaves, every folder watch is closed.
 *
 * A run folder that does not exist yet is covered by a non-recursive watch of
 * `<cwd>/agents/runtime`, which re-reads the list when the folder appears. A
 * folder that cannot be watched (no permission, a platform without recursive
 * watching) is skipped without a word: the board's slow poll still covers it.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { WatchHub } from "./watch.js";

/** The run folders a session folder can hold, as Agent Config writes them. */
export const RUN_FOLDER_NAMES = ["bracket", "council"] as const;
/** At most this many folders are watched at once, newest sessions first. */
export const MAX_RUN_FOLDERS = 16;
/** A session-set change re-reads the folder list at most this often. */
export const RUN_FOLDERS_REFRESH_MS = 2000;

/** One folder watch: a run root (recursive), or the parent a missing root will appear in (not recursive). */
export interface RunFolderWatch {
  dir: string;
  kind: "root" | "parent";
}

/**
 * What to watch for each absolute `cwd`, in order, each once, at most `max` in all:
 * `<cwd>/agents/runtime/{bracket,council}` when it exists, else (once per cwd)
 * `<cwd>/agents/runtime` itself, so a root made after the watch started is seen
 * without waiting for a `sessions` publish. Nothing above `agents/runtime` is
 * watched. Links are resolved; a folder whose real path leaves the session's real
 * folder is not watched.
 */
export function runFolderWatches(cwds: readonly string[], max = MAX_RUN_FOLDERS, realpath: (p: string) => string = fs.realpathSync.native): RunFolderWatch[] {
  const out: RunFolderWatch[] = [];
  const has = (dir: string) => out.some((w) => w.dir === dir);
  const dirIn = (base: string, p: string, name: string): string | null => {
    try {
      const real = realpath(p);
      return fs.statSync(real).isDirectory() && real.startsWith(base + path.sep) && path.basename(real) === name ? real : null;
    } catch {
      return null;
    }
  };
  for (const cwd of cwds) {
    if (out.length >= max) break;
    if (!path.isAbsolute(cwd)) continue;
    let base: string;
    try {
      base = realpath(cwd);
    } catch {
      continue;
    }
    const runtime = path.join(cwd, "agents", "runtime");
    for (const name of RUN_FOLDER_NAMES) {
      if (out.length >= max) break;
      const root = dirIn(base, path.join(runtime, name), name);
      if (root) {
        if (!has(root)) out.push({ dir: root, kind: "root" });
        continue;
      }
      const parent = dirIn(base, runtime, "runtime");
      if (parent && !has(parent)) out.push({ dir: parent, kind: "parent" });
    }
  }
  return out;
}

/** The run roots alone (see {@link runFolderWatches}). */
export function runFolderTargets(cwds: readonly string[], max = MAX_RUN_FOLDERS, realpath: (p: string) => string = fs.realpathSync.native): string[] {
  return runFolderWatches(cwds, max, realpath)
    .filter((w) => w.kind === "root")
    .map((w) => w.dir);
}

type WatchFn = (dir: string, opts: { recursive: boolean; persistent: boolean }, listener: (event: string, name: string | Buffer | null) => void) => fs.FSWatcher;

export class RunFolders {
  private readonly open = new Map<string, fs.FSWatcher>();
  private readonly kinds = new Map<string, RunFolderWatch["kind"]>();
  private active = false;
  private due: ReturnType<typeof setTimeout> | null = null;
  private readonly watchFn: WatchFn;

  constructor(private readonly o: { cwds: () => readonly string[]; onChange: () => void; max?: number; refreshMs?: number; watch?: typeof fs.watch }) {
    this.watchFn = (o.watch ?? fs.watch) as unknown as WatchFn;
  }

  /** The folders watched now. */
  folders(): string[] {
    return [...this.open.keys()];
  }

  start(): void {
    this.active = true;
    this.sync();
  }

  stop(): void {
    this.active = false;
    if (this.due) clearTimeout(this.due);
    this.due = null;
    for (const w of this.open.values()) closeQuietly(w);
    this.open.clear();
    this.kinds.clear();
  }

  /** The session set changed: read the folder list again, at most once per `refreshMs`. */
  refresh(): void {
    if (!this.active || this.due) return;
    const ms = this.o.refreshMs ?? RUN_FOLDERS_REFRESH_MS;
    if (ms <= 0) return this.sync();
    this.due = setTimeout(() => {
      this.due = null;
      if (this.active) this.sync();
    }, ms);
    this.due.unref?.();
  }

  private sync(): void {
    let targets: RunFolderWatch[];
    try {
      targets = runFolderWatches(this.o.cwds(), this.o.max ?? MAX_RUN_FOLDERS);
    } catch {
      targets = [];
    }
    const want = new Map(targets.map((t) => [t.dir, t.kind]));
    for (const [dir, w] of this.open) {
      if (want.get(dir) === this.kinds.get(dir)) continue;
      closeQuietly(w);
      this.open.delete(dir);
      this.kinds.delete(dir);
    }
    for (const { dir, kind } of targets) {
      if (this.open.has(dir)) continue;
      try {
        const root = kind === "root";
        const w = this.watchFn(dir, { recursive: root, persistent: false }, (_event, name) => {
          if (!this.active) return;
          if (root) return this.o.onChange();
          // The parent of a missing root: only that root appearing (or a change the platform did not name) matters.
          const n = name == null ? null : String(name);
          if (n === null || (RUN_FOLDER_NAMES as readonly string[]).includes(n)) this.sync();
        });
        // A folder removed or a watch that failed later: drop it; the next refresh may watch it again.
        w.on("error", () => {
          closeQuietly(w);
          if (this.open.get(dir) === w) {
            this.open.delete(dir);
            this.kinds.delete(dir);
          }
        });
        this.open.set(dir, w);
        this.kinds.set(dir, kind);
      } catch {
        // Missing, no permission, or no recursive watching here: the slow poll covers it.
      }
    }
  }
}

function closeQuietly(w: fs.FSWatcher): void {
  try {
    w.close();
  } catch {
    // already closed
  }
}

/**
 * Watch the run folders of `cwds()` while any watcher of `hub` asked for `runs`,
 * publishing `runs` on a change; the list follows every `sessions` publish. Returns
 * the stop, which closes every folder watch.
 */
export function watchRunFolders(hub: WatchHub, cwds: () => readonly string[], opts: { max?: number; refreshMs?: number; watch?: typeof fs.watch } = {}): () => void {
  const folders = new RunFolders({ ...opts, cwds, onChange: () => hub.publish("runs") });
  const stopDemand = hub.onDemand("runs", (on) => (on ? folders.start() : folders.stop()));
  const stopPublish = hub.onPublish("sessions", () => folders.refresh());
  return () => {
    stopDemand();
    stopPublish();
    folders.stop();
  };
}
