// road-to-a-memory-that-travels-with-its-owner 3.2/3.3, the CLI half: `agent-nexus space …`
// is a thin bridge to the separate product's CLI `agent-space`. Every call runs one
// `agent-space … --json` and passes its answer through; Nexus stores none of it.
// The tests run the built CLI against a stand-in `agent-space` on a temporary PATH
// (the isolated runner's marker keeps the search to that PATH), never a real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { findSpace, spaceArgs } from "../src/space.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const SRC = path.resolve(HERE, "../../src");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const INSTALL = "npm install -g @event4u/agent-space";
const BODY = "CANARY-space-body-91c2 from a mail";
const HASH = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const STUB = `import * as fs from "node:fs";
const args = process.argv.slice(2);
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch {}
fs.appendFileSync(process.env.SPACE_STUB_LOG, JSON.stringify({ args, stdin, cwd: process.cwd() }) + "\\n");
const mode = process.env.SPACE_STUB_MODE ?? "ok";
const out = (o) => process.stdout.write(JSON.stringify(o, null, 2) + "\\n");
if (mode === "sleep") setTimeout(() => {}, 15000);
else if (mode === "exit1") process.exit(1);
else if (mode === "text") process.stdout.write("hello\\n");
else if (mode === "contract2") out({ contract: 2, entries: [] });
else if (mode === "changed") { out({ contract: 1, error: { exit: 3, message: "entry mj3k2p1qa-4f09c2 changed since the preview; nothing written" } }); process.exit(3); }
else if (mode === "error") { out({ contract: 1, error: { exit: 1, message: "entry abc-123 not found" } }); process.exit(1); }
else if (args[0] === "--version") process.stdout.write("0.1.0\\n");
else if (args[0] === "list") out({ contract: 1, vault: "personal", entries: [{ id: "mj3k2p1qa-4f09c2", zone: "items", kind: "todo", state: "open", title: "Renew the domain", updated: "2026-12-09T08:00:00.000Z" }], unreadable: [] });
else out({ contract: 1, vault: "personal", zone: "items", id: "mj3k2p1qa-4f09c2", hash: "ab", header: { title: "Renew the domain" }, body: stdin, command: args[0] });
`;

interface Stub {
  bin: string;
  log: string;
}

/** A stand-in `agent-space` on its own PATH folder, shaped as npm installs one. */
function stub(): Stub {
  const bin = tmp("space-bin-");
  const log = path.join(tmp("space-log-"), "calls.jsonl");
  fs.writeFileSync(log, "");
  if (process.platform === "win32") {
    // npm's Windows shim: agent-space.cmd beside node_modules/@event4u/agent-space/dist/index.js.
    const entry = path.join(bin, "node_modules", "@event4u", "agent-space", "dist", "index.js");
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, STUB);
    fs.writeFileSync(path.join(bin, "node_modules", "@event4u", "agent-space", "package.json"), JSON.stringify({ type: "module" }));
    fs.writeFileSync(path.join(bin, "agent-space.cmd"), "@exit /b 9\r\n");
  } else {
    const script = path.join(tmp("space-stub-"), "stub.mjs");
    fs.writeFileSync(script, STUB);
    fs.writeFileSync(path.join(bin, "agent-space"), `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, { mode: 0o755 });
  }
  return { bin, log };
}

function calls(s: Stub): { args: string[]; stdin: string; cwd: string }[] {
  return fs.readFileSync(s.log, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

function run(home: string, bin: string, args: string[], o: { mode?: string; log?: string; input?: string } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: home,
    env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1", PATH: bin, SPACE_STUB_MODE: o.mode ?? "ok", SPACE_STUB_LOG: o.log ?? path.join(home, "..", "none.log") },
    encoding: "utf8",
    input: o.input ?? "",
    timeout: 30_000,
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(p) : [p];
  });
}

test("space status --json without agent-space: not installed, the install line, exit 0", gate, () => {
  const home = tmp("space-home-");
  const r = run(home, tmp("space-empty-"), ["space", "status", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { contract: 1, installed: false, install: INSTALL });
  assert.deepEqual(filesUnder(home), []);
});

test("every other space command without agent-space exits non-zero with the install line", gate, () => {
  const home = tmp("space-home-");
  const empty = tmp("space-empty-");
  const j = run(home, empty, ["space", "list", "--json"]);
  assert.notEqual(j.status, 0);
  assert.deepEqual(JSON.parse(j.stdout), { contract: 1, installed: false, install: INSTALL, error: { reason: "not-installed", message: "Agent Space is not installed" } });
  const h = run(home, empty, ["space", "show", "mj3k2p1qa-4f09c2"]);
  assert.notEqual(h.status, 0);
  assert.match(h.stderr, new RegExp(INSTALL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.deepEqual(filesUnder(home), []);
});

test("space status --json with agent-space: installed and its version, one call", gate, () => {
  const s = stub();
  const home = tmp("space-home-");
  const r = run(home, s.bin, ["space", "status", "--json"], { log: s.log });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { contract: 1, installed: true, version: "0.1.0" });
  assert.deepEqual(calls(s).map((c) => c.args), [["--version"]]);
});

test("each sub-command is one agent-space call with --json, its JSON passed through", gate, () => {
  const s = stub();
  const home = tmp("space-home-");
  const repo = tmp("space-repo-");
  const cases: Array<[string[], string[]]> = [
    [["space", "list", "--kind", "todo", "--state", "open", "--zone", "items", "--vault", "work", "--unhanded", "--json"], ["list", "--json", "--kind=todo", "--state=open", "--zone=items", "--vault=work", "--unhanded"]],
    [["space", "list", "--handed-to", repo, "--json"], ["list", "--json", `--handed-to=${repo}`]],
    [["space", "show", "mj3k2p1qa-4f09c2", "--vault", "work", "--json"], ["show", "mj3k2p1qa-4f09c2", "--json", "--vault=work"]],
    [["space", "done", "mj3k2p1qa-4f09c2", "--json"], ["done", "mj3k2p1qa-4f09c2", "--json"]],
    [["space", "drop", "mj3k2p1qa-4f09c2", "--json"], ["drop", "mj3k2p1qa-4f09c2", "--json"]],
    [["space", "hand", "mj3k2p1qa-4f09c2", "--repo", repo, "--as", "knowledge", "--json"], ["hand", "mj3k2p1qa-4f09c2", "--json", `--repo=${repo}`, "--as=knowledge"]],
    [["space", "hand", "mj3k2p1qa-4f09c2", "--repo", repo, "--as", "todo", "--confirm", "--json"], ["hand", "mj3k2p1qa-4f09c2", "--json", `--repo=${repo}`, "--as=todo", "--confirm"]],
    [["space", "hand", "mj3k2p1qa-4f09c2", "--repo", repo, "--as", "note", "--confirm", "--if-hash", HASH, "--json"], ["hand", "mj3k2p1qa-4f09c2", "--json", `--repo=${repo}`, "--as=note", `--if-hash=${HASH}`, "--confirm"]],
  ];
  let n = 0;
  for (const [args, want] of cases) {
    const r = run(home, s.bin, args, { log: s.log });
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.contract, 1);
    n++;
    const all = calls(s);
    assert.equal(all.length, n, `${args.join(" ")}: one agent-space call`);
    assert.deepEqual(all[n - 1]!.args, want);
    assert.notEqual(path.resolve(all[n - 1]!.cwd), path.resolve(home), "agent-space runs in a neutral folder");
  }
  assert.equal(JSON.parse(run(home, s.bin, ["space", "list", "--json"], { log: s.log }).stdout).entries[0].title, "Renew the domain");
  assert.deepEqual(filesUnder(home), [], "no file under the Nexus state folder");
});

test("space add: the body goes to agent-space on stdin, never in its argv", gate, () => {
  const s = stub();
  const home = tmp("space-home-");
  const a = run(home, s.bin, ["space", "add", "--kind", "note", "--title", "Domain", "--body-file", "-", "--project", "widget", "--vault", "work", "--json"], { log: s.log, input: BODY });
  assert.equal(a.status, 0, a.stderr);
  const b = run(home, s.bin, ["space", "add", "--kind", "todo", "--title", "Domain", "--body", BODY, "--json"], { log: s.log });
  assert.equal(b.status, 0, b.stderr);
  const c = calls(s);
  assert.equal(c.length, 2);
  assert.deepEqual(c[0]!.args, ["add", "--json", "--kind=note", "--title=Domain", "--project=widget", "--vault=work", "--body-file=-"]);
  assert.deepEqual(c[1]!.args, ["add", "--json", "--kind=todo", "--title=Domain", "--body-file=-"]);
  for (const call of c) {
    assert.equal(call.stdin, BODY);
    assert.ok(!call.args.some((x) => x.includes("CANARY")), "the body is never an argument");
  }
  assert.deepEqual(filesUnder(home), []);
  assert.ok(!a.stderr.includes("CANARY") && !b.stderr.includes("CANARY"));
});

test("space add --taint marks text taken from a session, mail or chat (D11); nothing else passes", gate, () => {
  const s = stub();
  const home = tmp("space-home-");
  const a = run(home, s.bin, ["space", "add", "--kind", "note", "--title", "From chat", "--taint", "session", "--json"], { log: s.log, input: "" });
  assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(calls(s)[0]!.args, ["add", "--json", "--kind=note", "--title=From chat", "--set=taint=session"]);
  for (const bad of ["secret", "session,owner", "--x"]) {
    // A separate word, as the window and a person pass it: `--taint=value` is refused earlier, as an unknown flag form.
    const r = run(home, s.bin, ["space", "add", "--kind", "note", "--title", "t", "--taint", bad, "--json"], { log: s.log });
    assert.equal(r.status, 2, `--taint ${bad} is refused`);
  }
  assert.equal(calls(s).length, 1, "a refused --taint calls agent-space never");
});

test("agent-space's own JSON error passes through with its exit code", gate, () => {
  const s = stub();
  const home = tmp("space-home-");
  const r = run(home, s.bin, ["space", "show", "abc-123", "--json"], { log: s.log, mode: "error" });
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.stdout), { contract: 1, error: { exit: 1, message: "entry abc-123 not found" } });
});

test("space hand --confirm --if-hash: an entry changed since the preview passes through as exit 3 with agent-space's JSON", gate, () => {
  const s = stub();
  const home = tmp("space-home-");
  const repo = tmp("space-repo-");
  const r = run(home, s.bin, ["space", "hand", "mj3k2p1qa-4f09c2", "--repo", repo, "--as", "note", "--confirm", "--if-hash", HASH, "--json"], { log: s.log, mode: "changed" });
  assert.equal(r.status, 3);
  assert.equal(JSON.parse(r.stdout).error.exit, 3);
  assert.ok(calls(s)[0]!.args.includes(`--if-hash=${HASH}`));
});

test("a broken agent-space is 'not available', never a crash", gate, () => {
  const s = stub();
  const home = tmp("space-home-");
  for (const [mode, reason] of [["exit1", "failed"], ["text", "not-json"], ["contract2", "contract"]] as const) {
    const r = run(home, s.bin, ["space", "list", "--json"], { log: s.log, mode });
    assert.notEqual(r.status, 0, mode);
    const out = JSON.parse(r.stdout);
    assert.equal(out.contract, 1);
    assert.equal(out.installed, true);
    assert.equal(out.error.reason, reason, mode);
    assert.doesNotMatch(r.stderr, /\n\s+at /, `${mode}: no stack trace`);
    const human = run(home, s.bin, ["space", "list"], { log: s.log, mode });
    assert.notEqual(human.status, 0);
    assert.match(human.stderr, /Agent Space is not available/);
  }
  assert.equal(JSON.parse(run(home, s.bin, ["space", "status", "--json"], { log: s.log, mode: "exit1" }).stdout).error.reason, "failed");
});

test("an agent-space that hangs is stopped after 10 s: reason timeout", gate, () => {
  const s = stub();
  const home = tmp("space-home-");
  const t0 = Date.now();
  const r = run(home, s.bin, ["space", "list", "--json"], { log: s.log, mode: "sleep" });
  const took = Date.now() - t0;
  assert.notEqual(r.status, 0);
  assert.equal(JSON.parse(r.stdout).error.reason, "timeout");
  assert.ok(took < 14_000, `took ${took} ms`);
});

test("usage errors call agent-space never", gate, () => {
  const s = stub();
  const home = tmp("space-home-");
  for (const args of [
    ["space"],
    ["space", "bogus"],
    ["space", "show"],
    ["space", "show", "../etc"],
    ["space", "show", "--owner"],
    ["space", "done", "mj3k2p1qa-4f09c2", "--owner"],
    ["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "x", "--as", "secret"],
    ["space", "hand", "mj3k2p1qa-4f09c2", "--as", "note"],
    ["space", "add", "--kind", "note"],
    ["space", "add", "--kind", "note", "--title", "t", "--body-file", "/etc/passwd"],
    ["space", "add", "--kind", "note", "--title", "t", "--body", "a", "--body-file", "-"],
    ["space", "list", "--json", "--kind"],
    ["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "x", "--as", "note", "--confirm", "--if-hash", "abc"],
    ["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "x", "--as", "note", "--confirm", "--if-hash", HASH.toUpperCase()],
    ["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "x", "--as", "note", "--confirm", "--if-hash", `${HASH}0`],
    ["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "x", "--as", "note", "--if-hash", HASH],
    ["space", "show", "mj3k2p1qa-4f09c2", "--if-hash", HASH],
  ]) {
    const r = run(home, s.bin, [...args, "--json"], { log: s.log });
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).error.reason, "usage", args.join(" "));
  }
  // An option is never taken as another option's value (agent-space's own rule).
  const swallowed = run(home, s.bin, ["space", "list", "--kind", "--json"], { log: s.log });
  assert.equal(swallowed.status, 2);
  assert.match(swallowed.stderr, /--kind needs a value/);
  assert.deepEqual(calls(s), []);
});

test("findSpace on Windows runs npm's shim target with node, never the .cmd through a shell", () => {
  const dir = "C:\\npm";
  const entry = path.win32.join(dir, "node_modules", "@event4u", "agent-space", "dist", "index.js");
  const have = new Set([path.win32.join(dir, "agent-space"), path.win32.join(dir, "agent-space.cmd"), entry]);
  assert.deepEqual(findSpace(`C:\\x;${dir}`, "win32", (p) => have.has(p), "node.exe"), { file: "node.exe", prefix: [entry] });
  // A .cmd without the package beside it cannot start without a shell: not found.
  assert.equal(findSpace(dir, "win32", (p) => p.endsWith(".cmd"), "node.exe"), null);
  assert.deepEqual(findSpace(dir, "win32", (p) => p === path.win32.join(dir, "agent-space.exe"), "node.exe"), { file: path.win32.join(dir, "agent-space.exe"), prefix: [] });
});

test("spaceArgs: values travel as --name=value, so a value is never read as an option", () => {
  assert.deepEqual(spaceArgs("list", [], { kind: "--owner" }, ["unhanded"]), ["list", "--json", "--kind=--owner", "--unhanded"]);
});

test("Nexus stores none of it: no Space table or column, no file write in the bridge", () => {
  const store = fs.readFileSync(path.join(SRC, "store", "store.ts"), "utf8");
  assert.doesNotMatch(store, /space/i, "the store schema names nothing of Space");
  for (const file of [path.join(SRC, "space.ts"), path.join(SRC, "commands", "space.ts")]) {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /writeFile|appendFile|mkdir|createWriteStream|rmSync|renameSync|copyFile|from "\.\.?\/store\//, file);
  }
});
