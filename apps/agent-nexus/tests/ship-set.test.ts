// road-to-projects-that-know-their-repositories 4.3 (J11, J12, AC4, AC5): ship over several
// repositories — one preview of N bound plans, one confirmation naming the set and its order.
// Real git for everything local (commits and their hooks run for real); every push, ls-remote
// and gh call is answered here from an in-memory remote per repository, never the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { Checkout } from "../src/checkouts.js";
import type { PrRunner } from "../src/commands/pr-create.js";
import { expectSetHash, resolveSet, shipSet as shipSetRaw, shipSetPlan as shipSetPlanRaw, type SetScope } from "../src/commands/ship-set.js";
import type { ShipContext } from "../src/commands/ship.js";
import type { EnvironmentFile } from "../src/vendor/harness/index.js";
import { gate, json, KEY, workspace } from "./repos-helpers.js";

/** The forge github.com declared a development target by the owner (D9): an ordinary push there runs. */
const DEV: EnvironmentFile = { version: 1, confirmed: { by: "owner", at: "2026-12-07T00:00:00Z" }, environments: [{ name: "forge", class: "development", hosts: ["github.com"] }] };

const git = (r: string, ...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" }).trim();

/** A shared checkout on `feat` with `a.txt` staged; its remote on `host`. */
function repo(home: string, name: string, host = "github.com"): string {
  const r = path.join(home, name);
  fs.mkdirSync(r);
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.name", "t");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "commit.gpgsign", "false");
  git(r, "config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(r, ".hooks"));
  git(r, "config", "core.hooksPath", path.join(r, ".hooks"));
  fs.writeFileSync(path.join(r, ".git", "info", "exclude"), ".hooks/\n");
  fs.writeFileSync(path.join(r, "a.txt"), "a\n");
  git(r, "add", "a.txt");
  git(r, "commit", "-qm", "base");
  git(r, "remote", "add", "origin", `https://${host}/o/${name}.git`);
  git(r, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(r, "checkout", "-qb", "feat");
  fs.writeFileSync(path.join(r, "a.txt"), `${name} changed\n`);
  git(r, "add", "a.txt");
  return fs.realpathSync.native(r);
}

interface Remote {
  refs: Map<string, string>;
  prs: { url: string; head: string }[];
}

/** Real git for local work; each repository's push, ls-remote and gh answered from its own in-memory remote. */
function fakeSet(tops: Record<string, string>) {
  const remotes = new Map<string, Remote>();
  for (const [name, top] of Object.entries(tops)) remotes.set(name, { refs: new Map([["refs/heads/main", git(top, "rev-parse", "main")]]), prs: [] });
  const calls: { repo: string | null; cmd: string; args: string[] }[] = [];
  const which = (cwd: string) => {
    const c = fs.realpathSync.native(cwd);
    return Object.entries(tops).find(([, t]) => c === t || c.startsWith(t + path.sep))?.[0] ?? null;
  };
  const run: PrRunner = (cmd, cwd, args) => {
    const name = which(cwd);
    calls.push({ repo: name, cmd, args });
    const rem = name ? remotes.get(name)! : null;
    if (cmd === "gh") {
      if (args[0] === "pr" && args[1] === "list") {
        const head = args[args.indexOf("--head") + 1];
        return { ok: true, out: JSON.stringify((rem?.prs ?? []).filter((p) => p.head === head).map((p, i) => ({ number: i + 1, url: p.url }))), err: "" };
      }
      if (args[0] === "pr" && args[1] === "create") {
        const url = `https://github.com/o/${name}/pull/1`;
        rem!.prs.push({ url, head: args[args.indexOf("--head") + 1] });
        return { ok: true, out: `${url}\n`, err: "" };
      }
      return { ok: true, out: "", err: "" };
    }
    if (args[0] === "push") {
      const [sha, ref] = args[args.length - 1].split(":");
      rem!.refs.set(ref, sha);
      return { ok: true, out: "", err: "" };
    }
    if (args[0] === "ls-remote") {
      const ref = args[args.length - 1];
      if (!ref.startsWith("refs/")) return { ok: true, out: [...rem!.refs].map(([r, sha]) => `${sha}\t${r}\n`).join(""), err: "" };
      const sha = rem!.refs.get(ref);
      return { ok: true, out: sha ? `${sha}\t${ref}\n` : "", err: "" };
    }
    const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
    return { ok: r.status === 0, out: r.stdout ?? "", err: (r.stderr ?? "").trim() };
  };
  const count = (repo: string, f: (c: { cmd: string; args: string[] }) => boolean) => calls.filter((c) => c.repo === repo && f(c)).length;
  return {
    run,
    calls,
    remotes,
    pushes: (repo: string) => count(repo, (c) => c.cmd === "git" && c.args[0] === "push"),
    creates: (repo: string) => count(repo, (c) => c.cmd === "gh" && c.args[0] === "pr" && c.args[1] === "create"),
    commits: (repo: string) => count(repo, (c) => c.cmd === "git" && c.args[0] === "commit"),
    createArgs: (repo: string) => calls.filter((c) => c.repo === repo && c.cmd === "gh" && c.args[1] === "create").map((c) => c.args),
    reset: () => void calls.splice(0),
  };
}

/** Three repositories (`a`, `b`, `c`) a session reaches; `b` can push to another host. */
function three(opts: { bHost?: string } = {}) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-shipset-")));
  const tops = { a: repo(home, "a"), b: repo(home, "b", opts.bHost), c: repo(home, "c") };
  const checkouts: Checkout[] = Object.entries(tops).map(([name, toplevel], i) => ({ toplevel, name, start: i === 0 }));
  const ctxFor = (top: string): ShipContext => ({ cwd: top, startCwd: tops.a, others: [] });
  return { home, tops, checkouts, ctxFor, scope: (...names: (keyof typeof tops)[]): SetScope => ({ checkouts, repos: names.map((n) => tops[n]) }) };
}

const planOpts = { environment: DEV, message: "m" };
const shipSetPlan = (s: SetScope, ctxFor: (t: string) => ShipContext, run: PrRunner, o: Parameters<typeof shipSetPlanRaw>[3] = {}) => shipSetPlanRaw(s, ctxFor, run, { ...planOpts, ...o });
const shipSet = (s: SetScope, ctxFor: (t: string) => ShipContext, run: PrRunner, o: Partial<Parameters<typeof shipSetRaw>[3]> & { expectSet: string }) => shipSetRaw(s, ctxFor, run, { ...planOpts, by: "owner", ...o });

/** A runner that records every call and answers none: nothing may reach it. */
function spy() {
  const calls: string[][] = [];
  const run: PrRunner = (cmd, _cwd, args) => (calls.push([cmd, ...args]), { ok: false, out: "", err: "spy" });
  return { run, calls };
}

test("a --repos entry the session does not reach refuses the whole set before any git runs", () => {
  const t = three();
  const other = repo(t.home, "outside");
  for (const repos of [[t.tops.a, other], [other], [t.tops.a, path.join(t.tops.a, "..", "nope")]]) {
    const s = spy();
    const p = shipSetPlanRaw({ checkouts: t.checkouts, repos }, t.ctxFor, s.run, planOpts);
    assert.equal(p.ok, false);
    assert.equal((p as { code: string }).code, "not-reached");
    const r = shipSetRaw({ checkouts: t.checkouts, repos }, t.ctxFor, s.run, { ...planOpts, expectSet: "0123456789abcdef", by: "owner" });
    assert.equal(r.ok, false);
    assert.equal(r.code, "not-reached");
    assert.deepEqual(r.results, []);
    assert.deepEqual(s.calls, [], "no git and no gh ran");
  }
});

test("an empty entry or the same checkout twice is refused before any git runs", () => {
  const t = three();
  for (const repos of [[t.tops.a, ""], [t.tops.a, t.tops.b, t.tops.a], [t.tops.a, path.join(t.tops.a, ".")], []]) {
    const s = spy();
    const r = resolveSet(t.checkouts, repos);
    assert.equal(r.ok, false, JSON.stringify(repos));
    const p = shipSetPlanRaw({ checkouts: t.checkouts, repos }, t.ctxFor, s.run, planOpts);
    assert.equal(p.ok, false);
    assert.deepEqual(s.calls, []);
  }
});

test("the preview binds every repository's plan in order: changed order, --no-pr or a missing message change the hash", () => {
  const t = three();
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run);
  assert.ok(p.ok);
  assert.deepEqual(p.items.map((i) => i.name), ["a", "b"]);
  assert.match(p.expectSet, /^[0-9a-f]{16}$/);
  assert.equal(p.expectSet, expectSetHash(p.items, planOpts), "the hash is the bound items'");
  const swapped = shipSetPlan(t.scope("b", "a"), t.ctxFor, f.run);
  assert.ok(swapped.ok);
  assert.notEqual(swapped.expectSet, p.expectSet, "the order is part of what is confirmed");
  const noPr = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run, { noPr: true });
  assert.ok(noPr.ok);
  assert.notEqual(noPr.expectSet, p.expectSet);
  const again = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run);
  assert.ok(again.ok);
  assert.equal(again.expectSet, p.expectSet, "the same plans give the same hash");
  assert.equal(f.pushes("a") + f.pushes("b") + f.creates("a") + f.creates("b") + f.commits("a") + f.commits("b"), 0, "a preview changes nothing");
});

test("a stale --expect-set refuses the whole set and nothing runs", () => {
  const t = three();
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run);
  assert.ok(p.ok);
  // B's staged change moves after the preview.
  fs.writeFileSync(path.join(t.tops.b, "a.txt"), "moved\n");
  git(t.tops.b, "add", "a.txt");
  const r = shipSet(t.scope("a", "b"), t.ctxFor, f.run, { expectSet: p.expectSet });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /the plans changed since the preview — look at Ship again/);
  assert.deepEqual(r.results.map((x) => x.outcome), ["not attempted", "not attempted"]);
  // The same preview's hash for a set in another order is refused too.
  const swapped = shipSet(t.scope("b", "a"), t.ctxFor, f.run, { expectSet: p.expectSet });
  assert.equal(swapped.ok, false);
  for (const n of ["a", "b"]) assert.equal(f.commits(n) + f.pushes(n) + f.creates(n), 0, `nothing ran in ${n}`);
});

test("a confirmed set ships in the order given; the later PR links the earlier one", () => {
  const t = three();
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("b", "a"), t.ctxFor, f.run);
  assert.ok(p.ok);
  const r = shipSet(t.scope("b", "a"), t.ctxFor, f.run, { expectSet: p.expectSet });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.results.map((x) => [x.name, x.outcome, x.url]), [
    ["b", "shipped", "https://github.com/o/b/pull/1"],
    ["a", "shipped", "https://github.com/o/a/pull/1"],
  ]);
  assert.deepEqual(r.results[0].ran, ["commit", "push", "pr"]);
  // The first PR keeps --fill; the second carries a link to the first.
  assert.ok(f.createArgs("b")[0].includes("--fill"));
  const a = f.createArgs("a")[0];
  assert.ok(!a.includes("--fill"));
  assert.match(a[a.indexOf("--body") + 1], /^Shipped together with: https:\/\/github\.com\/o\/b\/pull\/1$/m);
  // The order of the calls: every outward step of b before any of a.
  const outward = f.calls.filter((c) => (c.cmd === "git" && c.args[0] === "push") || (c.cmd === "gh" && c.args[1] === "create")).map((c) => c.repo);
  assert.deepEqual(outward, ["b", "b", "a", "a"]);
});

test("a body given is kept, and the link to the earlier PR is added below it", () => {
  const t = three();
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run, { body: "Why." });
  assert.ok(p.ok);
  const r = shipSet(t.scope("a", "b"), t.ctxFor, f.run, { expectSet: p.expectSet, body: "Why." });
  assert.equal(r.ok, true);
  const a = f.createArgs("a")[0];
  assert.equal(a[a.indexOf("--body") + 1], "Why.");
  const b = f.createArgs("b")[0];
  assert.equal(b[b.indexOf("--body") + 1], "Why.\n\nShipped together with: https://github.com/o/a/pull/1");
});

test("a push that needs the owner, from an agent's session: the whole set refused before anything runs", () => {
  // B pushes to a host no environment file declares: unknown, which counts as production (D9).
  const t = three({ bHost: "ghe.example.com" });
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("a", "b", "c"), t.ctxFor, f.run);
  assert.ok(p.ok);
  assert.equal(p.items[0].plan.effects, "");
  assert.match(p.items[1].plan.effects, /^[0-9a-f]{16}$/, "B's push needs the owner");
  const r = shipSet(t.scope("a", "b", "c"), t.ctxFor, f.run, { expectSet: p.expectSet, by: "agent" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "owner");
  assert.match(r.error ?? "", /b: .*needs the owner/);
  assert.deepEqual(r.results.map((x) => [x.name, x.outcome]), [["a", "not attempted"], ["b", "not attempted"], ["c", "not attempted"]]);
  for (const n of ["a", "b", "c"]) assert.equal(f.commits(n) + f.pushes(n) + f.creates(n), 0, `nothing ran in ${n}`);
  // The owner's confirmation of the same set ships all three: B's effects were bound through the set hash.
  f.reset();
  const q = shipSetPlan(t.scope("a", "b", "c"), t.ctxFor, f.run);
  assert.ok(q.ok);
  assert.equal(q.expectSet, p.expectSet, "nothing changed in between");
  const o = shipSet(t.scope("a", "b", "c"), t.ctxFor, f.run, { expectSet: q.expectSet, by: "owner" });
  assert.equal(o.ok, true, JSON.stringify(o.results.map((x) => [x.name, x.outcome, x.error])));
  assert.deepEqual(o.results.map((x) => [x.name, x.outcome]), [["a", "shipped"], ["b", "shipped"], ["c", "shipped"]]);
});

test("when who confirms cannot be established, a set with an owner-effects repository is refused whole", () => {
  const t = three({ bHost: "ghe.example.com" });
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run);
  assert.ok(p.ok);
  for (const by of ["unknown" as const, { by: "unknown" as const, why: "no process table" }]) {
    const r = shipSet(t.scope("a", "b"), t.ctxFor, f.run, { expectSet: p.expectSet, by });
    assert.equal(r.code, "owner");
    assert.deepEqual(r.results.map((x) => x.outcome), ["not attempted", "not attempted"]);
  }
  assert.equal(f.commits("a") + f.pushes("a") + f.pushes("b"), 0);
});

test("the set hash binds the exact message and PR body, not only whether there is one", () => {
  const t = three();
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run, { message: "one" });
  const m = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run, { message: "two" });
  const b1 = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run, { message: "one", body: "Why." });
  const b2 = shipSetPlan(t.scope("a", "b"), t.ctxFor, f.run, { message: "one", body: "Why not." });
  assert.ok(p.ok && m.ok && b1.ok && b2.ok);
  assert.notEqual(p.expectSet, m.expectSet, "another message is another confirmation");
  assert.notEqual(p.expectSet, b1.expectSet, "a body is part of it");
  assert.notEqual(b1.expectSet, b2.expectSet, "another body is another confirmation");
  // Confirming one message and running with another is refused before anything runs.
  const r = shipSet(t.scope("a", "b"), t.ctxFor, f.run, { expectSet: p.expectSet, message: "two" });
  assert.equal(r.code, "plan-changed");
  assert.equal(f.commits("a") + f.commits("b"), 0);
});

test("F11: B on an unborn branch gains a commit after the preview → B refused, C not attempted", { skip: process.platform === "win32" ? "a shell hook" : false }, () => {
  const t = three();
  // B on an orphan branch: HEAD names no commit yet (null in the plan).
  git(t.tops.b, "checkout", "-q", "--orphan", "fresh");
  // A's commit hook gives B's branch an empty commit without touching its index: only B's HEAD moves (null → a commit).
  const sh = (args: string) => `git -C '${t.tops.b}' ${args}`;
  fs.writeFileSync(path.join(t.tops.a, ".hooks", "pre-commit"), `#!/bin/sh\nunset GIT_INDEX_FILE GIT_DIR GIT_WORK_TREE GIT_PREFIX\nc=$(${sh("commit-tree $(" + sh("hash-object -t tree /dev/null") + ") -m sneaky")}) && ${sh('update-ref refs/heads/fresh "$c"')}\n`, { mode: 0o755 });
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("a", "b", "c"), t.ctxFor, f.run);
  assert.ok(p.ok);
  assert.equal(p.items[1].plan.head, null, "B's HEAD was unborn at the preview");
  assert.equal(p.items[1].plan.problem, null, JSON.stringify(p.items[1].plan.problem));
  const r = shipSet(t.scope("a", "b", "c"), t.ctxFor, f.run, { expectSet: p.expectSet });
  assert.deepEqual(r.results.map((x) => [x.name, x.outcome]), [["a", "shipped"], ["b", "refused"], ["c", "not attempted"]]);
  assert.match(r.results[1].error ?? "", /changed since the preview/);
  assert.equal(f.pushes("b") + f.creates("b"), 0, "B was not pushed");
  assert.equal(f.commits("c"), 0);
});

test("F1: A's commit hook swaps B's checkout for a link to an equal copy → B refused, nothing runs in the copy, C not attempted", { skip: process.platform === "win32" ? "a shell hook and a symbolic link" : false }, () => {
  const t = three();
  // An equal copy of B: same branch, HEAD, remote, staged content — every plan value the same.
  const copy = path.join(t.home, "b-copy");
  fs.cpSync(t.tops.b, copy, { recursive: true });
  git(copy, "config", "core.hooksPath", path.join(copy, ".hooks"));
  fs.writeFileSync(path.join(t.tops.a, ".hooks", "pre-commit"), `#!/bin/sh\nmv '${t.tops.b}' '${t.tops.b}.orig' && ln -s '${copy}' '${t.tops.b}'\n`, { mode: 0o755 });
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("a", "b", "c"), t.ctxFor, f.run);
  assert.ok(p.ok);
  const before = git(copy, "rev-parse", "HEAD");
  const r = shipSet(t.scope("a", "b", "c"), t.ctxFor, f.run, { expectSet: p.expectSet });
  assert.deepEqual(r.results.map((x) => [x.name, x.outcome]), [["a", "shipped"], ["b", "refused"], ["c", "not attempted"]]);
  assert.match(r.results[1].error ?? "", /no longer the checkout confirmed/);
  assert.equal(git(copy, "rev-parse", "HEAD"), before, "nothing was committed in the copy");
  assert.equal(f.calls.filter((c) => c.repo === null && (c.args[0] === "commit" || c.args[0] === "push" || c.args[1] === "create")).length, 0, "nothing outward from the copy");
  assert.equal(f.commits("c"), 0);
});

test("AC4: A shipped, B's commit hook rewrote files → B refused with its new plan, C not attempted; a second run repeats nothing outward", { skip: process.platform === "win32" ? "a shell hook" : false }, () => {
  const t = three();
  // B's formatter: rewrites a.txt and stages it, so the commit holds what the preview never showed.
  fs.writeFileSync(path.join(t.tops.b, ".hooks", "pre-commit"), `#!/bin/sh\nprintf 'formatted\\n' > a.txt\ngit add a.txt\n`, { mode: 0o755 });
  const f = fakeSet(t.tops);
  const p = shipSetPlan(t.scope("a", "b", "c"), t.ctxFor, f.run);
  assert.ok(p.ok);
  const r = shipSet(t.scope("a", "b", "c"), t.ctxFor, f.run, { expectSet: p.expectSet });
  assert.equal(r.ok, false);
  assert.deepEqual(r.results.map((x) => [x.name, x.outcome]), [["a", "shipped"], ["b", "refused"], ["c", "not attempted"]]);
  const b = r.results[1];
  assert.match(b.error ?? "", /a commit hook changed files/);
  assert.equal(b.plan?.head, git(t.tops.b, "rev-parse", "HEAD"), "B's new plan: the commit stays");
  assert.deepEqual(b.plan?.stages, { commit: "done", push: "not done", pr: "not done" });
  assert.equal(f.pushes("b") + f.creates("b"), 0, "B was not pushed");
  assert.equal(f.commits("c"), 0, "C was not attempted");
  assert.equal(f.pushes("a"), 1);
  assert.equal(f.creates("a"), 1);

  // A fresh preview and a second run: nothing outward for A again.
  f.reset();
  const q = shipSetPlan(t.scope("a", "b", "c"), t.ctxFor, f.run);
  assert.ok(q.ok);
  assert.notEqual(q.expectSet, p.expectSet);
  assert.equal(q.items[0].plan.next, "view");
  const s = shipSet(t.scope("a", "b", "c"), t.ctxFor, f.run, { expectSet: q.expectSet });
  assert.equal(s.ok, true, JSON.stringify(s.results.map((x) => [x.name, x.outcome, x.error])));
  assert.deepEqual(s.results.map((x) => [x.name, x.outcome]), [["a", "nothing"], ["b", "shipped"], ["c", "shipped"]]);
  assert.deepEqual(s.results[1].ran, ["push", "pr"]);
  assert.equal(f.commits("a") + f.pushes("a") + f.creates("a"), 0, "nothing outward for A on the rerun");
  assert.equal(f.commits("b"), 0, "B's commit is not made twice");
  // B and C link the PR A opened in the first run.
  const bArgs = f.createArgs("b")[0];
  assert.match(bArgs[bArgs.indexOf("--body") + 1], /Shipped together with: https:\/\/github\.com\/o\/a\/pull\/1/);
  const cArgs = f.createArgs("c")[0];
  assert.match(cArgs[cArgs.indexOf("--body") + 1], /Shipped together with: https:\/\/github\.com\/o\/a\/pull\/1\nShipped together with: https:\/\/github\.com\/o\/b\/pull\/1/);
});

test("a plan with a problem anywhere refuses the whole set before anything runs", () => {
  const t = three();
  const f = fakeSet(t.tops);
  // C has no message to commit with.
  const p = shipSetPlanRaw(t.scope("a", "c"), t.ctxFor, f.run, { environment: DEV });
  assert.ok(p.ok);
  const r = shipSetRaw(t.scope("a", "c"), t.ctxFor, f.run, { environment: DEV, expectSet: p.expectSet, by: "owner" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /message/);
  assert.deepEqual(r.results.map((x) => x.outcome), ["not attempted", "not attempted"]);
  assert.equal(f.commits("a") + f.pushes("a") + f.creates("a"), 0);
});

// ---- over the built CLI, in a seeded temp home (nothing outward: no remote is configured there) ----

test("CLI: --repos names a repository the session does not reach → refused, code not-reached, before any git", gate, () => {
  const w = workspace({ cwd: "app", reach: ["app", "api"] });
  const r = json(w.run("ship", KEY, "--repos", [w.app, w.outside].join(path.delimiter), "--json"));
  assert.equal(r.status, 2);
  assert.equal(r.o.code, "not-reached");
  assert.equal(r.o.ok, false);
});

test("CLI: --repos with --repo, an empty entry, or the same checkout twice are refused", gate, () => {
  const w = workspace({ cwd: "app", reach: ["app", "api"] });
  assert.notEqual(w.run("ship", KEY, "--repos", [w.app, w.api].join(path.delimiter), "--repo", w.app, "--json").status, 0);
  for (const v of [[w.app, ""], [w.app, w.app]]) {
    const r = json(w.run("ship", KEY, "--repos", v.join(path.delimiter), "--json"));
    assert.equal(r.status, 2);
    assert.equal(r.o.ok, false);
  }
});

test("CLI: the set preview as JSON; --yes without --expect-set shows only the plan", gate, () => {
  const w = workspace({ cwd: "app", reach: ["app", "api"] });
  const p = json(w.run("ship", KEY, "--repos", [w.api, w.app].join(path.delimiter), "--json"));
  assert.equal(p.status, 0);
  assert.equal(p.o.set, true);
  assert.deepEqual((p.o.items as { name: string }[]).map((i) => i.name), ["api", "app"]);
  assert.match(String(p.o.expectSet), /^[0-9a-f]{16}$/);
  assert.equal((p.o.repositories as unknown[]).length, 2);
  const y = json(w.run("ship", KEY, "--repos", [w.api, w.app].join(path.delimiter), "--yes", "--json"));
  assert.equal(y.o.set, true);
  assert.equal(y.o.results, undefined, "nothing ran");
  const text = w.run("ship", KEY, "--repos", [w.api, w.app].join(path.delimiter));
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, new RegExp(`Run again with --yes --expect-set ${String(p.o.expectSet)} to ship 2 repositories in this order\\.`));
  // A stale hash: the whole set refused, nothing run.
  const stale = json(w.run("ship", KEY, "--repos", [w.api, w.app].join(path.delimiter), "--yes", "--expect-set", "0123456789abcdef", "--json"));
  assert.equal(stale.status, 2);
  assert.equal(stale.o.ok, false);
  assert.deepEqual((stale.o.results as { outcome: string }[]).map((x) => x.outcome), ["not attempted", "not attempted"]);
});

test("ship's value flags are read as values: --repos, --expect-set and the single ship's --expect-effects", async () => {
  const { parseArgs } = await import("../src/args.js");
  const f = parseArgs(["ship", "k", "--repos", "/a:/b", "--expect-set", "0123456789abcdef", "--expect-effects", "fedcba9876543210", "--yes"]).flags;
  assert.equal(f.repos, "/a:/b");
  assert.equal(f["expect-set"], "0123456789abcdef");
  assert.equal(f["expect-effects"], "fedcba9876543210");
  assert.equal(f.yes, true);
});

test("environment-repository 5.3: a task folder's trees ship per member — each its own repository, plan, push and PR; the tree the session started in ships every change", () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-shipset-task-")));
  fs.mkdirSync(path.join(root, "team"));
  const mains = { api: repo(path.join(root, "team"), "api"), lib: repo(root, "lib") };
  const trees: Record<string, string> = {};
  for (const [name, member] of [["api", "team/api"], ["lib", "lib"]] as const) {
    const dir = path.join(root, ".worktrees", "task-one", ...member.split("/"));
    git(mains[name], "worktree", "add", "-q", "-b", "worktree-task-one", dir, "main");
    fs.writeFileSync(path.join(dir, "a.txt"), `${name} in the task folder\n`);
    fs.writeFileSync(path.join(dir, "new.txt"), "new\n");
    git(dir, "add", "a.txt");
    trees[name] = fs.realpathSync.native(dir);
  }
  const checkouts: Checkout[] = [{ toplevel: trees.api!, name: "api", start: true }, { toplevel: trees.lib!, name: "lib", start: false }];
  const ctxFor = (top: string): ShipContext => ({ cwd: top, startCwd: trees.api!, others: [] });
  const scope: SetScope = { checkouts, repos: [trees.api!, trees.lib!] };
  const f = fakeSet(trees);
  const p = shipSetPlan(scope, ctxFor, f.run);
  assert.ok(p.ok, JSON.stringify(p));
  assert.deepEqual(p.items.map((i) => [i.name, i.plan.branch, i.plan.owned, i.plan.shared]), [
    ["api", "worktree-task-one", true, null],
    ["lib", "worktree-task-one", false, "started-elsewhere"],
  ]);
  // The member the session started in ships every change; the other member, as any tree the session did not start in, its staged set.
  assert.deepEqual(p.items[0]!.plan.files.map((x) => x.path).sort(), ["a.txt", "new.txt"]);
  assert.deepEqual(p.items[1]!.plan.files.map((x) => x.path), ["a.txt"]);
  const r = shipSet(scope, ctxFor, f.run, { expectSet: p.expectSet });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.results.map((x) => [x.name, x.outcome, x.url]), [
    ["api", "shipped", "https://github.com/o/api/pull/1"],
    ["lib", "shipped", "https://github.com/o/lib/pull/1"],
  ]);
  assert.deepEqual([f.pushes("api"), f.pushes("lib"), f.creates("api"), f.creates("lib")], [1, 1, 1, 1], "one push and one PR per member");
});
