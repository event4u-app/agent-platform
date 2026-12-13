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
import type { Ctx } from "./context.js";

const transport = (c: Ctx): SshTransport => c.deps.ssh ?? realSsh;

/** The commands `--machine` forwards. `share` stays on the laptop: on a rented host its network is the internet. */
export const FORWARDED = new Set(["plan", "up", "start", "stop", "remove", "status", "url", "logs", "lifetime", "settings", "doctor", "sweep", "unshare", "switch", "reset", "caches", "whoami", "home"]);
/** Forwarded commands that read the project's files: its trees are sent first when the folder has a manifest. */
const SENDS = new Set(["plan", "up", "start", "doctor", "switch"]);
/** Forwarded commands whose environment, when not named, is the one of this folder. */
const NAMES_ENV = new Set(["stop", "remove", "url", "lifetime", "unshare", "logs"]);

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
      only([]);
      const all = readMachines(c.env);
      return c.emit({ machines: all }, all.length ? all.map((m) => `${m.name.padEnd(16)} ssh ${m.ssh.padEnd(20)} ${m.installed ? `Agent Environment ${m.installed.version}, home ${m.installed.home}${m.installed.docker ? "" : " (no access to docker)"}` : "not installed"}\n`).join("") : "no machines; agent-environment machine add <name> --ssh <alias> adds one\n");
    }
    case "add": {
      only(["ssh"]);
      const n = need("add");
      const alias = c.a.one.get("ssh");
      if (!alias) throw usage("machine add needs --ssh <alias>, a Host of your SSH configuration");
      checkAlias(alias);
      requirePerson(c.deps.caller, "adding a machine");
      const m: Machine = { name: n, ssh: alias, added: c.deps.now().toISOString(), installed: null };
      await changeMachines(c.env, c.deps.guard, (list) => {
        if (list.some((x) => x.name === n)) throw refused(`machine ${n} is there already; machine remove ${n} first`);
        return [...list, m];
      });
      return c.emit({ machine: m }, `machine ${n} added (ssh ${alias}); next: agent-environment machine install ${n}\n`);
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
  const t = transport(c);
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
    if (v.contract !== 1) throw new Error("contract");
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

async function uninstall(c: Ctx, m: Machine): Promise<number> {
  requirePerson(c.deps.caller, "removing Agent Environment from a machine");
  const t = transport(c);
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
  await changeMachines(c.env, c.deps.guard, (list) => list.map((x) => (x.name === m.name ? { ...x, installed: null } : x)));
  return c.emit({ machine: m.name, removed: ids }, `machine ${m.name}: ${ids.length ? `removed ${ids.join(", ")} with their data, then ` : ""}removed its runtime, its home and its sweep line\n`);
}

const freePort = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });

async function connect(c: Ctx, m: Machine, given: string | undefined): Promise<number> {
  const inst = mustBeInstalled(m);
  const t = transport(c);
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
  if (c.json) c.io.out(`${JSON.stringify({ contract: 1, event: "connected", machine: m.name, env: e.id, url, remote: e.url })}\n`);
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
  if (!FORWARDED.has(command)) {
    if (command === "share") throw refused("share does not run on a machine: on a rented host its network is the internet. Reach the environment with agent-environment machine connect <machine> <env>");
    throw usage(`${command} takes no --machine`);
  }
  const m = getMachine(c.env, checkMachineName(c.a.one.get("machine") as string));
  const inst = mustBeInstalled(m);
  const t = transport(c);
  const rest = dropMachine(argv);
  const vars: Record<string, string> = c.deps.caller.person ? {} : { [FORWARDED_AGENT]: "1" };
  let cwd: string | undefined;
  let args = rest;
  const explicitEnv = command === "logs" ? c.a.positional.length >= 3 : c.a.positional.length >= 2;
  const manifestFile = c.a.one.get("manifest");
  let hasManifest = false;
  try {
    hasManifest = fs.existsSync(findManifest(c.deps.cwd, manifestFile));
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
  const t = transport(c);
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
    const push = runGit(["-c", `url.${url}.insteadOf=${url}`, "-c", `url.${url}.pushInsteadOf=${url}`, "push", "--force", "--quiet", url, `${snap.commit}:${refFor(tree.rel)}`], { cwd: tree.dir, env: { ...c.env, ...t.gitEnv() } });
    if (push.status !== 0) throw failed(`sending ${tree.rel} to machine ${m.name}: ${firstLine(push.stderr)}`);
    trees.push({ rel: tree.rel, store: key, commit: snap.commit });
  }
  const done = JSON.parse(await onMachine(t, m, remoteCommand([inst.bin, "__ship", "checkout", "--json"], { vars }), "checking out the trees", { input: JSON.stringify({ project, trees, secrets: plan.secrets } satisfies CheckoutInput) })) as { root: string };
  const root = done.root;
  const sentKeys = plan.secrets.reduce((n, s) => n + Object.keys(s.values).length, 0);
  if (!c.json) c.io.err(`agent-environment: sent ${plan.trees.length} tree${plan.trees.length === 1 ? "" : "s"} of ${project} to machine ${m.name}${sentKeys ? ` and ${sentKeys} named secret key${sentKeys === 1 ? "" : "s"}` : ""}\n`);
  for (const f of left) c.io.err(`agent-environment: ${f} stays on this laptop (an untracked .env never travels whole; the keys the manifest names go separately)\n`);
  const cwd = onHost(plan, root, c.deps.cwd) ?? (onHost(plan, root, target.manifest.dir) as string);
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
      out.push(`--manifest=${path.posix.join(root, plan.manifest)}`);
      if (!named) out.push(`--tree=${target.tree}`);
      return out;
    },
  };
}

