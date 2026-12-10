/**
 * `agent-nexus capacity …` (road-to-a-spawn-the-machine-can-carry 3.6, 3.8):
 * - `status [--json]`: the machine verdict, read only — a fresh verdict file, else a live reading;
 * - `hold on|off|status [--json]`: whether Nexus holds starts on it (off: readout only);
 * - `set <key> <value|default> [--json]`, `settings [--json]`: the thresholds;
 * - `clear`: removes the verdict file (its way out).
 */

import { die } from "../profiles.js";
import { capacityStatus, type CapacityStatus } from "../capacity/index.js";
import { CAPACITY_DEFAULTS, CAPACITY_KEYS, readCapacitySettings, setCapacityHold, setCapacitySetting, type CapacitySettings } from "../capacity/settings.js";
import { clearVerdictFile, verdictFilePath } from "../capacity/verdict-file.js";
import { logActivity } from "./shared.js";

export const CAPACITY_USAGE =
  "usage: agent-nexus capacity status [--json] | capacity hold on|off|status [--json] | capacity set <key> <value|default> [--json] | capacity settings [--json] | capacity clear [--json]";

const GiB = 2 ** 30;
const gib = (bytes: number) => `${(bytes / GiB).toFixed(1)} GiB`;
const value = (v: unknown) => (v === null || v === false ? "off" : v === true ? "on" : String(v));

function holdLine(on: boolean): string {
  return on
    ? "Capacity hold ON — Agent Nexus holds a start that may wait while the machine is full (your own starts never wait)."
    : "Capacity hold OFF — Agent Nexus only reports what it would hold (`agent-nexus capacity hold on` lets it hold starts).";
}

/** The text of `capacity status`. */
export function capacityStatusLines(s: CapacityStatus): string[] {
  const age = s.ageMs === null ? "no reading" : `sampled ${(s.ageMs / 1000).toFixed(1)} s ago`;
  const from = s.source === "file" ? `from the service (pid ${s.writer?.pid})` : "live reading";
  const out = [`Machine capacity: ${s.verdict} (${s.reason}) — ${age}, ${from}.`];
  const m = s.sample?.memory;
  if (m) out.push(`Memory: ${gib(m.availableBytes)} of ${gib(m.totalBytes)} available (${m.source}).`);
  if (s.sample?.psi) out.push(`Pressure (PSI some avg10): memory ${value(s.sample.psi.memorySome10)} %, CPU ${value(s.sample.psi.cpuSome10)} %.`);
  if (s.sample?.macPressure) out.push(`macOS memory pressure: ${s.sample.macPressure}.`);
  if (s.sample?.load) out.push(`Load: ${s.sample.load.avg1.toFixed(2)} on ${s.sample.load.cores} cores (${s.sample.load.perCore.toFixed(2)} per core).`);
  else if (s.sample) out.push("Load: not read on this system.");
  out.push(`Candidates: r10 ${s.candidates.r10} · r15 ${s.candidates.r15} · r20 ${s.candidates.r20} (active ${s.active}).`);
  out.push(holdLine(s.hold));
  out.push(`Waiting: ${s.waiting}.`);
  return out;
}

function settingsLines(st: CapacitySettings): string[] {
  return CAPACITY_KEYS.map((k) => `${k} ${value(st[k])}${st[k] === CAPACITY_DEFAULTS[k] ? " (default)" : ` (default ${value(CAPACITY_DEFAULTS[k])})`}`);
}

export async function cmdCapacity(sub: string | undefined, args: string[], flags: Record<string, string | boolean>): Promise<void> {
  const json = !!flags.json;
  switch (sub) {
    case "status":
    case undefined: {
      const s = await capacityStatus();
      console.log(json ? JSON.stringify(s) : capacityStatusLines(s).join("\n"));
      return;
    }
    case "hold": {
      const op = args[0] ?? "status";
      if (op === "on" || op === "off") {
        const on = op === "on";
        if (readCapacitySettings().hold !== on) {
          setCapacityHold(on);
          logActivity("settings", null, `capacity hold ${op}`, "user changed it");
        }
      } else if (op !== "status") die(CAPACITY_USAGE);
      const hold = readCapacitySettings().hold;
      console.log(json ? JSON.stringify({ hold }) : holdLine(hold));
      return;
    }
    case "set": {
      const [key, raw] = args;
      if (!key || raw === undefined) die(CAPACITY_USAGE + `\nsettings: ${CAPACITY_KEYS.join(", ")}`);
      let settings: CapacitySettings;
      try {
        settings = setCapacitySetting(key, raw);
      } catch (e) {
        die((e as Error).message);
      }
      const k = key as keyof CapacitySettings;
      logActivity("settings", null, `capacity ${key} ${value(settings[k])}`, "user changed it");
      if (json) console.log(JSON.stringify({ key, value: settings[k], settings }));
      else console.log(`Capacity ${key} ${value(settings[k])}${settings[k] === CAPACITY_DEFAULTS[k] ? " (default)" : ""}.`);
      return;
    }
    case "settings": {
      const settings = readCapacitySettings();
      console.log(json ? JSON.stringify({ settings, defaults: CAPACITY_DEFAULTS }) : settingsLines(settings).join("\n"));
      return;
    }
    case "clear": {
      const removed = clearVerdictFile();
      console.log(json ? JSON.stringify({ removed }) : removed ? `Verdict file removed (${verdictFilePath()}).` : "No verdict file to remove.");
      return;
    }
    default:
      die(CAPACITY_USAGE);
  }
}
