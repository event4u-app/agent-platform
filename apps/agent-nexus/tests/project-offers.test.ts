// road-to-projects-that-know-their-repositories 1.4 (re-linking by remote
// identity, J16) and 1.5 (the drift offer from IDE files, J15). Both reach the
// person as one Needs you › System item each; "Later" hides an item until its
// set changes. Temp folders only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { buildQueue, emptyState, itemId, snooze } from "../src/attention.js";
import { driftCandidates, ideDrift, ideLinksOf, parseJsonc } from "../src/ide-links.js";
import { createProject, readProjects, relinkCandidates, relinkMember, relinkOffers, ProjectError } from "../src/projects.js";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-offer-")));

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

/** The queue as the window shows it: snoozed items left out. */
const shown = (cands: ReturnType<typeof driftCandidates>, state = emptyState()) => buildQueue(cands, state).map((i) => i.subject);

test("1.4: a moved clone is offered once; Later hides it until the candidate set changes", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const web = gitRepo(path.join(root, "web"), "git@github.com:org/web.git");
  const api = gitRepo(path.join(root, "api"));
  const p = createProject("Shop", [api, web], { file });
  fs.renameSync(web, path.join(root, "web-moved"));
  const proj = readProjects(file).projects[0]!;
  assert.deepEqual(relinkOffers(proj), [{ member: web, remote: "github.com/org/web", candidates: [path.join(root, "web-moved")] }]);
  const items = relinkCandidates([proj]);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.verb, "Re-link");
  const later = snooze(emptyState(), { id: itemId(items[0]!.kind, items[0]!.subject), version: items[0]!.version });
  assert.deepEqual(shown(relinkCandidates([proj]), later), []);
  const next = relinkMember(p.id, web, path.join(root, "web-moved"), { file });
  assert.ok(next.members.some((m) => m.path === path.join(root, "web-moved")));
  assert.deepEqual(relinkCandidates([readProjects(file).projects[0]!]), []);
});

test("1.4: two clones of one remote stay two candidates, never a one-click pick; re-linking to a clone of another remote is refused", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const web = gitRepo(path.join(root, "web"), "git@github.com:org/web.git");
  createProject("Shop", [web], { file });
  fs.renameSync(web, path.join(root, "web-a"));
  gitRepo(path.join(root, "web-b"), "https://github.com/org/web.git");
  const other = gitRepo(path.join(root, "other"), "git@github.com:org/other.git");
  const proj = readProjects(file).projects[0]!;
  assert.deepEqual(relinkOffers(proj)[0]!.candidates, [path.join(root, "web-a"), path.join(root, "web-b")]);
  assert.deepEqual(relinkCandidates([proj]), []);
  assert.throws(() => relinkMember(proj.id, web, other, { file }), (e: unknown) => e instanceof ProjectError && e.code === "not-a-repo");
});

test("1.5: the three IDE sources are read; a link inside the folder, an ancestor or a folder without .git is not a sibling", () => {
  const root = tmp();
  const main = gitRepo(path.join(root, "api"));
  const web = gitRepo(path.join(root, "web"));
  const ui = gitRepo(path.join(root, "ui"));
  const js = gitRepo(path.join(root, "js"));
  fs.mkdirSync(path.join(root, "plain"));
  fs.mkdirSync(path.join(main, ".idea"));
  fs.writeFileSync(path.join(main, ".idea", "modules.xml"), `<project><component name="ProjectModuleManager"><modules><module fileurl="file://$PROJECT_DIR$/../web/.idea/web.iml" filepath="$PROJECT_DIR$/../web/.idea/web.iml" /><module fileurl="file://$PROJECT_DIR$/.idea/api.iml" /></modules></component></project>`);
  fs.writeFileSync(path.join(main, ".idea", "vcs.xml"), `<project><component name="VcsDirectoryMappings"><mapping directory="$PROJECT_DIR$/../ui" vcs="Git" /><mapping directory="$PROJECT_DIR$" vcs="Git" /><mapping directory="$PROJECT_DIR$/../plain" vcs="Git" /></component></project>`);
  fs.writeFileSync(path.join(main, "shop.code-workspace"), `{\n  // the front end\n  "folders": [{ "path": "../js" }, { "path": ".." }, { "path": "." },],\n}`);
  assert.deepEqual(ideLinksOf(main).map((l) => [path.basename(l.path), l.source]), [["js", "vscode_workspace"], ["ui", "phpstorm_vcs"], ["web", "phpstorm_modules"]]);
  assert.deepEqual(parseJsonc('{"a": "// not a comment", /* x */ "b": [1,],}'), { a: "// not a comment", b: [1] });
  void web;
  void ui;
  void js;
});

test("1.5: drift is shown once as Needs you › System; dismissed means never shown again for that file set; a new link brings it back", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const main = gitRepo(path.join(root, "api"));
  const web = gitRepo(path.join(root, "web"));
  const ui = gitRepo(path.join(root, "ui"));
  createProject("Shop", [main], { file });
  fs.writeFileSync(path.join(main, "shop.code-workspace"), JSON.stringify({ folders: [{ path: "../web" }] }));
  const proj = () => readProjects(file).projects[0]!;
  const items = driftCandidates([proj()]);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.verb, "Import");
  assert.match(items[0]!.subject, /^project-drift:p-/);
  const later = snooze(emptyState(), { id: itemId(items[0]!.kind, items[0]!.subject), version: items[0]!.version });
  assert.deepEqual(shown(driftCandidates([proj()]), later), []);
  assert.deepEqual(shown(driftCandidates([proj()]), later), [], "still hidden on the next read: the same file set");
  fs.writeFileSync(path.join(main, "shop.code-workspace"), JSON.stringify({ folders: [{ path: "../web" }, { path: "../ui" }] }));
  assert.equal(shown(driftCandidates([proj()]), later).length, 1, "a changed file set is a new offer");
  assert.deepEqual(ideDrift(proj())!.missing.map((l) => l.path), [ui, web]);
});

test("1.5: no IDE files, or IDE files that name only members, offer nothing", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const main = gitRepo(path.join(root, "api"));
  const web = gitRepo(path.join(root, "web"));
  createProject("Shop", [main], { file });
  assert.deepEqual(driftCandidates(readProjects(file).projects), []);
  createProject("Both", [main, web], { file });
  fs.writeFileSync(path.join(main, "shop.code-workspace"), JSON.stringify({ folders: [{ path: "../web" }] }));
  const both = readProjects(file).projects.filter((p) => p.name === "Both");
  assert.deepEqual(driftCandidates(both), []);
});
