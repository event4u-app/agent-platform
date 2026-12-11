// `agent-space doctor` (roadmap 1.8): mechanical checks over every vault.
// It reads and never writes, and it never creates the home.
import * as fs from "node:fs";
import * as path from "node:path";

import { EntryParseError, parseEntry } from "./entry.js";
import { type Env, exists, homePath, plainPath, POSIX } from "./home.js";
import { problems } from "./model.js";
import { git } from "./hand.js";
import { localOrigins, readMap, travels } from "./projects.js";
import { entryFiles } from "./store.js";
import { readableVault, type Vault, VAULT_NAME, ZONES } from "./vault.js";

export const CHECKS = [
  "unparsable-header",
  "invalid-entry",
  "missing-link-target",
  "project-without-repos",
  "repos-in-vault",
  "invalid-project-map",
  "knowledge-without-paths",
  "past-review-after",
  "duplicate-answers",
  "mode-too-wide",
  "git-in-home",
  "home-in-worktree",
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

/**
 * The top of a Git work tree the home lies in that does not ignore the home's
 * files; null when there is none, it ignores them, or Git cannot say.
 */
function outerWorktree(root: string): string | null {
  try {
    const top = git(root, ["rev-parse", "--show-toplevel"]);
    if (top.status !== 0 || !top.stdout.trim()) return null;
    const dir = fs.realpathSync.native(top.stdout.trim());
    const rel = path.relative(dir, root).split(path.sep).join("/");
    if (rel === "" || rel.startsWith("..")) return null;
    const ignored = git(dir, ["check-ignore", "-q", "--", `${rel}/projects.json`]);
    return ignored.status === 0 ? null : dir;
  } catch {
    return null;
  }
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
  const outer = outerWorktree(root);
  if (outer !== null) {
    findings.push({
      check: "home-in-worktree",
      file: ".",
      detail: `the Space home lies inside the Git work tree ${outer}, which does not ignore it: settings.json, projects.json, index.md and handoffs/ can be committed there. Move the home (EVENT4U_SPACE_HOME) or add it to that repository's .gitignore`,
    });
  }
  findings.push(...modeFindings(root, rel));
  const date = today();
  let map: ReturnType<typeof readMap> | null = null;
  try {
    map = readMap(env);
  } catch (e) {
    findings.push({ check: "invalid-project-map", file: "projects.json", detail: (e as Error).message });
  }
  const travel = travels(env);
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
        const id = typeof fields.id === "string" ? fields.id : "";
        if (fields.kind === "project" && list("repos").length === 0 && (map === null || localOrigins(map, id).length === 0)) {
          findings.push({ check: "project-without-repos", file: at, detail: `a project names its repositories: agent-space project add ${id} --repos <url> --vault ${name}` });
        }
        if (!travel && list("repos").length > 0) {
          findings.push({
            check: "repos-in-vault",
            file: at,
            detail: `repos: holds origins inside vault ${name} while projects.origins_travel is off; they travel with the vault and stay in its Git history once committed, which only a rewrite of that history removes. agent-space project localize ${id} --vault ${name} moves them to this machine's project map`,
          });
        }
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
