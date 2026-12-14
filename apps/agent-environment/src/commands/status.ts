import { allStates, logs, pickId, statusOf } from "../environment.js";
import { usage } from "../errors.js";
import { warningLead } from "../settings.js";
import { shareWarnings } from "../share.js";
import { PROJECT_ID } from "../manifest.js";
import { mustState, RUNNING, type EnvRecord } from "../state.js";
import { TREE_NAME } from "../trees.js";
import { type Weight, weightOfSwitches, weightView } from "../weight.js";
import { reconcile } from "../sweep.js";
import { REMOVAL_CLAIM_CAPABILITY } from "../removal-claim.js";
import { checkSurface, touchSurface, warningsOf } from "../warnings.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";
import { readOtherMachines } from "./machine.js";

/** The protocols `status --json` (the list form) names; Agent Nexus requires `removal-claim` before it removes a tree. */
export const CAPABILITIES: readonly string[] = [REMOVAL_CLAIM_CAPABILITY];

const shareLine = (s: EnvRecord & { share?: { warnings?: string[] } | null }): string =>
  s.share ? `  shared at ${s.share.url} until ${s.share.until} by ${s.share.by} (data ${s.share.dataClass})\n${(s.share.warnings ?? []).map((w) => `  warning: ${w}\n`).join("")}` : "";

const row = (s: EnvRecord): string => `${s.id.padEnd(28)} ${s.state.padEnd(9)} ${s.url.padEnd(26)} ${s.clocks.lifetime.deadline ? `stops ${s.clocks.lifetime.deadline}` : s.clocks.retention.deadline ? `removed after ${s.clocks.retention.deadline}` : "no deadline"}${s.reason ? `  (${s.reason})` : ""}\n${shareLine(s)}`;

/** The record as status shows it: the share's warnings recomputed on every read (roadmap 8.5), and the expected memory while it runs. */
function withShare<T extends EnvRecord>(c: Ctx, s: T): T & { weight: Weight | null } {
  const weight = RUNNING.includes(s.state) ? weightView(weightOfSwitches(s.switches)) : null;
  return { ...s, share: s.share ? { ...s.share, warnings: shareWarnings(c.env, c.deps, s) } : null, weight };
}

export async function statusCommand(c: Ctx): Promise<number> {
  const given = c.a.positional[1];
  const surface = c.a.one.get("surface");
  if (surface !== undefined) {
    if (c.a.flags.has("read-only")) throw usage("--surface records that a surface is open, so it does not go with --read-only");
    touchSurface(c.env, checkSurface(surface), c.deps.now(), c.deps.guard);
  }
  // The engine decides what runs: a read that may write corrects a record whose parts are down (not with --read-only).
  if (!c.a.flags.has("read-only")) for (const x of await reconcile(c.env, c.deps, given)) c.io.err(`agent-environment: sweep: ${x.env}: ${x.action} — ${x.detail}\n`);
  const now = c.deps.now();
  const lead = warningLead(c.env);
  const warnText = (w: { message: string }[]): string => w.map((x) => `warning: ${x.message}\n`).join("");
  // --tree <name> [--project <id>] (the Nexus roadmap's reader): the environments of one tree.
  const trees = c.a.many.get("tree") ?? [];
  const project = c.a.one.get("project");
  if (trees.length > 1 || trees.some((x) => x.includes("="))) throw usage("status --tree takes one tree name");
  if (given !== undefined && (trees.length || project !== undefined)) throw usage("status takes an environment id or --tree/--project, not both");
  const tree = trees[0];
  if (tree !== undefined && !TREE_NAME.test(tree)) throw usage(`${JSON.stringify(tree)} is no tree name`);
  if (project !== undefined && !PROJECT_ID.test(project)) throw usage(`${JSON.stringify(project)} is no project id`);
  if (c.a.flags.has("all-machines")) {
    if (given !== undefined || tree !== undefined || project !== undefined) throw usage("status --all-machines takes no environment id, --tree or --project");
    const local = allStates(c.env).map((s) => ({ ...withShare(c, s), machine: "local" }));
    const localWarnings = warningsOf(local, now, lead).map((w) => ({ ...w, machine: "local" }));
    const other = await readOtherMachines(c);
    const environments = [...local, ...other.environments];
    const warnings = [...localWarnings, ...other.warnings];
    const machines = [{ machine: "local", tier: "local", answered: true, reason: null }, ...other.machines];
    const silent = other.machines.filter((m) => !m.answered).map((m) => `machine ${m.machine} did not answer${m.reason ? `: ${m.reason}` : ""}\n`).join("");
    const text = environments.length ? environments.map((e) => `${String((e as { machine: string }).machine).padEnd(16)} ${row(e as Parameters<typeof row>[0])}`).join("") : "no environments\n";
    const machineWarnings = (warnings as { message: string; machine: string }[]).map((w) => `warning: ${w.machine}: ${w.message}\n`).join("");
    return c.emit({ environments, warnings, machines }, `${text}${silent}${machineWarnings}`);
  }
  if (given === undefined) {
    const all = allStates(c.env)
      .filter((s) => (tree === undefined || s.tree === tree) && (project === undefined || s.project === project))
      .map((s) => withShare(c, s));
    const warnings = warningsOf(all, now, lead);
    // What this product honours that Agent Nexus must know before it trusts it (tree 4.8 (5)): a reader without it keeps every tree.
    return c.emit({ environments: all, warnings, capabilities: CAPABILITIES }, `${all.length ? all.map(row).join("") : "no environments\n"}${warnText(warnings)}`);
  }
  const rec = mustState(c.env, given);
  const warnings = warningsOf([rec], now, lead);
  const v = withShare(c, await statusOf(c.env, c.deps, rec, c.a.flags.has("services")));
  const human = `${row(v)}  tree ${v.tree}, slot ${v.slot}, compose project ${v.composeProject}
${sourceLines(v)}
${statementLines(v)}${v.weight ? `  expected memory ≈ ${v.weight.memoryMiB} MiB\n` : ""}${v.links.map((l) => `  ${l.from} → ${l.to}: ${l.ok ? "answered" : `broken (${l.detail})`}`).join("\n")}${v.services ? `\n${v.services.map((s) => `  ${s.service}: ${s.state}${s.health ? ` (${s.health})` : ""}`).join("\n")}` : ""}
`;
  return c.emit({ environment: v, warnings }, `${human}${warnText(warnings)}`);
}

/** Per repository: folder, origin, HEAD and dirtiness (1.2); per built service its Dockerfile and image (1.3). A record written before 1.2 shows its trees. */
function sourceLines(v: EnvRecord): string {
  const src = v.sources;
  if (!src?.repositories.length) return Object.entries(v.trees).map(([k, t]) => `  ${k}: ${t.dir} (${t.source})`).join("\n");
  const origin = (o: string): string => (o === "main" ? "main checkout" : o === "tree" ? "tree" : "--tree");
  const repos = src.repositories.map((r) => `  ${r.repository}: ${r.path} (${origin(r.origin)}${r.role === "dependency" ? ", dependency" : ""}) ${r.head ? `at ${r.head.slice(0, 12)}${r.dirty ? ", uncommitted changes" : ""}` : "HEAD unknown"}`);
  const builds = src.builds.map((b) => `  build ${b.service}: ${b.dockerfile} ${b.dockerfileDigest ? b.dockerfileDigest.slice(0, 12) : "missing"}${Object.keys(b.lockfiles).length ? `, ${Object.keys(b.lockfiles).join(", ")}` : ""}${b.image ? `; image ${b.image.replace(/^sha256:/, "").slice(0, 12)}` : ""}`);
  return [...repos, ...builds].join("\n");
}

/** The three statements (2.2): which sources run, whether the gateway answers, whether the project's checks passed. */
function statementLines(v: EnvRecord): string {
  const src = v.sources?.repositories ?? [];
  const sources = src.length ? `the trees asked for (${src.map((r) => `${r.repository} ${r.origin === "main" ? "main checkout" : r.origin}`).join(", ")})` : "not recorded";
  const reach = v.reachable ? (v.reachable.ok ? `yes, at ${v.reachable.at}` : `no — ${v.reachable.detail}`) : "not probed";
  const ver = v.verified === null || v.verified === undefined ? "not checked (the manifest names no checks)" : v.verified.ok ? `yes, ${v.verified.detail}, at ${v.verified.at}` : `no — ${v.verified.detail}`;
  const failed = v.verified?.checks.filter((c) => !c.ok).map((c) => `    check ${c.path}${c.required ? "" : " (optional)"}: ${c.detail}`) ?? [];
  // 4.2: the effective deadlines, each with its value and source.
  const k = v.clocks;
  const deadlines = `  lifetime   ${k.lifetime.value} (${k.lifetime.source}), ${k.lifetime.deadline ? `stops ${k.lifetime.deadline}` : "no deadline"}\n  retention  ${k.retention.value} (${k.retention.source}) after it stops${k.retention.deadline ? `, removed after ${k.retention.deadline}` : ""}\n  share      ${k.share.value} (${k.share.source})${k.share.deadline ? `, shared until ${k.share.deadline}` : ", not shared"}\n`;
  const t = v.template;
  const data = t ? `  data       ${v.dataClass ?? "class not declared"}${v.dataClassSource ? ` (${v.dataClassSource})` : ""}; ${t.source === "seed" ? `built from the seed into ${t.database}${t.key ? `, key ${t.key.slice(0, 12)}` : ""}` : `copied from the template database ${t.database}`}${t.createdAt ? `, created ${t.createdAt}` : ""}\n` : "";
  const assets = (v.assets ?? []).map((a) => `  assets     ${a.switch} (${a.state}): ${a.detail}${a.builtAt ? `, at ${a.builtAt}` : ""}\n`).join("");
  const statements = v.reachable === undefined && v.verified === undefined ? "" : `  sources    ${sources}\n  reachable  ${reach}\n  verified   ${ver}\n`;
  return `${statements}${failed.map((l) => `${l}\n`).join("")}${deadlines}${data}${assets}`;
}

export function urlCommand(c: Ctx): number {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const s = mustState(c.env, id);
  const shareUrl = s.share?.url ?? null;
  return c.emit({ env: id, url: s.url, state: s.state, shared: s.bind.shared, shareUrl }, `${s.url}\n${shareUrl ? `${shareUrl}  (shared until ${s.share?.until})\n` : ""}`);
}

export async function logsCommand(c: Ctx): Promise<number> {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const tailArg = c.a.one.get("tail") ?? "200";
  const tail = Number(tailArg);
  if (!Number.isInteger(tail) || tail < 1 || tail > 100_000) throw usage("--tail takes a number of lines, 1 to 100000");
  const text = await logs(c.env, c.deps, mustState(c.env, id), c.a.positional[2], tail);
  return c.emit({ env: id, service: c.a.positional[2] ?? null, logs: text }, text);
}
