// road-to-a-capacity-measured-from-another-machine 2.1, and the reader the spawn roadmap's
// 6.1 reuses: another machine's `capacity.status` over the owner's own SSH login, read
// only. Every `ssh` here is a stand-in (a script on PATH or an override); no real host.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { readRemoteCapacity, REMOTE_CAPACITY_REQUEST, RPC_COMMAND } from "../src/remote-capacity.js";
import { sshCall } from "../src/commands/clip-remote.js";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "remote-cap-")));

/** A Node script standing in for `ssh`: it records its argv and stdin, then runs `body`. */
function standIn(body: string): { ssh: { command: string; args: string[] }; log: string } {
  const dir = tmp();
  const log = path.join(dir, "log.json");
  const script = path.join(dir, "ssh.mjs");
  fs.writeFileSync(
    script,
    `import * as fs from "node:fs";
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", async () => {
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), input }));
  ${body}
});
`,
  );
  return { ssh: { command: process.execPath, args: [script] }, log };
}

const status = (over: Record<string, unknown> = {}) => ({
  verdict: "go",
  reason: "ok",
  sampledAt: 1_700_000_000_000,
  ageMs: 1200,
  stale: false,
  writer: { pid: 4, product: "agent-nexus" },
  hold: false,
  sample: { cpu: "known", host: "linux" },
  candidates: {},
  active: "r15",
  waiting: 0,
  source: "file",
  ...over,
});

const answer = (result: unknown) => `process.stdout.write("Welcome banner\\n" + JSON.stringify({ id: 1, ok: true, result: ${JSON.stringify(result)} }) + "\\n");`;

test("asks only capacity.status through `remote rpc`, BatchMode, the request on stdin, never on argv", async () => {
  const s = standIn(answer(status()));
  const r = await readRemoteCapacity("staging.example", { ssh: s.ssh, now: () => 5 });
  assert.deepEqual(r, { seen: true, verdict: "go", reason: "ok", sampledAt: 1_700_000_000_000, readAt: 5, cpu: "known", source: "file" });
  const { argv, input } = JSON.parse(fs.readFileSync(s.log, "utf8"));
  assert.deepEqual(argv.slice(-1 - RPC_COMMAND.length), ["staging.example", ...RPC_COMMAND]);
  assert.ok(argv.includes("BatchMode=yes"));
  assert.equal(input, REMOTE_CAPACITY_REQUEST + "\n");
  assert.deepEqual(JSON.parse(REMOTE_CAPACITY_REQUEST), { id: 1, method: "capacity.status" });
  assert.ok(!argv.join(" ").includes("capacity.status"));
});

test("a hold, an unknown CPU and a live reading come through; a free-text reason is cut to a code", async () => {
  const s = standIn(answer(status({ verdict: "hold", reason: "Memory is LOW, see /home/me", sample: { cpu: "unknown" }, source: "live" })));
  const r = await readRemoteCapacity("box", { ssh: s.ssh, now: () => 9 });
  assert.deepEqual(r, { seen: true, verdict: "hold", reason: "other", sampledAt: 1_700_000_000_000, readAt: 9, cpu: "unknown", source: "live" });
});

test("a hung login ends within its timeout and reads as not seen", async () => {
  // Never answers and never closes stdout: only the timeout settles it.
  const s = standIn(`setInterval(() => {}, 1000);`);
  const t0 = Date.now();
  const r = await readRemoteCapacity("box", { ssh: s.ssh, timeoutMs: 300 });
  assert.deepEqual(r, { seen: false, reason: "timeout" });
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
});

test("a stand-in whose child keeps stdout open still ends at the timeout", async () => {
  // The killed `ssh` leaves a grandchild holding the pipe: `close` would never fire.
  const s = standIn(`(await import("node:child_process")).spawn(process.execPath, ["-e", "setTimeout(() => {}, 2500)"], { stdio: ["ignore", "inherit", "inherit"] }); setInterval(() => {}, 1000);`);
  const t0 = Date.now();
  const r = await readRemoteCapacity("box", { ssh: s.ssh, timeoutMs: 300 });
  assert.equal(r.seen, false);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
});

test("no ssh, a failed login, no agent-nexus there, remote rpc off, a refusal and garbage each read as not seen with a code", async () => {
  const missing = await readRemoteCapacity("box", { ssh: { command: path.join(tmp(), "no-such-ssh"), args: [] } });
  assert.deepEqual(missing, { seen: false, reason: "no-ssh" });
  const cases: Array<[string, string]> = [
    [`process.stderr.write("Permission denied (publickey).\\n"); process.exit(255);`, "ssh-failed"],
    [`process.stderr.write("agent-nexus: command not found\\n"); process.exit(127);`, "no-nexus"],
    [`process.stdout.write(JSON.stringify({ id: 1, ok: false, error: { code: "off", message: "remote over SSH is off" } }) + "\\n");`, "off"],
    [`process.stdout.write(JSON.stringify({ id: 1, ok: false, error: { code: "not_implemented", message: "x" } }) + "\\n");`, "not-answered"],
    [`process.stdout.write("not json\\n");`, "bad-reply"],
    [`process.stdout.write(JSON.stringify({ id: 1, ok: true, result: { verdict: "maybe" } }) + "\\n");`, "bad-reply"],
    [`process.stdout.write(JSON.stringify({ id: 2, ok: true, result: ${JSON.stringify(status())} }) + "\\n");`, "bad-reply"],
  ];
  for (const [body, reason] of cases) {
    const s = standIn(body);
    assert.deepEqual(await readRemoteCapacity("box", { ssh: s.ssh }), { seen: false, reason }, body);
  }
});

test("a host that could be read as an ssh option or carries shell characters is never dialled", async () => {
  const s = standIn(answer(status()));
  for (const h of ["-oProxyCommand=x", "a b", "box;rm", ""]) {
    assert.deepEqual(await readRemoteCapacity(h, { ssh: s.ssh }), { seen: false, reason: "bad-host" });
  }
  assert.equal(fs.existsSync(s.log), false);
});

test("the default dials `ssh` from PATH", { skip: process.platform === "win32" ? "a shebang script is not an executable on Windows; the override above covers the call there" : false }, async () => {
  const dir = tmp();
  const log = path.join(dir, "argv.txt");
  fs.writeFileSync(path.join(dir, "ssh"), `#!/bin/sh\necho "$@" > ${JSON.stringify(log)}\ncat >/dev/null\nprintf '%s\\n' '${JSON.stringify({ id: 1, ok: true, result: status() })}'\n`, { mode: 0o755 });
  const r = await readRemoteCapacity("box", { path: `${dir}${path.delimiter}${process.env.PATH ?? ""}` });
  assert.equal(r.seen, true);
  assert.match(fs.readFileSync(log, "utf8"), /BatchMode=yes .*box agent-nexus remote rpc/);
});

// Review findings (Codex, 2026-12-12).
test("review: the login clears forwardings and asks no tty, so a read opens nothing the owner's ssh config forwards", async () => {
  const s = standIn(answer(status()));
  await readRemoteCapacity("box", { ssh: s.ssh });
  const { argv } = JSON.parse(fs.readFileSync(s.log, "utf8"));
  for (const o of ["ClearAllForwardings=yes", "ForwardAgent=no", "ForwardX11=no", "RequestTTY=no"]) assert.ok(argv.includes(o), o);
  assert.ok(argv.indexOf("ClearAllForwardings=yes") < argv.indexOf("--"), "options come before the host");
});

test("review: an exit that is not 0 never reads as seen, whatever the last line says", async () => {
  const ok = JSON.stringify({ id: 1, ok: true, result: status() });
  const cases: Array<[string, string]> = [
    [`process.stdout.write(${JSON.stringify(ok)} + "\\n"); process.exit(127);`, "no-nexus"],
    [`process.stdout.write(${JSON.stringify(ok)} + "\\n"); process.exit(255);`, "ssh-failed"],
    [`process.stdout.write(${JSON.stringify(ok)} + "\\n"); process.exit(3);`, "bad-reply"],
    [`process.stdout.write(JSON.stringify({ id: 7, banner: true }) + "\\n"); process.exit(127);`, "no-nexus"],
  ];
  for (const [body, reason] of cases) assert.deepEqual(await readRemoteCapacity("box", { ssh: standIn(body).ssh }), { seen: false, reason }, body);
});

test("review: a reason the verdict does not define reads as other, so no name from the far side reaches the record", async () => {
  const r = await readRemoteCapacity("box", { ssh: standIn(answer(status({ reason: "buildbox-17" }))).ssh });
  assert.equal(r.seen && r.reason, "other");
  const known = await readRemoteCapacity("box", { ssh: standIn(answer(status({ verdict: "hold", reason: "memory-pressure" }))).ssh });
  assert.equal(known.seen && known.reason, "memory-pressure");
});

test("review: at the timeout ssh's pipes are closed too, so a helper that keeps them open holds neither the call nor this process", async () => {
  const d = tmp();
  const pidFile = path.join(d, "grandchild.pid");
  const s = standIn(`const c = (await import("node:child_process")).spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: ["ignore", "inherit", "inherit"] }); fs.writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);`);
  const t0 = Date.now();
  // sshCall itself must settle: the outer race in readRemoteCapacity is not what ends it.
  const r = await sshCall({ host: "box", command: RPC_COMMAND, stdin: "", timeoutMs: 300, stdoutCap: 1024, ssh: s.ssh });
  try {
    assert.equal(r.timedOut, true);
    assert.ok(Date.now() - t0 < 1500, `sshCall took ${Date.now() - t0} ms`);
  } finally {
    try {
      process.kill(Number(fs.readFileSync(pidFile, "utf8")), "SIGKILL");
    } catch {}
  }
});
