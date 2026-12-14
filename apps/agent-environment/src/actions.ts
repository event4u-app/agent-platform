// Named actions (road-to-environments-that-leave-the-project-untouched 3.1): a
// command run in one service of an environment's containers, declared in the
// manifest under `actions:`. logs and shell are built in; a manifest may declare
// either to override it. Nothing is written into a project's tree: an action is
// `docker compose -p <project> -f <overlay> … exec|run|logs`, nothing else.
import * as fs from "node:fs";

import { composeArgs, type ComposeTarget } from "./compose.js";
import { refused, usage } from "./errors.js";
import type { ActionSpec, Manifest } from "./manifest.js";

export const BUILT_IN_ACTIONS = ["logs", "shell"] as const;

/** How long a captured action may run before it is cut off: a test suite or a migration, not a server. */
export const ACTION_TIMEOUT_MS = 3_600_000;

export interface ActionView {
  name: string;
  /** null: logs of every service unless one is named; shell's service is the default one shown. */
  service: string | null;
  command: string[];
  mode: ActionSpec["mode"];
  description: string | null;
  builtIn: boolean;
  /** Needs a person's terminal (shell); never offered over MCP or in a window. */
  interactive: boolean;
}

/** The service a shell opens in when none is named: the manifest's shell, else the browser's entry. */
export function defaultShellService(m: Manifest): string {
  return m.actions.shell?.service ?? (m.gateway.routes[0]?.service as string);
}

/** Every action of a manifest: the declared ones in their order, then the built-ins not declared. */
export function actionsOf(m: Manifest): ActionView[] {
  const out: ActionView[] = Object.entries(m.actions).map(([name, a]) => ({
    name,
    service: name === "shell" ? defaultShellService(m) : a.service,
    command: a.command,
    mode: a.mode,
    description: a.description,
    builtIn: false,
    interactive: name === "shell",
  }));
  if (!("logs" in m.actions)) out.push({ name: "logs", service: null, command: [], mode: "exec", description: null, builtIn: true, interactive: false });
  if (!("shell" in m.actions)) out.push({ name: "shell", service: defaultShellService(m), command: ["sh"], mode: "exec", description: null, builtIn: true, interactive: true });
  return out;
}

export interface ActionPlan {
  name: string;
  service: string | null;
  command: string[];
  mode: ActionSpec["mode"];
  interactive: boolean;
  /** The engine's arguments: `compose -p … -f <overlay> … <exec|run|logs> …`. */
  args: string[];
}

/** The services the environment's overlay starts, read from the written overlay. */
function overlayServices(t: ComposeTarget): string[] {
  try {
    return Object.keys((JSON.parse(fs.readFileSync(t.overlay, "utf8")) as { services?: Record<string, unknown> }).services ?? {});
  } catch {
    return [];
  }
}

/**
 * What `run <env> <name> [<service>]` runs. Only logs and shell take a service; a declared action
 * runs where the manifest says. A service the environment does not start is refused.
 */
export function planAction(m: Manifest, t: ComposeTarget, id: string, name: string, service: string | undefined, tail: number): ActionPlan {
  const declared = m.actions[name];
  const known = actionsOf(m).map((a) => a.name);
  if (!known.includes(name)) throw refused(`${id} has no action ${JSON.stringify(name)}; it has ${known.join(", ")}. An action is declared under actions: in ${m.file}`, { actions: known });
  const services = overlayServices(t);
  const check = (svc: string): string => {
    if (!services.includes(svc)) throw refused(`${id} starts no service ${JSON.stringify(svc)}; it starts ${services.join(", ")}`);
    return svc;
  };
  if (name === "logs" && !declared) {
    const svc = service === undefined ? null : check(service);
    return { name, service: svc, command: [], mode: "exec", interactive: false, args: composeArgs(t, "logs", "--no-color", "--tail", String(tail), ...(svc ? [svc] : [])) };
  }
  if (name === "shell") {
    const svc = check(service ?? defaultShellService(m));
    const command = declared?.command ?? ["sh"];
    return { name, service: svc, command, mode: "exec", interactive: true, args: composeArgs(t, "exec", svc, ...command) };
  }
  const a = declared as ActionSpec;
  if (service !== undefined) throw usage(`${name} runs in ${a.service} as the manifest declares it; only logs and shell take a service`);
  const svc = check(a.service as string);
  const args = a.mode === "run" ? composeArgs(t, "run", "--rm", "--no-deps", "-T", svc, ...a.command) : composeArgs(t, "exec", "-T", svc, ...a.command);
  return { name, service: svc, command: a.command, mode: a.mode, interactive: false, args };
}
