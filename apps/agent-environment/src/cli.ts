// The command line: argument checks, sweep before every command, dispatch,
// human text and the `--json` contract (every JSON answer carries "contract": 1).
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { type Args, checkCommand, parseArgs } from "./args.js";
import { callerFrom, lazyCaller, readAncestry, requirePerson } from "./caller.js";
import { doctorCommand } from "./commands/doctor.js";
import { initCommand } from "./commands/init.js";
import { lifetimeCommand } from "./commands/lifetime.js";
import { mcpCommand } from "./commands/mcp.js";
import { settingsCommand } from "./commands/settings.js";
import { superviseCommand } from "./commands/supervise.js";
import { planCommand } from "./commands/plan.js";
import { logsCommand, statusCommand, urlCommand } from "./commands/status.js";
import { removeCommand, stopCommand } from "./commands/stop.js";
import { shareCommand, unshareCommand } from "./commands/share.js";
import { sweepCommand } from "./commands/sweep.js";
import { opWorker, upCommand } from "./commands/up.js";
import { switchCommand } from "./commands/switch.js";
import { resetCommand } from "./commands/reset.js";
import { repairCommand } from "./commands/repair.js";
import { actionsCommand, runCommand } from "./commands/run.js";
import { cachesCommand } from "./commands/caches.js";
import { whoamiCommand } from "./commands/whoami.js";
import { homeCommand } from "./commands/home.js";
import { projectCommand, setupCommand } from "./commands/project.js";
import { profileCommand } from "./commands/profile.js";
import { forwardCommand, machineCommand, shipCommand } from "./commands/machine.js";
import { CONTRACT, type Ctx, type Io } from "./commands/context.js";
import { engineFrom } from "./engine.js";
import { recording } from "./in-flight.js";
import type { Deps } from "./environment.js";
import { EnvError, EXIT, refused } from "./errors.js";
import { HELP } from "./help.js";
import { osNotifier } from "./notify.js";
import { fetchProbe } from "./probe.js";
import { hostRunner } from "./share.js";
import { takeConfirmToken } from "./share-confirm.js";
import { readSettings } from "./settings.js";
import { sweep, sweepDue } from "./sweep.js";

export { CONTRACT, type Io };

/** The folder of this package's package.json (it ships store-manifest.json beside it), or null. */
export function packageDir(): string | null {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const p = path.join(dir, "package.json");
    if (fs.existsSync(p) && (JSON.parse(fs.readFileSync(p, "utf8")) as { name?: string }).name === "@event4u/agent-environment") return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function packageVersion(): string {
  const dir = packageDir();
  return dir ? ((JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { version?: string }).version ?? "0.0.0") : "0.0.0";
}

/** The dependencies of a real run: docker, the wall clock, fetch, this process's caller. */
export function realDeps(io: Io): Deps {
  return {
    engine: engineFrom(io.env),
    now: () => new Date(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    http: fetchProbe,
    caller: lazyCaller(() => callerFrom(io.env, readAncestry())),
    cwd: process.cwd(),
    pins: io.env,
    notifier: osNotifier(),
    spawnDetached(args) {
      const child = spawn(process.execPath, [fileURLToPath(new URL("./index.js", import.meta.url)), ...args], { detached: true, stdio: "ignore", env: { ...process.env, ...io.env }, windowsHide: true });
      child.unref();
      return child.pid ?? null;
    },
    host: hostRunner,
    confirm: io.tty ? (q) => askTerminal(q) : undefined,
    packageDir,
  };
}

/** One line from the terminal; the question goes to stderr so --json stdout stays the contract. */
async function askTerminal(question: string): Promise<string | null> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  try {
    return await rl.question(question);
  } catch {
    return null;
  } finally {
    rl.close();
  }
}

// The supervisor sweeps on its own; mcp serve sweeps per acting call, never for a read.
/**
 * The commands a default machine applies to (wherever-they-run 1.3): the ones that act on an
 * environment. Settings, home, whoami, doctor, caches and sweep always read this machine, so the
 * default can be read and changed here and this machine's own sweep keeps its own environments.
 */
const DEFAULTED = new Set(["plan", "up", "start", "stop", "remove", "status", "url", "logs", "lifetime", "switch", "reset", "repair", "unshare", "share", "actions", "run"]);

const NO_SWEEP = new Set(["help", "__op", "__supervise", "mcp", "whoami", "home", "project", "setup", "machine", "__ship", "profile"]);

async function dispatch(command: string, c: Ctx): Promise<number> {
  switch (command) {
    case "init":
      return initCommand(c);
    case "plan":
      return planCommand(c);
    case "up":
      return upCommand(c, "up");
    case "start":
      return upCommand(c, "start");
    case "stop":
      return stopCommand(c);
    case "remove":
      return removeCommand(c);
    case "status":
      return statusCommand(c);
    case "url":
      return urlCommand(c);
    case "logs":
      return logsCommand(c);
    case "actions":
      return actionsCommand(c);
    case "run":
      return runCommand(c);
    case "doctor":
      return doctorCommand(c);
    case "sweep":
      return sweepCommand(c);
    case "share":
      return shareCommand(c);
    case "unshare":
      return unshareCommand(c);
    case "lifetime":
      return lifetimeCommand(c);
    case "settings":
      return settingsCommand(c);
    case "mcp":
      return mcpCommand(c, main, packageVersion());
    case "__supervise":
      return superviseCommand(c);
    case "__op":
      return opWorker(c);
    case "switch":
      return switchCommand(c);
    case "reset":
      return resetCommand(c);
    case "repair":
      return repairCommand(c);
    case "caches":
      return cachesCommand(c);
    case "whoami":
      return whoamiCommand(c);
    case "home":
      return homeCommand(c, packageDir());
    case "project":
      return projectCommand(c);
    case "setup":
      return setupCommand(c);
    case "machine":
      return machineCommand(c);
    case "__ship":
      return shipCommand(c);
    case "profile":
      return profileCommand(c);
    default:
      throw new EnvError(EXIT.usage, `unknown command ${JSON.stringify(command)}`);
  }
}

export async function main(argv: readonly string[], io: Io, deps?: Deps): Promise<number> {
  // Read once and gone at once, whatever the command: nothing this process starts inherits it.
  const confirmToken = takeConfirmToken(io.env);
  let json = argv.includes("--json");
  try {
    const a: Args = parseArgs(argv);
    json = a.flags.has("json");
    if (a.flags.has("version")) {
      io.out(json ? `${JSON.stringify({ contract: CONTRACT, version: packageVersion() }, null, 2)}\n` : `${packageVersion()}\n`);
      return EXIT.ok;
    }
    const command = a.positional[0] ?? "help";
    if (command === "help" || a.flags.has("help")) {
      if (command === "help") checkCommand(command, a);
      io.out(json ? `${JSON.stringify({ contract: CONTRACT, help: HELP }, null, 2)}\n` : HELP);
      return EXIT.ok;
    }
    // --machine <name> (roadmap road-to-an-environment-on-another-machine): the command's own options are checked here, the command runs there.
    const given = command !== "machine" ? a.one.get("machine") : undefined;
    // No --machine: the default machine, for the commands it applies to; `--machine local` is always this one.
    const chosen = given ?? (DEFAULTED.has(command) && !a.flags.has("all-machines") ? readSettings(io.env).machineDefault : undefined);
    const machine = chosen === "local" ? undefined : chosen;
    if (given !== undefined) {
      const own = new Map(a.one);
      own.delete("machine");
      checkCommand(command, { ...a, one: own });
    } else checkCommand(command, a);
    const given0 = deps ?? realDeps(io);
    // Two-environments 1.5: every docker command of this run is recorded while it runs, so one left running when this
    // process is killed is seen by the next act on the same Compose project or database.
    const d = { ...given0, engine: recording(given0.engine, io.env, given0.now, given0.guard) };
    const c: Ctx = {
      a,
      io,
      env: io.env,
      deps: d,
      json,
      ...(confirmToken !== undefined ? { confirmToken } : {}),
      emit(data, human) {
        io.out(json ? `${JSON.stringify({ contract: CONTRACT, ...data }, null, 2)}\n` : human);
        return EXIT.ok;
      },
    };
    // A window's act (8.7): the person and the token are checked before the sweep, so a refused call changes nothing anywhere.
    if (a.flags.has("from-window")) {
      requirePerson(d.caller, command === "lifetime" ? "keeping a share open longer" : "sharing an environment in the network");
      if (confirmToken === undefined || confirmToken === "") throw refused(`the window's confirmation is missing; confirm in the window, or run agent-environment ${command} at a terminal`, { needs: "confirmation" });
    }
    if (machine !== undefined) return await forwardCommand(given === undefined ? { ...c, a: { ...a, one: new Map([...a.one, ["machine", machine]]) } } : c, command, argv);
    // --read-only (roadmap 5.4): a reviewer's read changes nothing, not even what sweep would enforce; nor does a share
    // preview (8.7), nor doctor --collisions, the read a window or Nexus makes for a card (untouched 3.3).
    if (!NO_SWEEP.has(command) && command !== "sweep" && !a.flags.has("read-only") && !a.flags.has("preview") && !a.flags.has("collisions") && sweepDue(io.env, d.now())) {
      const r = await sweep(io.env, d);
      for (const x of r.actions) io.err(`agent-environment: sweep: ${x.env}: ${x.action} — ${x.detail}\n`);
    }
    return await dispatch(command, c);
  } catch (e) {
    const err = e instanceof EnvError ? e : new EnvError(EXIT.failed, (e as Error).message ?? String(e));
    io.err(`agent-environment: ${err.message}\n`);
    if (err.exit === EXIT.usage && /^unknown (command|option)|^usage:/.test(err.message)) io.err(`usage: agent-environment <command> [options]; agent-environment help lists them\n`);
    if (json) io.out(`${JSON.stringify({ contract: CONTRACT, error: { exit: err.exit, message: err.message, ...err.detail } }, null, 2)}\n`);
    return err.exit;
  }
}
