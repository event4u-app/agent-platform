// road-to-an-environment-repository-per-project 4.1, the CLI surface: `project import-environment` and
// `project share-environment` against a stand-in `agent-environment` first on PATH (git stays reachable
// behind it). Never a real agent-environment, never a real agent session; a temporary home.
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
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
if (args[0] === "project" && args[1] === "init") out({ ...JSON.parse(process.env.ENV_STUB_UPDATE), written: args.includes("--write") });
else if (args[0] === "project") out(JSON.parse(process.env.ENV_STUB_VIEW));
else out({ contract: 1 });
`;

function stub(): { bin: string; log: string } {
  const bin = tmp("envimp-bin-");
  const log = path.join(tmp("envimp-log-"), "calls.jsonl");
  fs.writeFileSync(log, "");
  if (process.platform === "win32") {
    const dir = path.join(bin, "node_modules", "@event4u", "agent-environment");
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.js"), STUB);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
    fs.writeFileSync(path.join(bin, "agent-environment.cmd"), "@exit /b 9\r\n");
  } else {
    const script = path.join(tmp("envimp-stub-"), "stub.mjs");
    fs.writeFileSync(script, STUB);
    fs.writeFileSync(path.join(bin, "agent-environment"), `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, { mode: 0o755 });
  }
  return { bin, log };
}

function gitRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["-C", dir, "init", "-q", "-b", "main"]);
  return fs.realpathSync.native(dir);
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

test("project import-environment <dir> --json makes the project from the checked-out members; share-environment shows, then writes at the version", gate, () => {
  const home = tmp("envimp-home-");
  const repo = path.join(tmp("envimp-root-"), "shop-environment");
  const api = gitRepo(path.join(repo, "shop-api"));
  const admin = gitRepo(path.join(repo, "shop-admin"));
  fs.writeFileSync(path.join(repo, "agent-environment.yml"), "schema: 1\nname: shop\nproject:\n  main: api\n  members:\n    api:\n      path: shop-api\n");
  const s = stub();
  const viewJson = JSON.stringify({ contract: 1, repository: repo, name: "shop", main: "api", members: [{ name: "api", path: "shop-api", dir: api, main: true, state: "present" }, { name: "docs", path: "shop-docs", dir: path.join(repo, "shop-docs"), main: false, state: "missing" }], modules: [] });
  const update = JSON.stringify({ contract: 1, update: true, version: "0123456789abcdef", changes: [{ change: "add", member: "shop-admin", path: "shop-admin" }], yaml: "…" });
  const env = { ENV_STUB_VIEW: viewJson, ENV_STUB_UPDATE: update };

  const r = run(home, s, ["project", "import-environment", repo, "--json"], env);
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.ok, true);
  assert.equal(o.written, true);
  assert.equal(o.project.environment, repo);
  assert.deepEqual(o.project.members.map((m: { path: string; main: boolean }) => [m.path, m.main]), [[api, true]]);
  assert.deepEqual(o.missing, [{ name: "docs", path: "shop-docs", state: "missing" }]);
  const id = o.project.id as string;

  const text = run(home, s, ["project", "import-environment", repo], env);
  assert.match(text.stdout, /already holds every checked-out member/);
  assert.ok(text.stdout.includes(`(agent-nexus project setup ${repo} clones them): docs`), text.stdout);

  assert.equal(run(home, s, ["project", "add-repo", id, admin, "--json"], env).status, 0);
  const shown = run(home, s, ["project", "share-environment", id], env);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /would gain: shop-admin \(shop-admin\)/);
  assert.match(shown.stdout, new RegExp(`share-environment ${id} --write --expect 0123456789abcdef`));
  const w = run(home, s, ["project", "share-environment", id, "--write", "--expect", "0123456789abcdef", "--json"], env);
  assert.equal(w.status, 0, w.stderr);
  assert.equal(JSON.parse(w.stdout).written, true);
  const calls = fs.readFileSync(s.log, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { args: string[] });
  assert.deepEqual(calls.at(-1)!.args, ["project", "init", "--json", `--into=${repo}`, "--expect=0123456789abcdef", `--repo=shop-admin=${admin}`, "--update", "--write"]);

  const refused = run(home, s, ["project", "share-environment", id, "--write", "--json"], env);
  assert.equal(refused.status, 1);
  assert.equal(JSON.parse(refused.stdout).error, "bad-value");
  const removed = run(home, s, ["project", "remove", id, "--json"], env);
  assert.equal(removed.status, 0, "the way out: the project and its link go, no folder is touched");
  assert.ok(fs.existsSync(path.join(repo, "agent-environment.yml")) && fs.existsSync(api));
});
