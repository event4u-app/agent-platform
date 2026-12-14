// `machine …` (add, list, install, connect, uninstall, remove), the host's `__ship`, and the
// `--machine <name>` forward every other command takes (roadmap road-to-an-environment-on-another-machine).
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";

import { requirePerson } from "../caller.js";
import { EXIT, failed, refused, usage } from "../errors.js";
import { firstLine, runGit } from "../git.js";
import { findManifest } from "../manifest.js";
import {
  BOOTSTRAP_SH,
  changeMachines,
  checkAlias,
  checkMachineName,
  checkTier,
  checkSimLimit,
  SIM_CREATE_SH,
  SIM_DESTROY_SH,
  SIM_DOCKERFILE,
  simNames,
  simTransport,
  FORWARDED_AGENT,
  getMachine,
  type Installed,
  keyValues,
  type Machine,
  mustBeInstalled,
  NODE_SHA256,
  NODE_VERSION,
  onMachine,
  PACKAGE_SH,
  readMachines,
  realSsh,
  remoteCommand,
  type SshTransport,
  unreachable,
  UNINSTALL_SH,
} from "../machine.js";
import { checkoutOnHost, type CheckoutInput, onHost, planShip, prepareOnHost, type PrepareInput, refFor, snapshot, storeKey } from "../ship.js";
import { splitTreeFlags } from "../trees.js";
import { resolveTarget } from "../environment.js";
import { CONTRACT, CONTRACTS_READ, type Ctx } from "./context.js";

/** How the laptop reaches `m`: its own SSH, or for a simulated machine its real machine's SSH and `docker exec`. */
const transport = (c: Ctx, m?: Machine): SshTransport => {
  const base = c.deps.ssh ?? realSsh;
  if (!m?.simulated) return base;
  const inst = m.installed;
  return simTransport(base, m.ssh, m.simulated, () => (inst ? `${inst.runtime}/node/bin/node` : null));
};

/** The commands `--machine` forwards. `share` goes only to an `own-site` machine (SHARE_TIERS). */
export const FORWARDED = new Set(["plan", "up", "start", "stop", "remove", "status", "url", "logs", "lifetime", "settings", "doctor", "sweep", "unshare", "switch", "reset", "caches", "whoami", "home", "actions", "run"]);
/**
 * The tiers whose network a share may bind (roadmap road-to-environments-wherever-they-run 1.2): an
 * own server in the company network has the laptop's audience. An own server elsewhere and a rented
 * one stand on the internet: reach them with `machine connect`.
 */
export const SHARE_TIERS: ReadonlySet<string> = new Set(["own-site"]);
/**
 * A host's memory in kB for `machine list --reach`: its MemTotal, or its cgroup's memory.max when that
 * is smaller — a simulated machine started with --memory reads its limit, not its real machine's memory.
 */
const REACH_MEMORY_SH = `t=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || true)
m=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || true)
case "$m" in ""|max|*[!0-9]*) echo "$t" ;; *) k=$((m / 1024)); if [ -z "$t" ] || [ "$k" -lt "$t" ]; then echo "$k"; else echo "$t"; fi ;; esac`;

/** How long `machine list --reach` waits for one machine. */
export const REACH_TIMEOUT_MS = 15_000;
/** Forwarded commands that read the project's files: its trees are sent first when the folder has a manifest. */
const SENDS = new Set(["plan", "up", "start", "doctor", "switch"]);
/** Forwarded commands whose environment, when not named, is the one of this folder. */
const NAMES_ENV = new Set(["stop", "remove", "url", "lifetime", "unshare", "logs", "share", "actions", "run"]);

export async function machineCommand(c: Ctx): Promise<number> {
  const sub = c.a.positional[1];
  const name = c.a.positional[2];
  const need = (what: string): string => {
    if (name === undefined) throw usage(`usage: agent-environment machine ${what} <name>`);
    return checkMachineName(name);
  };
  const only = (allowed: string[]): void => {
    for (const k of [...c.a.one.keys(), ...c.a.flags]) if (k !== "json" && !allowed.includes(k)) throw usage(`machine ${sub} takes no --${k}`);
    if (c.a.positional.length > (sub === "connect" ? 4 : 3)) throw usage(`machine ${sub} takes no ${JSON.stringify(c.a.positional.at(-1))}`);
  };
  switch (sub) {
    case "list": {
      only(["reach"]);
      const all = readMachines(c.env);
      if (c.a.flags.has("reach")) {
        const read = await Promise.all(all.map((m) => reach(c, m)));
        const rows = all.map((m, i) => ({ ...m, ...read[i] }));
        return c.emit({ machines: rows }, rows.length ? rows.map((m) => `${m.name.padEnd(16)} ${m.tier.padEnd(10)} ${m.reachable ? `reachable${m.memoryMiB !== null ? `, ${m.memoryMiB} MiB` : ""}` : `not reachable${m.reason ? ` (${m.reason})` : ""}`}\n`).join("") : "no machines\n");
      }
      return c.emit({ machines: all }, all.length ? all.map((m) => `${m.name.padEnd(16)} ${m.tier.padEnd(10)} ${m.simulated ? `simulated on ${m.simulated.on.padEnd(7)}` : `ssh ${m.ssh.padEnd(20)}`} ${m.installed ? `Agent Environment ${m.installed.version}, home ${m.installed.home}${m.installed.docker ? "" : " (no access to docker)"}` : "not installed"}\n`).join("") : "no machines; agent-environment machine add <name> --ssh <alias> adds one\n");
    }
    case "add": {
      only(["ssh", "tier", "on", "simulated", "memory", "cpus"]);
      const n = need("add");
      const tier = checkTier(c.a.one.get("tier") ?? "rented");
      if (c.a.flags.has("simulated")) return addSimulated(c, n, tier);
      for (const k of ["on", "memory", "cpus"]) if (c.a.one.has(k)) throw usage(`--${k} belongs to a simulated machine: machine add <name> --on <machine> --simulated`);
      const alias = c.a.one.get("ssh");
      if (!alias) throw usage("machine add needs --ssh <alias>, a Host of your SSH configuration");
      checkAlias(alias);
      requirePerson(c.deps.caller, "adding a machine");
      const m: Machine = { name: n, ssh: alias, added: c.deps.now().toISOString(), tier, installed: null };
      await changeMachines(c.env, c.deps.guard, (list) => {
        if (list.some((x) => x.name === n)) throw refused(`machine ${n} is there already; machine remove ${n} first`);
        return [...list, m];
      });
      return c.emit({ machine: m }, `machine ${n} added (ssh ${alias}, ${tier}); next: agent-environment machine install ${n}\n`);
    }
    case "install":
      only([]);
      return install(c, getMachine(c.env, need("install")));
    case "uninstall":
      only(["data"]);
      return uninstall(c, getMachine(c.env, need("uninstall")));
    case "remove": {
      only(["force"]);
      const n = need("remove");
      requirePerson(c.deps.caller, "removing a machine");
      const m = getMachine(c.env, n);
      guestsOf(c, m, `machine remove ${n}`);
      if (m.simulated && !c.a.flags.has("force")) {
        const left = await transport(c, getMachine(c.env, m.simulated.on)).exec(m.ssh, remoteCommand(["docker", "container", "inspect", m.simulated.container]));
        if (left.code === 0) throw refused(`machine ${n}'s container ${m.simulated.container} still runs on machine ${m.simulated.on}; machine uninstall ${n} --data removes it, --force forgets the machine and leaves the container there`);
      }
      if (m.installed && !c.a.flags.has("force")) throw refused(`machine ${n} still has Agent Environment (home ${m.installed.home}); agent-environment machine uninstall ${n} removes it there, --force forgets the machine and leaves the host as it is`);
      await changeMachines(c.env, c.deps.guard, (list) => list.filter((x) => x.name !== n));
      return c.emit({ removed: n, leftOnHost: m.installed ? m.installed.home : null }, `machine ${n} removed from this laptop${m.installed ? `; the host still holds ${m.installed.home} and ${m.installed.runtime}` : ""}\n`);
    }
    case "connect":
      only(["port"]);
      return connect(c, getMachine(c.env, need("connect")), c.a.positional[3]);
    default:
      throw usage(`usage: agent-environment machine <list|add|install|connect|uninstall|remove> …; agent-environment help lists them`);
  }
}

/**
 * One short look at a machine for `machine list --reach`: whether its SSH answers and, on a Linux
 * host, its memory. Read only; a machine that does not answer in time is named, never left out.
 */
async function reach(c: Ctx, m: Machine): Promise<{ reachable: boolean; memoryMiB: number | null; reason: string | null }> {
  let r;
  try {
    r = await transport(c, m).exec(m.ssh, remoteCommand(["sh", "-c", REACH_MEMORY_SH]), { timeoutMs: REACH_TIMEOUT_MS });
  } catch (e) {
    return { reachable: false, memoryMiB: null, reason: (e as Error).message };
  }
  if (r.code !== 0) return { reachable: false, memoryMiB: null, reason: firstLine(r.stderr) || `exit ${r.code}` };
  const kb = Number(r.stdout.trim());
  return { reachable: true, memoryMiB: Number.isFinite(kb) && kb > 0 ? Math.floor(kb / 1024) : null, reason: null };
}

/** One machine's answer in `status --all-machines` (wherever-they-run 1.4). */
export interface MachineReading {
  machine: string;
  tier: string;
  answered: boolean;
  reason: string | null;
}

/**
 * Every installed machine's environments, read at once with a time limit each. A machine that does
 * not answer is named with its reason, never left out, so a window can say what it could not read.
 * Read only: the hosts are asked with --read-only.
 */
export async function readOtherMachines(c: Ctx): Promise<{ environments: Record<string, unknown>[]; warnings: Record<string, unknown>[]; machines: MachineReading[] }> {
  const installed = readMachines(c.env).filter((m) => m.installed);
  const read = await Promise.all(
    installed.map(async (m) => {
      const inst = m.installed as Installed;
      try {
        const r = await transport(c, m).exec(m.ssh, remoteCommand([inst.bin, "status", "--json", "--read-only"]), { timeoutMs: REACH_TIMEOUT_MS });
        if (r.code !== 0) return { m, error: firstLine(r.stderr) || `exit ${r.code}` };
        const o = JSON.parse(r.stdout) as { environments?: Record<string, unknown>[]; warnings?: Record<string, unknown>[] };
        return { m, environments: o.environments ?? [], warnings: o.warnings ?? [] };
      } catch (e) {
        return { m, error: (e as Error).message };
      }
    }),
  );
  const environments: Record<string, unknown>[] = [];
  const warnings: Record<string, unknown>[] = [];
  const machines: MachineReading[] = [];
  for (const x of read) {
    if ("error" in x) {
      machines.push({ machine: x.m.name, tier: x.m.tier, answered: false, reason: x.error ?? null });
      continue;
    }
    machines.push({ machine: x.m.name, tier: x.m.tier, answered: true, reason: null });
    for (const e of x.environments) environments.push({ ...e, machine: x.m.name });
    for (const w of x.warnings) warnings.push({ ...w, machine: x.m.name });
  }
  return { environments, warnings, machines };
}

/**
 * `machine add <name> --on <machine> --simulated [--memory 4g] [--cpus 2]` (2.1, 2.2): a privileged
 * container with its own engine on a real machine, then a machine like any other. A person's act:
 * the container holds the host's root.
 */
async function addSimulated(c: Ctx, n: string, tier: Machine["tier"]): Promise<number> {
  if (c.a.one.has("ssh")) throw usage("a simulated machine is reached through its real machine: --on <machine>, not --ssh");
  const onName = c.a.one.get("on");
  if (!onName) throw usage("machine add --simulated needs --on <machine>, a machine of machine list");
  const memory = c.a.one.has("memory") ? checkSimLimit("memory", c.a.one.get("memory") as string) : null;
  const cpus = c.a.one.has("cpus") ? checkSimLimit("cpus", c.a.one.get("cpus") as string) : null;
  const host = getMachine(c.env, checkMachineName(onName));
  if (host.simulated) throw refused(`machine ${host.name} is simulated itself; a simulated machine runs on a real one`);
  requirePerson(c.deps.caller, `adding a simulated machine (a privileged container on machine ${host.name}, which holds its root)`);
  if (readMachines(c.env).some((x) => x.name === n)) throw refused(`machine ${n} is there already; machine remove ${n} first`);
  await onMachine(transport(c, host), host, remoteCommand(["sh", "-c", SIM_CREATE_SH, "sh", n, memory ?? "-", cpus ?? "-"]), "creating the simulated machine", { input: SIM_DOCKERFILE, timeoutMs: 900_000 });
  const m: Machine = { name: n, ssh: host.ssh, added: c.deps.now().toISOString(), tier, installed: null, simulated: { on: host.name, ...simNames(n), memory, cpus } };
  await changeMachines(c.env, c.deps.guard, (list) => {
    if (list.some((x) => x.name === n)) throw refused(`machine ${n} is there already; machine remove ${n} first`);
    return [...list, m];
  });
  return c.emit({ machine: m }, `machine ${n} added: simulated on ${host.name} (${m.simulated?.container}${memory ? `, memory ${memory}` : ""}${cpus ? `, ${cpus} CPUs` : ""}, ${tier}); next: agent-environment machine install ${n}\n`);
}

/** The package this process runs from, as a gzip tar of what npm would ship (package.json, store-manifest.json, dist). */
function packageTar(pkgDir: string): Buffer {
  const r = spawnSync("tar", ["--format", "ustar", "-czf", "-", "-C", pkgDir, "package.json", "store-manifest.json", "dist"], { env: { ...process.env, COPYFILE_DISABLE: "1" }, maxBuffer: 256 << 20, windowsHide: true });
  if (r.error || r.status !== 0) throw failed(`the package could not be packed: ${r.error?.message ?? String(r.stderr)}`);
  return r.stdout;
}

async function install(c: Ctx, m: Machine): Promise<number> {
  requirePerson(c.deps.caller, "installing Agent Environment on a machine");
  const pkgDir = c.deps.packageDir?.() ?? null;
  if (!pkgDir || !fs.existsSync(path.join(pkgDir, "dist", "index.js"))) throw failed("this copy of Agent Environment has no built package (dist/) to send");
  const t = transport(c, m);
  const say = (s: string): void => {
    if (!c.json) c.io.out(s);
  };
  say(`machine ${m.name}: Node.js ${NODE_VERSION} …\n`);
  const facts = keyValues(await onMachine(t, m, remoteCommand(["sh", "-s", "--", NODE_VERSION, NODE_SHA256.x64 as string, NODE_SHA256.arm64 as string]), "preparing Node.js", { input: BOOTSTRAP_SH, timeoutMs: 600_000 }));
  say(`machine ${m.name}: the package …\n`);
  const out = await onMachine(t, m, remoteCommand(["sh", "-c", PACKAGE_SH]), "installing the package", { input: packageTar(pkgDir), timeoutMs: 600_000 });
  const nl = out.indexOf("\n");
  const bin = keyValues(out.slice(0, nl)).bin;
  let version = "";
  try {
    const v = JSON.parse(out.slice(nl + 1)) as { contract?: number; version?: string };
    if (!CONTRACTS_READ.includes(v.contract as number)) throw new Error("contract");
    version = String(v.version);
  } catch {
    throw failed(`machine ${m.name} installed something that does not answer the contract: ${firstLine(out)}`);
  }
  if (!bin || !facts.home || !facts.runtime || !facts.user) throw failed(`machine ${m.name} did not say where it installed`);
  const installed: Installed = { at: c.deps.now().toISOString(), version, user: facts.user, home: facts.home, runtime: facts.runtime, bin, arch: facts.arch ?? "", docker: facts.docker === "yes" };
  await changeMachines(c.env, c.deps.guard, (list) => list.map((x) => (x.name === m.name ? { ...x, installed } : x)));
  const dockerHint = installed.docker ? "" : `\nthe account ${installed.user} cannot reach the container engine there; once, on the host: sudo usermod -aG docker ${installed.user} (then log in again)`;
  return c.emit({ machine: m.name, installed }, `machine ${m.name}: Agent Environment ${version} in ${installed.runtime}, home ${installed.home}; its sweep runs every minute from the account's crontab${dockerHint}\n`);
}

/** The simulated machines that run on `m`: they go first, or their privileged containers are left behind. */
function guestsOf(c: Ctx, m: Machine, what: string): void {
  const guests = readMachines(c.env).filter((x) => x.simulated?.on === m.name).map((x) => x.name);
  if (guests.length) throw refused(`machine ${m.name} still carries the simulated machine${guests.length === 1 ? "" : "s"} ${guests.join(", ")}; machine uninstall ${guests[0]} --data first, then ${what}`, { simulated: guests });
}

async function uninstall(c: Ctx, m: Machine): Promise<number> {
  requirePerson(c.deps.caller, "removing Agent Environment from a machine");
  guestsOf(c, m, `machine uninstall ${m.name}`);
  const t = transport(c, m);
  const inst = m.installed;
  let ids: string[] = [];
  if (inst) {
    const status = await t.exec(m.ssh, remoteCommand([inst.bin, "status", "--json", "--read-only"]));
    if (status.code === 255) throw unreachable(m, status.stderr);
    // An inventory that cannot be read is not an empty one: removing the home would lose what manages the rest.
    if (status.code === 127) ids = [];
    else if (status.code !== 0) throw failed(`machine ${m.name} could not list its environments (exit ${status.code}: ${firstLine(status.stderr)}); nothing removed`);
    else ids = ((JSON.parse(status.stdout) as { environments?: { id: string }[] }).environments ?? []).map((e) => e.id);
  }
  if (ids.length && !c.a.flags.has("data")) throw refused(`machine ${m.name} still holds ${ids.join(", ")}; machine uninstall ${m.name} --data removes them with their data first`, { environments: ids });
  for (const id of ids) await onMachine(t, m, remoteCommand([(inst as Installed).bin, "remove", id, "--data", "--json"]), `removing ${id}`, { timeoutMs: 600_000 });
  // Without a working runtime (a first install that stopped half way) the script removes only a home with no environment in it.
  await onMachine(t, m, remoteCommand(["sh", "-s", "--", inst ? "checked" : "require-empty"]), "removing Agent Environment", { input: UNINSTALL_SH });
  let destroyed: string | null = null;
  if (m.simulated) {
    // Its container, network and engine volume on the real machine: nothing of it is left there (2.3).
    const host = getMachine(c.env, m.simulated.on);
    await onMachine(transport(c, host), host, remoteCommand(["sh", "-c", SIM_DESTROY_SH, "sh", m.name]), "removing the simulated machine");
    destroyed = m.simulated.container;
  }
  await changeMachines(c.env, c.deps.guard, (list) => list.map((x) => (x.name === m.name ? { ...x, installed: null } : x)));
  return c.emit({ machine: m.name, removed: ids, ...(destroyed ? { destroyed } : {}) }, `machine ${m.name}: ${ids.length ? `removed ${ids.join(", ")} with their data, then ` : ""}removed its runtime, its home and its sweep line${destroyed ? `; its container ${destroyed}, network and volume are gone from machine ${m.simulated?.on}` : ""}\n`);
}

const freePort = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });

async function connect(c: Ctx, m: Machine, given: string | undefined): Promise<number> {
  const inst = mustBeInstalled(m);
  const t = transport(c, m);
  const out = await onMachine(t, m, remoteCommand([inst.bin, "status", "--json", "--read-only"]), "reading its environments");
  const envs = ((JSON.parse(out) as { environments?: { id: string; state: string; url: string }[] }).environments ?? []).filter((e) => (given ? e.id === given : e.state !== "parked" && e.state !== "stopped"));
  if (given && !envs.length) throw failed(`machine ${m.name} has no environment ${given}`);
  if (envs.length !== 1) throw usage(envs.length ? `machine ${m.name} runs ${envs.map((e) => e.id).join(", ")}; name one: machine connect ${m.name} <env>` : `machine ${m.name} runs no environment`);
  const e = envs[0] as { id: string; url: string };
  const remotePort = Number(new URL(e.url).port);
  const portFlag = c.a.one.get("port");
  let local = portFlag ? Number(portFlag) : remotePort;
  if (!Number.isInteger(local) || local < 1024 || local > 65535) throw usage("--port takes a number from 1024 to 65535");
  if (!(await freePort(local))) {
    if (portFlag) throw refused(`127.0.0.1:${local} is in use on this machine`);
    local = await new Promise<number>((resolve) => {
      const s = net.createServer();
      s.listen(0, "127.0.0.1", () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
    c.io.err(`agent-environment: 127.0.0.1:${remotePort} is in use here, so ${e.id} is reached on ${local}; addresses the application builds from its own URL point at ${remotePort}\n`);
  }
  const url = `http://127.0.0.1:${local}/`;
  if (c.json) c.io.out(`${JSON.stringify({ contract: CONTRACT, event: "connected", machine: m.name, env: e.id, url, remote: e.url })}\n`);
  else c.io.out(`${e.id} on machine ${m.name} at ${url} (Ctrl-C ends the connection; the environment keeps running)\n`);
  const code = await t.forward(m.ssh, local, remotePort, (s) => c.io.err(s));
  return code === 0 || code === 130 ? EXIT.ok : EXIT.failed;
}

/** The host's half of sending trees: `__ship prepare|checkout`, the input as JSON on standard input. */
export async function shipCommand(c: Ctx, readInput: () => string = () => fs.readFileSync(0, "utf8")): Promise<number> {
  const phase = c.a.positional[1];
  const input = JSON.parse(readInput()) as unknown;
  if (phase === "prepare") return c.emit(prepareOnHost(c.env, input as PrepareInput), "");
  if (phase === "checkout") return c.emit(await checkoutOnHost(c.env, input as CheckoutInput), "");
  throw usage("__ship prepare|checkout");
}

/** `--machine <name>`: the same command on that machine, after its trees were sent when it reads them. */
export async function forwardCommand(c: Ctx, command: string, argv: readonly string[]): Promise<number> {
  const m = getMachine(c.env, checkMachineName(c.a.one.get("machine") as string));
  if (command === "share") {
    if (!SHARE_TIERS.has(m.tier)) throw refused(`share does not run on machine ${m.name}: it is ${m.tier}, so its network is the internet. Reach the environment with agent-environment machine connect ${m.name} <env>`, { tier: m.tier });
    // A window's confirmation is a proof file on this laptop; the host cannot read it.
    if (c.a.flags.has("from-window")) throw refused(`a window's share confirms on this laptop; share on machine ${m.name} at a terminal: agent-environment share <env> --machine ${m.name}`);
  } else if (!FORWARDED.has(command)) throw usage(`${command} takes no --machine`);
  // The forward carries output, not a terminal: an interactive action runs on the machine itself.
  if (command === "run" && c.a.positional.some((p, i) => i > 0 && p === "shell")) throw refused(`a shell needs a terminal, which --machine does not carry; open a terminal on machine ${m.name} and run agent-environment run <env> shell there`);
  const inst = mustBeInstalled(m);
  const t = transport(c, m);
  const rest = dropMachine(argv);
  const vars: Record<string, string> = c.deps.caller.person ? {} : { [FORWARDED_AGENT]: "1" };
  let cwd: string | undefined;
  let args = rest;
  const explicitEnv = command === "logs" ? c.a.positional.length >= 3 : command === "run" ? (c.a.positional[1] ?? "").includes(".") : c.a.positional.length >= 2;
  const manifestFile = c.a.one.get("manifest");
  let hasManifest = false;
  try {
    hasManifest = fs.existsSync(findManifest(c.deps.cwd, manifestFile, c.env));
  } catch {
    hasManifest = false;
  }
  if (SENDS.has(command) && hasManifest && !(explicitEnv && (command === "up" || command === "start") && !manifestFile)) {
    if (c.a.flags.has("read-only")) throw refused(`${command} --read-only changes nothing, but --machine sends the trees there first; run it with --read-only on this machine, or without it on ${m.name}`);
    const sent = await send(c, m, inst, vars);
    cwd = sent.cwd;
    args = sent.args(rest);
  } else if (NAMES_ENV.has(command) && !explicitEnv && hasManifest) {
    const tf = splitTreeFlags(c.a.many.get("tree") ?? []);
    const target = resolveTarget(c.deps, { manifest: manifestFile, tree: tf.name, treeDirs: tf.dirs });
    args = [command, target.id, ...withoutTarget(rest.slice(1))];
  }
  const r = await t.exec(m.ssh, remoteCommand([inst.bin, ...args], { cwd, vars }), { onOut: (s) => c.io.out(s), onErr: (s) => c.io.err(s), timeoutMs: 3_600_000 });
  if (r.code === 255) throw unreachable(m, r.stderr);
  if (r.code === 127) throw failed(`machine ${m.name} has no ${inst.bin} any more; a person runs agent-environment machine install ${m.name}`);
  if (!c.json && r.code === 0 && ["up", "start", "url"].includes(command)) c.io.err(`agent-environment: this runs on machine ${m.name}; reach it with agent-environment machine connect ${m.name}\n`);
  return r.code;
}

function dropMachine(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--machine") {
      i++;
      continue;
    }
    if (a.startsWith("--machine=")) continue;
    out.push(a);
  }
  return out;
}

/** The arguments without --manifest and --tree, which the laptop already turned into an environment id. */
function withoutTarget(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--manifest" || a === "--tree") {
      i++;
      continue;
    }
    if (a.startsWith("--manifest=") || a.startsWith("--tree=")) continue;
    out.push(a);
  }
  return out;
}

/** Sends the trees this folder's environment reads; answers the host's folder and how to rewrite the arguments. */
async function send(c: Ctx, m: Machine, inst: Installed, vars: Readonly<Record<string, string>>): Promise<{ cwd: string; args: (argv: readonly string[]) => string[] }> {
  const t = transport(c, m);
  const tf = splitTreeFlags(c.a.many.get("tree") ?? []);
  const target = resolveTarget(c.deps, { manifest: c.a.one.get("manifest"), tree: tf.name, treeDirs: tf.dirs });
  const plan = planShip(target.manifest, target.tree, target.treeDirs, c.deps.cwd, c.env);
  const project = target.manifest.project;
  const stores = [...new Set(plan.trees.map((x) => storeKey(x.store)))];
  const prep = JSON.parse(await onMachine(t, m, remoteCommand([inst.bin, "__ship", "prepare", "--json"], { vars }), "preparing its stores", { input: JSON.stringify({ project, stores } satisfies PrepareInput) })) as { root: string; stores: Record<string, string> };
  const trees: CheckoutInput["trees"] = [];
  const left: string[] = [];
  for (const tree of plan.trees) {
    const snap = snapshot(tree.dir, c.env);
    left.push(...snap.left.map((f) => path.join(tree.dir, f)));
    const key = storeKey(tree.store);
    const dest = prep.stores[key];
    if (!dest) throw failed(`machine ${m.name} prepared no store for ${tree.rel}`);
    // The URL maps to itself, so no url.*.insteadOf or pushInsteadOf of the person's Git configuration sends it elsewhere.
    const url = t.gitUrl(m.ssh, dest);
    // A simulated machine's URL is an ext:: command line: Git's config keys take no spaces, and no insteadOf of the
    // person's names that exact command, so only an ssh URL carries the guard.
    const guard = /\s/.test(url) ? [] : ["-c", `url.${url}.insteadOf=${url}`, "-c", `url.${url}.pushInsteadOf=${url}`];
    const push = runGit([...guard, "push", "--force", "--quiet", url, `${snap.commit}:${refFor(tree.rel)}`], { cwd: tree.dir, env: { ...c.env, ...t.gitEnv() }, ...(url.startsWith("ext::") ? { alsoProtocol: "ext" as const } : {}) });
    if (push.status !== 0) throw failed(`sending ${tree.rel} to machine ${m.name}: ${firstLine(push.stderr)}`);
    trees.push({ rel: tree.rel, store: key, commit: snap.commit });
  }
  const input: CheckoutInput = { project, trees, secrets: plan.secrets, ...(plan.profile ? { profile: plan.profile } : {}) };
  const done = JSON.parse(await onMachine(t, m, remoteCommand([inst.bin, "__ship", "checkout", "--json"], { vars }), "checking out the trees", { input: JSON.stringify(input) })) as { root: string; manifest?: string };
  const root = done.root;
  // A profile outside Git lies beside the trees there (4.2); a host that wrote none is an older one.
  if (plan.profile && typeof done.manifest !== "string") throw failed(`machine ${m.name} did not write the profile; agent-environment machine install ${m.name} brings it to this version`);
  const manifestThere = plan.profile ? (done.manifest as string) : path.posix.join(root, plan.manifest);
  const sentKeys = plan.secrets.reduce((n, s) => n + Object.keys(s.values).length, 0);
  if (!c.json) c.io.err(`agent-environment: sent ${plan.trees.length} tree${plan.trees.length === 1 ? "" : "s"} of ${project} to machine ${m.name}${sentKeys ? ` and ${sentKeys} named secret key${sentKeys === 1 ? "" : "s"}` : ""}\n`);
  for (const f of left) c.io.err(`agent-environment: ${f} stays on this laptop (an untracked .env never travels whole; the keys the manifest names go separately)\n`);
  const cwd = onHost(plan, root, c.deps.cwd) ?? onHost(plan, root, target.manifest.dir) ?? root;
  const map = (local: string): string => {
    const there = onHost(plan, root, path.resolve(c.deps.cwd, local));
    if (!there) throw refused(`${local} is outside the trees sent to machine ${m.name}`);
    return there;
  };
  return {
    cwd,
    args(argv) {
      const out: string[] = [];
      let named = false;
      for (let i = 0; i < argv.length; i++) {
        const a = argv[i] as string;
        const value = (flag: string): string | null => (a === flag ? ((i += 1), (argv[i] as string)) : a.startsWith(`${flag}=`) ? a.slice(flag.length + 1) : null);
        const mf = value("--manifest");
        if (mf !== null) continue;
        const tr = value("--tree");
        if (tr !== null) {
          const eq = tr.indexOf("=");
          if (eq > 0) out.push(`--tree=${tr.slice(0, eq)}=${map(tr.slice(eq + 1))}`);
          else {
            named = true;
            out.push(`--tree=${tr}`);
          }
          continue;
        }
        out.push(a);
      }
      out.push(`--manifest=${manifestThere}`);
      if (!named) out.push(`--tree=${target.tree}`);
      return out;
    },
  };
}

