// Switches, stacks and dev servers (roadmap Phase 6): which state each one is
// in, which services that leaves out of the environment, what every dependent
// part sees, and the selections that cannot run (6.5). Pure except for the git
// reads that decide a dev server's default.
import { execFileSync } from "node:child_process";

import { refused, usage } from "./errors.js";
import { ENGAGED, type Manifest, type Meaning, RUNS, type SwitchSpec } from "./manifest.js";

export type SwitchSource = "default" | "changes" | "hand";

export interface SwitchState {
  values: Record<string, string>;
  sources: Record<string, { source: SwitchSource; detail: string }>;
}

export const engaged = (s: SwitchSpec, v: string): boolean => ENGAGED[s.kind].includes(v);

/** Checks `--switch <name>=<value>` and `switch <name> <value>` against the manifest. */
export function checkSwitchValue(m: Manifest, name: string, value: string): SwitchSpec {
  const s = m.switches[name];
  if (!s) throw usage(`no switch ${JSON.stringify(name)} in ${m.file} (it has ${Object.keys(m.switches).sort().join(", ") || "none"})`);
  if (!s.values.includes(value)) throw usage(`${name} is ${s.values.join(", ")}; not ${JSON.stringify(value)}`);
  return s;
}

export function parseSwitchFlags(m: Manifest, flags: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of flags) {
    const eq = f.indexOf("=");
    if (eq <= 0) throw usage(`--switch takes <name>=<value>; not ${JSON.stringify(f)}`);
    const [name, value] = [f.slice(0, eq), f.slice(eq + 1)];
    checkSwitchValue(m, name, value);
    if (name in out) throw usage(`--switch ${name} given twice`);
    out[name] = value;
  }
  return out;
}

/** Whether a tree changed one of `paths` against the main checkout's HEAD (roadmap 6.3). */
export interface ChangeReader {
  (treeDir: string, mainDir: string, paths: readonly string[]): { changed: boolean; detail: string };
}

const git = (cwd: string, args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });

const under = (file: string, p: string): boolean => file === p || file.startsWith(`${p}/`);

/**
 * The files that differ from <base> in the tree (committed and uncommitted changes)
 * plus its untracked files, where base is the merge base of the tree's HEAD and
 * the main checkout's HEAD. Read with `diff-index --numstat`, which compares
 * content and never writes the index: porcelain `git diff` rewrites a stale index
 * even with GIT_OPTIONAL_LOCKS=0, a lock taken by its full path (5.5f), and
 * `--name-only` names files whose only change is a newer modification time.
 */
export const gitChanges: ChangeReader = (treeDir, mainDir, paths) => {
  try {
    const mainHead = git(mainDir, ["rev-parse", "HEAD"]).trim();
    let base = mainHead;
    try {
      base = git(treeDir, ["merge-base", "HEAD", mainHead]).trim() || mainHead;
    } catch {
      // unrelated histories: compare with the main checkout's HEAD itself
    }
    const files = [...git(treeDir, ["diff-index", "--numstat", "-z", base]).split("\0").map((r) => r.split("\t").slice(2).join("\t")), ...git(treeDir, ["ls-files", "--others", "--exclude-standard"]).split(/\r?\n/)]
      .map((f) => f.trim())
      .filter(Boolean);
    const hits = files.filter((f) => paths.some((p) => under(f, p)));
    if (hits.length) return { changed: true, detail: `the tree changed ${hits[0]}${hits.length > 1 ? ` and ${hits.length - 1} more` : ""} under ${paths.join(", ")}` };
    return { changed: false, detail: `the tree changed nothing under ${paths.join(", ")}` };
  } catch {
    return { changed: false, detail: "no git history to compare with the main checkout; built assets" };
  }
};

/**
 * The switch states for a start: a value set by hand stays; a dev server not
 * set by hand is decided again from its tree; everything else keeps its value
 * or takes the manifest's default. Switches the manifest no longer has go.
 */
export function resolveSwitches(m: Manifest, previous: SwitchState | null, trees: Readonly<Record<string, { dir: string }>>, flags: Readonly<Record<string, string>>, changes: ChangeReader = gitChanges): SwitchState {
  const out: SwitchState = { values: {}, sources: {} };
  for (const [name, s] of Object.entries(m.switches)) {
    const was = previous?.values[name];
    const wasSource = previous?.sources[name];
    if (name in flags) {
      out.values[name] = flags[name] as string;
      out.sources[name] = { source: "hand", detail: "set with --switch" };
    } else if (was !== undefined && s.values.includes(was) && (s.kind !== "dev" || wasSource?.source === "hand")) {
      out.values[name] = was;
      out.sources[name] = wasSource ?? { source: "default", detail: "the manifest's default" };
    } else if (s.kind === "dev") {
      const repoKey = s.repository ?? Object.keys(m.repositories).find((k) => m.repositories[k]?.main) ?? "main";
      const main = m.repositories[repoKey]?.path ?? m.dir;
      const dir = trees[repoKey]?.dir ?? main;
      if (dir === main) {
        out.values[name] = "built";
        out.sources[name] = { source: "default", detail: `${repoKey} runs from its main checkout; built assets` };
      } else {
        const c = changes(dir, main, s.paths);
        out.values[name] = c.changed ? "watch" : "built";
        out.sources[name] = { source: "changes", detail: c.detail };
      }
    } else {
      out.values[name] = s.default;
      out.sources[name] = { source: "default", detail: "the manifest's default" };
    }
  }
  return out;
}

type Obj = Record<string, any>;

const dependsOn = (svc: Obj | undefined): string[] => {
  const d = svc?.depends_on;
  return Array.isArray(d) ? d.map(String) : d && typeof d === "object" ? Object.keys(d) : [];
};

export interface SelectionPlan {
  /** Services the switches leave out of the environment. */
  leftOut: string[];
  /** service → the switch that leaves it out. */
  by: Record<string, string>;
  /** Compose dependencies dropped because the switch says what the dependent sees instead. */
  dropped: { from: string; to: string; switch: string }[];
  /** service → KEY → value, from each switch's current state. */
  meanings: Meaning;
  /** Main-stack containers that join the environment's networks (stacks in shared). */
  joins: string[];
}

/**
 * The services a selection leaves out and what each dependent part sees; an
 * impossible selection is refused with its reason (roadmap 6.5): a switch that
 * needs another one off, a service the Compose files do not have, or a running
 * part that depends on a left-out one without the switch saying what it sees.
 */
/** service → KEY → value the switches' current states give, without the Compose model. */
export function meaningsOf(m: Manifest, values: Readonly<Record<string, string>>): Meaning {
  const out: Meaning = {};
  for (const [name, s] of Object.entries(m.switches)) for (const [svc, kv] of Object.entries(s.meanings[values[name] ?? s.default] ?? {})) out[svc] = { ...(out[svc] ?? {}), ...kv };
  return out;
}

export function planSelection(m: Manifest, services: Readonly<Record<string, Obj>>, values: Readonly<Record<string, string>>): SelectionPlan {
  const reasons: string[] = [];
  const by: Record<string, string> = {};
  const meanings = meaningsOf(m, values);
  const joins: string[] = [];
  for (const [name, s] of Object.entries(m.switches)) {
    const v = values[name] ?? s.default;
    for (const svc of s.services) {
      if (!(svc in services)) reasons.push(`${name} switches ${svc}, which the Compose files do not have`);
      else if (v !== RUNS[s.kind]) by[svc] = name;
    }
    if (engaged(s, v)) {
      for (const q of s.requires) {
        const other = m.switches[q] as SwitchSpec;
        const ov = values[q] ?? other.default;
        if (!engaged(other, ov)) reasons.push(`${name} is ${v} and needs ${q}, which is ${ov}; switch ${q} ${ENGAGED[other.kind][0]} first, or ${name} ${s.values.find((x) => !engaged(s, x))}`);
      }
    }
    if (s.kind === "stack" && v === "shared") joins.push(...s.containers);
  }
  const dropped: SelectionPlan["dropped"] = [];
  for (const [svc, def] of Object.entries(services)) {
    if (svc in by) continue;
    for (const d of dependsOn(def)) {
      const sw = by[d];
      if (!sw) continue;
      const s = m.switches[sw] as SwitchSpec;
      const v = values[sw] ?? s.default;
      if (s.meanings[v]?.[svc]) dropped.push({ from: svc, to: d, switch: sw });
      else reasons.push(`${svc} depends on ${d} (Compose), which ${sw} leaves out while it is ${v}, and ${sw} does not say what ${svc} sees then (switches.${sw}.${s.kind === "stack" && v === "shared" ? "shared.values" : v}.${svc}); switch ${sw} ${RUNS[s.kind]}, or add it`);
    }
  }
  const seeder = m.data.template?.build.service;
  if (seeder && seeder in by) reasons.push(`the template is built by ${seeder}, which ${by[seeder]} leaves out while it is ${values[by[seeder] as string] ?? (m.switches[by[seeder] as string] as SwitchSpec).default}`);
  const kept = new Set(Object.keys(services).filter((x) => !(x in by)));
  for (const r of m.gateway.routes) if (r.service in by && !m.gateway.routes.some((o) => kept.has(o.service))) reasons.push(`every gateway route goes to a service the switches leave out (${r.service} by ${by[r.service]}); the environment would have no entry`);
  if (reasons.length) throw refused(`this selection cannot run: ${[...new Set(reasons)].join("; ")}`, { reasons: [...new Set(reasons)] });
  return { leftOut: Object.keys(by).sort(), by, dropped, meanings, joins: [...new Set(joins)].sort() };
}
