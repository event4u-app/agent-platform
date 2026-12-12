/**
 * The target machine's room during a crowd run (road-to-a-capacity-measured-from-another-machine
 * 2.1, CA4): when the crowd setting `targetRoom` is on, the target's machine is asked for its
 * `capacity.status` over the owner's own SSH login (`remote-capacity.ts`), once as the run
 * starts, every {@link TARGET_INTERVAL_MS} while it lives and once after it ended.
 *
 * The login is the target's host name without its port: the owner's `~/.ssh/config` decides
 * where that name logs in (an alias there is the way to point it elsewhere). A loopback target
 * is this machine, so nothing is dialled and the record says `local`.
 *
 * Reading never stops or slows the run: the first reading is not waited for, every reading
 * ends at its timeout, and one that fails or hangs is a gap counted in `missed`, with its code
 * kept in `notSeen`. No login is made once the run is stopping or ended, the crowd is off, or
 * `targetRoom` was turned off (the supervisor's `allowed`), and the end waits one timeout at most. No login at all, or no Nexus there, reads as "target machine not seen".
 * Way out: `crowd settings set targetRoom off` (or `reset`); nothing is installed on the target.
 */

import { hostPart } from "./crowd-generator.js";
import { MAX_TARGET_SAMPLES, type CrowdTargetMachine, type TargetSample } from "./crowd-target-machine-record.js";
import { isLoopback } from "./crowd-target.js";
import type { CrowdSettings } from "./crowd-settings.js";
import { readRemoteCapacity, REMOTE_CAPACITY_TIMEOUT_MS, type RemoteCapacityReading } from "./remote-capacity.js";
import { validHost } from "./commands/clip-remote.js";

export * from "./crowd-target-machine-record.js";

/** How often the target's room is read while a run lives: each reading is an SSH login. */
export const TARGET_INTERVAL_MS = 10_000;

/** The SSH login for a crowd target, or null when there is none to dial (loopback, or not a plain host name). */
export function loginHost(host: string): string | null {
  const h = hostPart(host);
  if (isLoopback(h.toLowerCase())) return null;
  return validHost(h) ? h : null;
}

export interface TargetRecorderOptions {
  /** The SSH login; null: the target is this machine, nothing is dialled. */
  login: string | null;
  intervalMs?: number;
  /** How long one reading may take before it counts as a gap; default the reader's own timeout plus a little. */
  readTimeoutMs?: number;
  read?: (login: string) => Promise<RemoteCapacityReading>;
  /** Asked before every login: false once the run is stopping or ended, the crowd is off, or `targetRoom` was turned off. */
  allowed?: () => boolean;
}

/**
 * One run's target recording: {@link begin} as the run starts (not waited for),
 * {@link running} once it goes, {@link end} after the last request. One reading at a time;
 * a tick while one is in flight is a gap. Nothing here throws.
 */
export class TargetMachineRecorder {
  private readonly samples: TargetSample[] = [];
  private notSeen: CrowdTargetMachine["notSeen"];
  private missed = 0;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(private readonly o: TargetRecorderOptions) {}

  private get timeoutMs(): number {
    return this.o.readTimeoutMs ?? REMOTE_CAPACITY_TIMEOUT_MS + 1000;
  }

  private mayRead(): boolean {
    try {
      return this.o.allowed ? this.o.allowed() : true;
    } catch {
      return false;
    }
  }

  private async readOnce(login: string, timeoutMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      // Not unref'd: while the reading hangs this timer is all that settles the wait.
      const hung = new Promise<null>((r) => {
        timer = setTimeout(() => r(null), timeoutMs);
      });
      const r = await Promise.race([(this.o.read ?? readRemoteCapacity)(login), hung]);
      if (!r) return void ((this.missed++, (this.notSeen = "timeout")));
      if (!r.seen) return void ((this.missed++, (this.notSeen = r.reason)));
      if (r.sampledAt !== null && this.samples.some((s) => s.sampledAt === r.sampledAt)) return;
      if (this.samples.length < MAX_TARGET_SAMPLES) this.samples.push({ sampledAt: r.sampledAt, readAt: r.readAt, verdict: r.verdict, reason: r.reason, cpu: r.cpu, source: r.source });
    } catch {
      this.missed++;
      this.notSeen = "bad-reply";
    } finally {
      clearTimeout(timer);
    }
  }

  private take(timeoutMs = this.timeoutMs): Promise<void> {
    const login = this.o.login;
    if (login === null) return Promise.resolve();
    if (!this.inFlight) {
      if (!this.mayRead()) return Promise.resolve();
      this.inFlight = this.readOnce(login, timeoutMs).finally(() => (this.inFlight = null));
    }
    return this.inFlight;
  }

  /** The first reading, started and not waited for: a slow login never delays the run. */
  begin(): void {
    void this.take();
  }

  /** The run goes: a reading every interval until {@link end}. */
  running(): void {
    if (this.timer || this.o.login === null) return;
    this.timer = setInterval(() => {
      if (this.inFlight) this.missed++;
      else void this.take();
    }, this.o.intervalMs ?? TARGET_INTERVAL_MS);
    this.timer.unref?.();
  }

  /** Stops the ticks, waits for an in-flight reading and takes the closing one, together within one reading's timeout. */
  async end(): Promise<CrowdTargetMachine> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.o.login === null) return { samples: [], notSeen: "local" };
    // One timeout in all: a reading in flight counts against it, and the closing one gets what is left.
    const deadline = Date.now() + this.timeoutMs;
    if (this.inFlight) await this.inFlight;
    const left = deadline - Date.now();
    if (left > 0) await this.take(left);
    return { samples: [...this.samples], ...(this.notSeen ? { notSeen: this.notSeen } : {}), ...(this.missed ? { missed: this.missed } : {}) };
  }
}

/** The recorder for a run to `host` under `settings`; null while `targetRoom` is off (the record then has no target machine). */
export function targetRecorderFor(host: string, settings: Pick<CrowdSettings, "targetRoom">, o: Omit<TargetRecorderOptions, "login"> = {}): TargetMachineRecorder | null {
  if (!settings.targetRoom) return null;
  return new TargetMachineRecorder({ ...o, login: loginHost(host) });
}
