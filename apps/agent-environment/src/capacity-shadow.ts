// Capacity in shadow (road-to-an-environment-that-says-what-it-runs 3.5, decision S3): every checked start appends
// today's verdict and the one that counts everything side by side, one JSON line, so the pilot can see how often they
// differ before the new one binds anyone. The log lives in the home and goes with it; it never stops a start.
import * as fs from "node:fs";

import type { Capacity } from "./capacity.js";
import { EnvError } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { type Env, FILE_MODE, layout, openHome, POSIX, writeGuarded } from "./home.js";

/** Past this size the log keeps its newest SHADOW_KEEP lines. */
export const SHADOW_MAX_BYTES = 1024 * 1024;
export const SHADOW_KEEP = 1000;

export interface ShadowEntry {
  env: string;
  kind: "up" | "start" | "switch";
  person: boolean;
  at: Date;
}

export function shadowLine(cap: Capacity, e: ShadowEntry): Record<string, unknown> {
  const c = cap.shadow.engine;
  return {
    schema: 1,
    at: e.at.toISOString(),
    env: e.env,
    kind: e.kind,
    caller: e.person ? "person" : "agent",
    old: cap.shadow.old,
    new: cap.shadow.new,
    oldReasons: cap.reasons,
    newReasons: cap.shadow.reasons,
    oldEngine: { verdict: cap.engine.verdict, totalBytes: cap.engine.totalBytes, usedBytes: cap.engine.usedBytes, estimateBytes: cap.engine.estimateBytes },
    counted: { verdict: c.verdict, limitBytes: c.limitBytes, usedBytes: c.usedBytes, ownBytes: c.ownBytes, pendingBytes: c.pendingBytes, estimateBytes: c.estimateBytes, availableBytes: c.availableBytes, nested: c.nested },
  };
}

/** Appends one line; a guard refusal or a failed write drops the line rather than the start. */
export function logShadow(env: Env, cap: Capacity, e: ShadowEntry, guard?: GuardInput): void {
  try {
    const home = openHome(env) as string;
    const file = layout(home).capacityShadow;
    const text = `${JSON.stringify(shadowLine(cap, e))}\n`;
    guardCheck("environment.capacity-shadow", text, guard);
    if (fs.existsSync(file)) {
      if (fs.lstatSync(file).isSymbolicLink()) return;
      if (fs.statSync(file).size > SHADOW_MAX_BYTES) {
        const kept = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-SHADOW_KEEP);
        writeGuarded("environment.capacity-shadow", file, `${kept.join("\n")}\n`, guard);
      }
    }
    fs.appendFileSync(file, text, { mode: FILE_MODE });
    if (POSIX) fs.chmodSync(file, FILE_MODE);
  } catch (err) {
    if (err instanceof EnvError) return;
    if (err instanceof Error && "code" in err) return;
    throw err;
  }
}
