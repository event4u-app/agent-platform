/**
 * `agent-nexus privacy status|rearm` (privacy roadmap 4.1, 2.7): what the
 * product stores and how each store is guarded, read from its store manifest;
 * and re-arming the credential check over what the quarantine holds.
 */

import { loadManifest, privacyReport, renderPrivacyStatus } from "../privacy-status.js";
import { die } from "../profiles.js";
import { quarantineState, readGuardHits, rearmGuard } from "../store-guard.js";

const CLI = "agent-nexus";
const PRODUCT = "agent-nexus";
const USAGE = `usage: ${CLI} privacy status [--json] · privacy rearm [--json]`;

/**
 * Every module that registers a replay with `onRearm`: loaded before the
 * re-arm so a held entry of its store is written, not dropped as superseded.
 * tests/privacy-command.test.ts keeps this list equal to the onRearm calls in src/.
 */
export const REARM_MODULES = ["../activity.js", "../debug-log.js", "../hooks.js"];

export async function cmdPrivacy(sub: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  switch (sub) {
    case undefined:
    case "status": {
      let manifest;
      try {
        manifest = loadManifest(PRODUCT);
      } catch (e) {
        die((e as Error).message);
      }
      const report = privacyReport(manifest, readGuardHits(), quarantineState(), CLI);
      return void process.stdout.write(flags.json ? JSON.stringify(report) + "\n" : renderPrivacyStatus(report, CLI));
    }
    case "rearm": {
      for (const m of REARM_MODULES) await import(m);
      const r = rearmGuard();
      const held = quarantineState().total;
      if (flags.json) console.log(JSON.stringify({ ok: r.working, ...r, held }));
      else if (r.working) console.log(`The credential check works. Quarantine: replayed ${r.replayed}, refused ${r.refused}, superseded ${r.superseded}, kept ${r.kept}.`);
      else console.error(`The credential check still does not work; ${held} held ${held === 1 ? "entry stays" : "entries stay"} in quarantine.`);
      if (!r.working) process.exitCode = 1;
      return;
    }
    default:
      die(USAGE);
  }
}
