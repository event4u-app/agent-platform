/**
 * The window's one way to the product: `agent-environment <args> --json`
 * through the Rust command `environment_cli`, which runs the program with an
 * argument array (never a shell string), under a timeout, and only when the
 * calling window and the arguments match a shape in
 * src-tauri/cli-allowlist.json. There is no second engine here: every state
 * the window shows is what the CLI printed, and every change is a CLI call.
 */
import { invoke } from "@tauri-apps/api/core";
import {
  collisionReadingOf,
  defaultMachineOf,
  errorOf,
  LOCAL_MACHINE,
  parseAllStatus,
  parseMachines,
  parseSettings,
  type AddMachineRequest,
  type ClockSource,
  type CollisionReading,
  type EnvironmentRecord,
  type EnvironmentSettings,
  type MachineReading,
  type MachineRecord,
  type SettingKey,
} from "@event4u/environment-ui";

export interface CliOut {
  code: number;
  stdout: string;
  stderr: string;
}

/** How far one Extend moves a running deadline. */
export const EXTEND_BY = "1h";

/** The argument lists the window may send. Each matches one shape of
 *  src-tauri/cli-allowlist.json (src/cli-allowlist.test.ts holds the two together). */
/**
 * The argument lists the window may send. Each matches one shape of src-tauri/cli-allowlist.json
 * (src/cli-allowlist.test.ts holds the two together). Every act on an environment names its machine
 * — `local` for this one — so the setting machine.default never redirects a window's act
 * (road-to-environments-wherever-they-run 3.1, 3.2).
 */
export const ARGS = {
  /** Every machine's environments, each with its machine (wherever-they-run 1.4). */
  status: (): string[] => ["status", "--all-machines", "--json"],
  whoami: (): string[] => ["whoami", "--json"],
  plan: (manifest: string, tree: string, machine: string = LOCAL_MACHINE): string[] => ["plan", "--manifest", manifest, "--tree", tree, "--machine", machine, "--json"],
  up: (manifest: string, tree: string, forValue: string, machine: string = LOCAL_MACHINE): string[] => ["up", "--manifest", manifest, "--tree", tree, "--for", forValue, "--detach", "--machine", machine, "--json"],
  start: (id: string, machine: string = LOCAL_MACHINE): string[] => ["start", id, "--detach", "--machine", machine, "--json"],
  stop: (id: string, machine: string = LOCAL_MACHINE): string[] => ["stop", id, "--machine", machine, "--json"],
  /** `lifetime <env> --extend <duration>`: moves the running deadline (an hour, as the warning suggests). */
  extend: (id: string, by: string = EXTEND_BY, machine: string = LOCAL_MACHINE): string[] => ["lifetime", id, "--extend", by, "--machine", machine, "--json"],
  /** The named actions of an environment and its address (untouched 3.1); reads only. */
  actions: (id: string, machine: string = LOCAL_MACHINE): string[] => ["actions", id, "--machine", machine, "--json"],
  /** One named action in its containers; never shell, which needs a terminal (the CLI refuses it with --json too). */
  run: (id: string, action: string, machine: string = LOCAL_MACHINE): string[] => ["run", id, action, "--machine", machine, "--json"],
  /** The collision check (untouched 3.3); doctor always reads this machine. The manifest decides whether the check is on. */
  collisions: (manifest?: string): string[] => (manifest ? ["doctor", "--collisions", "--manifest", manifest, "--json"] : ["doctor", "--collisions", "--json"]),
  /** Recreates one part of a running environment (`repair <env> <service>`), for a link that did not answer. */
  repair: (id: string, service: string, machine: string = LOCAL_MACHINE): string[] => ["repair", id, service, "--machine", machine, "--json"],
  settings: (): string[] => ["settings", "--json"],
  /** The CLI's keys are `clock.<name>` (contract § Settings). */
  setSetting: (key: SettingKey, value: string): string[] => ["settings", "set", `clock.${key}`, value, "--json"],
  setDefaultMachine: (machine: string): string[] => ["settings", "set", "machine.default", machine, "--json"],
  machines: (reach = false): string[] => ["machine", "list", ...(reach ? ["--reach"] : []), "--json"],
  addMachine: (r: AddMachineRequest): string[] =>
    r.kind === "ssh"
      ? ["machine", "add", r.name, "--ssh", r.ssh, "--tier", r.tier, "--json"]
      : ["machine", "add", r.name, "--on", r.on, "--simulated", "--tier", r.tier, ...(r.memory ? ["--memory", r.memory] : []), ...(r.cpus ? ["--cpus", r.cpus] : []), "--json"],
  installMachine: (name: string): string[] => ["machine", "install", name, "--json"],
  /** Never with --data: deleting environments' data is a person's act at a terminal. */
  uninstallMachine: (name: string): string[] => ["machine", "uninstall", name, "--json"],
  removeMachine: (name: string): string[] => ["machine", "remove", name, "--json"],
};

export class CliError extends Error {
  constructor(
    message: string,
    readonly exit: number,
  ) {
    super(message);
  }
}

export async function runCli(args: string[]): Promise<string> {
  const out = await invoke<CliOut>("environment_cli", { args });
  if (out.code !== 0) {
    const first = out.stdout.split("\n").find((l) => l.trim().startsWith("{"));
    throw new CliError(errorOf(out.stdout) ?? (first ? errorOf(first) : null) ?? (out.stderr.trim() || `agent-environment ${args[0]} exited ${out.code}`), out.code);
  }
  return out.stdout;
}

/** Whether the CLI counts this window's process as a person (contract § Who may open). */
export async function whoami(): Promise<boolean> {
  const o = JSON.parse(await runCli(ARGS.whoami())) as { caller?: unknown };
  return o.caller === "person";
}

export async function listEnvironments(): Promise<EnvironmentRecord[]> {
  return (await readAll()).environments;
}

/** Every machine's environments and which machines answered (`status --all-machines`). */
export async function readAll(): Promise<{ environments: EnvironmentRecord[]; machines: MachineReading[] }> {
  return parseAllStatus(await runCli(ARGS.status()));
}

export async function listMachines(reach = false): Promise<MachineRecord[]> {
  return parseMachines(await runCli(ARGS.machines(reach)));
}

export async function defaultMachine(): Promise<string> {
  return defaultMachineOf(await runCli(ARGS.settings()));
}

export async function setDefaultMachine(machine: string): Promise<void> {
  await runCli(ARGS.setDefaultMachine(machine));
}

export async function addMachine(r: AddMachineRequest): Promise<void> {
  await runCli(ARGS.addMachine(r));
}

export async function installMachine(name: string): Promise<void> {
  await runCli(ARGS.installMachine(name));
}

export async function uninstallMachine(name: string): Promise<void> {
  await runCli(ARGS.uninstallMachine(name));
}

export async function removeMachine(name: string): Promise<void> {
  await runCli(ARGS.removeMachine(name));
}

/** The default lifetime `up` would resolve for this manifest and tree (global → project). */
export async function defaultLifetime(manifest: string, tree: string, machine: string = LOCAL_MACHINE): Promise<{ value: string; source: ClockSource }> {
  const plan = JSON.parse(await runCli(ARGS.plan(manifest, tree, machine))) as { plan?: { clocks?: { lifetime?: { value: string; source: ClockSource } } } };
  return plan.plan?.clocks?.lifetime ?? { value: "8h", source: "built-in" };
}

export async function startNew(manifest: string, tree: string, forValue: string, machine: string = LOCAL_MACHINE): Promise<void> {
  await runCli(ARGS.up(manifest, tree, forValue, machine));
}

export async function startAgain(id: string, machine: string = LOCAL_MACHINE): Promise<void> {
  await runCli(ARGS.start(id, machine));
}

export async function stop(id: string, machine: string = LOCAL_MACHINE): Promise<void> {
  await runCli(ARGS.stop(id, machine));
}

export async function extend(id: string, machine: string = LOCAL_MACHINE): Promise<void> {
  await runCli(ARGS.extend(id, EXTEND_BY, machine));
}

/** One named action as `actions --json` lists it. */
export interface ActionInfo {
  name: string;
  service: string | null;
  command: string[];
  mode: "exec" | "run";
  description: string | null;
  builtIn: boolean;
  interactive: boolean;
}

/** What `run --json` answers: the action's own exit code and its output (foreign text, newest kept). */
export interface ActionResult {
  action: string;
  exit: number;
  output: string;
  truncated: boolean;
}

export async function listActions(id: string, machine: string = LOCAL_MACHINE): Promise<ActionInfo[]> {
  const o = JSON.parse(await runCli(ARGS.actions(id, machine))) as { actions?: ActionInfo[] };
  return Array.isArray(o.actions) ? o.actions : [];
}

/** Runs one action; a non-zero exit is the action's result (its JSON has `exit`), not a failed call. */
export async function runAction(id: string, action: string, machine: string = LOCAL_MACHINE): Promise<ActionResult> {
  const out = await invoke<CliOut>("environment_cli", { args: ARGS.run(id, action, machine) });
  type Answer = { exit?: unknown; output?: { text?: unknown; truncated?: unknown } };
  let o: Answer | null = null;
  try {
    o = JSON.parse(out.stdout) as Answer;
  } catch {
    o = null;
  }
  if (!o || typeof o.exit !== "number") throw new CliError(errorOf(out.stdout) ?? (out.stderr.trim() || `agent-environment run exited ${out.code}`), out.code);
  return { action, exit: o.exit, output: typeof o.output?.text === "string" ? o.output.text : "", truncated: o.output?.truncated === true };
}

/** A record's manifest the allowlist's MANIFEST class takes (a full path to a .yml); otherwise doctor reads without one. */
const MANIFEST_PATH = /^(?:\/|[A-Za-z]:[\\/])[^\x00-\x1f\x7f]{0,1000}\.ya?ml$/;

/**
 * The collision check for one environment. Doctor exits 1 when it has a finding, which is a reading, so this calls
 * the Rust command itself rather than runCli; any other exit, an answer that is not JSON, or a refused call is a
 * reading it could not make, never a clean one.
 */
export async function readCollisions(env: EnvironmentRecord): Promise<CollisionReading> {
  try {
    const out = await invoke<CliOut>("environment_cli", { args: ARGS.collisions(MANIFEST_PATH.test(env.manifest) ? env.manifest : undefined) });
    if (out.code !== 0 && out.code !== 1) return { kind: "failed" };
    return collisionReadingOf(JSON.parse(out.stdout), env.id);
  } catch {
    return { kind: "failed" };
  }
}

export async function repair(id: string, service: string, machine: string = LOCAL_MACHINE): Promise<void> {
  await runCli(ARGS.repair(id, service, machine));
}

export async function readSettings(): Promise<EnvironmentSettings> {
  return parseSettings(await runCli(ARGS.settings()));
}

export async function writeSettings(changed: Partial<Record<SettingKey, string>>): Promise<void> {
  for (const [k, v] of Object.entries(changed) as [SettingKey, string][]) await runCli(ARGS.setSetting(k, v));
}

/** Opens a loopback address in the browser (src-tauri checks the address). */
export async function openAddress(url: string): Promise<void> {
  await invoke("open_address", { url });
}

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

export async function showWindow(): Promise<void> {
  await invoke("show_window");
}

export async function quitApp(): Promise<void> {
  await invoke("quit");
}
