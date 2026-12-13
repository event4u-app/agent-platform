// road-to-an-environment-repository-per-project 2.1b: `agent-nexus project setup` passes `setup`
// (and `setup --undo`) through the bridge to Agent Environment, which clones the members its
// agent-environment.yml names. Nexus parses nothing of that file and clones nothing itself: one
// `agent-environment setup --json` call, run in the environment repository's folder, with a timeout
// a clone fits in. The spawn is injected: no real agent-environment runs, nothing is cloned.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { READ_TIMEOUT_MS, SETUP_TIMEOUT_MS, timeoutFor, type EnvironmentDeps, type EnvironmentSpawn } from "../src/environment.js";
import { setupEnvironment, setupText, undoText } from "../src/environment-setup.js";
import { createProject, linkEnvironment, ProjectError } from "../src/projects.js";
import { RPC_METHODS } from "../src/remote.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");
const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-envsetup-")));

function envRepo(root: string): { repo: string; api: string } {
  const repo = path.join(root, "shop-environment");
  const api = path.join(repo, "shop-api");
  fs.mkdirSync(path.join(api, ".git"), { recursive: true });
  fs.writeFileSync(path.join(repo, "agent-environment.yml"), "schema: 1\nname: shop\nproject:\n  main: api\n  members:\n    api:\n      path: shop-api\n");
  return { repo, api };
}

const RESULT = (repo: string, ok = true) => ({
  contract: 1,
  repository: repo,
  file: path.join(repo, "agent-environment.yml"),
  name: "shop",
  members: [
    { name: "api", path: "shop-api", dir: path.join(repo, "shop-api"), result: "fetched", reason: null },
    { name: "web", path: "shop-web", dir: path.join(repo, "shop-web"), result: ok ? "cloned" : "failed", reason: ok ? null : "clone failed" },
  ],
  record: path.join(repo, "record.json"),
  ok,
  unignored: [],
});

function fake(answer: (args: string[]) => { status: number; json: unknown }): { deps: EnvironmentDeps; calls: { args: string[]; cwd: string; timeoutMs: number; terminal: boolean }[] } {
  const calls: { args: string[]; cwd: string; timeoutMs: number; terminal: boolean }[] = [];
  const spawn: EnvironmentSpawn = (_cmd, args, cwd, _env, timeoutMs, terminal) => {
    calls.push({ args, cwd, timeoutMs, terminal });
    const a = answer(args);
    return { status: a.status, stdout: JSON.stringify(a.json), timedOut: false, failed: false };
  };
  return { deps: { find: () => ({ file: "agent-environment", prefix: [] }), spawn, terminal: true }, calls };
}

test("setup clones: it gets a timeout of its own, not a read's 10 s (a clone of several members takes minutes)", () => {
  assert.equal(SETUP_TIMEOUT_MS, 30 * 60_000);
  assert.ok(SETUP_TIMEOUT_MS > READ_TIMEOUT_MS);
  assert.equal(timeoutFor(["setup", "--json", "--dir=/w/shop-environment"]), SETUP_TIMEOUT_MS);
  assert.equal(timeoutFor(["setup", "--json", "--dir=/w/shop-environment", "--with=web"]), SETUP_TIMEOUT_MS);
  assert.equal(timeoutFor(["setup", "--json", "--dir=/w/shop-environment", "--undo"]), SETUP_TIMEOUT_MS, "undo checks and removes whole checkouts");
});

test("project setup <dir>: one `setup --json --dir=<dir>` call, run in that folder, with setup's timeout and no terminal", () => {
  const { repo } = envRepo(tmp());
  const f = fake(() => ({ status: 0, json: RESULT(repo) }));
  const r = setupEnvironment({ dir: repo, with: ["web", "docs"], undo: false }, { deps: f.deps });
  assert.equal(r.exit, 0);
  assert.deepEqual(r.json, RESULT(repo), "the product's answer is passed on as it is");
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0]!.args, ["setup", "--json", `--dir=${repo}`, "--with=web", "--with=docs"]);
  assert.equal(f.calls[0]!.cwd, repo, "the product finds the file from the folder it runs in");
  assert.equal(f.calls[0]!.timeoutMs, SETUP_TIMEOUT_MS);
  assert.equal(f.calls[0]!.terminal, false, "setup asks nothing at a terminal");
});

test("project setup --undo passes --undo; a relative folder is made absolute", () => {
  const { repo } = envRepo(tmp());
  const undo = { contract: 1, repository: repo, name: "shop", removed: [{ name: "web", dir: path.join(repo, "shop-web") }], kept: [], record: null, note: null };
  const f = fake(() => ({ status: 0, json: undo }));
  const rel = path.relative(process.cwd(), repo);
  const r = setupEnvironment({ dir: rel, with: [], undo: true }, { deps: f.deps });
  assert.equal(r.exit, 0);
  assert.deepEqual(f.calls[0]!.args, ["setup", "--json", `--dir=${repo}`, "--undo"]);
  assert.equal(f.calls[0]!.cwd, repo);
});

test("a member that failed: exit 1 with the product's per-member answer, not an error", () => {
  const { repo } = envRepo(tmp());
  const f = fake(() => ({ status: 1, json: RESULT(repo, false) }));
  const r = setupEnvironment({ dir: repo, with: [], undo: false }, { deps: f.deps });
  assert.equal(r.exit, 1);
  assert.equal((r.json as { ok: boolean }).ok, false);
});

test("--project: the repository the project was imported from, else the one above its main member; none is refused before any call", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo, api } = envRepo(root);
  const f = fake(() => ({ status: 0, json: RESULT(repo) }));

  const above = createProject("Shop", [api], { file });
  setupEnvironment({ project: above.id, with: [], undo: false }, { file, deps: f.deps });
  assert.equal(f.calls.at(-1)!.cwd, repo, "the repository above the main member");

  const elsewhere = path.join(tmp(), "loose");
  fs.mkdirSync(path.join(elsewhere, ".git"), { recursive: true });
  const linked = linkEnvironment(null, repo, [elsewhere], { file, name: "Linked", main: elsewhere }).project;
  setupEnvironment({ project: linked.id, with: [], undo: false }, { file, deps: f.deps });
  assert.equal(f.calls.at(-1)!.cwd, repo, "the link wins over where the main member lies");

  const lonely = path.join(tmp(), "lonely");
  fs.mkdirSync(path.join(lonely, ".git"), { recursive: true });
  const none = createProject("Lonely", [lonely], { file });
  const before = f.calls.length;
  assert.throws(() => setupEnvironment({ project: none.id, with: [], undo: false }, { file, deps: f.deps }), (e: unknown) => e instanceof ProjectError && e.code === "no-environment");
  assert.equal(f.calls.length, before, "nothing ran");
  assert.throws(() => setupEnvironment({ with: [], undo: false }, { file, deps: f.deps }), (e: unknown) => e instanceof ProjectError && e.code === "no-environment");
});

test("the product refusing, not answering, or absent: an error naming it, never a result", () => {
  const { repo } = envRepo(tmp());
  const refusing = fake(() => ({ status: 2, json: { contract: 1, error: { exit: 2, message: "a nested environment repository is refused" } } }));
  assert.throws(() => setupEnvironment({ dir: repo, with: [], undo: true }, { deps: refusing.deps }), (e: unknown) => e instanceof ProjectError && e.code === "environment-refused" && /nested environment repository/.test(e.message));
  // No environment repository above the folder: the product exits 1 with an error, not a member list.
  const none = fake(() => ({ status: 1, json: { contract: 1, error: { code: "no-environment-repository", message: "no agent-environment.yml with a project section" } } }));
  assert.throws(() => setupEnvironment({ dir: repo, with: [], undo: false }, { deps: none.deps }), (e: unknown) => e instanceof ProjectError && e.code === "environment-refused");
  assert.throws(() => setupEnvironment({ dir: repo, with: [], undo: false }, { deps: { find: () => null } }), (e: unknown) => e instanceof ProjectError && e.code === "environment-absent");
  const timedOut: EnvironmentDeps = { find: () => ({ file: "x", prefix: [] }), spawn: () => ({ status: null, stdout: "", timedOut: true, failed: true }) };
  assert.throws(() => setupEnvironment({ dir: repo, with: [], undo: false }, { deps: timedOut }), (e: unknown) => e instanceof ProjectError && e.code === "environment-refused" && /timeout/.test(e.message));
});

test("no remote method name and no MCP tool name of Nexus is a setup, clone or project one (a closed list each; the window's side is in the allowlist cases)", () => {
  for (const m of Object.keys(RPC_METHODS)) assert.doesNotMatch(m, /setup|clone|project/i, m);
  const mcp = fs.readFileSync(path.join(SRC, "link", "mcp.ts"), "utf8");
  const tools = [...mcp.matchAll(/name: "([a-z_]+)"/g)].map((m) => m[1]!);
  assert.ok(tools.length > 3, "the tool names were found");
  for (const t of tools) assert.doesNotMatch(t, /setup|clone|project/, t);
});

test("the text form prints the product's strings inert: terminal controls and bidi overrides from a Git message become visible", () => {
  const evil = "\u001b[2J\u001b]8;;http://x\u0007click\u202e\r";
  const json = { ...RESULT("/w/shop-environment", false), name: `shop${evil}` };
  (json.members[1] as { reason: string | null }).reason = `git clone exited 128: ${evil}`;
  const text = setupText(json as unknown as Record<string, unknown>);
  assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/, "only line breaks between rows");
  assert.match(text, /\\u001b\[2J/);
  const undo = undoText({ repository: "/w/shop-environment", name: "shop", removed: [{ name: `web${evil}`, dir: "/w/x" }], kept: [{ name: "docs", dir: "/w/d", reason: evil }], record: null, note: evil });
  assert.doesNotMatch(undo, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
});

test("5.5a: setup refused because the repository is not the pinned folder: its own code, with the way back", () => {
  const { repo } = envRepo(tmp());
  const pinned = fake(() => ({ status: 2, json: { contract: 1, error: { exit: 2, code: "root-pin-mismatch", kind: "moved", repository: "/new/shop-environment", message: "the environment repository pinned at /old/shop-environment is now at /new/shop-environment; nothing in it is read.", repin: "agent-environment project pin --dir /new/shop-environment", unpin: "agent-environment project unpin --dir /old/shop-environment" } } }));
  for (const undo of [false, true])
    assert.throws(() => setupEnvironment({ dir: repo, with: [], undo }, { deps: pinned.deps }), (e: unknown) => e instanceof ProjectError && e.code === "environment-pin-mismatch" && /agent-environment project pin --dir/.test(e.message));
});

test("--undo with --with is refused here, before any call: undo removes what setup cloned, whatever was switched on", () => {
  const { repo } = envRepo(tmp());
  const f = fake(() => ({ status: 0, json: {} }));
  assert.throws(() => setupEnvironment({ dir: repo, with: ["web"], undo: true }, { deps: f.deps }), (e: unknown) => e instanceof ProjectError && e.code === "bad-value" && /--undo takes no --with/.test(e.message));
  assert.equal(f.calls.length, 0);
});

test("a refusal's message is inert too", () => {
  const { repo } = envRepo(tmp());
  const f = fake(() => ({ status: 2, json: { contract: 1, error: { exit: 2, message: "bad \u001b[2Jthing" } } }));
  assert.throws(() => setupEnvironment({ dir: repo, with: [], undo: false }, { deps: f.deps }), (e: unknown) => e instanceof ProjectError && !e.message.includes("\u001b") && e.message.includes("\\u001b"));
});

test("a folder and --project together are refused before any call: which repository is meant would be a guess", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo, api } = envRepo(root);
  const p = createProject("Shop", [api], { file });
  const f = fake(() => ({ status: 0, json: {} }));
  assert.throws(() => setupEnvironment({ dir: repo, project: p.id, with: [], undo: false }, { file, deps: f.deps }), (e: unknown) => e instanceof ProjectError && e.code === "bad-value" && /either a folder or --project/.test(e.message));
  assert.equal(f.calls.length, 0);
});
