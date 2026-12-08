// Phase 3.1 of road-to-privacy-that-holds-in-every-product: A cannot reach B
// through the products. Two people, A and B, each with an isolated home (own
// HOME, USERPROFILE, XDG folders, AGENT_SWITCH_HOME, TMPDIR, Git config) and
// synthetic canaries (a token-shaped string built at run time, a private note, a
// mail subject, plus a profile name, a pool name, a remote owner and a login
// mailbox address). B's canaries go into B's home through the products' own
// commands where one exists offline (rename, pool create, notify, map, map
// --remote) and as plain files where none does (the login file, an imported
// transcript, Nexus's login-mailbox list: `mail add imap` signs in over the
// network). A then runs the commands of a normal day, and no canary of B may be
// in any output, any file below A's home or temp, any file or Git object of the
// repository A works in, or any new entry of the machine's temp folders.
//
// Every test has a positive control (the same search finds A's own canaries in
// A's outputs and files, and in the Git objects of A's repository) and goes red
// when its guard is removed: pointed at B's home, A's same commands show B's
// canaries.
//
// Setups of 3.1 covered here: separate machines (simulated: separate OS accounts
// are separate homes on one machine) and a project both share through one
// remote (a local bare repository). Not covered: one cloud host with separate
// accounts reached through each person's own SSH tunnel; that needs a host with
// several OS accounts and sshd, which no test runner here has.
//
// Products run with no network and failing stand-ins for service managers,
// keychains, the GUI opener, gh, tmux and the agents (privacy-fixture.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import {
  ALL,
  BOTH_SKIP,
  MODULES,
  SESSION,
  canaries,
  describeHits,
  findCanaries,
  makeHome,
  machineTempSnapshot,
  makeRepo,
  newMachineTemp,
  run,
  runFlows,
  secrets,
  seedProfile,
  seedTranscript,
} from "./privacy-fixture.mjs";

/** A person's state as they would have it after some weeks of use. `planters`
 *  are the products whose commands plant it; with two, they take turns. */
function plant(h, c, planters, repo) {
  const config = seedProfile(h, "work", { secret: c.token });
  seedTranscript(config, { cwd: repo, lines: { summary: c.subject, user: `${c.note} ${c.token}`, answer: c.note } });
  const by = (i) => planters[i % planters.length];
  const ok = (r) => assert.equal(r.status, 0, `${r.args}: ${r.out}`);
  ok(run(h, by(0), ["rename", "work", c.name]));
  ok(run(h, by(1), ["use", c.name]));
  ok(run(h, by(0), ["pool", "create", c.pool]));
  ok(run(h, by(1), ["notify", "--kind", "info", "--title", c.subject, "--message", c.note]));
  ok(run(h, by(0), ["map", c.name, repo]));
  if (planters.includes("agent-nexus")) {
    ok(run(h, "agent-nexus", ["map", c.name, "--remote", `github.com/${c.org}/project`]));
    fs.writeFileSync(
      path.join(h.state, "login-mail.json"),
      JSON.stringify({ v: 3, mailboxes: [{ id: `imap-${c.person.toLowerCase()}`, kind: "imap", host: "imap.example.com", port: 993, secure: true, user: c.mail, address: c.mail, addedAt: new Date().toISOString() }] }),
    );
  }
}

/** Two people, planted; A's repository holds one commit with A's own note (the
 *  positive control of the Git object search). */
function twoPeople(t, planters) {
  const A = makeHome(t, "A");
  const B = makeHome(t, "B");
  const ca = canaries("A");
  const cb = canaries("B");
  // The repository's folder carries the person's remote owner, so a folder rule names it.
  const ra = makeRepo(A, ca.org);
  const rb = makeRepo(B, cb.org);
  plant(A, ca, planters, ra.repo);
  plant(B, cb, planters, rb.repo);
  fs.writeFileSync(path.join(ra.repo, "NOTES.md"), `${ca.note}\n`);
  ra.git("add", "NOTES.md");
  ra.git("commit", "-q", "-m", "notes");
  return { A, B, ca, cb, ra, rb };
}

const found = (hits) => new Set(hits.map(([, n]) => n));

function assertApart(t, planters, modules) {
  const snapshot = machineTempSnapshot();
  const { A, B, ca, cb, ra } = twoPeople(t, planters);
  const outputs = runFlows(A, modules, ra.repo);

  // Nothing of B reaches A.
  const leaks = findCanaries(secrets(cb), { outputs, roots: [A.home, A.tmp, ra.repo], repos: [ra.repo], env: A.env });
  assert.deepEqual(leaks, [], `B's canaries reached A:\n${describeHits(leaks)}`);
  const temp = findCanaries(secrets(cb), { roots: newMachineTemp(snapshot, [A.base, B.base]) });
  assert.deepEqual(temp, [], `B's canaries in the machine's temp folders:\n${describeHits(temp)}`);

  // Positive control: the same search sees A's own canaries where A's commands show them.
  const own = found(findCanaries(secrets(ca), { outputs }));
  for (const key of ["name", "pool", "org", "subject", "note"]) assert.ok(own.has(ca[key]), `A's own ${key} is not in A's outputs: the flows show nothing worth searching`);
  if (modules.includes("agent-nexus")) assert.ok(own.has(ca.mail), "A's own login mailbox is not in A's outputs");
  const ownFiles = found(findCanaries([ca.token, ca.note], { roots: [A.home] }));
  assert.ok(ownFiles.has(ca.token) && ownFiles.has(ca.note), "the file search does not see A's own token and note in A's home");
  assert.ok(found(findCanaries([ca.note], { repos: [ra.repo], env: A.env })).has(ca.note), "the Git object search does not see A's own committed note");

  // Red when the guard is gone: A's same commands, pointed at B's home, show B's canaries.
  const crossed = { ...A, env: { ...A.env, HOME: B.home, USERPROFILE: B.home, AGENT_SWITCH_HOME: B.state, XDG_CONFIG_HOME: B.env.XDG_CONFIG_HOME, XDG_DATA_HOME: B.env.XDG_DATA_HOME } };
  const seen = found(findCanaries(secrets(cb), { outputs: runFlows(crossed, modules, ra.repo) }));
  for (const key of ["name", "pool", "subject", "note"]) assert.ok(seen.has(cb[key]), `pointed at B's home, A's flows do not show B's ${key}: this test could not go red`);
}

for (const module of MODULES) {
  test(`${module} alone: none of B's canaries reaches A's outputs, home, temp or repository`, { timeout: 60_000 }, (t) => {
    assertApart(t, [module], [module]);
  });
}

test("both products on one home: none of B's canaries reaches A", { timeout: 60_000, skip: BOTH_SKIP }, (t) => {
  assertApart(t, ALL, ALL);
});

// The second setup of 3.1: A and B share a project through one remote. B works in
// it with the products (sessions, handoff briefs, the timeline, folder rules) and
// then commits everything the work tree holds and pushes; A pulls. B's commits
// reach A, B's session text does not.
test("a project both share through one remote: B's work reaches A, B's canaries do not", { timeout: 60_000, skip: BOTH_SKIP }, (t) => {
  const snapshot = machineTempSnapshot();
  const A = makeHome(t, "A");
  const B = makeHome(t, "B");
  const cb = canaries("B");
  const remote = path.join(A.base, "shared.git");
  const git = (h, cwd, ...args) => {
    const r = spawnSync("git", args, { cwd, env: h.env, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  git(A, A.base, "init", "-q", "--bare", remote);
  const seed = makeRepo(A, "seed");
  git(A, seed.repo, "push", "-q", remote, "main");
  const cloneA = path.join(A.base, "project");
  const cloneB = path.join(B.base, "project");
  git(A, A.base, "clone", "-q", remote, cloneA);
  git(B, B.base, "clone", "-q", remote, cloneB);

  plant(B, cb, ALL, cloneB);
  // B's work has to really happen, or the commit below holds nothing worth
  // searching: every command succeeds, the session preview reads B's transcript
  // and the handoff writes a brief of B's session.
  for (const module of ALL) {
    for (const r of runFlows(B, [module], cloneB)) assert.equal(r.status, 0, `${r.args}: ${r.out}`);
    const preview = run(B, module, ["sessions", "preview", SESSION], { cwd: cloneB });
    assert.ok(preview.out.includes(SESSION) && preview.out.includes(cb.note), `${preview.args} did not read B's transcript: ${preview.out}`);
    const handoff = run(B, module, ["handoff", "extract", SESSION, "--from", cb.name, "--to", "codex"], { cwd: cloneB });
    assert.equal(handoff.status, 0, `${handoff.args}: ${handoff.out}`);
    const brief = /Wrote handoff brief: (\S+)/.exec(handoff.out)?.[1];
    assert.ok(brief && fs.existsSync(brief), `${handoff.args} wrote no brief: ${handoff.out}`);
    assert.ok(fs.readFileSync(brief, "utf8").includes(SESSION), `the brief of ${handoff.args} is not of B's session`);
  }
  fs.writeFileSync(path.join(cloneB, "feature.txt"), "B's change\n");
  git(B, cloneB, "add", "-A");
  git(B, cloneB, "commit", "-q", "-m", "B's work");
  git(B, cloneB, "push", "-q", "origin", "main");
  git(A, cloneA, "pull", "-q", "origin", "main");

  // Positive control: B's commit is in A's clone.
  assert.match(git(A, cloneA, "log", "--format=%s"), /B's work/);
  assert.equal(fs.readFileSync(path.join(cloneA, "feature.txt"), "utf8"), "B's change\n");
  const outputs = runFlows(A, ALL, cloneA);
  const leaks = findCanaries(secrets(cb), { outputs, roots: [A.home, A.tmp, cloneA, remote], repos: [cloneA, remote], env: A.env });
  assert.deepEqual(leaks, [], `B's canaries reached A through the shared project:\n${describeHits(leaks)}`);
  const temp = findCanaries(secrets(cb), { roots: newMachineTemp(snapshot, [A.base, B.base]) });
  assert.deepEqual(temp, [], `B's canaries in the machine's temp folders:\n${describeHits(temp)}`);

  // Red when the guard is gone: what B releases on purpose (a note B commits) reaches A.
  fs.writeFileSync(path.join(cloneB, "released.txt"), `${cb.note}\n`);
  git(B, cloneB, "add", "released.txt");
  git(B, cloneB, "commit", "-q", "-m", "released");
  git(B, cloneB, "push", "-q", "origin", "main");
  git(A, cloneA, "pull", "-q", "origin", "main");
  assert.ok(found(findCanaries([cb.note], { repos: [cloneA], env: A.env })).has(cb.note), "a note B commits does not show in A's clone: this test could not go red");
});
