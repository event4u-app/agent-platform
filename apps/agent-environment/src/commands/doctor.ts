import * as path from "node:path";

import { aliasCollisions, foreignWriters } from "../doctor-collisions.js";
import { engineError, engineFindings, exposedMainPorts, fileFindings, type Finding, type Row, shareReadiness, undecidedRows } from "../doctor.js";
import { EnvError, EXIT } from "../errors.js";
import { checkFolderPin } from "../root-pin.js";
import { findManifest, loadManifest, projectOnly } from "../manifest.js";
import { type Check, type Firewall, readFirewall, shareChecks } from "../share.js";
import { listStates } from "../state.js";
import type { Ctx } from "./context.js";

const SHARE_FINDING: Record<string, Finding["check"]> = { address: "share-address" };

export async function doctorCommand(c: Ctx): Promise<number> {
  const findings: Finding[] = [];
  const readiness: Row[] = [];
  const undecided: Row[] = [];
  let manifestFile: string | null = null;
  let collisions = true;
  const only = c.a.flags.has("collisions");
  let note = "";
  try {
    manifestFile = findManifest(c.deps.cwd, c.a.one.get("manifest"), c.env);
    checkFolderPin(c.env, path.dirname(manifestFile));
  } catch (e) {
    if (e instanceof EnvError && e.detail.code === "root-pin-mismatch") throw e;
    note = `${(e as Error).message}\n`;
  }
  if (manifestFile && projectOnly(manifestFile)) {
    note = `${manifestFile} has only a project section (an environment repository whose environment is not described yet); agent-environment init proposes the environment section\n`;
    manifestFile = null;
  }
  if (manifestFile) {
    const m = loadManifest(manifestFile);
    const dir = m.compose.repository ? (m.repositories[m.compose.repository]?.path as string) : m.dir;
    if (!only) {
      findings.push(...fileFindings(m, dir));
      readiness.push(...shareReadiness(m, dir));
      undecided.push(...undecidedRows(m, dir));
    }
    collisions = m.doctor.collisions;
  }
  // --collisions: only the alias check, for a window or Nexus that shows it beside an environment. It reads the
  // engine's networks and containers and nothing else (no Compose file, no share probe, no firewall).
  if (only) {
    let engine: string | null = null;
    if (collisions) {
      try {
        findings.push(...(await aliasCollisions(c.deps.engine)));
      } catch (e) {
        engine = engineError(e);
      }
    }
    const state = collisions ? "on" : "off";
    const human = `${note}${findings.map((f) => `${f.check}: ${f.detail}\n`).join("")}${engine ? `engine: ${engine}\n` : ""}collision check: ${state}${collisions ? "" : " (doctor: { collisions: false } in the manifest)"}; ${findings.length} finding(s)\n`;
    c.emit({ ok: findings.length === 0 && engine === null, manifest: manifestFile, collisions: state, findings, engine }, human);
    return engine ? EXIT.failed : findings.length ? EXIT.failed : EXIT.ok;
  }
  let notOwned: { kind: string; name: string }[] | null = null;
  let engine: string | null = null;
  const states = listStates(c.env);
  try {
    const r = await engineFindings(c.deps.engine, states);
    findings.push(...r.orphans);
    notOwned = r.notOwned;
    findings.push(...(await foreignWriters(c.deps.engine, states)));
    if (collisions) findings.push(...(await aliasCollisions(c.deps.engine)));
  } catch (e) {
    engine = engineError(e);
  }
  if (engine === null) {
    try {
      findings.push(...(await exposedMainPorts(c.deps.engine)));
    } catch {
      // The engine answered a moment ago; a failed second listing adds no finding.
    }
  }
  const shares: { env: string; url: string; checks: Check[] }[] = [];
  for (const rec of states.filter((s) => s.share)) {
    const checks = await shareChecks(c.deps, rec);
    shares.push({ env: rec.id, url: rec.share?.url as string, checks });
    for (const k of checks.filter((x) => !x.ok)) {
      const check = SHARE_FINDING[k.check] ?? (/without the credential/.test(k.detail) && !/no answer/.test(k.detail) ? "share-open" : "share-unreachable");
      findings.push({ check, file: "(engine)", line: 0, detail: `${rec.id}: ${k.detail}` });
    }
  }
  const firewall: Firewall | null = c.deps.host ? await readFirewall(c.deps.host, c.deps.platform ?? process.platform) : null;
  const rel = (f: string): string => (path.isAbsolute(f) ? path.relative(c.deps.cwd, f) || f : f);
  const rows = (title: string, xs: readonly Row[]): string => (xs.length ? `${title}\n${xs.map((f) => `  ${f.check}: ${rel(f.file)}${f.line > 1 ? `:${f.line}` : ""}: ${f.detail}\n`).join("")}` : "");
  const human = `${note}${findings.map((f) => `${f.check}: ${rel(f.file)}${f.line ? `:${f.line}` : ""}: ${f.detail}\n`).join("")}${rows("before sharing (what the product must read from its environment):", readiness)}${rows("left open in the manifest:", undecided)}${
    shares.length ? `shares:\n${shares.map((s) => `  ${s.env} at ${s.url}: ${s.checks.map((k) => `${k.ok ? "ok" : "PROBLEM"} ${k.check} (${k.detail})`).join("; ")}\n`).join("")}` : ""
  }${firewall ? `firewall: ${firewall.state} — ${firewall.detail}\n` : ""}${
    notOwned ? `not owned (sweep never touches these): ${notOwned.length ? notOwned.map((n) => `${n.kind} ${n.name}`).join(", ") : "nothing"}\n` : `engine: ${engine}\n`
  }doctor: ${findings.length} finding(s)\n`;
  c.emit({ ok: findings.length === 0, manifest: manifestFile, collisions: collisions ? "on" : "off", findings, shareReadiness: readiness, undecided, shares, firewall, notOwned, engine }, human);
  return findings.length ? EXIT.failed : EXIT.ok;
}
