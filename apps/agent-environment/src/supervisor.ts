// The supervisor (roadmap 3.3): a detached process that enforces the clocks
// while no command runs. It starts with the first running environment, runs
// sweep on its interval, warns before a clock strikes, and exits as soon as
// nothing runs: no permanent service. One per home, elected by an O_EXCL pid
// file; a pid file whose process is gone is taken over.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { Deps } from "./environment.js";
import { alive, ensureDir, FILE_MODE, type Env, layout, openHome } from "./home.js";
import type { Notifier } from "./notify.js";
import { warningLead } from "./settings.js";
import { listStates, RUNNING } from "./state.js";
import { sweep, type SweepAction } from "./sweep.js";
import { beingReleased } from "./vendor/app-support/lock-wait.js";
import { openSurfaces, type Warning, warningsOf } from "./warnings.js";

export const SUPERVISE_INTERVAL_MS = 60_000;
/** Rounds in a row whose sweep failed before the supervisor gives up; the next command starts it again. */
export const SUPERVISE_MAX_FAILED_ROUNDS = 5;

/** The pid of the live supervisor of this home, else null. */
export function supervisorPid(env: Env): number | null {
  const home = openHome(env, false);
  if (!home) return null;
  try {
    const pid = Number(fs.readFileSync(layout(home).supervisor, "utf8").trim());
    return alive(pid) ? pid : null;
  } catch {
    return null;
  }
}

export const anyRunning = (env: Env): boolean => listStates(env).some((r) => RUNNING.includes(r.state));

/** Starts the supervisor when an environment runs and none is alive; the new pid, else null. */
export function ensureSupervisor(env: Env, deps: Deps): number | null {
  if (!anyRunning(env) || supervisorPid(env) !== null) return null;
  return deps.spawnDetached(["__supervise"]);
}

/** Takes the pid file for `pid`; false when another live supervisor holds it. */
export function elect(file: string, pid: number): boolean {
  ensureDir(path.dirname(file));
  const until = Date.now() + 2_000;
  for (let i = 0; i < 20; i++) {
    try {
      fs.writeFileSync(file, `${pid}\n`, { flag: "wx", mode: FILE_MODE });
      return true;
    } catch (e) {
      // A delete still pending is waited out on its own deadline, so it does not use up the tries for a live holder.
      if (beingReleased(e)) {
        // A delete that outlasts the wait: stand down like for a live holder; the next start elects again.
        if (Date.now() >= until) return false;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 + Math.floor(Math.random() * 15));
        i--;
        continue;
      }
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    let body: string;
    let seen: fs.BigIntStats;
    try {
      body = fs.readFileSync(file, "utf8");
      seen = fs.statSync(file, { bigint: true });
      // Created but not written yet: its elector is between open and write. Only an old one is a crash.
      if (!body.trim() && Date.now() - Number(seen.mtimeMs) < 5_000) return false;
    } catch {
      continue;
    }
    const holder = Number(body.trim());
    if (holder === pid) return true;
    if (alive(holder)) return false;
    const aside = `${file}.stale-${randomBytes(4).toString("hex")}`;
    try {
      fs.renameSync(file, aside);
      // The rename took a pid file another elector wrote after the read: it goes back unless a third one is there.
      // The inode alone does not tell: a freed one is handed out again at once (ext4).
      const taken = fs.statSync(aside, { bigint: true });
      const takenBody = fs.readFileSync(aside, "utf8");
      const foreign = taken.ino !== seen.ino || taken.dev !== seen.dev || taken.mtimeNs !== seen.mtimeNs || takenBody !== body;
      if (foreign) {
        // Written back exclusively rather than hard-linked, so a volume without hard links keeps it too.
        try {
          fs.writeFileSync(file, takenBody, { flag: "wx", mode: FILE_MODE });
        } catch {
          // a newer pid file stands
        }
      }
      fs.rmSync(aside, { force: true });
    } catch {
      // another taker won the rename
    }
  }
  return false;
}

export interface SuperviseOptions {
  notifier: Notifier;
  intervalMs?: number;
  /** The pid written into the pid file (this process by default). */
  pid?: number;
  /** Stop after this many rounds even while something runs (tests). */
  maxRounds?: number;
  log?(line: string): void;
}

export interface SuperviseResult {
  exit: "nothing-runs" | "another-supervisor" | "rounds" | "failing";
  rounds: number;
  actions: SweepAction[];
  notified: Warning[];
  /** Warnings not sent, with the reason (a surface was open, no notifier on this platform). */
  skipped: { warning: Warning; reason: string }[];
}

export async function supervise(env: Env, deps: Deps, opts: SuperviseOptions): Promise<SuperviseResult> {
  const home = openHome(env) as string;
  const file = layout(home).supervisor;
  const pid = opts.pid ?? process.pid;
  const result: SuperviseResult = { exit: "nothing-runs", rounds: 0, actions: [], notified: [], skipped: [] };
  if (!elect(file, pid)) return { ...result, exit: "another-supervisor" };
  const sent = new Set<string>();
  let failing = 0;
  try {
    for (;;) {
      // The first round also rebuilds what lost its state file and enforces what ran out while nothing watched (3.6).
      let ok = true;
      try {
        const r = await sweep(env, deps, { rebuild: result.rounds === 0, reconcile: true });
        result.actions.push(...r.actions);
        for (const a of r.actions) opts.log?.(`${a.env}: ${a.action} — ${a.detail}`);
        ok = !r.actions.some((a) => a.action === "error");
      } catch (e) {
        ok = false;
        opts.log?.(`sweep failed: ${(e as Error).message}`);
      }
      result.rounds++;
      failing = ok ? 0 : failing + 1;
      // An engine that stays down must not keep this process alive for good.
      if (failing >= SUPERVISE_MAX_FAILED_ROUNDS) return { ...result, exit: "failing" };
      const now = deps.now();
      const surfaces = openSurfaces(env, now);
      for (const w of warningsOf(listStates(env), now, warningLead(env))) {
        const key = `${w.env} ${w.clock} ${w.deadline}`;
        if (sent.has(key)) continue;
        if (surfaces.length) {
          result.skipped.push({ warning: w, reason: `a surface is open (${surfaces.join(", ")})` });
          continue;
        }
        sent.add(key);
        const n = await opts.notifier.notify("Agent Environment", w.message);
        if (n.sent) result.notified.push(w);
        else result.skipped.push({ warning: w, reason: n.reason ?? "not sent" });
      }
      if (!anyRunning(env)) return { ...result, exit: "nothing-runs" };
      if (opts.maxRounds !== undefined && result.rounds >= opts.maxRounds) return { ...result, exit: "rounds" };
      await deps.sleep(opts.intervalMs ?? SUPERVISE_INTERVAL_MS);
    }
  } finally {
    try {
      if (Number(fs.readFileSync(file, "utf8").trim()) === pid) fs.rmSync(file, { force: true });
    } catch {
      // gone already
    }
  }
}
