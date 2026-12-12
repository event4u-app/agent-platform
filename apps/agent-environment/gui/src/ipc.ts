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
  errorOf,
  parseSettings,
  parseStatus,
  type ClockSource,
  type EnvironmentRecord,
  type EnvironmentSettings,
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
export const ARGS = {
  status: (): string[] => ["status", "--json"],
  whoami: (): string[] => ["whoami", "--json"],
  plan: (manifest: string, tree: string): string[] => ["plan", "--manifest", manifest, "--tree", tree, "--json"],
  up: (manifest: string, tree: string, forValue: string): string[] => ["up", "--manifest", manifest, "--tree", tree, "--for", forValue, "--detach", "--json"],
  start: (id: string): string[] => ["start", id, "--detach", "--json"],
  stop: (id: string): string[] => ["stop", id, "--json"],
  /** `lifetime <env> --extend <duration>`: moves the running deadline (an hour, as the warning suggests). */
  extend: (id: string, by: string = EXTEND_BY): string[] => ["lifetime", id, "--extend", by, "--json"],
  settings: (): string[] => ["settings", "--json"],
  /** The CLI's keys are `clock.<name>` (contract § Settings). */
  setSetting: (key: SettingKey, value: string): string[] => ["settings", "set", `clock.${key}`, value, "--json"],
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
  return parseStatus(await runCli(ARGS.status()));
}

/** The default lifetime `up` would resolve for this manifest and tree (global → project). */
export async function defaultLifetime(manifest: string, tree: string): Promise<{ value: string; source: ClockSource }> {
  const plan = JSON.parse(await runCli(ARGS.plan(manifest, tree))) as { plan?: { clocks?: { lifetime?: { value: string; source: ClockSource } } } };
  return plan.plan?.clocks?.lifetime ?? { value: "8h", source: "built-in" };
}

export async function startNew(manifest: string, tree: string, forValue: string): Promise<void> {
  await runCli(ARGS.up(manifest, tree, forValue));
}

export async function startAgain(id: string): Promise<void> {
  await runCli(ARGS.start(id));
}

export async function stop(id: string): Promise<void> {
  await runCli(ARGS.stop(id));
}

export async function extend(id: string): Promise<void> {
  await runCli(ARGS.extend(id));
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
