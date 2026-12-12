import * as path from "node:path";

import { engineError, engineFindings, fileFindings, type Finding } from "../doctor.js";
import { EXIT } from "../errors.js";
import { findManifest, loadManifest } from "../manifest.js";
import { listStates } from "../state.js";
import type { Ctx } from "./context.js";

export async function doctorCommand(c: Ctx): Promise<number> {
  const findings: Finding[] = [];
  let manifestFile: string | null = null;
  let note = "";
  try {
    manifestFile = findManifest(c.deps.cwd, c.a.one.get("manifest"));
  } catch (e) {
    note = `${(e as Error).message}\n`;
  }
  if (manifestFile) {
    const m = loadManifest(manifestFile);
    const dir = m.compose.repository ? (m.repositories[m.compose.repository]?.path as string) : m.dir;
    findings.push(...fileFindings(m, dir));
  }
  let notOwned: { kind: string; name: string }[] | null = null;
  let engine: string | null = null;
  try {
    const r = await engineFindings(c.deps.engine, listStates(c.env));
    findings.push(...r.orphans);
    notOwned = r.notOwned;
  } catch (e) {
    engine = engineError(e);
  }
  const rel = (f: string): string => (path.isAbsolute(f) ? path.relative(c.deps.cwd, f) || f : f);
  const human = `${note}${findings.map((f) => `${f.check}: ${rel(f.file)}${f.line ? `:${f.line}` : ""}: ${f.detail}\n`).join("")}${
    notOwned ? `not owned (sweep never touches these): ${notOwned.length ? notOwned.map((n) => `${n.kind} ${n.name}`).join(", ") : "nothing"}\n` : `engine: ${engine}\n`
  }doctor: ${findings.length} finding(s)\n`;
  c.emit({ ok: findings.length === 0, manifest: manifestFile, findings, notOwned, engine }, human);
  return findings.length ? EXIT.failed : EXIT.ok;
}
