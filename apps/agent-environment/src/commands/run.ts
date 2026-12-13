import * as fs from "node:fs";

import { ACTION_TIMEOUT_MS, actionsOf, type ActionView, planAction } from "../actions.js";
import { engineUnanswered, firstLine } from "../engine.js";
import { loadManifestOr, pickId, resolveTarget, target } from "../environment.js";
import { engineDown, refused, usage } from "../errors.js";
import type { Manifest } from "../manifest.js";
import { foreign } from "../mcp.js";
import { redactForWrite } from "../vendor/secret-guard/index.js";
import { type EnvRecord, mustState, readState, RUNNING } from "../state.js";
import { fingerprint } from "../fingerprint.js";
import { prepareProbe, readProbe } from "../probe-writes.js";
import type { ComposeTarget } from "../compose.js";
import type { ActionPlan } from "../actions.js";
import { CONTRACT, type Ctx, targetOptions } from "./context.js";

/** A command argument or a description leaving as data: credentials masked like an action's output. */
function masked(text: string): string {
  try {
    return redactForWrite("mcp-answer", text).text;
  } catch {
    return "[withheld: the credential check is not working]";
  }
}
const maskedAction = (a: ActionView): ActionView => ({ ...a, command: a.command.map(masked), description: a.description === null ? null : masked(a.description) });

function manifestOf(rec: EnvRecord): Manifest {
  const m = loadManifestOr(rec);
  if (!m) throw refused(`the manifest of ${rec.id} (${rec.manifest}) cannot be read`);
  return m;
}

const actionLine = (a: ActionView): string => {
  const where = a.name === "logs" && a.builtIn ? "every service, or the one named" : `${a.service}: ${a.command.join(" ")}${a.mode === "run" ? " (a new container)" : ""}`;
  const note = a.builtIn ? (a.interactive ? " (built in; a terminal)" : " (built in)") : a.interactive ? " (a terminal)" : "";
  return `  ${a.name.padEnd(12)} ${where}${note}${a.description ? `  — ${a.description}` : ""}\n`;
};

/** actions [<env>]: the named actions of an environment and its addresses; reads only. */
export function actionsCommand(c: Ctx): number {
  const given = c.a.positional[1];
  let id: string;
  let rec: EnvRecord | null;
  let m: Manifest;
  if (given !== undefined) {
    rec = mustState(c.env, given);
    id = given;
    m = manifestOf(rec);
  } else {
    const t = resolveTarget(c.deps, targetOptions(c));
    id = t.id;
    m = t.manifest;
    rec = readState(c.env, id);
  }
  const actions = actionsOf(m);
  const state = rec?.state ?? "absent";
  const url = rec?.url ?? null;
  const shareUrl = rec?.share?.url ?? null;
  const human = `${id}  ${state}${url ? `  ${url}` : ""}${shareUrl ? `  shared at ${shareUrl}` : ""}\n${actions.map(actionLine).join("")}run one with: agent-environment run ${id} <action>\n`;
  return c.emit({ env: id, state, url, shareUrl, actions: actions.map(maskedAction) }, human);
}

/** run [<env>] <action> [<service>] [--tail <n>]: a named action in the environment's containers; exits with its code. */
export async function runCommand(c: Ctx): Promise<number> {
  const rest = c.a.positional.slice(1);
  // An environment id is <project>.<tree>; an action name has no dot.
  const explicit = rest[0] !== undefined && rest[0].includes(".");
  const [given, name, service] = explicit ? rest : [undefined, rest[0], rest[1]];
  if (name === undefined) throw usage("usage: agent-environment run takes an action: run [<env>] <action> [<service>]");
  if (rest.length > (explicit ? 3 : 2)) throw usage(`usage: agent-environment run takes no ${JSON.stringify(rest.at(-1))}; run [<env>] <action> [<service>]`);
  const tailArg = c.a.one.get("tail");
  if (tailArg !== undefined && name !== "logs") throw usage("--tail goes with the logs action alone");
  const tail = Number(tailArg ?? "200");
  if (!Number.isInteger(tail) || tail < 1 || tail > 100_000) throw usage("--tail takes a number of lines, 1 to 100000");
  const id = pickId(c.deps, given, targetOptions(c));
  const rec = mustState(c.env, id);
  const m = manifestOf(rec);
  const t = target(c.env, rec, m);
  if (!fs.existsSync(t.overlay)) throw refused(`${id} has no containers (state ${rec.state}); start it: agent-environment up`);
  const p = planAction(m, t, id, name, service, tail);
  if (name !== "logs" && !RUNNING.includes(rec.state)) throw refused(`${id} does not run (state ${rec.state}); start it first: agent-environment start ${id}`);
  const engine = c.deps.engine;
  if (c.a.flags.has("probe-writes")) return probeCommand(c, rec, m, t, p);
  if (p.interactive) {
    if (c.json || !c.io.tty || !engine.attach) throw refused(`${name} is interactive and needs a terminal: agent-environment run ${id} ${name}${service ? ` ${service}` : ""} at one`);
    return engine.attach(p.args);
  }
  // A person at a terminal follows the action as it runs.
  if (!c.json && c.io.tty && engine.attach) {
    c.io.err(`agent-environment: ${id}: ${name}${p.service ? ` in ${p.service}` : ""}${p.command.length ? `: ${p.command.join(" ")}` : ""}\n`);
    return engine.attach(p.args);
  }
  const r = await engine.run(p.args, { timeoutMs: ACTION_TIMEOUT_MS });
  if (r.code !== 0 && engineUnanswered(r.stderr)) throw engineDown(`the container engine does not answer (${firstLine(r.stderr)})`);
  if (c.json) {
    const output = foreign(`${r.stdout}${r.stderr}`, `environment:${id}${p.service ? `/${p.service}` : ""}`);
    c.io.out(`${JSON.stringify({ contract: CONTRACT, env: id, action: name, service: p.service, command: p.command.map(masked), mode: p.mode, exit: r.code, output }, null, 2)}\n`);
    return r.code;
  }
  c.io.out(r.stdout);
  if (r.stderr) c.io.err(r.stderr);
  return r.code;
}

/**
 * run <action> --probe-writes (untouched 1.5): the action once in a new one-off container whose tree mounts point at
 * disposable copies; every write it makes in a tree is listed with its answer. The developer's tree is never mounted.
 */
async function probeCommand(c: Ctx, rec: EnvRecord, m: Manifest, t: ComposeTarget, p: ActionPlan): Promise<number> {
  if (p.interactive || p.service === null || (p.name === "logs" && !(p.name in m.actions))) throw usage(`--probe-writes runs a declared action once against copies of the trees; ${p.name} is ${p.interactive ? "interactive" : "built in"}`);
  const setup = prepareProbe(c.env, rec, t, p.service, p.command, c.deps.guard);
  const before = new Map(setup.copies.map((x) => [x.repo, fingerprint(x.copy)] as const));
  let r: { code: number; stdout: string; stderr: string };
  try {
    r = await c.deps.engine.run(setup.args, { timeoutMs: ACTION_TIMEOUT_MS });
  } catch (e) {
    readProbe(setup, before, m, p.service, "");
    throw e;
  } finally {
    await c.deps.engine.run(setup.down, { timeoutMs: 300_000 }).catch(() => undefined);
  }
  if (r.code !== 0 && engineUnanswered(r.stderr)) {
    readProbe(setup, before, m, p.service, "");
    throw engineDown(`the container engine does not answer (${firstLine(r.stderr)})`);
  }
  const report = readProbe(setup, before, m, p.service, `${r.stdout}${r.stderr}`);
  const human = `${rec.id}: ${p.name} in ${p.service} ran against copies of the trees (exit ${r.code}); the trees themselves were not mounted
${report.writes.length ? report.writes.map((w) => `  ${w.change.padEnd(8)} ${w.repository}:${w.path}${w.ignored ? " (ignored)" : ""} → ${w.answer}: ${w.why}\n`).join("") : "  no write in a tree\n"}${report.gitStep ? "  a step called git, which a linked worktree's .git cannot answer inside a container; listed, not fixed (the shared Git directory is never mounted)\n" : ""}`;
  return c.emit({ env: rec.id, action: p.name, service: p.service, exit: r.code, probe: report, output: foreign(`${r.stdout}${r.stderr}`, `environment:${rec.id}/${p.service}`) }, human);
  return r.code;
}
