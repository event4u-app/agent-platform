// A real `sshd` on loopback for the clip-over-ssh tests (clips-send-sshd, clips-devices-sshd). It runs as
// this user on a free 127.0.0.1 port with its own host key and authorized_keys; the far side's
// `agent-nexus` is the built CLI with a throw-away state root (SetEnv PATH/HOME/AGENT_SWITCH_HOME). The
// near side's `ssh` is a wrapper on PATH that adds a config of its own, so production code runs plain
// `ssh` and no test reads ~/.ssh. Not on Windows; on a Linux or macOS CI runner a missing sshd is a
// failure (see `mustRun`), elsewhere a skip.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");

function findSshd(): string | null {
  if (fs.existsSync("/usr/sbin/sshd")) return "/usr/sbin/sshd";
  const w = spawnSync("sh", ["-c", "command -v sshd"], { encoding: "utf8" });
  const p = w.status === 0 ? w.stdout.trim() : "";
  return p && path.isAbsolute(p) ? p : null;
}
function findSsh(): string | null {
  for (const p of ["/usr/bin/ssh", "/usr/local/bin/ssh"]) if (fs.existsSync(p)) return p;
  return null;
}

export const SSHD = process.platform === "win32" ? null : findSshd();
export const SSH = process.platform === "win32" ? null : findSsh();
export const mustRun = !!process.env.CI && (process.platform === "linux" || process.platform === "darwin");
/** Why the sshd tests skip here, or false when they run. */
export const why: string | false =
  process.platform === "win32"
    ? "no sshd fixture on Windows; the fake-ssh tests cover the argv and stdin there"
    : !fs.existsSync(CLI)
      ? "run `npm run build` first (dist/index.js missing)"
      : !SSHD || !SSH
        ? "no sshd/ssh on this machine (CI installs openssh-server)"
        : false;

export interface Sshd {
  base: string;
  /** The near side: `ssh` on PATH is the wrapper. */
  sendEnv: NodeJS.ProcessEnv;
  /** The far side's state root, for reading its store from the test. */
  recvEnv: NodeJS.ProcessEnv;
  log(): string;
  stop(): void;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

const canConnect = (port: number) =>
  new Promise<boolean>((resolve) => {
    const c = net.connect(port, "127.0.0.1");
    c.once("connect", () => {
      c.destroy();
      resolve(true);
    });
    c.once("error", () => resolve(false));
  });

/** One single-quoted sh word: a path with a space or an apostrophe stays one argument. */
export const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** One double-quoted ssh/sshd config value (paths here never hold a `"`; AGENTS.md keeps them out of file names). */
export const cfgQuote = (s: string): string => {
  assert.ok(!s.includes('"') && !/[\r\n]/.test(s), `a fixture path the ssh config cannot quote: ${s}`);
  return `"${s}"`;
};

function keygen(file: string): void {
  const r = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

/** `farEnv`: more variables the far side's commands get (a test's own tmux socket); `farPath`: more directories on its PATH. */
export async function startSshd(prefix = "nx-sshd-", o: { farEnv?: Record<string, string>; farPath?: string[] } = {}): Promise<Sshd> {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const keys = path.join(base, "keys");
  const bin = path.join(base, "bin");
  const sbin = path.join(base, "sbin");
  const recvHome = path.join(base, "recv");
  const sendHome = path.join(base, "send");
  for (const d of [keys, bin, sbin, recvHome, sendHome]) fs.mkdirSync(d, { mode: 0o700 });
  keygen(path.join(keys, "host"));
  keygen(path.join(keys, "client"));
  fs.copyFileSync(path.join(keys, "client.pub"), path.join(keys, "authorized_keys"));
  const port = await freePort();
  fs.writeFileSync(path.join(bin, "agent-nexus"), `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(CLI)} "$@"\n`, { mode: 0o755 });
  const cfg = path.join(base, "sshd_config");
  fs.writeFileSync(
    cfg,
    [
      `Port ${port}`,
      "ListenAddress 127.0.0.1",
      `HostKey ${cfgQuote(path.join(keys, "host"))}`,
      `AuthorizedKeysFile ${cfgQuote(path.join(keys, "authorized_keys"))}`,
      `PidFile ${cfgQuote(path.join(base, "sshd.pid"))}`,
      "StrictModes no",
      "PasswordAuthentication no",
      "KbdInteractiveAuthentication no",
      "PubkeyAuthentication yes",
      "UsePAM no",
      "PermitUserEnvironment no",
      `SetEnv ${cfgQuote(`PATH=${[bin, path.dirname(process.execPath), ...(o.farPath ?? []), "/usr/bin", "/bin"].join(":")}`)} ${cfgQuote(`HOME=${recvHome}`)} ${cfgQuote(`AGENT_SWITCH_HOME=${recvHome}`)}${Object.entries(o.farEnv ?? {}).map(([k, v]) => ` ${cfgQuote(`${k}=${v}`)}`).join("")}`,
      "",
    ].join("\n"),
  );
  const clientCfg = path.join(base, "ssh_config");
  fs.writeFileSync(
    clientCfg,
    [
      "Host *",
      "  HostName 127.0.0.1",
      `  Port ${port}`,
      `  User ${os.userInfo().username}`,
      `  IdentityFile ${cfgQuote(path.join(keys, "client"))}`,
      "  IdentitiesOnly yes",
      `  UserKnownHostsFile ${cfgQuote(path.join(base, "known_hosts"))}`,
      "  StrictHostKeyChecking accept-new",
      "  LogLevel ERROR",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(sbin, "ssh"), `#!/bin/sh\nexec ${shQuote(SSH!)} -F ${shQuote(clientCfg)} "$@"\n`, { mode: 0o755 });

  let sshdLog = "";
  const sshd: ChildProcess = spawn(SSHD!, ["-D", "-e", "-f", cfg], { stdio: ["ignore", "ignore", "pipe"] });
  sshd.stderr!.on("data", (d) => (sshdLog += String(d)));
  let up = false;
  for (let i = 0; i < 100 && !up && sshd.exitCode === null; i++) {
    up = await canConnect(port);
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(up, `sshd did not come up: ${sshdLog}`);

  const clean = { ...process.env };
  delete clean.SSH_AUTH_SOCK;
  return {
    base,
    sendEnv: { ...clean, PATH: `${sbin}${path.delimiter}${process.env.PATH ?? ""}`, AGENT_SWITCH_HOME: sendHome, HOME: sendHome, NO_COLOR: "1" },
    recvEnv: { ...clean, AGENT_SWITCH_HOME: recvHome, HOME: recvHome, NO_COLOR: "1", ...(o.farEnv ?? {}) },
    log: () => sshdLog,
    stop: () => {
      sshd.kill("SIGTERM");
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

/** Runs the built CLI with `env`; `json()` parses stdout's last line. */
export function runCli(env: NodeJS.ProcessEnv, args: string[], input?: string) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env, timeout: 120_000, ...(input !== undefined ? { input } : {}) });
  const last = r.stdout.trim().split(/\r?\n/).at(-1) ?? "";
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: () => JSON.parse(last) };
}
