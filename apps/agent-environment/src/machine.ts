// Another machine (roadmap road-to-an-environment-on-another-machine): a Linux host reached
// over the owner's own SSH, running this same product. The laptop keeps one entry per machine:
// the SSH alias and what `machine install` found there. The credential stays in the owner's SSH
// configuration and agent; nothing of it is stored here.
import { spawn } from "node:child_process";
import * as net from "node:net";

import { EnvError, EXIT, failed, notFound, refused, usage } from "./errors.js";
import type { ExecResult } from "./engine.js";
import type { GuardInput } from "./guard.js";
import { type Env, layout, openHome, readJson, withLock, writeGuarded } from "./home.js";

export const MACHINE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** An SSH configuration alias: it can never start with `-`, so ssh never reads it as an option. */
export const SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;

/** The Node.js the host runs the product with, pinned with its published SHA-256 per architecture. */
export const NODE_VERSION = "v22.18.0";
export const NODE_SHA256: Readonly<Record<string, string>> = {
  x64: "c1bfeecf1d7404fa74728f9db72e697decbd8119ccc6f5a294d795756dfcfca7",
  arm64: "04fca1b9afecf375f26b41d65d52aa1703a621abea5a8948c7d1e351e85edade",
};

/** The marker a call forwarded for an agent carries, so the host's caller check reads an agent (caller.ts). */
export const FORWARDED_AGENT = "AGENT_ENVIRONMENT_FORWARDED_FOR_AGENT";

/** The line the host's crontab carries; its comment names it for the way out. */
export const SWEEP_MARK = "# agent-environment sweep";

export interface Installed {
  at: string;
  version: string;
  user: string;
  /** The host's Agent Environment home. */
  home: string;
  /** Where the host keeps Node.js, the package and the wrapper. */
  runtime: string;
  bin: string;
  arch: string;
  /** Whether the host's account could talk to the container engine at install time. */
  docker: boolean;
}

/**
 * Where a machine stands (roadmap road-to-environments-wherever-they-run 1.1): an own server in
 * the company network, an own server elsewhere, or a rented one. The tier decides who may reach
 * an environment there (1.2); a record without one is `rented`, the rule that exposes least.
 */
export type Tier = "own-site" | "own-remote" | "rented";
export const TIERS: readonly Tier[] = ["own-site", "own-remote", "rented"];
/** The name `--machine` takes for the laptop itself; never a record. */
export const LOCAL = "local";

/**
 * A simulated machine (road-to-environments-wherever-they-run 2.1): a privileged container with its
 * own container engine on a real machine (`on`), reached through that machine's SSH and
 * `docker exec`. It isolates environments from each other, not from the host: see
 * docs/evidence/environment-tiers-reading.md § Simulated machines.
 */
export interface Simulated {
  /** The real machine it runs on. */
  on: string;
  container: string;
  network: string;
  volume: string;
  /** Its limits as given at add (`docker run --memory`, `--cpus`); null when none. */
  memory: string | null;
  cpus: string | null;
}

export interface Machine {
  name: string;
  ssh: string;
  added: string;
  tier: Tier;
  installed: Installed | null;
  simulated?: Simulated;
}

/** The names a simulated machine's parts take on its host; one prefix, so the way out finds them. */
export const simNames = (name: string): Pick<Simulated, "container" | "network" | "volume"> => ({ container: `ae-sim-${name}`, network: `ae-sim-${name}`, volume: `ae-sim-${name}-docker` });

/** `--memory 4g`, `--cpus 2`: the forms docker run takes, checked before anything reaches the host. */
export function checkSimLimit(flag: "memory" | "cpus", v: string): string {
  const ok = flag === "memory" ? /^[1-9]\d{0,5}[mg]$/.test(v) : /^(?:[1-9]\d{0,2}|0\.\d{1,2}|[1-9]\d{0,2}\.\d{1,2})$/.test(v);
  if (!ok) throw usage(flag === "memory" ? "--memory takes a size such as 512m or 4g" : "--cpus takes a number such as 2 or 0.5");
  return v;
}

export function checkTier(v: string): Tier {
  if (!(TIERS as readonly string[]).includes(v)) throw usage(`--tier takes ${TIERS.join(", ")}`);
  return v as Tier;
}

interface MachinesFile {
  schema: 1;
  machines: Machine[];
}

export function checkMachineName(name: string): string {
  if (name === LOCAL) throw usage(`"${LOCAL}" names this machine itself and cannot be a record`);
  if (!MACHINE_NAME.test(name)) throw usage(`${JSON.stringify(name)} is no machine name: lower-case letters, digits and -, at most 40`);
  return name;
}

export function checkAlias(alias: string): string {
  if (!SSH_ALIAS.test(alias)) throw usage(`--ssh ${JSON.stringify(alias)}: an SSH alias is letters, digits, ., _ and - (a Host of your SSH configuration)`);
  return alias;
}

export function readMachines(env: Env): Machine[] {
  const home = openHome(env, false);
  if (!home) return [];
  const f = readJson<MachinesFile>(layout(home).machines);
  // A record written before tiers existed has none: it reads as `rented`, the rule that exposes least.
  return f && Array.isArray(f.machines) ? f.machines.map((m) => ({ ...m, tier: (TIERS as readonly string[]).includes(m.tier) ? m.tier : "rented" })) : [];
}

export function getMachine(env: Env, name: string): Machine {
  const m = readMachines(env).find((x) => x.name === name);
  if (!m) throw notFound(`no machine ${name}; agent-environment machine list lists them, machine add adds one`);
  return m;
}

/** Changes the machines file under its lock; `change` returns the new list. */
export async function changeMachines(env: Env, guard: GuardInput | undefined, change: (list: Machine[]) => Machine[]): Promise<Machine[]> {
  const home = openHome(env) as string;
  const l = layout(home);
  return withLock(`${l.machines}.lock`, { what: "the machines file" }, () => {
    const next = change(readMachines(env));
    writeGuarded("environment.machines", l.machines, `${JSON.stringify({ schema: 1, machines: next } satisfies MachinesFile, null, 2)}\n`, guard);
    return next;
  });
}

/** One POSIX shell word: the host's shell reads it back as exactly `s`. */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The command line the host's shell runs: an optional folder, variables, then the words, each quoted. */
export function remoteCommand(argv: readonly string[], opts: { cwd?: string; vars?: Readonly<Record<string, string>> } = {}): string {
  const parts: string[] = [];
  if (opts.cwd) parts.push(`cd ${shQuote(opts.cwd)} &&`);
  for (const [k, v] of Object.entries(opts.vars ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`no variable name: ${k}`);
    parts.push(`${k}=${shQuote(v)}`);
  }
  parts.push(...argv.map(shQuote));
  return parts.join(" ");
}

export interface SshOptions {
  input?: string | Buffer;
  timeoutMs?: number;
  onOut?: (text: string) => void;
  onErr?: (text: string) => void;
}

/** How the laptop reaches a host. The real one is ssh; a test runs the "host" in a folder of its own. */
export interface SshTransport {
  /** `ssh <alias> <command>`: the command is one string the host's shell reads. */
  exec(alias: string, command: string, opts?: SshOptions): Promise<ExecResult>;
  /** The Git URL a push to `path` on the host goes to. */
  gitUrl(alias: string, path: string): string;
  /** The variables Git's own ssh uses for that push. */
  gitEnv(): Record<string, string>;
  /** A port forward from 127.0.0.1:`local` to the host's 127.0.0.1:`remote`, until the process ends. */
  forward(alias: string, local: number, remote: number, onErr: (text: string) => void): Promise<number>;
}

const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=30"];

/** Copies one TCP connection to a port on the container's loopback, over standard input and output. */
const RELAY_JS = `const s=require("net").connect(+process.argv[1],"127.0.0.1");process.stdin.pipe(s);s.pipe(process.stdout);s.on("error",()=>process.exit(1));s.on("close",()=>process.exit(0))`;

/**
 * How a simulated machine is reached (2.1): every command through `docker exec -i` on its real
 * machine; a Git push through Git's `ext::` transport into the container; `connect` as one relay
 * per connection, since an environment's gateway listens on the container's own loopback.
 */
export function simTransport(base: SshTransport, hostAlias: string, sim: Pick<Simulated, "container">, node: () => string | null): SshTransport {
  const inside = (command: string): string => remoteCommand(["docker", "exec", "-i", sim.container, "sh", "-c", command]);
  return {
    exec: (_alias, command, opts) => base.exec(hostAlias, inside(command), opts),
    // ext:: runs this argv locally; %s is the service (receive-pack). No shell reads it on this side.
    gitUrl: (_alias, p) => `ext::ssh -o BatchMode=yes -o ConnectTimeout=15 -- ${checkAlias(hostAlias)} docker exec -i ${sim.container} git %s ${p}`,
    // runGit adds ext to the allowed protocols for the push to this URL only (git.ts).
    gitEnv: () => base.gitEnv(),
    forward(_alias, local, remote, onErr) {
      if (base !== realSsh) return base.forward(hostAlias, local, remote, onErr);
      const nodeBin = node();
      if (!nodeBin) return Promise.reject(failed(`the simulated machine has no Agent Environment yet; a person runs agent-environment machine install`));
      return new Promise((resolve, reject) => {
        const server = net.createServer((sock) => {
          const child = spawn("ssh", [...SSH_OPTIONS, "--", checkAlias(hostAlias), remoteCommand(["docker", "exec", "-i", sim.container, nodeBin, "-e", RELAY_JS, String(remote)])], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
          sock.pipe(child.stdin);
          child.stdout.pipe(sock);
          child.stderr.on("data", (d: Buffer) => onErr(d.toString("utf8")));
          const end = (): void => {
            sock.destroy();
            child.kill("SIGTERM");
          };
          sock.on("error", end);
          sock.on("close", end);
          child.on("close", () => sock.destroy());
          child.stdin.on("error", () => {});
        });
        server.once("error", reject);
        const stop = (): void => {
          server.close();
        };
        const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
        for (const s of signals) process.once(s, stop);
        server.on("close", () => {
          for (const s of signals) process.removeListener(s, stop);
          resolve(0);
        });
        server.listen(local, "127.0.0.1");
      });
    },
  };
}

/**
 * The real machine's half of adding a simulated machine: builds the base image once, then its own
 * network, its engine's volume and the privileged container, and waits until the inner engine
 * answers. Arguments: name, memory or "-", cpus or "-". The Dockerfile comes on standard input.
 */
export const SIM_CREATE_SH = `set -eu
NAME="$1"; MEM="$2"; CPUS="$3"
C="ae-sim-$NAME"
docker image inspect ae-sim-base:2 >/dev/null 2>&1 || docker build -q -t ae-sim-base:2 - >/dev/null
if docker container inspect "$C" >/dev/null 2>&1; then echo "a container $C is there already" >&2; exit 1; fi
docker network create --label dev.event4u.environment.simulated="$NAME" "$C" >/dev/null
docker volume create --label dev.event4u.environment.simulated="$NAME" "$C-docker" >/dev/null
set -- --privileged -d --name "$C" --hostname "$NAME" --network "$C" -v "$C-docker:/var/lib/docker" --label dev.event4u.environment.simulated="$NAME" --restart unless-stopped
[ "$MEM" = "-" ] || set -- "$@" --memory "$MEM"
[ "$CPUS" = "-" ] || set -- "$@" --cpus "$CPUS"
docker run "$@" ae-sim-base:2 >/dev/null
i=0
until docker exec "$C" docker info >/dev/null 2>&1; do
  i=$((i+1)); [ "$i" -le 60 ] || { echo "the engine inside $C did not start" >&2; exit 1; }
  sleep 1
done
echo "container=$C"
`;

/**
 * The image a simulated machine runs: an engine with Compose, Git and cron for the product's sweep.
 * On cgroup v2 its start moves itself into a child group and hands every controller down, as the
 * official docker:dind entrypoint does; without that the inner engine has no memory accounting
 * (`docker stats` reads 0 B) and the machine verdict could never hold (2.2).
 */
export const SIM_IMAGE = "ae-sim-base:2";
export const SIM_DOCKERFILE = `FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends docker.io docker-compose-v2 cron curl ca-certificates xz-utils git tar gzip && rm -rf /var/lib/apt/lists/*
RUN printf '%s\\n' '#!/bin/sh' 'set -e' 'if [ -f /sys/fs/cgroup/cgroup.controllers ]; then' '  mkdir -p /sys/fs/cgroup/init' '  xargs -rn1 < /sys/fs/cgroup/cgroup.procs > /sys/fs/cgroup/init/cgroup.procs || :' '  sed -e "s/ / +/g" -e "s/^/+/" < /sys/fs/cgroup/cgroup.controllers > /sys/fs/cgroup/cgroup.subtree_control' 'fi' 'cron' 'exec dockerd' > /usr/local/bin/ae-sim-start && chmod +x /usr/local/bin/ae-sim-start
CMD ["/usr/local/bin/ae-sim-start"]
`;

/** The way out of a simulated machine on its real machine: the container, its network and its engine's volume. */
export const SIM_DESTROY_SH = `set -eu
C="ae-sim-$1"
docker rm -f "$C" >/dev/null 2>&1 || true
docker network rm "$C" >/dev/null 2>&1 || true
docker volume rm "$C-docker" >/dev/null 2>&1 || true
left=$(docker ps -a -q --filter label=dev.event4u.environment.simulated="$1"; docker volume ls -q --filter label=dev.event4u.environment.simulated="$1"; docker network ls -q --filter label=dev.event4u.environment.simulated="$1")
[ -z "$left" ] || { echo "left on the host: $left" >&2; exit 1; }
# The last simulated machine on this host takes the base images with it, every version.
if [ -z "$(docker ps -aq --filter label=dev.event4u.environment.simulated)" ]; then
  for i in $(docker images --format '{{.Repository}}:{{.Tag}}' | grep '^ae-sim-base:' || true); do docker rmi "$i" >/dev/null 2>&1 || true; done
fi
echo "removed=$C"
`;

export const realSsh: SshTransport = {
  exec(alias, command, opts = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn("ssh", [...SSH_OPTIONS, "--", checkAlias(alias), command], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      let stdout = "";
      let stderr = "";
      const timer = opts.timeoutMs ? setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs) : null;
      child.stdout.on("data", (d: Buffer) => {
        const s = d.toString("utf8");
        stdout += s;
        opts.onOut?.(s);
      });
      child.stderr.on("data", (d: Buffer) => {
        const s = d.toString("utf8");
        stderr += s;
        opts.onErr?.(s);
      });
      child.on("error", (e) => {
        if (timer) clearTimeout(timer);
        if ((e as NodeJS.ErrnoException).code === "ENOENT") reject(failed("ssh was not found; a machine is reached with the OpenSSH client"));
        else reject(e);
      });
      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        resolve({ code: code ?? 255, stdout, stderr });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(opts.input ?? "");
    });
  },
  gitUrl: (alias, p) => `${checkAlias(alias)}:${p}`,
  gitEnv: () => ({ GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=15" }),
  forward(alias, local, remote, onErr) {
    return new Promise((resolve, reject) => {
      const child = spawn("ssh", [...SSH_OPTIONS, "-N", "-o", "ExitOnForwardFailure=yes", "-L", `127.0.0.1:${local}:127.0.0.1:${remote}`, "--", checkAlias(alias)], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
      child.stderr.on("data", (d: Buffer) => onErr(d.toString("utf8")));
      child.on("error", reject);
      // Whatever ends this process ends the forward too; an ssh left behind would hold the port.
      const stop = (): void => {
        child.kill("SIGTERM");
      };
      const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
      for (const s of signals) process.once(s, stop);
      process.once("exit", stop);
      child.on("close", (code) => {
        for (const s of signals) process.removeListener(s, stop);
        process.removeListener("exit", stop);
        resolve(code ?? 0);
      });
    });
  },
};

const lastLine = (text: string): string => text.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? "";

/** Runs `command` on the machine and refuses with the host's own last line when it fails. */
export async function onMachine(t: SshTransport, m: Machine, command: string, what: string, opts: SshOptions = {}): Promise<string> {
  const r = await t.exec(m.ssh, command, opts);
  if (r.code === 255) throw unreachable(m, r.stderr);
  if (r.code !== 0) throw failed(`${what} on machine ${m.name} failed: ${lastLine(r.stderr) || lastLine(r.stdout) || `exit ${r.code}`}`);
  return r.stdout;
}

export function unreachable(m: Machine, stderr: string): EnvError {
  return new EnvError(EXIT.failed, `machine ${m.name} cannot be reached over ssh (${m.ssh}): ${lastLine(stderr) || "no answer"}`, { needs: "ssh" });
}

export function mustBeInstalled(m: Machine): Installed {
  if (!m.installed) throw refused(`machine ${m.name} has no Agent Environment yet; a person runs agent-environment machine install ${m.name}`, { needs: "install" });
  return m.installed;
}

/**
 * The first half of `machine install`, read by the host's sh: Node.js into the runtime
 * (downloaded from nodejs.org and checked against the pinned SHA-256), then what the host is.
 * Arguments: the Node.js version, the x64 and the arm64 checksum.
 */
export const BOOTSTRAP_SH = `set -eu
VERSION="$1"; SHA_X64="$2"; SHA_ARM64="$3"
RUNTIME="$HOME/.event4u/environment-runtime"
case "$RUNTIME" in *[!A-Za-z0-9/._-]*) echo "agent-environment: the account's home $HOME holds a character a wrapper or crontab line cannot carry safely" >&2; exit 3 ;; esac
case "$(uname -s)" in Linux) ;; *) echo "agent-environment: a machine runs Linux; this one is $(uname -s)" >&2; exit 3 ;; esac
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64; SHA="$SHA_X64" ;;
  aarch64|arm64) ARCH=arm64; SHA="$SHA_ARM64" ;;
  *) echo "agent-environment: no Node.js build for $(uname -m)" >&2; exit 3 ;;
esac
for tool in curl tar xz sha256sum git crontab; do
  command -v "$tool" >/dev/null 2>&1 || { echo "agent-environment: the machine needs $tool" >&2; exit 3; }
done
mkdir -p "$RUNTIME"
chmod 700 "$RUNTIME"
if [ "$("$RUNTIME/node/bin/node" --version 2>/dev/null || true)" != "$VERSION" ]; then
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  NAME="node-$VERSION-linux-$ARCH"
  curl -fsSL --proto '=https' --tlsv1.2 -o "$TMP/$NAME.tar.xz" "https://nodejs.org/dist/$VERSION/$NAME.tar.xz"
  echo "$SHA  $TMP/$NAME.tar.xz" | sha256sum -c --status || { echo "agent-environment: the Node.js download does not match its pinned checksum; nothing installed" >&2; exit 3; }
  tar -xJf "$TMP/$NAME.tar.xz" -C "$TMP"
  rm -rf "$RUNTIME/node.new"
  mv "$TMP/$NAME" "$RUNTIME/node.new"
  rm -rf "$RUNTIME/node"
  mv "$RUNTIME/node.new" "$RUNTIME/node"
fi
if docker info >/dev/null 2>&1; then DOCKER=yes; else DOCKER=no; fi
echo "user=$(id -un)"
echo "home=$HOME/.event4u/environment"
echo "runtime=$RUNTIME"
echo "arch=$ARCH"
echo "docker=$DOCKER"
`;

/**
 * The second half: the package (a tar on standard input) beside Node.js, its one dependency
 * from the registry, the wrapper, and the sweep in the account's crontab.
 */
export const PACKAGE_SH = `set -eu
RUNTIME="$HOME/.event4u/environment-runtime"
case "$RUNTIME" in *[!A-Za-z0-9/._-]*) echo "agent-environment: the account's home holds a character a wrapper or crontab line cannot carry safely" >&2; exit 3 ;; esac
rm -rf "$RUNTIME/pkg.new"
mkdir -p "$RUNTIME/pkg.new" "$RUNTIME/bin"
tar -xzf - -C "$RUNTIME/pkg.new" 2>/dev/null
cd "$RUNTIME/pkg.new"
PATH="$RUNTIME/node/bin:$PATH" npm install --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null
cd "$RUNTIME"
rm -rf "$RUNTIME/pkg"
mv "$RUNTIME/pkg.new" "$RUNTIME/pkg"
BIN="$RUNTIME/bin/agent-environment"
printf '#!/bin/sh\\nexec "%s/node/bin/node" "%s/pkg/dist/index.js" "$@"\\n' "$RUNTIME" "$RUNTIME" > "$BIN.new"
chmod 755 "$BIN.new"
mv "$BIN.new" "$BIN"
LINE="* * * * * '$BIN' sweep --json >/dev/null 2>&1 ${SWEEP_MARK}"
{ crontab -l 2>/dev/null | grep -vF '${SWEEP_MARK}' || true; echo "$LINE"; } | crontab -
echo "bin=$BIN"
"$BIN" --version --json
`;

/**
 * The way out on the host: the sweep line, the runtime and the home — only the fixed home install
 * made, never a path the laptop sends. Argument: require-empty refuses a home that still holds
 * an environment (an install that stopped half way has no runtime to remove them with).
 */
export const UNINSTALL_SH = `set -eu
HOMEDIR="$HOME/.event4u/environment"
RUNTIME="$HOME/.event4u/environment-runtime"
if [ "\${1:-}" = require-empty ] && [ -d "$HOMEDIR/environments" ] && [ -n "$(ls -A "$HOMEDIR/environments" 2>/dev/null)" ]; then
  echo "agent-environment: $HOMEDIR still holds environments and there is no runtime to remove them with; nothing removed" >&2; exit 3
fi
{ crontab -l 2>/dev/null | grep -vF '${SWEEP_MARK}' || true; } | crontab -
rm -rf "$RUNTIME" "$HOMEDIR"
echo removed
`;

/** `key=value` lines as a map. */
export function keyValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
}
