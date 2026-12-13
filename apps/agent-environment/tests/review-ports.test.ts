// Behaviours ported from the parallel Phase 1 build that reached main as PR #136
// (its doctor, init, sources, stores and no-exec tests), rewritten against this
// implementation: YAML merge keys, Compose defaults never in any output, only a
// fixed host port is a finding, CRLF reads the same, the home never inside a Git
// work tree, `home` lists the stores, --version/help as JSON, and init (and
// project, from PR #139) run no process.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { fixesHostPort, maskInterpolation, readYamlSource } from "../src/sources.js";
import { APP_DIR, CLI, cli, fixture, spawnCli, tempDir } from "./helpers.js";

const FIXTURES = path.join(APP_DIR, "tests", "fixtures");
const REVIEW = fs.readFileSync(path.join(FIXTURES, "review-compose", "compose.yaml"), "utf8");
/** Every made-up default word in the review fixture: none may reach any output. */
const DEFAULT_WORDS = /fake-[a-z-]*default-value|demo-secret-value|\/opt\/fake-data/;

test("merge keys: a service gets its anchor's keys; an explicit key wins", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "compose.yaml");
  fs.writeFileSync(file, REVIEW);
  const s = readYamlSource(file);
  assert.ok(s?.data);
  assert.equal(s.data.services.merged.privileged, true);
  assert.equal(s.data.services.merged.container_name, "merged-name");
  assert.equal(s.data.services.overridden.privileged, false, "the explicit key wins over the merged one");
});

test("doctor reads merged keys and never prints a Compose default, in text or JSON", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.main, "compose.yml"), REVIEW);
  const j = await cli(f, ["doctor", "--json"]);
  const rows = j.json().findings as { check: string; detail: string }[];
  assert.ok(rows.some((r) => r.check === "privileged" && /^merged runs privileged/.test(r.detail)), JSON.stringify(rows));
  assert.ok(!rows.some((r) => r.check === "privileged" && /^overridden runs privileged/.test(r.detail)));
  assert.ok(rows.some((r) => r.check === "fixed-container-name" && r.detail.includes("${CNAME:-…}")));
  assert.doesNotMatch(j.stdout, DEFAULT_WORDS);
  const human = await cli(f, ["doctor"]);
  assert.doesNotMatch(human.stdout + human.stderr, DEFAULT_WORDS);
});

test("init never carries a Compose default into its proposal, printed or as JSON", async (t) => {
  const f = fixture(t);
  fs.rmSync(path.join(f.main, "agent-environment.yml"), { force: true });
  fs.writeFileSync(path.join(f.main, "compose.yml"), REVIEW);
  for (const args of [["init", "--print"], ["init", "--print", "--json"]]) {
    const r = await cli(f, args);
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, DEFAULT_WORDS, args.join(" "));
  }
});

test("maskInterpolation keeps the name and operator, drops the word, nested braces included", () => {
  assert.equal(maskInterpolation("${A:-x}:${B-y}/${C:?need it} ${D} $E"), "${A:-…}:${B-…}/${C:?…} ${D} $E");
  assert.equal(maskInterpolation("${A:-${B:-deep}}/tail"), "${A:-…}/tail");
  assert.equal(maskInterpolation("${A:+on}"), "${A:+…}");
});

test("only a fixed host port is a published-port finding; a bare container port or an empty host side is not", async (t) => {
  assert.equal(fixesHostPort("8080"), false);
  assert.equal(fixesHostPort("127.0.0.1::80"), false);
  assert.equal(fixesHostPort("9000:80"), true);
  assert.equal(fixesHostPort("127.0.0.1:9000:80/udp"), true);
  assert.equal(fixesHostPort("${PORT:-9000}:80"), true);
  assert.equal(fixesHostPort({ target: 80 }), false);
  assert.equal(fixesHostPort({ target: 80, published: "9000" }), true);
  const f = fixture(t);
  fs.writeFileSync(path.join(f.main, "compose.yml"), `services:\n  web:\n    image: nginx\n    ports: ["8080", "127.0.0.1::81"]\n  api:\n    image: busybox\n    ports: ["9000:80"]\n`);
  const rows = (await cli(f, ["doctor", "--json"])).json().findings as { check: string; detail: string }[];
  assert.deepEqual(rows.filter((r) => r.check === "published-port").map((r) => r.detail.split(" ")[0]), ["api"]);
});

test("CRLF Compose files give the same doctor findings as LF", async (t) => {
  const lf = fixture(t);
  fs.writeFileSync(path.join(lf.main, "compose.yml"), REVIEW);
  const crlf = fixture(t);
  fs.writeFileSync(path.join(crlf.main, "compose.yml"), REVIEW.replace(/\n/g, "\r\n"));
  const strip = (r: { json(): any }, root: string) => (r.json().findings as { check: string; line: number; detail: string }[]).map((x) => [x.check, x.line, x.detail.replaceAll(root, "<root>")]);
  assert.deepEqual(strip(await cli(crlf, ["doctor", "--json"]), crlf.root), strip(await cli(lf, ["doctor", "--json"]), lf.root));
});

test("a home inside a Git work tree is refused for writing and nothing lands there; reading stays allowed", async (t) => {
  const f = fixture(t);
  const inside = path.join(f.main, "state", "ae-home");
  const env = { EVENT4U_ENVIRONMENT_HOME: inside };
  const r = await cli(f, ["settings", "set", "clock.lifetime", "4h", "--json"], { env });
  assert.equal(r.code, 2, r.stdout);
  assert.match(r.json().error.message, /lies inside the Git work tree/);
  assert.equal(fs.existsSync(inside), false);
  assert.equal((await cli(f, ["status", "--json"], { env })).code, 0, "a read of an absent home is fine");
  // Through a symlink that points into the checkout: refused the same.
  const link = path.join(f.root, "linked-home");
  fs.mkdirSync(path.join(f.main, "state"), { recursive: true });
  fs.symlinkSync(path.join(f.main, "state"), link);
  assert.equal((await cli(f, ["settings", "set", "clock.lifetime", "4h"], { env: { EVENT4U_ENVIRONMENT_HOME: path.join(link, "h") } })).code, 2);
});

test("home lists every store of the home with its path and delete path, and creates nothing", (t) => {
  const home = path.join(tempDir(t), "home");
  const r = spawnCli(["home", "--json"], { EVENT4U_ENVIRONMENT_HOME: home });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.deepEqual([j.contract, j.home, j.exists], [1, home, false]);
  const declared = (JSON.parse(fs.readFileSync(path.join(APP_DIR, "store-manifest.json"), "utf8")).stores as { name: string; root: string; path: string }[]).filter((s) => s.root === "home" && s.path.startsWith(".event4u/environment/"));
  assert.deepEqual(j.stores.map((s: any) => s.name), declared.map((s) => s.name));
  for (const s of j.stores) {
    assert.ok(s.path.startsWith(home), s.path);
    assert.ok(s.delete_path, s.name);
  }
  // A machine's copy of the sent trees holds the named secret keys (another-machine roadmap 1.1); nothing else joins.
  assert.deepEqual(j.stores.filter((s: any) => s.secrets).map((s: any) => s.name).sort(), ["environment-machine-sources", "environment-rendered", "environment-share-credential"]);
  const setups = j.stores.find((s: any) => s.name === "environment-setups");
  assert.equal(setups?.path, path.join(home, "setups", "<project>-<12 hex>.json"), "setup's record (PR #139) is listed with its way out");
  assert.match(setups.delete_path, /setup --undo/);
  assert.equal(fs.existsSync(home), false);
});

test("--version and help with --json print the JSON contract", (t) => {
  const home = path.join(tempDir(t), "home");
  const v = JSON.parse(spawnCli(["--version", "--json"], { EVENT4U_ENVIRONMENT_HOME: home }).stdout);
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8"));
  assert.deepEqual(v, { contract: 1, version: pkg.version });
  const h = JSON.parse(spawnCli(["help", "--json"], { EVENT4U_ENVIRONMENT_HOME: home }).stdout);
  assert.equal(h.contract, 1);
  assert.match(h.help, /^usage: agent-environment|agent-environment/);
  assert.equal(fs.existsSync(home), false);
});

const PRELOAD = pathToFileURL(path.join(FIXTURES, "cmd-review-no-exec", "block-exec.mjs")).href;

function blocked(home: string, cwd: string, script: string, args: string[]) {
  const r = spawnSync(process.execPath, ["--import", PRELOAD, script, ...args], { cwd, env: { ...process.env, EVENT4U_ENVIRONMENT_HOME: home }, input: "", encoding: "utf8", timeout: 60_000 });
  if (r.error) throw r.error;
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

test("init and home start no process: they succeed with every process starter blocked (and the block is real)", (t) => {
  const home = path.join(tempDir(t), "home");
  const sanity = blocked(home, tempDir(t), path.join(FIXTURES, "cmd-review-no-exec", "spawns.mjs"), []);
  assert.notEqual(sanity.status, 0);
  assert.match(sanity.stderr, /child_process\.spawnSync is blocked/);
  const f = fixture(t);
  fs.rmSync(path.join(f.main, "agent-environment.yml"), { force: true });
  const init = blocked(home, f.main, CLI, ["init", "--print", "--json"]);
  assert.equal(init.status, 0, init.stderr);
  assert.equal(blocked(home, f.main, CLI, ["home", "--json"]).status, 0);
});

test("project (the environment repository's reader) succeeds with every process starter blocked", (t) => {
  const repo = path.join(tempDir(t), "shop-environment");
  fs.mkdirSync(path.join(repo, "shop-api", ".git"), { recursive: true });
  fs.writeFileSync(path.join(repo, "agent-environment.yml"), "schema: 1\nname: shop\nproject:\n  members:\n    api: { path: shop-api }\n");
  const r = blocked(path.join(tempDir(t), "home"), path.join(repo, "shop-api"), CLI, ["project", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).members[0].state, "present");
});
