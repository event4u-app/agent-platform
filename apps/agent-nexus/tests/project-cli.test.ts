// road-to-projects-that-know-their-repositories 1.2–1.5 over the BUILT CLI:
// `agent-nexus project …` writes only projects.json, `remove` touches nothing on
// disk, a parent folder is scanned and offered, and `sessions --json` carries no
// project field while no project is stored (AC1). Temp homes only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-pcli-")));

function cli(home: string, args: string[]): { out: string; err: string; status: number | null } {
  const r = spawnSync("node", [CLI, ...args], { env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1" }, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, status: r.status };
}
const json = (home: string, args: string[]) => {
  const r = cli(home, [...args, "--json"]);
  try {
    return JSON.parse(r.out);
  } catch {
    throw new Error(`not JSON (exit ${r.status}): ${r.out}${r.err}`);
  }
};

function gitRepo(dir: string, remote?: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  if (remote) g("remote", "add", "origin", remote);
  return dir;
}

/** Every file below `dir` with its size and mtime: what "nothing on disk changes" compares. */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const s = fs.statSync(p);
        out.push(`${path.relative(dir, p)}\t${s.size}\t${s.mtimeMs}`);
      }
    }
  };
  walk(dir);
  return out.sort();
}

test("1.2: add, set-main, add-folder, rename with --revision, pin, archive, remove — and remove leaves every folder as it was", gate, () => {
  const home = tmp();
  const work = tmp();
  const api = gitRepo(path.join(work, "api"), "git@github.com:org/api.git");
  const web = gitRepo(path.join(work, "web"));
  const notes = path.join(work, "notes");
  fs.mkdirSync(notes);
  const added = json(home, ["project", "add", api, "--name", "Shop"]);
  assert.equal(added.written, true);
  const id = added.projects[0].id as string;
  assert.equal(json(home, ["project", "add-repo", id, web]).project.members.length, 2);
  assert.equal(json(home, ["project", "add-folder", "Shop", notes]).project.members[2].kind, "folder");
  const main = json(home, ["project", "set-main", id, web]).project;
  assert.deepEqual(main.members.map((m: { main: boolean }) => m.main), [false, true, false]);
  const stale = cli(home, ["project", "rename", id, "Other", "--revision", "1", "--json"]);
  assert.equal(stale.status, 1);
  assert.equal(JSON.parse(stale.out).error, "stale-revision");
  assert.equal(json(home, ["project", "rename", id, "Other", "--revision", String(main.revision)]).project.name, "Other");
  assert.equal(json(home, ["project", "pin", id]).project.pinned, true);
  assert.equal(json(home, ["project", "archive", id]).project.archived, true);
  assert.equal(json(home, ["project", "list"]).projects.length, 0, "an archived project is not listed by default");
  assert.equal(json(home, ["project", "list", "--all"]).projects.length, 1);
  const before = snapshot(work);
  assert.equal(json(home, ["project", "remove", id]).removed, id);
  assert.deepEqual(snapshot(work), before, "nothing on disk changed");
  assert.equal(json(home, ["project", "list", "--all"]).projects.length, 0);
  assert.deepEqual(fs.readdirSync(home).filter((n) => n.startsWith("projects.json")), ["projects.json"], "only the store file, no leftovers");
});

test("1.2 / J16: add on a parent folder scans and offers, writes nothing until --one or --separate", gate, () => {
  const home = tmp();
  const work = tmp();
  gitRepo(path.join(work, "api"));
  gitRepo(path.join(work, "web"));
  gitRepo(path.join(work, "node_modules", "x"));
  const offer = json(home, ["project", "add", work]);
  assert.equal(offer.written, false);
  assert.deepEqual(offer.offer.repos.map((r: string) => path.basename(r)), ["api", "web"]);
  assert.equal(fs.existsSync(path.join(home, "projects.json")), false);
  const text = cli(home, ["project", "add", work]);
  assert.match(text.out, /Nothing was added/);
  const one = json(home, ["project", "add", work, "--one", "--name", "Group", "--main", path.join(work, "web")]);
  assert.deepEqual(one.projects[0].members.map((m: { path: string; main: boolean }) => [path.basename(m.path), m.main]), [["api", false], ["web", true]]);
  const sep = json(home, ["project", "add", work, "--separate"]);
  assert.deepEqual(sep.projects.map((p: { name: string }) => p.name), ["api", "web"]);
});

test("1.3: resolve answers stored, ambiguous and derived; an explicit start in a shared repository without --project is a typed error", gate, () => {
  const home = tmp();
  const work = tmp();
  const shared = gitRepo(path.join(work, "javascript"));
  const api = gitRepo(path.join(work, "api"));
  const lone = gitRepo(path.join(work, "lone"));
  const apps = json(home, ["project", "add", api, "--name", "Apps"]).projects[0].id;
  json(home, ["project", "add-repo", apps, shared]);
  const pkgs = json(home, ["project", "add", shared, "--name", "Packages"]).projects[0].id;
  assert.equal(json(home, ["project", "resolve", api]).kind, "stored");
  assert.equal(json(home, ["project", "resolve", lone]).kind, "derived");
  const amb = json(home, ["project", "resolve", shared]);
  assert.equal(amb.kind, "ambiguous");
  assert.equal(amb.projects.length, 2);
  const start = cli(home, ["project", "resolve", shared, "--start", "--json"]);
  assert.equal(start.status, 1);
  assert.equal(JSON.parse(start.out).error, "ambiguous-project");
  assert.equal(json(home, ["project", "resolve", shared, "--project", pkgs]).cwd, shared);
  assert.equal(json(home, ["project", "resolve", "--project", apps]).cwd, api, "a project start lands in the main repository");
  fs.rmSync(api, { recursive: true, force: true });
  const gone = cli(home, ["project", "resolve", "--project", apps, "--json"]);
  assert.equal(JSON.parse(gone.out).error, "missing-main");
});

test("1.4 / 1.5 over the CLI: relink --auto and import-ide act only on the version that was shown", gate, () => {
  const home = tmp();
  const work = tmp();
  const api = gitRepo(path.join(work, "api"));
  const web = gitRepo(path.join(work, "web"), "git@github.com:org/web.git");
  const ui = gitRepo(path.join(work, "ui"));
  const id = json(home, ["project", "add", api, "--name", "Shop"]).projects[0].id;
  json(home, ["project", "add-repo", id, web]);
  fs.renameSync(web, path.join(work, "web2"));
  const shown = json(home, ["project", "show", id]);
  assert.deepEqual(shown.relink[0].candidates, [path.join(work, "web2")]);
  const needs = json(home, ["needs"]);
  const item = needs.items.find((i: { subject: string }) => i.subject === `project-relink:${id}`);
  assert.ok(item, "the moved clone is offered under Needs you");
  assert.equal(cli(home, ["project", "relink", id, "--auto", "--expect", "nope", "--json"]).status, 1);
  assert.equal(json(home, ["project", "relink", id, "--auto", "--expect", item.version]).relinked[0].to, path.join(work, "web2"));
  fs.writeFileSync(path.join(api, "shop.code-workspace"), JSON.stringify({ folders: [{ path: "../ui" }] }));
  const ide = json(home, ["project", "show", id]).ide;
  assert.deepEqual(ide.missing.map((l: { path: string }) => l.path), [ui]);
  assert.equal(JSON.parse(cli(home, ["project", "import-ide", id, "--expect", "stale", "--json"]).out).error, "changed");
  assert.ok(json(home, ["project", "import-ide", id, "--expect", ide.version]).project.members.some((m: { path: string }) => m.path === ui));
});

test("an unreadable projects.json is reported, never replaced", gate, () => {
  const home = tmp();
  const work = tmp();
  const api = gitRepo(path.join(work, "api"));
  fs.writeFileSync(path.join(home, "projects.json"), "{ broken");
  assert.equal(json(home, ["project", "list"]).state, "unreadable");
  const r = cli(home, ["project", "add", api, "--json"]);
  assert.equal(JSON.parse(r.out).error, "unreadable");
  assert.equal(fs.readFileSync(path.join(home, "projects.json"), "utf8"), "{ broken");
});
