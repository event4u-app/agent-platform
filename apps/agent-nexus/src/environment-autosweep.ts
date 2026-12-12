/**
 * The Agent Nexus service sweeps environments (road-to-environments-started-from-nexus 4.1).
 *
 * Agent Environment sweeps by itself while an environment runs (its supervisor) and whenever a
 * command of it runs. Nothing sweeps when the service runs without the desktop app, no
 * environment runs and nobody types a command: a stopped environment then outlives its
 * retention. This tick closes that gap with one `agent-environment sweep --json` every five
 * minutes. It ships off (`environmentAutosweep` in state.json, absent = off), because it makes
 * the service start a program of another product on a timer.
 *
 * The call runs in a child (`agent-nexus environment sweep --json`, the same bridge a person
 * uses), not through the synchronous `callEnvironment` here: a sweep may take up to the act
 * timeout, and the daemon's loop must never stand still for that.
 */

import { execFile } from "node:child_process";
import * as os from "node:os";

import { ENVIRONMENT_OUTPUT_CAP, SWEEP_TIMEOUT_MS, type EnvironmentReply, type Unavailable } from "./environment.js";
import { withFileLockSync } from "./locks.js";
import { readStored } from "./keep-unknown.js";
import { readState, STATE_FILE, writeState } from "./profiles.js";

export const AUTOSWEEP_MS = 5 * 60_000;
export const AUTOSWEEP_FIRST_MS = 60_000;
/** The child outlives the bridge call it makes (SWEEP_TIMEOUT_MS), so the bridge reports a timeout itself and this
 *  kill, which would leave the product's own child running, never fires first. */
export const CHILD_TIMEOUT_MS = SWEEP_TIMEOUT_MS + 60_000;

export function readAutosweepSetting(): boolean {
  return (readStored(STATE_FILE) as { environmentAutosweep?: unknown } | undefined)?.environmentAutosweep === true;
}

export function setAutosweepSetting(on: boolean): void {
  withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.environmentAutosweep = on;
    writeState(state, [["environmentAutosweep"]]);
  });
}

export interface AutosweepDeps {
  enabled(): boolean;
  call(args: string[], cwd: string): Promise<EnvironmentReply>;
  log(line: string): void;
}

/** Why a call left no answer, in words; the same words every tick, so a repeat is recognised. */
const UNAVAILABLE_TEXT: Record<Unavailable, string> = {
  timeout: "it did not answer in time",
  failed: "it failed to run",
  "not-json": "it answered with something that is not its JSON",
  contract: "it speaks a different contract version",
};

/** The last thing said about the product being unreachable; said again only when it changes. */
const said = new WeakMap<AutosweepDeps, string | null>();

function note(d: AutosweepDeps, line: string | null): void {
  if (said.get(d) === line) return;
  said.set(d, line);
  if (line !== null) d.log(line);
}

/** One tick. Never throws. */
export async function autosweepTickOnce(d: AutosweepDeps): Promise<void> {
  try {
    if (!d.enabled()) return;
    const r = await d.call(["sweep", "--json"], os.tmpdir());
    if (r.kind === "absent") return note(d, "env: sweep skipped — Agent Environment is not installed");
    if (r.kind === "unavailable") return note(d, `env: sweep skipped — Agent Environment is not available: ${UNAVAILABLE_TEXT[r.reason]}`);
    note(d, null);
    if (r.exit !== 0) {
      const message = (r.json.error as { message?: unknown } | undefined)?.message;
      d.log(`env: sweep failed — ${typeof message === "string" ? message : `exit ${r.exit}`}`);
      return;
    }
    const actions = Array.isArray(r.json.actions) ? (r.json.actions as Record<string, unknown>[]) : [];
    for (const a of actions) d.log(`${typeof a.env === "string" && a.env !== "" ? a.env : "-"}: ${String(a.action ?? "?")} — ${String(a.detail ?? "")}`);
  } catch (err) {
    try {
      d.log(`env: sweep error — ${err instanceof Error ? err.message : String(err)}`);
    } catch {
      /* a failing log never stops the service */
    }
  }
}

/** The bridge run as a child of the service, so the loop never waits on the product. */
export function childCall(): AutosweepDeps["call"] {
  return (args, cwd) =>
    new Promise((resolve) => {
      execFile(process.execPath, [process.argv[1]!, "environment", ...args], { cwd, timeout: CHILD_TIMEOUT_MS, maxBuffer: ENVIRONMENT_OUTPUT_CAP, windowsHide: true }, (err, stdout) => {
        let json: Record<string, unknown> | null = null;
        try {
          const parsed = JSON.parse(stdout);
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) json = parsed as Record<string, unknown>;
        } catch {
          /* not JSON */
        }
        const code = (err as { code?: unknown } | null)?.code;
        const exit = err === null ? 0 : typeof code === "number" ? code : null;
        if (json === null) return resolve({ kind: "unavailable", reason: (err as { killed?: boolean } | null)?.killed ? "timeout" : "failed" });
        if (json.installed === false) return resolve({ kind: "absent" });
        const reason = (json.error as { reason?: unknown } | undefined)?.reason;
        if (exit === 6 && typeof reason === "string" && reason in UNAVAILABLE_TEXT) return resolve({ kind: "unavailable", reason: reason as Unavailable });
        if (exit === null) return resolve({ kind: "unavailable", reason: "failed" });
        resolve({ kind: "json", exit, json });
      });
    });
}

export function defaultAutosweepDeps(log: (l: string) => void): AutosweepDeps {
  return { enabled: readAutosweepSetting, call: childCall(), log };
}

/**
 * Run the sweep: the first tick after `firstMs`, each next one `everyMs` after the previous tick ENDED (a chain of
 * timeouts, so a slow sweep never makes two ticks crowd together). Returns a stop function.
 */
export function startEnvironmentAutosweep(d: AutosweepDeps, everyMs = AUTOSWEEP_MS, firstMs = AUTOSWEEP_FIRST_MS): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (ms: number) => {
    timer = setTimeout(() => {
      void autosweepTickOnce(d).finally(() => {
        if (!stopped) schedule(everyMs);
      });
    }, ms);
    timer.unref?.();
  };
  schedule(firstMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
