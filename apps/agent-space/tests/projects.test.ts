// Roadmap 1.6 (D3, D10, D13, E11, E14): projects keyed by a stable id, their
// origins in a per-machine map in the Space home (never in a vault unless
// projects.origins_travel is on), and one active project per checkout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { FIXTURES, json, run, type RunResult, tempDir, tempHome, vaultDir } from "./helpers.js";

const SSH = "git@github.com:Acme/widget.git";
const HTTPS = "https://github.com/Acme/widget.git";
const ORIGIN = "github.com/Acme/widget";

/** Git in a test never reads the person's global or system config. */
function gitEnv(dir: string): Record<string, string> {
  return { GIT_CONFIG_GLOBAL: path.join(dir, "no-such-gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
}

function git(repo: string, env: Record<string, string>, ...args: string[]): string {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

interface Checkout {
  readonly dir: string;
  readonly env: Record<string, string>;
}

/** A Git work tree at `<temp>/<name>` whose remote origin is `url`. */
function checkout(t: { after: (fn: () => void) => void }, name: string, url: string): Checkout {
  const base = tempDir(t, "space-checkout-");
  const dir = path.join(base, name);
  fs.mkdirSync(dir);
  const env = gitEnv(base);
  git(dir, env, "init", "-q", "--template=");
  git(dir, env, "remote", "add", "origin", url);
  return { dir, env };
}

const ok = (r: RunResult): any => {
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  return r.stdout.trimStart().startsWith("{") ? json(r) : r.stdout;
};

/** Every file below the vaults, as text. */
function vaultTexts(home: string): string {
  const out: string[] = [];
  const walk = (p: string): void => {
    if (!fs.existsSync(p)) return;
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const q = path.join(p, e.name);
      if (e.isDirectory()) walk(q);
      else out.push(fs.readFileSync(q, "latin1"));
    }
  };
  walk(path.join(home, "vaults"));
  return out.join("\n");
}

/** Stages the vault so its entries become Git objects, then prints every object. */
function vaultObjects(home: string, env: Record<string, string>): string {
  const v = vaultDir(home);
  git(v, env, "add", "-A");
  return git(v, env, "cat-file", "--batch-all-objects", "--batch");
}

test("two machines with different checkout paths get the same project id for one origin", (t) => {
  const a = { home: tempHome(t), co: checkout(t, "widget", SSH) };
  const b = { home: tempHome(t), co: checkout(t, "acme-widget-clone", HTTPS) };
  assert.notEqual(a.co.dir, b.co.dir);
  const addedA = ok(run(a.home, ["project", "add", "acme-widget", "--title", "Widget", "--repos", SSH, "--json"], { env: a.co.env }));
  const addedB = ok(run(b.home, ["project", "add", "acme-widget", "--title", "Widget", "--repos", HTTPS, "--json"], { env: b.co.env }));
  assert.equal(addedA.project.id, "acme-widget");
  assert.equal(addedB.project.id, addedA.project.id);
  assert.deepEqual(addedA.project.origins, { local: [ORIGIN], vault: [] });
  assert.equal(addedA.already, false);
  for (const m of [a, b]) {
    const of = ok(run(m.home, ["project", "of", "--repo", m.co.dir, "--json"], { env: m.co.env }));
    assert.equal(of.origin, ORIGIN);
    assert.deepEqual(of.projects, ["acme-widget"]);
    assert.equal(of.active, "acme-widget");
    assert.equal(of.checkout, fs.realpathSync.native(m.co.dir));
  }
  // An entry bound to the project lists under it.
  const note = ok(run(a.home, ["add", "--kind", "note", "--title", "Deploy steps", "--project", "acme-widget", "--json"]));
  const listed = ok(run(a.home, ["list", "--project", "acme-widget", "--json"])).entries.map((e: any) => e.id);
  assert.deepEqual(listed, [note.id]);
  // The same id twice is no second project; it adds origins to the one there is.
  const again = ok(run(a.home, ["project", "add", "acme-widget", "--repos", "github.com/Acme/widget-docs", "--json"]));
  assert.equal(again.already, true);
  assert.deepEqual(again.project.origins.local, [ORIGIN, "github.com/Acme/widget-docs"]);
  assert.equal(ok(run(a.home, ["project", "list", "--json"])).projects.length, 1);
  // A project id that is another kind of entry is refused.
  assert.equal(run(a.home, ["project", "add", note.id]).status, 2);
});

test("an origin in two projects gives active none until the owner picks, per checkout; a new claimant asks again", (t) => {
  const home = tempHome(t);
  const co = checkout(t, "widget", SSH);
  const opts = { env: co.env };
  ok(run(home, ["project", "add", "alpha", "--title", "Alpha", "--repos", HTTPS], opts));
  ok(run(home, ["project", "add", "beta", "--title", "Beta", "--repos", SSH], opts));
  const status = git(co.dir, co.env, "status", "--porcelain", "--ignored");

  const byOrigin = ok(run(home, ["project", "of", "--origin", HTTPS, "--json"], opts));
  assert.deepEqual(byOrigin.projects, ["alpha", "beta"]);
  assert.equal(byOrigin.active, "none", "never a union");
  assert.equal(byOrigin.checkout, null);
  assert.equal(ok(run(home, ["project", "of", "--repo", co.dir, "--json"], opts)).active, "none");

  const used = ok(run(home, ["project", "use", "beta", "--repo", co.dir, "--json"], opts));
  assert.equal(used.active, "beta");
  assert.equal(ok(run(home, ["project", "of", "--origin", ORIGIN, "--repo", co.dir, "--json"], opts)).active, "beta");
  assert.equal(ok(run(home, ["project", "of", "--origin", ORIGIN, "--json"], opts)).active, "none", "the choice belongs to the checkout");
  assert.equal(git(co.dir, co.env, "status", "--porcelain", "--ignored"), status, "the choice changed the checkout");
  assert.equal(fs.readdirSync(co.dir).sort().join(","), ".git");

  const notClaiming = run(home, ["project", "use", "gamma", "--repo", co.dir], opts);
  assert.equal(notClaiming.status, 2);
  assert.match(notClaiming.stderr, /gamma/);

  // E11: a third project claiming the origin makes the stored choice stale.
  ok(run(home, ["project", "add", "gamma", "--title", "Gamma", "--repos", SSH], opts));
  const stale = ok(run(home, ["project", "of", "--repo", co.dir, "--json"], opts));
  assert.equal(stale.active, "none");
  assert.equal(stale.choice.project, "beta");
  assert.equal(stale.choice.stale, true);

  ok(run(home, ["project", "use", "gamma", "--repo", co.dir], opts));
  const cleared = ok(run(home, ["project", "use", "--clear", "--repo", co.dir, "--json"], opts));
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.active, "none");
  assert.equal(cleared.choice, null);
  assert.equal(git(co.dir, co.env, "status", "--porcelain", "--ignored"), status);
});

test("with projects.origins_travel off no vault file and no Git object holds an origin; on, the entry carries repos:", (t) => {
  const co = checkout(t, "widget", SSH);
  const off = tempHome(t);
  ok(run(off, ["project", "add", "acme-widget", "--title", "Widget", "--repos", SSH]));
  ok(run(off, ["add", "--kind", "project", "--title", "Other", "--repos", "https://gitlab.example.com/acme/other.git"]));
  const shown = ok(run(off, ["project", "show", "acme-widget", "--json"]));
  assert.equal(shown.header.repos, undefined);
  assert.ok(!vaultTexts(off).includes("Acme/widget") && !vaultTexts(off).includes("acme/other"));
  const objects = vaultObjects(off, co.env);
  assert.ok(objects.includes("Widget"), "positive control: the entry is a Git object");
  assert.ok(!objects.includes("Acme/widget") && !objects.includes("acme/other"));
  const map = fs.readFileSync(path.join(off, "projects.json"), "utf8");
  assert.ok(map.includes(ORIGIN) && map.includes("gitlab.example.com/acme/other"));
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(off, "projects.json")).mode & 0o777, 0o600);
  else t.diagnostic("Windows: no mode claims (D4)");

  const on = tempHome(t);
  ok(run(on, ["settings", "set", "projects.origins_travel", "on"]));
  const added = ok(run(on, ["project", "add", "acme-widget", "--title", "Widget", "--repos", SSH, "--json"]));
  assert.deepEqual(added.project.origins, { local: [], vault: [ORIGIN] });
  assert.deepEqual(ok(run(on, ["project", "show", "acme-widget", "--json"])).header.repos, [ORIGIN]);
  assert.ok(vaultObjects(on, co.env).includes(ORIGIN), "positive control: the probe sees an origin that is there");
  assert.equal(fs.existsSync(path.join(on, "projects.json")), false);
  const of = ok(run(on, ["project", "of", "--origin", HTTPS, "--json"]));
  assert.deepEqual(of.projects, ["acme-widget"]);
  const doctor = run(on, ["doctor", "--json"]);
  assert.equal(doctor.status, 0, doctor.stdout);
});

test("add --repos follows the setting; a note cannot hold origins while it is off", (t) => {
  const home = tempHome(t);
  const p = ok(run(home, ["add", "--kind", "project", "--title", "P", "--repos", SSH, "--json"]));
  assert.equal(p.header.repos, undefined);
  assert.deepEqual(p.origins, { local: [ORIGIN], vault: [] });
  assert.deepEqual(ok(run(home, ["project", "of", "--origin", ORIGIN, "--json"])).projects, [p.id]);
  const note = run(home, ["add", "--kind", "note", "--title", "N", "--repos", SSH]);
  assert.equal(note.status, 2);
  assert.match(note.stderr, /project/);
  const edit = run(home, ["edit", p.id, "--set", `repos=${SSH}`]);
  assert.equal(edit.status, 2);
  assert.match(edit.stderr, /projects\.origins_travel/);
  // The origin in the local map counts: no project-without-repos.
  const doctor = run(home, ["doctor", "--json"]);
  assert.equal(doctor.status, 0, doctor.stdout);
});

test("doctor reports repos: in a vault while the setting is off; localize moves it to the local map", (t) => {
  const home = tempHome(t);
  ok(run(home, ["settings", "set", "projects.origins_travel", "on"]));
  ok(run(home, ["project", "add", "acme-widget", "--title", "Widget", "--repos", SSH]));
  ok(run(home, ["settings", "set", "projects.origins_travel", "off"]));
  const r = run(home, ["doctor", "--json"]);
  assert.equal(r.status, 1);
  const findings = json(r).findings;
  assert.deepEqual(findings.map((f: any) => f.check), ["repos-in-vault"]);
  assert.match(findings[0].detail, /history/);
  assert.match(findings[0].detail, /project localize acme-widget/);
  const moved = ok(run(home, ["project", "localize", "acme-widget", "--json"]));
  assert.deepEqual(moved.project.origins, { local: [ORIGIN], vault: [] });
  assert.equal(ok(run(home, ["show", "acme-widget", "--json"])).header.repos, undefined);
  assert.equal(run(home, ["doctor"]).status, 0);
});

test("forget removes a project's rows from the local map and leaves the entry", (t) => {
  const home = tempHome(t);
  const co = checkout(t, "widget", SSH);
  ok(run(home, ["project", "add", "alpha", "--title", "Alpha", "--repos", SSH], { env: co.env }));
  ok(run(home, ["project", "add", "beta", "--title", "Beta", "--repos", SSH], { env: co.env }));
  ok(run(home, ["project", "use", "alpha", "--repo", co.dir], { env: co.env }));
  const gone = ok(run(home, ["project", "forget", "alpha", "--json"]));
  assert.deepEqual(gone, { contract: 1, project: "alpha", origins: [ORIGIN], choices: 1 });
  const of = ok(run(home, ["project", "of", "--repo", co.dir, "--json"], { env: co.env }));
  assert.deepEqual(of.projects, ["beta"]);
  assert.equal(of.active, "beta");
  assert.equal(of.choice, null);
  assert.ok(!fs.readFileSync(path.join(home, "projects.json"), "utf8").includes("alpha"));
  assert.equal(ok(run(home, ["show", "alpha", "--json"])).id, "alpha");
  assert.equal(run(home, ["project", "forget", "alpha", "--vault", "personal"]).status, 2, "the map is the machine's, outside every vault");
});

test("the checkout key is the real path of the top of the work tree, on every platform", (t) => {
  const home = tempHome(t);
  const co = checkout(t, "widget", SSH);
  ok(run(home, ["project", "add", "alpha", "--title", "Alpha", "--repos", SSH], { env: co.env }));
  ok(run(home, ["project", "add", "beta", "--title", "Beta", "--repos", SSH], { env: co.env }));
  const sub = path.join(co.dir, "src");
  fs.mkdirSync(sub);
  ok(run(home, ["project", "use", "beta", "--repo", sub], { env: co.env }));
  const real = fs.realpathSync.native(co.dir);
  const map = JSON.parse(fs.readFileSync(path.join(home, "projects.json"), "utf8"));
  assert.deepEqual(Object.keys(map.active), [real]);
  let other: string;
  if (process.platform === "win32") {
    // Windows: another spelling of the same folder (case) keys the same checkout.
    other = co.dir.toUpperCase();
  } else {
    // POSIX: a symlink to the checkout keys the same checkout.
    other = path.join(tempDir(t, "space-link-"), "link");
    fs.symlinkSync(co.dir, other);
  }
  assert.equal(ok(run(home, ["project", "of", "--repo", other, "--json"], { env: co.env })).active, "beta");
  const none = run(home, ["project", "of", "--repo", path.dirname(co.dir)], { env: co.env });
  assert.equal(none.status, 2, "a folder outside every work tree is refused");
});

// --- review findings on 1.6 ------------------------------------------------------

test("finding 1: a second writer of the same new project id is never overwritten", (t) => {
  const home = tempHome(t);
  ok(run(home, ["init"]));
  const r = run(home, ["project", "add", "acme-widget", "--title", "Widget", "--repos", SSH], { preload: path.join(FIXTURES, "race-entry.mjs") });
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /acme-widget/);
  assert.equal(fs.readFileSync(path.join(vaultDir(home), "items", "acme-widget.md"), "utf8"), "theirs\n");
  assert.equal(fs.readdirSync(path.join(vaultDir(home), "items")).filter((f) => f.endsWith(".tmp")).length, 0, "a temp file was left");
  assert.equal(fs.existsSync(path.join(home, "projects.json")), false, "origins were written for an entry that did not land");
});

test("finding 2: doctor reports a Space home inside a Git work tree that does not ignore it", (t) => {
  const base = tempDir(t, "space-outer-");
  const env = gitEnv(base);
  git(base, env, "init", "-q", "--template=");
  const home = path.join(base, "space");
  ok(run(home, ["project", "add", "acme-widget", "--title", "Widget", "--repos", SSH], { env }));
  const r = run(home, ["doctor", "--json"], { env });
  assert.equal(r.status, 1);
  assert.deepEqual(json(r).findings.map((f: any) => f.check), ["home-in-worktree"]);
  fs.writeFileSync(path.join(base, ".gitignore"), "space/\n");
  const clean = run(home, ["doctor", "--json"], { env });
  assert.equal(clean.status, 0, clean.stdout);
});

test("finding 3: a project id used by a project in another vault is refused", (t) => {
  const home = tempHome(t);
  ok(run(home, ["vault", "add", "work"]));
  ok(run(home, ["project", "add", "widget", "--title", "Widget", "--repos", SSH]));
  const r = run(home, ["project", "add", "widget", "--title", "Other widget", "--vault", "work", "--repos", "https://gitlab.example.com/x/widget.git"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /vault personal/);
  assert.deepEqual(ok(run(home, ["project", "list", "--vault", "work", "--json"])).projects, []);
  assert.ok(!fs.readFileSync(path.join(home, "projects.json"), "utf8").includes("gitlab.example.com"));
});

test("finding 4 and 11: a project map that is no map refuses before any entry is written", (t) => {
  const home = tempHome(t);
  ok(run(home, ["init"]));
  for (const bad of ['{"schema":1,"origins":null,"active":null}', '{"schema":1}', "not json"]) {
    fs.writeFileSync(path.join(home, "projects.json"), bad, { mode: 0o600 });
    assert.equal(run(home, ["project", "of", "--origin", SSH]).status, 2, bad);
    assert.equal(run(home, ["add", "--kind", "project", "--title", "P", "--repos", SSH]).status, 2, bad);
    assert.equal(run(home, ["project", "add", "acme-widget", "--title", "Widget", "--repos", SSH]).status, 2, bad);
    assert.deepEqual(ok(run(home, ["list", "--json"])).entries, [], `${bad}: an entry was written without its origins`);
    const d = run(home, ["doctor", "--json"]);
    assert.ok(json(d).findings.some((f: any) => f.check === "invalid-project-map"), bad);
  }
});

test("finding 5: a checkout whose Git top does not hold the given folder is refused", (t) => {
  const co = checkout(t, "widget", SSH);
  const elsewhere = tempDir(t, "space-elsewhere-");
  git(co.dir, co.env, "config", "core.worktree", elsewhere);
  const home = tempHome(t);
  const r = run(home, ["project", "of", "--origin", SSH, "--repo", co.dir], { env: co.env });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /work tree/);
});

test("findings 6 and 7: Windows device names and none are no project ids", (t) => {
  const home = tempHome(t);
  for (const id of ["con", "aux", "nul", "prn", "com1", "lpt9", "none"]) {
    const r = run(home, ["project", "add", id, "--title", "X"]);
    assert.equal(r.status, 2, id);
  }
  assert.equal(fs.existsSync(path.join(vaultDir(home), "items")) ? fs.readdirSync(path.join(vaultDir(home), "items")).length : 0, 0);
  ok(run(home, ["project", "add", "con-site", "--title", "Fine"]));
});

test("finding 8: localize keeps no origin in the map when the entry edit fails", (t) => {
  const home = tempHome(t);
  ok(run(home, ["settings", "set", "projects.origins_travel", "on"]));
  ok(run(home, ["project", "add", "acme-widget", "--title", "Widget", "--repos", SSH]));
  ok(run(home, ["settings", "set", "projects.origins_travel", "off"]));
  // A lock path that is no lock agent-space made: the edit refuses with exit 3.
  fs.writeFileSync(path.join(vaultDir(home), "items", "acme-widget.md.lock"), "x");
  const r = run(home, ["project", "localize", "acme-widget"]);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const map = path.join(home, "projects.json");
  assert.ok(!fs.existsSync(map) || !fs.readFileSync(map, "utf8").includes(ORIGIN), "the map kept an origin the entry still holds");
  assert.deepEqual(ok(run(home, ["show", "acme-widget", "--json"])).header.repos, [ORIGIN]);
});

test("finding 9: --repos on a kind other than project is refused whatever the setting", (t) => {
  const home = tempHome(t);
  ok(run(home, ["settings", "set", "projects.origins_travel", "on"]));
  assert.equal(run(home, ["add", "--kind", "note", "--title", "N", "--repos", SSH]).status, 2);
  assert.equal(run(home, ["add", "--kind", "note", "--title", "N", "--set", `repos=${SSH}`]).status, 2);
  const note = ok(run(home, ["add", "--kind", "note", "--title", "N", "--json"]));
  assert.equal(run(home, ["edit", note.id, "--set", `repos=${SSH}`]).status, 2);
  assert.deepEqual(ok(run(home, ["list", "--json"])).entries.length, 1);
});

test("finding 10: with origins_travel off the interview writes no origin into index.md", (t) => {
  const home = tempHome(t);
  const file = path.join(path.dirname(home), "answers.json");
  fs.writeFileSync(file, JSON.stringify({ who: "Sam", projects: [{ title: "Widget", vault: "personal", repos: [SSH] }] }));
  ok(run(home, ["init", "--interview", "--answers", file, "--confirm"]));
  const index = fs.readFileSync(path.join(home, "index.md"), "utf8");
  assert.ok(!index.includes("Acme"), index);
  assert.match(index, /Widget/);
  assert.match(index, /widget/);
  const on = tempHome(t);
  ok(run(on, ["settings", "set", "projects.origins_travel", "on"]));
  ok(run(on, ["init", "--interview", "--answers", file, "--confirm"]));
  assert.ok(fs.readFileSync(path.join(on, "index.md"), "utf8").includes(ORIGIN), "positive control");
});
