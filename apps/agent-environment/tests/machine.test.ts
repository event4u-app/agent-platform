// Another machine (roadmap road-to-an-environment-on-another-machine 1.1/1.2) against a stand-in:
// the "host" is a home of its own on this machine, its shell a real sh, its product the compiled
// CLI. A stand-in is not evidence that the real path works (the roadmap says so); the real host's
// run is docs/evidence/environment-on-another-machine.md. These pin the laptop's half: the quoting,
// the snapshot, what crosses, the caller rule across the hop, and the registry's ways in and out.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { callerFrom } from "../src/caller.js";
import type { ExecResult } from "../src/engine.js";
import { FORWARDED_AGENT, remoteCommand, shQuote, simTransport, type SshTransport, UNINSTALL_SH } from "../src/machine.js";
import { cgroupMemoryLimit, readEngine } from "../src/capacity.js";
import { checkoutOnHost, planShip, snapshot } from "../src/ship.js";
import { loadManifest } from "../src/manifest.js";
import { CLI, cli, fixture, type Fixture, SECRET } from "./helpers.js";

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** The fixture as a real repository with one commit (.env ignored, as projects keep it). */
function repo(f: Fixture): void {
  fs.rmSync(path.join(f.main, ".git"), { recursive: true, force: true });
  git(f.main, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(f.main, ".gitignore"), ".env\n.worktrees/\n");
  git(f.main, "add", "-A");
  git(f.main, "commit", "-q", "-m", "first");
}

interface Host {
  home: string;
  bin: string;
  calls: string[];
  t: SshTransport;
}

/** A host in a folder: its shell is sh, its product the compiled CLI under its own home. */
function host(f: Fixture): Host {
  const home = path.join(f.root, "host-home");
  const bin = path.join(f.root, "host-bin");
  fs.writeFileSync(bin, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(CLI)} "$@"\n`, { mode: 0o755 });
  const calls: string[] = [];
  const t: SshTransport = {
    exec(_alias, command, opts = {}) {
      calls.push(command);
      return new Promise<ExecResult>((resolve) => {
        const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: f.root, EVENT4U_ENVIRONMENT_HOME: home, EVENT4U_ENVIRONMENT_DOCKER: "/nonexistent/docker", GIT_CONFIG_PARAMETERS: "'core.autocrlf=true'" };
        const child = spawn("sh", ["-c", command], { env, stdio: ["pipe", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => {
          stdout += d;
          opts.onOut?.(d.toString());
        });
        child.stderr.on("data", (d: Buffer) => {
          stderr += d;
          opts.onErr?.(d.toString());
        });
        child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
        child.stdin.end(opts.input ?? "");
      });
    },
    gitUrl: (_a, p) => p,
    gitEnv: () => ({}),
    forward: async () => 0,
  };
  return { home, bin, calls, t };
}

/** The laptop's registry with machine `box` installed at the stand-in. */
function installed(f: Fixture, h: Host): void {
  fs.mkdirSync(f.home, { recursive: true, mode: 0o700 });
  const entry = { name: "box", ssh: "box", added: "2026-12-12T09:00:00Z", installed: { at: "2026-12-12T09:00:00Z", version: "0.1.0", user: "agent", home: h.home, runtime: path.join(f.root, "rt"), bin: h.bin, arch: "x64", docker: true } };
  fs.writeFileSync(path.join(f.home, "machines.json"), JSON.stringify({ schema: 1, machines: [entry] }), { mode: 0o600 });
}

test("a word the laptop quotes reaches the host's shell exactly as it was", () => {
  const words = ["plain", "with space", "it's", 'dq"x', "$HOME", "`id`", "a\nb", "--tree=x=y", "", "*"];
  const r = spawnSync("sh", ["-c", remoteCommand(["printf", "%s\\0", ...words])], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split("\0").slice(0, -1), words);
  assert.throws(() => remoteCommand(["x"], { vars: { "A;B": "1" } }));
  assert.equal(remoteCommand(["a"], { cwd: "/x y", vars: { [FORWARDED_AGENT]: "1" } }), `cd '/x y' && ${FORWARDED_AGENT}='1' 'a'`);
});

test("a call forwarded for an agent is an agent's on the host too", () => {
  assert.equal(callerFrom({ [FORWARDED_AGENT]: "1" }, { agent: null }).person, false);
  assert.equal(callerFrom({}, { agent: null }).person, true);
});

test("machine add, list and remove: a person's acts, an alias that is never an option", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["machine", "add", "box", "--ssh", "hostinger"])).code, 2, "an agent may not add a machine");
  assert.equal((await cli(f, ["machine", "add", "box", "--ssh=-oProxyCommand=x"], { tty: true })).code, 2);
  assert.equal((await cli(f, ["machine", "add", "Box!", "--ssh", "h"], { tty: true })).code, 2);
  const add = await cli(f, ["machine", "add", "box", "--ssh", "hostinger", "--json"], { tty: true });
  assert.equal(add.code, 0, add.stderr);
  assert.equal((await cli(f, ["machine", "add", "box", "--ssh", "other"], { tty: true })).code, 2, "a name is added once");
  const list = (await cli(f, ["machine", "list", "--json"])).json();
  assert.deepEqual(list.machines.map((m: { name: string; ssh: string; installed: unknown }) => [m.name, m.ssh, m.installed]), [["box", "hostinger", null]]);
  const stored = fs.readFileSync(path.join(f.home, "machines.json"), "utf8");
  assert.doesNotMatch(stored, /IdentityFile|BEGIN|password/i, "nothing of the credential is stored");
  assert.equal((await cli(f, ["up", "--machine", "box"])).code, 2, "not installed yet: refused with the install hint");
  assert.equal((await cli(f, ["machine", "remove", "box"], { tty: true })).code, 0);
  assert.deepEqual((await cli(f, ["machine", "list", "--json"])).json().machines, []);
});

test("share and init take no --machine; an unknown machine is named", async (t) => {
  const f = fixture(t);
  const h = host(f);
  installed(f, h);
  const share = await cli(f, ["share", "--machine", "box"], { tty: true, ssh: h.t });
  assert.equal(share.code, 2);
  assert.match(share.stderr, /internet/);
  assert.equal((await cli(f, ["init", "--machine", "box"], { tty: true, ssh: h.t })).code, 2);
  assert.match((await cli(f, ["status", "--machine", "nope"], { ssh: h.t })).stderr, /no machine nope/);
  assert.equal(h.calls.length, 0, "nothing reached the host");
});

test("a snapshot carries uncommitted and untracked work, never a .env, no history, and leaves the person's index alone", async (t) => {
  const f = fixture(t);
  repo(f);
  fs.appendFileSync(path.join(f.main, "compose.yml"), "# changed\n");
  fs.writeFileSync(path.join(f.main, "new-file.txt"), "new\n");
  fs.mkdirSync(path.join(f.main, "sub"));
  fs.writeFileSync(path.join(f.main, "sub", ".env.local"), "OTHER=1\n");
  fs.writeFileSync(path.join(f.main, "sub", ".env.example"), "OTHER=\n");
  git(f.main, "add", "new-file.txt");
  const before = { status: git(f.main, "status", "--porcelain"), head: git(f.main, "rev-parse", "HEAD"), index: fs.readFileSync(path.join(f.main, ".git", "index")) };
  const s = snapshot(f.main, process.env);
  assert.deepEqual(s.left, ["sub/.env.local"]);
  const files = git(f.main, "ls-tree", "-r", "--name-only", s.commit).split("\n");
  assert.ok(files.includes("new-file.txt") && files.includes("sub/.env.example") && files.includes(".gitignore"));
  assert.ok(!files.includes(".env") && !files.includes("sub/.env.local"));
  assert.match(git(f.main, "show", `${s.commit}:compose.yml`), /# changed/);
  assert.equal(git(f.main, "rev-list", "--count", s.commit), "1", "the snapshot has no parent, so a push carries no history");
  assert.equal(git(f.main, "status", "--porcelain"), before.status);
  assert.equal(git(f.main, "rev-parse", "HEAD"), before.head);
  assert.ok(fs.readFileSync(path.join(f.main, ".git", "index")).equals(before.index), "the person's index is byte for byte the same");
});

test("a .env HEAD tracks stays out too, and a secret committed once and deleted since is not reachable from the snapshot", (t) => {
  const f = fixture(t);
  repo(f);
  fs.writeFileSync(path.join(f.main, "old-secret.txt"), "INTERNAL_TOKEN=committed-once\n");
  git(f.main, "add", "old-secret.txt");
  git(f.main, "commit", "-q", "-m", "oops");
  git(f.main, "rm", "-q", "old-secret.txt");
  git(f.main, "commit", "-q", "-m", "gone");
  fs.writeFileSync(path.join(f.main, ".env.tracked"), "A=1\n");
  git(f.main, "add", "-f", ".env.tracked");
  git(f.main, "commit", "-q", "-m", "tracked dotenv");
  const s = snapshot(f.main, process.env);
  assert.deepEqual(s.left, [".env.tracked"]);
  const reachable = git(f.main, "rev-list", "--objects", s.commit);
  assert.doesNotMatch(reachable, /old-secret\.txt|\.env\.tracked/);
});

test("a manifest that states a repository path absolutely is refused before anything is sent", (t) => {
  const f = fixture(t);
  repo(f);
  fs.appendFileSync(path.join(f.main, "agent-environment.yml"), `repositories:\n  main: { path: ${f.main}, main: true }\n`);
  const m = loadManifest(path.join(f.main, "agent-environment.yml"));
  assert.throws(() => planShip(m, "main", {}, f.main, process.env), /relative to the manifest/);
});

test("only the secret keys the manifest names leave the laptop", (t) => {
  const f = fixture(t);
  repo(f);
  fs.writeFileSync(path.join(f.main, ".env"), `STRIPE_KEY=${SECRET}\nOTHER_TOKEN=keep-me-here\n`);
  const m = loadManifest(path.join(f.main, "agent-environment.yml"));
  const plan = planShip(m, "main", {}, f.main, process.env);
  assert.deepEqual(plan.secrets, [{ rel: ".", values: { STRIPE_KEY: SECRET } }]);
  assert.equal(plan.trees.length, 1);
  assert.equal(plan.manifest, "agent-environment.yml");
});

test("plan --machine sends the tree, checks it out on the host with the named secret, and runs there", async (t) => {
  const f = fixture(t);
  repo(f);
  fs.writeFileSync(path.join(f.main, ".env"), `STRIPE_KEY=${SECRET}\nOTHER_TOKEN=keep-me-here\n`);
  fs.writeFileSync(path.join(f.main, "work.txt"), "uncommitted\n");
  const h = host(f);
  installed(f, h);
  const r = await cli(f, ["plan", "--machine", "box", "--json"], { tty: true, ssh: h.t });
  const root = path.join(h.home, "sources", "shop");
  // The host's tree sits where the laptop's does relative to the others: here the one tree is the root.
  const checkout = root;
  assert.equal(fs.readFileSync(path.join(checkout, "work.txt"), "utf8"), "uncommitted\n", r.stderr);
  assert.equal(fs.readFileSync(path.join(checkout, ".env"), "utf8"), `STRIPE_KEY='${SECRET}'\n`);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(checkout, ".env")).mode & 0o777, 0o600);
  const last = h.calls.at(-1) as string;
  assert.match(last, new RegExp(`^cd '${root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}' && `));
  assert.match(last, /'plan' '--json' '--manifest=[^']*[\\/]sources[\\/]shop[\\/]agent-environment\.yml' '--tree=main'$/);
  assert.ok(!h.calls.some((c) => c.includes(SECRET) || c.includes("keep-me-here")), "no secret in any command line");
  assert.ok(!h.calls.some((c) => c.includes(FORWARDED_AGENT)), "a person's call carries no agent marker");
  // An agent's call carries the marker, on the sending steps too; a key removed here is gone there.
  fs.writeFileSync(path.join(f.main, ".env"), "OTHER_TOKEN=keep-me-here\n");
  const before = h.calls.length;
  await cli(f, ["plan", "--machine", "box", "--json"], { ssh: h.t });
  assert.ok(h.calls.slice(before).every((c) => c.includes(`${FORWARDED_AGENT}='1'`)), "every call of an agent's send carries the marker");
  assert.equal(fs.readFileSync(path.join(checkout, ".env"), "utf8"), "", "the withdrawn key is gone on the host");
  // --read-only changes nothing, and sending would.
  const ro = await cli(f, ["plan", "--read-only", "--machine", "box"], { tty: true, ssh: h.t });
  assert.equal(ro.code, 2);
  assert.match(ro.stderr, /read-only/);
});

test("the host writes nothing through a link that leaves the project", async (t) => {
  const f = fixture(t);
  const home = path.join(f.root, "h");
  const outside = path.join(f.root, "outside");
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(home, "sources", "shop"), { recursive: true });
  fs.symlinkSync(outside, path.join(home, "sources", "shop", "config"));
  await assert.rejects(checkoutOnHost({ EVENT4U_ENVIRONMENT_HOME: home }, { project: "shop", trees: [], secrets: [{ rel: "config", values: { A: "1" } }] }), /through a link/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("a command that names an environment by its folder gets the id; one with an id is passed on as it is", async (t) => {
  const f = fixture(t);
  repo(f);
  const h = host(f);
  installed(f, h);
  await cli(f, ["stop", "--machine", "box", "--json"], { tty: true, ssh: h.t });
  assert.match(h.calls.at(-1) as string, /'stop' 'shop\.main' '--json'$/);
  await cli(f, ["status", "--machine=box", "--json"], { tty: true, ssh: h.t });
  assert.match(h.calls.at(-1) as string, /'status' '--json'$/);
  await cli(f, ["lifetime", "other.main", "--extend", "2h", "--machine", "box"], { tty: true, ssh: h.t });
  assert.match(h.calls.at(-1) as string, /'lifetime' 'other\.main' '--extend' '2h'$/);
});

test("run and actions go to the machine with the folder's environment id; a shell never does (untouched 3.1)", async (t) => {
  const f = fixture(t);
  repo(f);
  const h = host(f);
  installed(f, h);
  await cli(f, ["run", "test", "--machine", "box", "--json"], { tty: true, ssh: h.t });
  assert.match(h.calls.at(-1) as string, /'run' 'shop\.main' 'test' '--json'$/);
  await cli(f, ["run", "other.main", "logs", "web", "--machine", "box"], { tty: true, ssh: h.t });
  assert.match(h.calls.at(-1) as string, /'run' 'other\.main' 'logs' 'web'$/);
  await cli(f, ["actions", "--machine", "box", "--json"], { tty: true, ssh: h.t });
  assert.match(h.calls.at(-1) as string, /'actions' 'shop\.main' '--json'$/);
  const calls = h.calls.length;
  const shell = await cli(f, ["run", "shell", "--machine", "box"], { tty: true, ssh: h.t });
  assert.equal(shell.code, 2);
  assert.match(shell.stderr, /a shell needs a terminal, which --machine does not carry/);
  assert.equal(h.calls.length, calls, "nothing was sent");
});

test("the host refuses a sent path that would leave the project", async (t) => {
  const f = fixture(t);
  const env = { EVENT4U_ENVIRONMENT_HOME: path.join(f.root, "h") };
  await assert.rejects(checkoutOnHost(env, { project: "shop", trees: [], secrets: [{ rel: "../x", values: { A: "1" } }] }), /not a path below/);
  await assert.rejects(checkoutOnHost(env, { project: "../shop", trees: [], secrets: [] }), /no project name/);
  await assert.rejects(checkoutOnHost(env, { project: "shop", trees: [{ rel: "a", store: "zz", commit: "x" }], secrets: [] }), /no store or commit/);
});

test("uninstall removes only the fixed home, and with require-empty never one that holds environments", (t) => {
  const f = fixture(t);
  const home = path.join(f.root, "acct");
  const ae = path.join(home, ".event4u", "environment");
  fs.mkdirSync(path.join(ae, "environments", "shop.main"), { recursive: true });
  fs.mkdirSync(path.join(home, "keep"), { recursive: true });
  const bin = path.join(f.root, "bin");
  fs.mkdirSync(bin);
  // Like the real one: -l lists (nothing here) without reading standard input, - reads the new table from it.
  fs.writeFileSync(path.join(bin, "crontab"), '#!/bin/sh\nif [ "$1" = -l ]; then exit 1; fi\ncat >/dev/null\n', { mode: 0o755 });
  const run = (arg: string) => spawnSync("sh", ["-s", "--", arg, "/etc"], { input: UNINSTALL_SH, encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH}`, HOME: home } });
  assert.equal(run("require-empty").status, 3);
  assert.ok(fs.existsSync(ae), "a home with environments stays");
  assert.equal(run("checked").status, 0);
  assert.ok(!fs.existsSync(ae) && fs.existsSync(path.join(home, "keep")), "the home went, nothing else; a second argument is never a path to remove");
});

test("uninstall refuses when the host cannot list its environments", async (t) => {
  const f = fixture(t);
  const h = host(f);
  installed(f, h);
  // The stand-in's docker does not exist: status --json exits 5 there.
  fs.mkdirSync(path.join(h.home, "environments", "shop.main"), { recursive: true });
  fs.writeFileSync(path.join(h.home, "environments", "shop.main", "state.json"), "{not json");
  const r = await cli(f, ["machine", "uninstall", "box"], { tty: true, ssh: h.t });
  assert.notEqual(r.code, 0);
  assert.ok(fs.existsSync(h.home), "nothing removed");
  assert.ok(!h.calls.some((c) => c.includes("'sh' '-s'")), "the removal script never ran");
});

// road-to-environments-wherever-they-run Phase 1: a machine has a tier, the network rule follows it,
// a default machine, one status across machines.

/** The laptop's registry with `box` (and any others) installed at the stand-in, each with the given tier. */
function installedAs(f: Fixture, h: Host, machines: { name: string; tier?: string }[]): void {
  fs.mkdirSync(f.home, { recursive: true, mode: 0o700 });
  const entries = machines.map(({ name, tier }) => ({ name, ssh: name, added: "2026-12-12T09:00:00Z", ...(tier ? { tier } : {}), installed: { at: "2026-12-12T09:00:00Z", version: "0.1.0", user: "agent", home: h.home, runtime: path.join(f.root, "rt"), bin: h.bin, arch: "x64", docker: true } }));
  fs.writeFileSync(path.join(f.home, "machines.json"), JSON.stringify({ schema: 1, machines: entries }), { mode: 0o600 });
}

/** The stand-in host, but an alias in `silent` never answers (ssh's own exit 255). */
function withSilent(h: Host, silent: string[]): SshTransport {
  return { ...h.t, exec: (alias, command, opts) => (silent.includes(alias) ? Promise.resolve({ code: 255, stdout: "", stderr: `ssh: connect to host ${alias}: Connection timed out` }) : h.t.exec(alias, command, opts)) };
}

test("a machine has a tier: given at add, rented when not, and a record from before tiers reads as rented", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["machine", "add", "office", "--ssh", "office", "--tier", "own-site", "--json"], { tty: true })).code, 0);
  assert.equal((await cli(f, ["machine", "add", "vps", "--ssh", "vps"], { tty: true })).code, 0);
  assert.equal((await cli(f, ["machine", "add", "x", "--ssh", "x", "--tier", "cloud"], { tty: true })).code, 2, "an unknown tier is a usage error");
  assert.equal((await cli(f, ["machine", "add", "local", "--ssh", "x"], { tty: true })).code, 2, "local names this machine itself");
  const tiers = (await cli(f, ["machine", "list", "--json"])).json().machines.map((m: { name: string; tier: string }) => [m.name, m.tier]);
  assert.deepEqual(tiers, [["office", "own-site"], ["vps", "rented"]]);
  const h = host(f);
  installed(f, h);
  assert.equal((await cli(f, ["machine", "list", "--json"])).json().machines[0].tier, "rented", "a record without a tier is rented");
});

test("share follows the tier: refused on rented and own-remote, forwarded to an own-site machine, never from a window", async (t) => {
  const f = fixture(t);
  const h = host(f);
  for (const tier of ["rented", "own-remote"]) {
    installedAs(f, h, [{ name: "box", tier }]);
    const r = await cli(f, ["share", "--machine", "box", "--json"], { tty: true, ssh: h.t });
    assert.equal(r.code, 2, tier);
    assert.match(r.stderr, /internet/);
    assert.equal(h.calls.length, 0, `${tier}: nothing reached the host`);
  }
  installedAs(f, h, [{ name: "box", tier: "own-site" }]);
  const win = await cli(f, ["share", "shop.main", "--machine", "box", "--from-window", "--for", "2026-12-12T11:00:00Z", "--interface", "10.0.0.5"], { tty: true, ssh: h.t, env: { AGENT_ENVIRONMENT_SHARE_CONFIRM: "x" } });
  assert.equal(win.code, 2, "a window's confirmation lives on this laptop");
  assert.equal(h.calls.length, 0);
  await cli(f, ["share", "shop.main", "--machine", "box"], { tty: true, ssh: h.t });
  assert.ok(h.calls.some((c) => /'share' 'shop\.main'/.test(c)), `the share reached the host: ${h.calls.join(" | ")}`);
  const agent = await cli(f, ["share", "shop.main", "--machine", "box"], { ssh: h.t });
  assert.equal(agent.code, 2, "an agent's share is refused on the host as here");
  assert.ok(h.calls.some((c) => c.includes(`${FORWARDED_AGENT}='1'`) && /'share'/.test(c)), "the forwarded call carried the agent marker");
});

test("machine list --reach names a machine that does not answer instead of leaving it out", async (t) => {
  const f = fixture(t);
  const h = host(f);
  installedAs(f, h, [{ name: "box", tier: "own-site" }, { name: "gone" }]);
  const r = await cli(f, ["machine", "list", "--reach", "--json"], { ssh: withSilent(h, ["gone"]) });
  assert.equal(r.code, 0, r.stderr);
  const rows = r.json().machines as { name: string; reachable: boolean; reason: string | null; memoryMiB: number | null }[];
  assert.equal(rows.find((m) => m.name === "box")?.reachable, true);
  const gone = rows.find((m) => m.name === "gone");
  assert.equal(gone?.reachable, false);
  assert.match(String(gone?.reason), /timed out/);
});

test("a default machine: commands on an environment go there, --machine local stays here, settings never moves, an agent cannot set it", async (t) => {
  const f = fixture(t);
  const h = host(f);
  installedAs(f, h, [{ name: "box", tier: "rented" }]);
  assert.equal((await cli(f, ["settings", "set", "machine.default", "box"])).code, 2, "an agent may not move every later command elsewhere");
  assert.equal((await cli(f, ["settings", "set", "machine.default", "box"], { tty: true })).code, 0);
  const row = (await cli(f, ["settings", "--json"])).json().settings.find((s: { key: string }) => s.key === "machine.default");
  assert.deepEqual([row.value, row.source], ["box", "setting"]);
  await cli(f, ["status", "--json"], { ssh: h.t });
  assert.ok(h.calls.some((c) => /'status' '--json'/.test(c)), "status went to the default machine");
  const before = h.calls.length;
  assert.equal((await cli(f, ["status", "--machine", "local", "--json"], { ssh: h.t })).code, 0);
  assert.equal((await cli(f, ["settings", "--json"], { ssh: h.t })).code, 0);
  assert.equal(h.calls.length, before, "--machine local and settings stay on this machine");
  assert.equal((await cli(f, ["settings", "set", "machine.default", "local"])).code, 0, "back to this machine is anyone's");
});

test("status --all-machines: this machine's and every installed machine's environments, a silent machine named", async (t) => {
  const f = fixture(t);
  const h = host(f);
  installedAs(f, h, [{ name: "box", tier: "own-site" }, { name: "gone", tier: "rented" }]);
  const r = await cli(f, ["status", "--all-machines", "--json"], { ssh: withSilent(h, ["gone"]) });
  assert.equal(r.code, 0, r.stderr);
  const o = r.json();
  assert.deepEqual(
    o.machines.map((m: { machine: string; answered: boolean }) => [m.machine, m.answered]),
    [["local", true], ["box", true], ["gone", false]],
  );
  assert.ok(Array.isArray(o.environments));
  assert.ok(h.calls.every((c) => /'--read-only'/.test(c)), "the hosts are only read");
  assert.equal((await cli(f, ["status", "shop.main", "--all-machines"], { ssh: h.t })).code, 2, "no environment id with --all-machines");
});

// road-to-environments-wherever-they-run Phase 2: simulated machines on a real one. The real host's
// run is docs/evidence/environment-tiers-reading.md § Phase 2; these pin the laptop's half.

/** A transport that records every call and answers from `reply` (default: success, empty). */
function recorder(reply: (alias: string, command: string) => Partial<ExecResult> = () => ({})): { t: SshTransport; calls: { alias: string; command: string; input: string }[] } {
  const calls: { alias: string; command: string; input: string }[] = [];
  const t: SshTransport = {
    exec(alias, command, opts = {}) {
      calls.push({ alias, command, input: String(opts.input ?? "") });
      return Promise.resolve({ code: 0, stdout: "", stderr: "", ...reply(alias, command) });
    },
    gitUrl: (_a, p) => p,
    gitEnv: () => ({ GIT_SSH_COMMAND: "ssh" }),
    forward: async () => 0,
  };
  return { t, calls };
}

/** The laptop's registry with the real machine `big` (installed) and, if given, simulated machines on it. */
function registry(f: Fixture, sims: { name: string; installed?: boolean }[] = []): void {
  fs.mkdirSync(f.home, { recursive: true, mode: 0o700 });
  const inst = (home: string) => ({ at: "2026-12-12T09:00:00Z", version: "0.1.0", user: "root", home, runtime: "/root/.event4u/environment-runtime", bin: "/root/.event4u/environment-runtime/bin/agent-environment", arch: "x64", docker: true });
  const machines = [
    { name: "big", ssh: "big-host", added: "2026-12-12T09:00:00Z", tier: "rented", installed: inst("/home/agent/.event4u/environment") },
    ...sims.map((x) => ({ name: x.name, ssh: "big-host", added: "2026-12-12T09:00:00Z", tier: "rented", installed: x.installed ? inst("/root/.event4u/environment") : null, simulated: { on: "big", container: `ae-sim-${x.name}`, network: `ae-sim-${x.name}`, volume: `ae-sim-${x.name}-docker`, memory: null, cpus: null } })),
  ];
  fs.writeFileSync(path.join(f.home, "machines.json"), JSON.stringify({ schema: 1, machines }), { mode: 0o600 });
}

test("machine add --simulated: a person's act on a real machine, its limits checked, the container named and recorded", async (t) => {
  const f = fixture(t);
  registry(f);
  const r = recorder();
  assert.equal((await cli(f, ["machine", "add", "s1", "--on", "big", "--simulated"], { ssh: r.t })).code, 2, "an agent may not hand out the host's root");
  assert.equal((await cli(f, ["machine", "add", "s1", "--simulated"], { tty: true, ssh: r.t })).code, 2, "needs --on");
  assert.equal((await cli(f, ["machine", "add", "s1", "--on", "big", "--simulated", "--ssh", "x"], { tty: true, ssh: r.t })).code, 2, "not --ssh");
  assert.equal((await cli(f, ["machine", "add", "s1", "--on", "big", "--simulated", "--memory", "lots"], { tty: true, ssh: r.t })).code, 2, "a limit docker run reads");
  assert.equal((await cli(f, ["machine", "add", "s1", "--on", "big", "--memory", "4g"], { tty: true, ssh: r.t })).code, 2, "--memory belongs to a simulated machine");
  assert.equal(r.calls.length, 0, "nothing reached the host while refused");
  const add = await cli(f, ["machine", "add", "s1", "--on", "big", "--simulated", "--memory", "2g", "--cpus", "1.5", "--json"], { tty: true, ssh: r.t });
  assert.equal(add.code, 0, add.stderr);
  const call = r.calls[0] as { alias: string; command: string; input: string };
  assert.equal(call.alias, "big-host");
  assert.match(call.command, /docker run "\$@" ae-sim-base:2/);
  assert.match(call.command, /--privileged/);
  assert.match(call.command, /'s1' '2g' '1\.5'$/);
  assert.match(call.input, /^FROM ubuntu:24\.04/, "the image comes on standard input");
  const rec = (await cli(f, ["machine", "list", "--json"])).json().machines.find((m: { name: string }) => m.name === "s1");
  assert.deepEqual(rec.simulated, { on: "big", container: "ae-sim-s1", network: "ae-sim-s1", volume: "ae-sim-s1-docker", memory: "2g", cpus: "1.5" });
  assert.equal((await cli(f, ["machine", "add", "s2", "--on", "s1", "--simulated"], { tty: true, ssh: r.t })).code, 2, "not on a simulated machine");
});

test("a simulated machine is reached through its real machine: docker exec, a Git push over ext::, nothing by its own alias", async () => {
  const r = recorder();
  const t = simTransport(r.t, "big-host", { container: "ae-sim-s1" }, () => "/root/.event4u/environment-runtime/node/bin/node");
  await t.exec("ignored", remoteCommand(["agent-environment", "status", "--json"], { cwd: "/x y" }), { input: "in" });
  const c = r.calls[0] as { alias: string; command: string; input: string };
  assert.equal(c.alias, "big-host");
  const words = spawnSync("sh", ["-c", `set -- ${c.command}; printf '%s\\0' "$@"`], { encoding: "utf8" }).stdout.split("\0").slice(0, -1);
  assert.deepEqual(words.slice(0, 6), ["docker", "exec", "-i", "ae-sim-s1", "sh", "-c"]);
  assert.equal(words[6], `cd '/x y' && 'agent-environment' 'status' '--json'`, "the inner command reaches the container's shell unchanged");
  assert.equal(c.input, "in");
  assert.equal(t.gitUrl("ignored", "/root/store/a"), "ext::ssh -o BatchMode=yes -o ConnectTimeout=15 -- big-host docker exec -i ae-sim-s1 git %s /root/store/a");
  assert.deepEqual(t.gitEnv(), { GIT_SSH_COMMAND: "ssh" }, "ext is allowed per push in runGit, never in the environment");
});

test("the way out: uninstall --data removes a simulated machine's container, network and volume; its real machine waits for it", async (t) => {
  const f = fixture(t);
  registry(f, [{ name: "s1", installed: true }]);
  const r = recorder((_a, cmd) => (/status.*--json.*--read-only/.test(cmd) ? { stdout: JSON.stringify({ contract: 1, environments: [{ id: "shop.main" }] }) } : {}));
  assert.equal((await cli(f, ["machine", "uninstall", "big", "--data"], { tty: true, ssh: r.t })).code, 2, "the real machine still carries s1");
  assert.equal((await cli(f, ["machine", "remove", "big", "--force"], { tty: true, ssh: r.t })).code, 2, "not even with --force");
  assert.equal((await cli(f, ["machine", "uninstall", "s1"], { tty: true, ssh: r.t })).code, 2, "environments first: --data");
  const u = await cli(f, ["machine", "uninstall", "s1", "--data", "--json"], { tty: true, ssh: r.t });
  assert.equal(u.code, 0, u.stderr);
  assert.equal(u.json().destroyed, "ae-sim-s1");
  const destroy = r.calls.at(-1) as { alias: string; command: string };
  assert.equal(destroy.alias, "big-host");
  assert.match(destroy.command, /docker rm -f "\$C"/);
  assert.match(destroy.command, /'s1'$/);
  assert.ok(!/docker exec/.test(destroy.command.split("docker rm")[0] ?? ""), "the destroy runs on the real machine, not inside");
  assert.ok(r.calls.some((x) => /^'docker' 'exec' '-i' 'ae-sim-s1'/.test(x.command) && /remove.*shop\.main.*--data/.test(x.command)), "the environment was removed inside first");
});

test("a container's memory limit is the engine's memory for the machine verdict (2.2)", async () => {
  assert.equal(cgroupMemoryLimit(() => "2147483648\n"), 2147483648);
  assert.equal(cgroupMemoryLimit(() => "max\n"), null);
  assert.equal(cgroupMemoryLimit(() => {
    throw new Error("ENOENT");
  }), null);
  const engine = { run: async (args: string[]) => (args[0] === "info" ? { code: 0, stdout: String(32 * 1024 ** 3), stderr: "" } : args[0] === "ps" ? { code: 0, stdout: "", stderr: "" } : { code: 0, stdout: "", stderr: "" }) };
  const capped = await readEngine(engine as never, () => 2 * 1024 ** 3);
  assert.equal(capped.totalBytes, 2 * 1024 ** 3, "the limit, not the host's 32 GiB");
  const free = await readEngine(engine as never, () => null);
  assert.equal(free.totalBytes, 32 * 1024 ** 3);
});
