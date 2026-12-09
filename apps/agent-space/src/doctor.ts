// `agent-space doctor` (roadmap 1.8): mechanical checks over every vault.
// It reads and never writes, and it never creates the home.
import * as fs from "node:fs";
import * as path from "node:path";

import { EntryParseError, parseEntry } from "./entry.js";
import { type Env, exists, homePath, plainPath, POSIX } from "./home.js";
import { problems } from "./model.js";
import { entryFiles } from "./store.js";
import { readableVault, type Vault, VAULT_NAME, ZONES } from "./vault.js";

export const CHECKS = [
  "unparsable-header",
  "invalid-entry",
  "missing-link-target",
  "project-without-repos",
  "knowledge-without-paths",
  "past-review-after",
  "duplicate-answers",
  "mode-too-wide",
  "git-in-home",
  "invalid-vault",
] as const;
export type Check = (typeof CHECKS)[number];

export interface Finding {
  readonly check: Check;
  /** Relative to the home, with `/`. */
  readonly file: string;
  readonly detail: string;
}

export interface DoctorReport {
  readonly home: string;
  readonly entries: number;
  readonly findings: Finding[];
}

function modeFindings(root: string, rel: (p: string) => string): Finding[] {
  if (!POSIX) return [];
  const out: Finding[] = [];
  const walk = (p: string): void => {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) return;
    const mode = st.mode & 0o777;
    if (st.isDirectory()) {
      if (mode & 0o077) out.push({ check: "mode-too-wide", file: rel(p) || ".", detail: `folder mode ${mode.toString(8)}, wider than 700` });
      for (const e of fs.readdirSync(p)) walk(path.join(p, e));
    } else if (mode & 0o177) {
      out.push({ check: "mode-too-wide", file: rel(p), detail: `file mode ${mode.toString(8)}, wider than 600` });
    }
  };
  walk(root);
  return out;
}

const today = (): string => new Date().toISOString().slice(0, 10);

export function doctor(env: Env): DoctorReport {
  const home = homePath(env);
  if (!exists(home)) return { home, entries: 0, findings: [] };
  const root = fs.realpathSync.native(home);
  const rel = (p: string): string => path.relative(root, p).split(path.sep).join("/");
  const findings: Finding[] = [];
  let entries = 0;
  if (exists(path.join(root, ".git"))) findings.push({ check: "git-in-home", file: ".git", detail: "the Space home is never a Git repository; each vault is its own" });
  findings.push(...modeFindings(root, rel));
  const date = today();
  // Confined before it is listed: a linked vaults/ would name folders outside the home.
  let names: string[] = [];
  try {
    const vaultsDir = plainPath(root, ["vaults"]);
    if (exists(vaultsDir)) names = fs.readdirSync(vaultsDir).filter((n) => VAULT_NAME.test(n)).sort();
  } catch (e) {
    findings.push({ check: "invalid-vault", file: "vaults", detail: (e as Error).message });
  }
  for (const name of names) {
    const answers = new Map<string, string[]>();
    let vault: Vault | null;
    try {
      vault = readableVault(env, name);
    } catch (e) {
      findings.push({ check: "invalid-vault", file: `vaults/${name}`, detail: (e as Error).message });
      continue;
    }
    if (vault === null) continue;
    for (const zone of ZONES) {
      let files: string[];
      try {
        files = entryFiles(vault, zone);
      } catch (e) {
        findings.push({ check: "invalid-vault", file: `vaults/${name}/${zone}`, detail: (e as Error).message });
        continue;
      }
      for (const file of files) {
        entries++;
        const at = rel(file);
        let fields;
        try {
          fields = parseEntry(fs.readFileSync(file, "utf8")).fields;
        } catch (e) {
          if (!(e instanceof EntryParseError)) throw e;
          findings.push({ check: "unparsable-header", file: at, detail: e.message });
          continue;
        }
        const p = problems(fields, { zone, vaultTeam: vault.meta.team });
        if (p.other.length) findings.push({ check: "invalid-entry", file: at, detail: p.other.join("; ") });
        for (const l of p.links) findings.push({ check: "missing-link-target", file: at, detail: l });
        const list = (k: string): unknown[] => (Array.isArray(fields[k]) ? (fields[k] as unknown[]) : []);
        if (fields.kind === "project" && list("repos").length === 0) findings.push({ check: "project-without-repos", file: at, detail: "a project entry names its repositories in repos:" });
        if (fields.kind === "knowledge" && list("paths").length === 0) findings.push({ check: "knowledge-without-paths", file: at, detail: "a knowledge entry names the paths it is about in paths:" });
        if (typeof fields.review_after === "string" && fields.review_after < date && fields.state !== "dropped") {
          findings.push({ check: "past-review-after", file: at, detail: `review_after ${fields.review_after} has passed` });
        }
        for (const a of list("answers")) if (typeof a === "string") answers.set(a, [...(answers.get(a) ?? []), at]);
      }
    }
    for (const [question, files] of answers) {
      if (files.length > 1) findings.push({ check: "duplicate-answers", file: files[0] as string, detail: `${files.join(" and ")} both answer ${JSON.stringify(question)}` });
    }
  }
  return { home: root, entries, findings };
}
