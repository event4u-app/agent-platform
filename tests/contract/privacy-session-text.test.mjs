// Phase 3.2 of road-to-privacy-that-holds-in-every-product (D8): text derived
// from a session stays with its person. A canary line (a private note, a
// token-shaped string built at run time, and a mail subject as the session's
// summary) sits in a transcript of A's profile whose working directory is a Git
// repository. After a full refresh in each product (every command that reads
// sessions, and one round of the background service) the canary is in no file
// and no Git object of that repository, not even after A commits everything the
// work tree holds, and in no shared store: A's temp folder (outside A's home)
// and new entries of the machine's temp folders. It may be in A's own stores
// below A's home (the handoff brief, Nexus's vault copy), and the test checks
// that the refresh put it there, so the search is shown to see what it looks for.
//
// What D8 also names but this test cannot reach: Nexus mail text (needs a live
// mailbox), chat text sent through `bridge` (needs a running agent), agent-config's
// session reader (another product) and Space agent notes (Phase 3.4, no Space here).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import {
  ALL,
  BOTH_SKIP,
  MODULES,
  SESSION,
  canaries,
  cli,
  describeHits,
  findCanaries,
  machineTempSnapshot,
  makeHome,
  makeRepo,
  newMachineTemp,
  run,
  runFlows,
  seedProfile,
  seedTranscript,
} from "./privacy-fixture.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every command of `module` that reads a session, run in the repository. */
function refreshCommands(module) {
  const both = [
    ["sessions", "--json"],
    ["sessions", "preview", SESSION, "--from", "work"],
    ["handoff", "extract", SESSION, "--from", "work", "--to", "codex", "--json"],
    ["takeover", SESSION, "--to", "other", "--from", "work", "--print-only", "--keep-source"],
    ["status", "--json"],
  ];
  const nexus = [
    ["timeline", SESSION, "--json"],
    ["needs", "--json"],
    ["sessions", "name", SESSION, "renamed"],
    ["sessions", "vault", SESSION],
    ["sessions", "library", "--json"],
    ["sessions", "search", "note", "--json"],
    ["changes", SESSION, "--json"],
    ["files", SESSION, "--json"],
    ["diff", SESSION, "--json"],
    ["workflows", SESSION, "--json"],
    ["pr", "status", "--json"],
  ];
  return module === "agent-nexus" ? [...both, ...nexus] : both;
}

/** One round of the product's background service: started, given time for its
 *  first rounds, stopped. */
async function serviceRound(h, module, cwd) {
  const child = spawn(process.execPath, [cli(module), "service", "run"], { cwd, env: h.env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  for (let waited = 0; waited < 10_000 && !/started \(pid/.test(output) && child.exitCode === null; waited += 100) await sleep(100);
  await sleep(2_500);
  child.kill("SIGKILL");
  await new Promise((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve() : child.once("exit", resolve)));
  return { args: `${module} service run`, status: child.exitCode, out: output };
}

async function assertStaysWithA(t, modules) {
  const snapshot = machineTempSnapshot();
  const A = makeHome(t, "A");
  const c = canaries("A");
  const { repo, git } = makeRepo(A);
  const config = seedProfile(A, "work");
  seedProfile(A, "other");
  seedTranscript(config, { cwd: repo, lines: { summary: c.subject, user: `${c.note} ${c.token}`, answer: `Noted: ${c.note}` } });
  assert.equal(run(A, modules[0], ["use", "work"]).status, 0);
  assert.equal(run(A, modules[0], ["map", "work", repo]).status, 0);

  const outputs = [];
  for (const module of modules) {
    for (const args of refreshCommands(module)) outputs.push(run(A, module, args, { cwd: repo }));
    outputs.push(...runFlows(A, [module], repo));
    const round = await serviceRound(A, module, repo);
    assert.match(round.out, /started \(pid/, `${module}'s service did not start a round:\n${round.out}`);
    outputs.push(round);
  }
  const needles = [c.note, c.token, c.subject];

  // A person who commits everything the work tree holds commits no session text.
  git("add", "-A");
  spawnSync("git", ["commit", "-q", "-m", "everything"], { cwd: repo, env: A.env });
  const shared = findCanaries(needles, { roots: [repo, A.tmp], repos: [repo], env: A.env });
  assert.deepEqual(shared, [], `session text left A's own stores:\n${describeHits(shared)}`);
  const temp = findCanaries(needles, { roots: newMachineTemp(snapshot, [A.base]) });
  assert.deepEqual(temp, [], `session text in the machine's temp folders:\n${describeHits(temp)}`);

  // Positive control: the refresh did read the session, and copies of it are in A's own stores.
  const shown = new Set(findCanaries(needles, { outputs }).map(([, n]) => n));
  assert.ok(shown.has(c.note), "no refresh command showed the session's note: the refresh did not read the session");
  const brief = path.join(config, ".agent-switch", "handoff", `${SESSION}.md`);
  assert.ok(fs.existsSync(brief), `the handoff brief is not in A's profile: ${brief}`);
  assert.ok(fs.readFileSync(brief, "utf8").includes(c.subject), "the handoff brief does not carry the session's summary");
  if (modules.includes("agent-nexus")) {
    const vault = findCanaries([c.note], { roots: [path.join(A.state, "vault")] });
    assert.ok(vault.length > 0, "Nexus's vault holds no copy of the kept session");
  }

  // Red when the guard is gone: the brief copied into the repository and committed is found.
  fs.copyFileSync(brief, path.join(repo, "brief.md"));
  git("add", "brief.md");
  git("commit", "-q", "-m", "brief");
  assert.ok(findCanaries([c.subject], { repos: [repo], env: A.env }).length > 0, "a committed brief is not found: this test could not go red");
}

for (const module of MODULES) {
  test(`${module}: session text stays in A's own stores after a full refresh`, { timeout: 60_000 }, async (t) => {
    await assertStaysWithA(t, [module]);
  });
}

test("both products on one home: session text stays in A's own stores after a full refresh in each", { timeout: 60_000, skip: BOTH_SKIP }, async (t) => {
  await assertStaysWithA(t, ALL);
});
