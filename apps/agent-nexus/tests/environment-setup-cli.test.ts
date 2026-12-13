// road-to-an-environment-repository-per-project 2.1b, the CLI surface: `agent-nexus project setup`
// against a stand-in `agent-environment` first on PATH. The stand-in records its arguments and the
// folder it ran in and answers with a fixed result: nothing is cloned, no remote is contacted, no real
// agent-environment and no agent session runs; a temporary home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const tmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

const STUB = `import * as fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.ENV_STUB_LOG, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
if (args[0] === "setup") {
  process.stdout.write(process.env.ENV_STUB_SETUP + "\\n");
  process.exit(Number(process.env.ENV_STUB_EXIT ?? "0"));
}
process.stdout.write(JSON.stringify({ contract: 1 }) + "\\n");
`;

function stub(): { bin: string; log: string } {
  const bin = tmp("envset-bin-");
  const log = path.join(tmp("envset-log-"), "calls.jsonl");
  fs.writeFileSync(log, "");
  if (process.platform === "win32") {
    const dir = path.join(bin, "node_modules", "@event4u", "agent-environment");
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.js"), STUB);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
    fs.writeFileSync(path.join(bin, "agent-environment.cmd"), "@exit /b 9\r\n");
  } else {
    const script = path.join(tmp("envset-stub-"), "stub.mjs");
    fs.writeFileSync(script, STUB);
    fs.writeFileSync(path.join(bin, "agent-environment"), `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, { mode: 0o755 });
  }
  return { bin, log };
}

function run(home: string, s: { bin: string; log: string }, args: string[], env: Record<string, string>) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: home,
    env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1", PATH: `${s.bin}${path.delimiter}${process.env.PATH ?? ""}`, ENV_STUB_LOG: s.log, ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

const calls = (log: string) => fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; cwd: string });

function envRepo(): string {
  const repo = path.join(tmp("envset-root-"), "shop-environment");
  fs.mkdirSync(path.join(repo, "shop-api"), { recursive: true });
  execFileSync("git", ["-C", path.join(repo, "shop-api"), "init", "-q", "-b", "main"]);
  fs.writeFileSync(path.join(repo, "agent-environment.yml"), "schema: 1\nname: shop\nproject:\n  main: api\n  members:\n    api:\n      path: shop-api\n");
  return repo;
}

const result = (repo: string, ok: boolean) =>
  JSON.stringify({
    contract: 1,
    repository: repo,
    file: path.join(repo, "agent-environment.yml"),
    name: "shop",
    members: [
      { name: "api", path: "shop-api", dir: path.join(repo, "shop-api"), result: "fetched", reason: null },
      { name: "web", path: "shop-web", dir: path.join(repo, "shop-web"), result: ok ? "cloned" : "failed", reason: ok ? null : "git clone exited 128" },
      { name: "docs", path: "shop-docs", dir: path.join(repo, "shop-docs"), result: "skipped", reason: "optional: setup --with docs" },
    ],
    record: path.join(home0, "setups", "shop.json"),
    ok,
    unignored: ok ? [] : ["shop-web"],
  });
const home0 = os.tmpdir();

test("project setup <dir>: says it is cloning, runs agent-environment setup in that folder, shows each member's outcome", gate, () => {
  const home = tmp("envset-home-");
  const repo = envRepo();
  const s = stub();
  const r = run(home, s, ["project", "setup", repo, "--with", "docs,web"], { ENV_STUB_SETUP: result(repo, true) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Cloning the missing members of .*shop-environment.* and fetching the others/, "a line before the wait");
  assert.match(r.stdout, /api\s+shop-api\s+fetched/);
  assert.match(r.stdout, /web\s+shop-web\s+cloned/);
  assert.match(r.stdout, /docs\s+shop-docs\s+skipped\s+\(optional: setup --with docs\)/);
  assert.match(r.stdout, /agent-nexus project setup .* --undo/, "the way out is named");
  assert.match(r.stdout, /agent-nexus project import-environment /, "the next step: a project from the members");
  const c = calls(s.log);
  assert.equal(c.length, 1);
  assert.deepEqual(c[0]!.args, ["setup", "--json", `--dir=${repo}`, "--with=docs", "--with=web"]);
  assert.equal(fs.realpathSync.native(c[0]!.cwd), repo);
});

test("project setup --json passes the product's answer on, and nothing else is printed to stdout", gate, () => {
  const home = tmp("envset-home-");
  const repo = envRepo();
  const s = stub();
  const r = run(home, s, ["project", "setup", repo, "--json"], { ENV_STUB_SETUP: result(repo, true) });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), JSON.parse(result(repo, true)));
  assert.doesNotMatch(r.stderr, /Cloning/, "--json is read by a program: no progress line");
});

test("project setup: a member that failed exits 1 with every member's outcome", gate, () => {
  const home = tmp("envset-home-");
  const repo = envRepo();
  const s = stub();
  const env = { ENV_STUB_SETUP: result(repo, false), ENV_STUB_EXIT: "1" };
  const j = run(home, s, ["project", "setup", repo, "--json"], env);
  assert.equal(j.status, 1);
  assert.equal(JSON.parse(j.stdout).ok, false);
  const t = run(home, s, ["project", "setup", repo], env);
  assert.equal(t.status, 1);
  assert.match(t.stdout, /web\s+shop-web\s+failed\s+\(git clone exited 128\)/);
  assert.match(t.stdout, /not ignored by shop-environment's Git: .*shop-web/);
});

test("project setup --undo removes what setup cloned (the way out); --project finds the repository above the main member", gate, () => {
  const home = tmp("envset-home-");
  const repo = envRepo();
  const s = stub();
  const undo = JSON.stringify({ contract: 1, repository: repo, name: "shop", removed: [{ name: "web", dir: path.join(repo, "shop-web") }], kept: [{ name: "docs", dir: path.join(repo, "shop-docs"), reason: "it has changes" }], record: null, note: null });
  const added = run(home, s, ["project", "add", path.join(repo, "shop-api"), "--json"], {});
  assert.equal(added.status, 0, added.stderr);
  const id = JSON.parse(added.stdout).projects[0].id as string;
  const r = run(home, s, ["project", "setup", "--project", id, "--undo"], { ENV_STUB_SETUP: undo });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Removing what setup cloned in .*shop-environment/);
  assert.match(r.stdout, /web\s+.*shop-web\s+removed/);
  assert.match(r.stdout, /docs\s+.*shop-docs\s+kept\s+\(it has changes\)/);
  const c = calls(s.log).at(-1)!;
  assert.deepEqual(c.args, ["setup", "--json", `--dir=${repo}`, "--undo"]);
  assert.equal(fs.realpathSync.native(c.cwd), repo);
});

test("project setup refused: no folder and no project is a usage error; the product's refusal is an error, exit 1", gate, () => {
  const home = tmp("envset-home-");
  const repo = envRepo();
  const s = stub();
  const usage = run(home, s, ["project", "setup"], {});
  assert.notEqual(usage.status, 0);
  assert.match(usage.stderr, /project setup/);
  assert.equal(calls(s.log).length, 0, "nothing ran");
  const refusal = JSON.stringify({ contract: 1, error: { exit: 1, message: `no environment repository above ${repo}` } });
  const r = run(home, s, ["project", "setup", repo, "--json"], { ENV_STUB_SETUP: refusal, ENV_STUB_EXIT: "1" });
  assert.equal(r.status, 1);
  const o = JSON.parse(r.stdout);
  assert.equal(o.ok, false);
  assert.equal(o.error, "environment-refused");
  assert.match(o.message, /no environment repository above/);
});
