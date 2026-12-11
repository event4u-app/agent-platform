// Move preview (road-to-a-project-tree-that-keeps-its-references 4.1, preview half): `files move-plan`
// turns find usages into edits with `before` and `after`, grouped by repository with its HEAD, and a
// binding (R12) that refuses a stale plan (AC4). Read-only: the plan carries R9's gate; files-move-apply applies.
// Every case runs on a copy of tests/fixtures/refs in a temp folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { movePlan } from "../src/files/move-plan.js";
import type { MoveEdit, MovePlan } from "../src/files/move-plan-types.js";
import { expectRefused, gitRepo, snap, tmp } from "./files-helpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const FIX = path.join(APP, "tests", "fixtures", "refs");
const CLI = path.join(APP, "dist", "index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

function corpus() {
  const base = tmp("asw-move-plan-");
  fs.cpSync(FIX, base, { recursive: true });
  fs.rmSync(path.join(base, "golden.json"));
  fs.writeFileSync(path.join(base, "php-app", ".env"), "POST_MODEL=App\\Models\\Post\n");
  const at = (name: string) => path.join(base, name);
  return { base, at };
}
/** A fixture file's own line ending: git checks the corpus out with CRLF on Windows, and an inserted line keeps the file's ending. */
const eolOf = (file: string) => (fs.readFileSync(file, "utf8").includes("\r\n") ? "\r\n" : "\n");

const nameOf = (base: string, root: string) => path.relative(base, root).split(path.sep).join("/");
const edits = (p: MovePlan): MoveEdit[] => p.groups.flatMap((g) => g.edits);
/** `root:path:line` → `before => after` for every edit (inserts as `+after`). */
function table(base: string, p: MovePlan): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of edits(p)) {
    const k = `${nameOf(base, e.root)}:${e.path}:${e.line}`;
    const v = e.insert ? `+${e.after}` : `${e.before} => ${e.after}`;
    out.set(k, [...(out.get(k) ?? []), v]);
  }
  return out;
}
const one = (t: Map<string, string[]>, k: string) => {
  assert.ok(t.has(k), `no edit at ${k}; have ${[...t.keys()].join(", ")}`);
  return t.get(k)!;
};

test("an inserted use line keeps the file's own line ending: CRLF stays CRLF, LF stays LF", () => {
  for (const eol of ["\r\n", "\n"]) {
    const c = corpus();
    fs.mkdirSync(c.at("php-app/app/Content"));
    const file = c.at("php-app/app/Models/Comment.php");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\r\n|\n/g, eol));
    const t = table(c.base, movePlan([c.at("php-app"), c.at("php-lib")], "app/Models/Post.php", "app/Content/Post.php"));
    assert.deepEqual(one(t, "php-app:app/Models/Comment.php:3"), [`+${eol}${eol}use App\\Content\\Post;`]);
  }
});

test("PHP class to another namespace: every exact ref gets its after, own namespace line, use inserts, persisted locked", () => {
  const c = corpus();
  fs.mkdirSync(c.at("php-app/app/Content"));
  const p = movePlan([c.at("php-app"), c.at("php-lib")], "app/Models/Post.php", "app/Content/Post.php");
  const t = table(c.base, p);
  assert.deepEqual(p.fqcns, [{ from: "App\\Models\\Post", to: "App\\Content\\Post" }]);
  // use lines and fully qualified names
  assert.deepEqual(one(t, "php-app:app/Http/Controllers/PostController.php:5"), ["App\\Models\\Post => App\\Content\\Post"]);
  assert.deepEqual(one(t, "php-app:app/Services/Aliased.php:5"), ["App\\Models\\Post => App\\Content\\Post"]);
  assert.deepEqual(one(t, "php-app:app/Services/Fqcn.php:9"), ["\\App\\Models\\Post => \\App\\Content\\Post"]);
  assert.deepEqual(one(t, "php-app:app/Services/Fqcn.php:10"), ["\\App\\Models\\Post => \\App\\Content\\Post"]);
  assert.deepEqual(one(t, "php-app:app/Services/Fqcn.php:12"), ["\\App\\Models\\Post => \\App\\Content\\Post"]);
  assert.deepEqual(one(t, "php-app:app/Services/Qualified.php:9"), ["Models\\Post => \\App\\Content\\Post"]);
  assert.deepEqual(one(t, "php-app:config/app.php:4"), ["App\\Models\\Post => App\\Content\\Post"]);
  assert.deepEqual(one(t, "php-lib:src/Uses.php:5"), ["App\\Models\\Post => App\\Content\\Post"]);
  // a short name through an import needs no edit: the use line is the edit
  for (const k of ["PostController.php:10", "PostController.php:15", "PostController.php:18", "Aliased.php:11", "Aliased.php:15"]) {
    assert.ok(![...t.keys()].some((x) => x.endsWith(k)), `no edit expected at ${k}`);
  }
  // same namespace, no import: one `use` line inserted after the namespace line, the short names stay
  const commentEol = eolOf(c.at("php-app/app/Models/Comment.php"));
  assert.deepEqual(one(t, "php-app:app/Models/Comment.php:3"), [`+${commentEol}${commentEol}use App\\Content\\Post;`]);
  assert.ok(!t.has("php-app:app/Models/Comment.php:10"));
  // the moved file: its namespace line, and a `use` for the sibling it named by short name
  const own = edits(p).filter((e) => e.path === "app/Models/Post.php");
  assert.deepEqual(own.map((e) => `${e.kind}:${e.line}:${e.insert ? "+" : ""}${e.before}=>${e.after}`).sort(), [
    "php-namespace:3:App\\Models=>App\\Content",
    `php-use:3:+=>${eolOf(c.at("php-app/app/Models/Post.php")).repeat(2)}use App\\Models\\Model;`,
  ]);
  assert.ok(own.every((e) => e.newPath === "app/Content/Post.php"));
  // persisted: shown, after null, locked, never selected
  const pers = edits(p).filter((e) => e.class === "persisted");
  assert.equal(pers.length, 1);
  assert.deepEqual({ path: pers[0].path, before: pers[0].before, after: pers[0].after, selected: pers[0].selected, locked: pers[0].locked }, { path: "app/Providers/AppServiceProvider.php", before: "\\App\\Models\\Post", after: null, selected: false, locked: true });
  // loose: candidates, unticked, with their after
  assert.deepEqual(one(t, "php-app:app/Services/ClassString.php:8"), ["App\\Models\\Post => App\\Content\\Post"]);
  assert.deepEqual(one(t, "php-app:app/Services/ClassString.php:9"), ["App\\\\Models\\\\Post => App\\\\Content\\\\Post"]);
  assert.deepEqual(one(t, "php-app:docs/models.md:3"), ["app/Models/Post.php => app/Content/Post.php"]);
  assert.deepEqual(one(t, "php-app:resources/views/post.blade.php:1"), ["\\App\\Models\\Post => \\App\\Content\\Post"]);
  for (const e of edits(p)) {
    if (e.class === "exact") assert.equal(e.selected, true, `${e.path}:${e.line}`);
    if (e.class === "loose") assert.equal(e.selected, false, `${e.path}:${e.line}`);
    if (e.class !== "persisted") assert.equal(e.locked, false);
  }
  // a grouped use whose class leaves the group's namespace is not guessed
  const un = p.unresolved.map((u) => `${nameOf(c.base, u.root)}:${u.path}:${u.line ?? ""}:${u.kind}`);
  assert.ok(un.includes("php-app:app/Services/Grouped.php:5:php-use"), un.join(", "));
  assert.ok(un.includes("php-app:app/Services/Dynamic.php:9:php-dynamic-class"), un.join(", "));
  assert.ok(un.includes("php-app:.env::file-skipped"), un.join(", "));
  assert.ok(!edits(p).some((e) => e.path === ".env"));
  // grouped by repository, the from root first
  assert.deepEqual(p.groups.map((g) => nameOf(c.base, g.root)), ["php-app", "php-lib"]);
  assert.equal(p.complete, true);
  assert.deepEqual(p.gate.apply, false);
});

test("PHP rename in the same folder: the class name changes everywhere, no use inserted, group use edited in place", () => {
  const c = corpus();
  const p = movePlan([c.at("php-app"), c.at("php-lib")], "app/Models/Post.php", "app/Models/Entry.php");
  const t = table(c.base, p);
  assert.deepEqual(p.fqcns, [{ from: "App\\Models\\Post", to: "App\\Models\\Entry" }]);
  assert.deepEqual(one(t, "php-app:app/Models/Comment.php:8"), ["Post => Entry"]);
  assert.deepEqual(one(t, "php-app:app/Models/Comment.php:10"), ["Post => Entry"]);
  assert.deepEqual(one(t, "php-app:app/Models/Comment.php:12"), ["Post => Entry"]);
  assert.ok(!t.has("php-app:app/Models/Comment.php:3"));
  assert.deepEqual(one(t, "php-app:app/Http/Controllers/PostController.php:5"), ["App\\Models\\Post => App\\Models\\Entry"]);
  assert.deepEqual(one(t, "php-app:app/Http/Controllers/PostController.php:15"), ["Post => Entry"]);
  assert.deepEqual(one(t, "php-app:app/Http/Controllers/PostController.php:18"), ["Post => Entry", "Post => Entry"]);
  assert.deepEqual(one(t, "php-app:app/Services/Grouped.php:5"), ["Post => Entry"]);
  assert.deepEqual(one(t, "php-app:app/Services/Grouped.php:12"), ["Post => Entry"]);
  // an alias stays: only the use line changes
  assert.deepEqual(one(t, "php-app:app/Services/Aliased.php:5"), ["App\\Models\\Post => App\\Models\\Entry"]);
  assert.ok(!t.has("php-app:app/Services/Aliased.php:11"));
  // the moved file: no namespace change, the declaration and its own short name follow
  assert.deepEqual(one(t, "php-app:app/Models/Post.php:5"), ["Post => Entry"]);
  assert.deepEqual(one(t, "php-app:app/Models/Post.php:9"), ["Post => Entry"]);
  assert.ok(!t.has("php-app:app/Models/Post.php:3"));
  assert.ok(!p.unresolved.some((u) => u.path === "app/Services/Grouped.php"));
});

test("PHP: a destination outside every PSR-4 prefix leaves the class edits unresolved, with the reason", () => {
  const c = corpus();
  fs.mkdirSync(c.at("php-app/lib"));
  const p = movePlan([c.at("php-app")], "app/Models/Post.php", "lib/Post.php");
  assert.deepEqual(p.fqcns, [{ from: "App\\Models\\Post", to: null, reason: "lib/Post.php is outside every PSR-4 prefix of composer.json" }]);
  assert.ok(!edits(p).some((e) => e.kind.startsWith("php-") && e.class === "exact"), JSON.stringify(edits(p).filter((e) => e.class === "exact")));
  const u = p.unresolved.find((x) => x.path === "app/Http/Controllers/PostController.php" && x.line === 5);
  assert.match(u?.reason ?? "", /PSR-4/);
  // path strings still move
  assert.deepEqual(one(table(c.base, p), "php-app:docs/models.md:3"), ["app/Models/Post.php => lib/Post.php"]);
});

test("TS file move: importers' relative specifiers keep their style, alias kept when it covers, re-export, barrel shown", () => {
  const c = corpus();
  fs.mkdirSync(c.at("ts-app/src/content"));
  // The moved file's own imports break on a move too.
  fs.writeFileSync(c.at("ts-app/src/models/post.ts"), 'import { Post as B } from "../blog/post";\nimport "./index.js";\nexport class Post {\n  title = "";\n  b?: B;\n}\n');
  const p = movePlan([c.at("ts-app")], "src/models/post.ts", "src/content/post.ts");
  const t = table(c.base, p);
  assert.deepEqual(one(t, "ts-app:src/uses/relative.ts:1"), ["../models/post => ../content/post"]);
  assert.deepEqual(one(t, "ts-app:src/uses/esm.ts:1"), ["../models/post.js => ../content/post.js"]);
  assert.deepEqual(one(t, "ts-app:src/uses/alias.ts:1"), ["@/models/post => @/content/post"]);
  assert.deepEqual(one(t, "ts-app:src/uses/dynamic.ts:2"), ["../models/post => ../content/post"]);
  assert.deepEqual(one(t, "ts-app:src/uses/dynamic.ts:4"), ["../models/post => ../content/post"]);
  assert.deepEqual(one(t, "ts-app:src/uses/mocking.ts:3"), ["../models/post => ../content/post"]);
  assert.deepEqual(one(t, "ts-app:src/models/index.ts:1"), ["./post => ../content/post"]);
  assert.deepEqual(one(t, "ts-app:config/routes.json:2"), ["src/models/post.ts => src/content/post.ts"]);
  assert.deepEqual(one(t, "ts-app:README.md:3"), ["src/models/post => src/content/post"]);
  // the moved file's outgoing imports, recomputed from its new place
  assert.ok(!t.has("ts-app:src/models/post.ts:1"), "../blog/post stays ../blog/post from src/content");
  assert.deepEqual(one(t, "ts-app:src/models/post.ts:2"), ["./index.js => ../models/index.js"]);
  const barrel = edits(p).find((e) => e.kind === "ts-barrel");
  assert.equal(barrel?.class, "loose");
  assert.equal(barrel?.after, null);
  assert.equal(barrel?.selected, false);
  assert.ok(p.unresolved.some((u) => u.path === "src/uses/dynamic.ts" && u.line === 3));
});

test("TS: a tsconfig alias that does not cover the new place is unresolved; relative ones still move", () => {
  const c = corpus();
  fs.mkdirSync(c.at("ts-app/lib"));
  const p = movePlan([c.at("ts-app")], "src/models/post.ts", "lib/post.ts");
  const t = table(c.base, p);
  assert.deepEqual(one(t, "ts-app:src/uses/relative.ts:1"), ["../models/post => ../../lib/post"]);
  assert.ok(!t.has("ts-app:src/uses/alias.ts:1"));
  const u = p.unresolved.find((x) => x.path === "src/uses/alias.ts" && x.line === 1);
  assert.match(u?.reason ?? "", /no tsconfig paths alias covers/);
  assert.equal(u?.text, "@/models/post");
});

test("TS folder move: a folder import keeps its index elision, files inside are not edited for each other", () => {
  const c = corpus();
  const p = movePlan([c.at("ts-app")], "src/models", "src/content");
  const t = table(c.base, p);
  assert.equal(p.from.kind, "dir");
  assert.deepEqual(one(t, "ts-app:src/uses/barrel.ts:1"), ["../models => ../content"]);
  assert.deepEqual(one(t, "ts-app:src/uses/relative.ts:1"), ["../models/post => ../content/post"]);
  assert.deepEqual(one(t, "ts-app:src/uses/alias.ts:1"), ["@/models/post => @/content/post"]);
  assert.deepEqual(one(t, "ts-app:config/routes.json:2"), ["src/models => src/content"]);
  assert.ok(!t.has("ts-app:src/models/index.ts:1"), "./post inside the folder stays");
});

test("PHP folder move: every class in it gets its new name; references among them inside the folder stay", () => {
  const c = corpus();
  const p = movePlan([c.at("php-app")], "app/Models", "app/Domain");
  const t = table(c.base, p);
  assert.deepEqual(p.fqcns.map((f) => `${f.from}=>${f.to}`).sort(), ["App\\Models\\Comment=>App\\Domain\\Comment", "App\\Models\\Model=>App\\Domain\\Model", "App\\Models\\Post=>App\\Domain\\Post"]);
  assert.deepEqual(one(t, "php-app:app/Http/Controllers/PostController.php:5"), ["App\\Models\\Post => App\\Domain\\Post"]);
  assert.deepEqual(one(t, "php-app:app/Services/Grouped.php:5"), ["App\\Models => App\\Domain"]);
  for (const f of ["Comment", "Model", "Post"]) assert.deepEqual(one(t, `php-app:app/Models/${f}.php:3`), ["App\\Models => App\\Domain"]);
  // Comment names Post by short name: both move to App\Domain, so nothing but the namespace line
  assert.ok(!t.has("php-app:app/Models/Comment.php:10"));
  assert.ok(edits(p).filter((e) => e.path.startsWith("app/Models/")).every((e) => e.newPath === e.path.replace("app/Models/", "app/Domain/")));
});

test("cross-repository refs are grouped per root with its HEAD; a non-git folder has head null", () => {
  const c = corpus();
  const g = gitRepo(c.at("ts-app"));
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  fs.mkdirSync(c.at("ts-shared/src/lib"));
  const p = movePlan([c.at("ts-shared"), c.at("ts-app")], "src/money.ts", "src/lib/money.ts");
  assert.deepEqual(p.groups.map((x) => [nameOf(c.base, x.root), x.head]), [["ts-shared", null], ["ts-app", g("rev-parse", "HEAD").trim()]]);
  assert.deepEqual(one(table(c.base, p), "ts-app:src/uses/cross.ts:1"), ["@shared/money => @shared/lib/money"]);
  assert.deepEqual(p.binding.heads.map((h) => [nameOf(c.base, h.root), h.head]), [["ts-shared", null], ["ts-app", g("rev-parse", "HEAD").trim()]]);
  assert.ok(p.binding.files.some((f) => nameOf(c.base, f.root) === "ts-app" && f.path === "src/uses/cross.ts" && /^[0-9a-f]{64}$/.test(f.sha256)));
  assert.ok(p.binding.files.some((f) => nameOf(c.base, f.root) === "ts-shared" && f.path === "src/money.ts"));
  assert.match(p.binding.hash, /^[0-9a-f]{64}$/);
});

test("refusals: the target exists (R6), and R4 for <to>: .git, the checkout root, another checkout, a link out", () => {
  const c = corpus();
  const app = c.at("ts-app");
  expectRefused(() => movePlan([app], "src/models/post.ts", "src/blog/post.ts"), "exists");
  expectRefused(() => movePlan([app], "src/models/post.ts", ".git/post.ts"), "git-dir");
  expectRefused(() => movePlan([app], "src/models/post.ts", ""), "root");
  expectRefused(() => movePlan([app], "src/models", "src/models/inner"), "bad-path");
  fs.mkdirSync(c.at("ts-app/vendor-co/.git"), { recursive: true });
  expectRefused(() => movePlan([app], "src/models/post.ts", "vendor-co/post.ts"), "other-checkout");
  expectRefused(() => movePlan([app], "src/models/nope.ts", "src/x.ts"), "missing");
  if (process.platform !== "win32") {
    fs.symlinkSync(c.base, c.at("ts-app/out"));
    expectRefused(() => movePlan([app], "src/models/post.ts", "out/post.ts"), "outside");
  }
});

test("binding: unchanged passes; a changed touched file or a new commit refuses with stale-plan naming it", () => {
  const c = corpus();
  const g = gitRepo(c.at("ts-app"));
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  fs.mkdirSync(c.at("ts-app/src/content"));
  const roots = [c.at("ts-app")];
  const p = movePlan(roots, "src/models/post.ts", "src/content/post.ts");
  const again = movePlan(roots, "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token });
  assert.equal(again.binding.hash, p.binding.hash);
  fs.appendFileSync(c.at("ts-app/src/uses/relative.ts"), "// later\n");
  try {
    movePlan(roots, "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token });
    assert.fail("a changed file must refuse");
  } catch (e) {
    assert.equal((e as { code?: string }).code, "stale-plan");
    assert.match((e as Error).message, /src\/uses\/relative\.ts/);
    assert.deepEqual((e as { detail?: { changed?: unknown } }).detail?.changed, [{ root: c.at("ts-app"), path: "src/uses/relative.ts", what: "content" }]);
  }
  // A bare hash still refuses; it just cannot say what changed.
  expectRefused(() => movePlan(roots, "src/models/post.ts", "src/content/post.ts", { binding: p.binding.hash }), "stale-plan");
  const p2 = movePlan(roots, "src/models/post.ts", "src/content/post.ts");
  g("commit", "-q", "--allow-empty", "-m", "later");
  try {
    movePlan(roots, "src/models/post.ts", "src/content/post.ts", { binding: p2.binding.token });
    assert.fail("a new commit must refuse");
  } catch (e) {
    assert.equal((e as { code?: string }).code, "stale-plan");
    assert.match((e as Error).message, /HEAD/);
    assert.deepEqual((e as { detail?: { changed?: unknown } }).detail?.changed, [{ root: c.at("ts-app"), path: "", what: "head" }]);
  }
});

test("read-only: every tree byte-identical, the git index untouched, nothing written beside", () => {
  const c = corpus();
  const g = gitRepo(c.at("php-app"));
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  fs.mkdirSync(c.at("php-app/app/Content"));
  const before = snap(c.base);
  const index = fs.readFileSync(c.at("php-app/.git/index"));
  const p = movePlan([c.at("php-app"), c.at("php-lib")], "app/Models/Post.php", "app/Content/Post.php");
  assert.ok(edits(p).length > 10);
  assert.deepEqual(snap(c.base), before);
  assert.deepEqual(fs.readFileSync(c.at("php-app/.git/index")), index);
});

test("a partial plan says so: the limit and the deadline turn complete false", () => {
  const c = corpus();
  fs.mkdirSync(c.at("php-app/app/Content"));
  const p = movePlan([c.at("php-app")], "app/Models/Post.php", "app/Content/Post.php", { limit: 2 });
  assert.equal(p.complete, false);
  assert.ok(p.truncated > 0);
  let t = 0;
  const late = movePlan([c.at("php-app")], "app/Models/Post.php", "app/Content/Post.php", { deadlineMs: 5, now: () => (t += 10) });
  assert.equal(late.complete, false);
  assert.equal(late.timedOut, true);
});

test("CRLF files: before and after cut at the right columns", () => {
  const c = corpus();
  const f = c.at("ts-app/src/uses/relative.ts");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/\n/g, "\r\n"));
  fs.mkdirSync(c.at("ts-app/src/content"));
  const p = movePlan([c.at("ts-app")], "src/models/post.ts", "src/content/post.ts");
  const e = edits(p).find((x) => x.path === "src/uses/relative.ts")!;
  assert.deepEqual({ line: e.line, column: e.column, before: e.before, after: e.after }, { line: 1, column: 23, before: "../models/post", after: "../content/post" });
});

test("files move-plan --json through the built CLI: shape, gate closed, stale-plan exit 2, usage errors exit 1", gate, () => {
  const c = corpus();
  // The CLI keeps its own state in its home; that is not one of the person's repositories.
  const home = tmp("asw-move-plan-home-");
  fs.mkdirSync(c.at("ts-app/src/content"));
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, "files", "move-plan", ...args], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, "xdg") } });
    return { ...r, json: () => JSON.parse(r.stdout) };
  };
  const before = snap(c.base);
  const r = run(["--root", c.at("ts-app"), "src/models/post.ts", "src/content/post.ts", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const j = r.json();
  assert.deepEqual(Object.keys(j).sort(), ["binding", "complete", "counts", "fqcns", "from", "gate", "groups", "schema", "timedOut", "to", "truncated", "unresolved"]);
  assert.deepEqual(j.gate.apply, false);
  assert.deepEqual(Object.keys(j.gate).sort(), ["apply", "languages", "reason", "table"]);
  assert.deepEqual(j.gate.languages, ["typescript"]);
  assert.equal(j.groups[0].root, c.at("ts-app"));
  assert.deepEqual(Object.keys(j.groups[0].edits[0]).sort().filter((k: string) => !["insert", "newPath", "reason", "target", "via"].includes(k)), ["after", "before", "class", "column", "id", "kind", "line", "locked", "path", "preview", "root", "selected"]);
  const ok = run(["--root", c.at("ts-app"), "src/models/post.ts", "src/content/post.ts", "--binding", j.binding.token, "--json"]);
  assert.equal(ok.status, 0, ok.stderr);
  fs.appendFileSync(c.at("ts-app/src/uses/esm.ts"), "\n");
  const stale = run(["--root", c.at("ts-app"), "src/models/post.ts", "src/content/post.ts", "--binding", j.binding.token, "--json"]);
  assert.equal(stale.status, 2);
  assert.equal(stale.json().error, "stale-plan");
  assert.match(stale.json().message, /src\/uses\/esm\.ts/);
  fs.writeFileSync(c.at("ts-app/src/uses/esm.ts"), fs.readFileSync(c.at("ts-app/src/uses/esm.ts"), "utf8").replace(/\n$/, ""));
  assert.deepEqual(snap(c.base), before);
  const exists = run(["--root", c.at("ts-app"), "src/models/post.ts", "src/blog/post.ts", "--json"]);
  assert.equal(exists.status, 2);
  assert.equal(exists.json().error, "exists");
  assert.equal(run(["--root", c.at("ts-app"), "src/models/post.ts", "--json"]).status, 1);
  assert.equal(run(["--root", c.at("ts-app"), "a", "b", "--anyway", "--json"]).status, 1);
  const text = run(["--root", c.at("ts-app"), "src/models/post.ts", "src/content/post.ts"]);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /apply is closed/);
});

// ---- review findings (independent review of the preview), each reproduced first ----

/** The text of `rel` with every selected edit of the plan applied (right to left per line), as the later apply would. */
function applied(p: MovePlan, root: string, rel: string): string {
  const abs = path.join(root, ...rel.split("/"));
  const text = fs.readFileSync(abs, "utf8");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r\n|\r|\n/);
  const mine = edits(p).filter((e) => e.root === root && e.path === rel && e.selected && e.after !== null).sort((a, b) => b.line - a.line || b.column - a.column);
  for (const e of mine) {
    const l = lines[e.line - 1];
    lines[e.line - 1] = l.slice(0, e.column - 1) + e.after + l.slice(e.column - 1 + e.before.length);
  }
  return lines.join(eol);
}

test("review 1: a destination stem that collides with an existing sibling the resolver probes first is unresolved, never exact", () => {
  const c = corpus();
  // Reverse case: the target becomes legacy.js beside an existing legacy.ts, which a TS importer's `../content/legacy` reaches first.
  fs.mkdirSync(c.at("ts-app/src/content"));
  fs.writeFileSync(c.at("ts-app/src/models/legacy.js"), "exports.x = 1;\n");
  fs.writeFileSync(c.at("ts-app/src/content/legacy.ts"), "export const other = 2;\n");
  fs.writeFileSync(c.at("ts-app/src/uses/legacy-user.ts"), 'import { x } from "../models/legacy";\n');
  const p = movePlan([c.at("ts-app")], "src/models/legacy.js", "src/content/legacy.js");
  assert.ok(!edits(p).some((e) => e.path === "src/uses/legacy-user.ts"), JSON.stringify(edits(p)));
  const u = p.unresolved.find((x) => x.path === "src/uses/legacy-user.ts" && x.line === 1);
  assert.match(u?.reason ?? "", /resolves to src\/content\/legacy\.ts/);
});

test("review 1: importers of an existing sibling whose resolution the move would change are listed unresolved", () => {
  const c = corpus();
  fs.mkdirSync(c.at("ts-app/src/content"));
  fs.writeFileSync(c.at("ts-app/src/content/post.js"), "exports.old = 1;\n");
  fs.writeFileSync(c.at("ts-app/src/uses/js-user.ts"), 'import { old } from "../content/post";\n');
  const p = movePlan([c.at("ts-app")], "src/models/post.ts", "src/content/post.ts");
  // The moved file's own importers land on it first (.ts before .js): they stay exact.
  assert.deepEqual(one(table(c.base, p), "ts-app:src/uses/relative.ts:1"), ["../models/post => ../content/post"]);
  const u = p.unresolved.find((x) => x.path === "src/uses/js-user.ts" && x.line === 1);
  assert.match(u?.reason ?? "", /after the move.*src\/content\/post\.ts.*instead of src\/content\/post\.js/);
});

test("review 2: an explicit alias equal to the old short name keeps its alias; the short uses and PHPDoc stay", () => {
  const c = corpus();
  fs.writeFileSync(c.at("php-app/app/Services/SelfAlias.php"), "<?php\n\nnamespace App\\Services;\n\nuse App\\Models\\Post as Post;\n\nclass SelfAlias\n{\n    /** @var Post */\n    public function make(): Post\n    {\n        return new Post();\n    }\n}\n");
  const p = movePlan([c.at("php-app")], "app/Models/Post.php", "app/Models/Entry.php");
  const t = table(c.base, p);
  assert.deepEqual(one(t, "php-app:app/Services/SelfAlias.php:5"), ["App\\Models\\Post => App\\Models\\Entry"]);
  for (const l of [9, 10, 12]) assert.ok(!t.has(`php-app:app/Services/SelfAlias.php:${l}`), `line ${l}`);
  assert.match(applied(p, c.at("php-app"), "app/Services/SelfAlias.php"), /use App\\Models\\Entry as Post;[\s\S]*new Post\(\)/);
});

test("review 3: a folder move's binding covers git-ignored files, credentials by identity, and large files in full", () => {
  const c = corpus();
  const g = gitRepo(c.at("ts-app"));
  fs.writeFileSync(c.at("ts-app/.gitignore"), "*.log\n.env\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  fs.writeFileSync(c.at("ts-app/src/models/debug.log"), "ignored\n");
  fs.writeFileSync(c.at("ts-app/src/models/.env"), "TOKEN=abc\n");
  const big = Buffer.alloc(3 * 1024 * 1024, 7);
  fs.writeFileSync(c.at("ts-app/src/models/big.bin"), big);
  const roots = [c.at("ts-app")];
  const p = movePlan(roots, "src/models", "src/content");
  const paths = p.binding.files.map((f) => f.path);
  for (const want of ["src/models/debug.log", "src/models/.env", "src/models/big.bin", "src/models/post.ts"]) assert.ok(paths.includes(want), `${want} in ${paths.join(", ")}`);
  const env = p.binding.files.find((f) => f.path === "src/models/.env")!;
  assert.equal(env.identity, true);
  // A changed byte inside the large file, same size: stale.
  const fd = fs.openSync(c.at("ts-app/src/models/big.bin"), "r+");
  fs.writeSync(fd, Buffer.from([9]), 0, 1, big.length - 1);
  fs.closeSync(fd);
  expectRefused(() => movePlan(roots, "src/models", "src/content", { binding: p.binding.token }), "stale-plan");
  const p2 = movePlan(roots, "src/models", "src/content");
  fs.writeFileSync(c.at("ts-app/src/models/debug.log"), "changed\n");
  expectRefused(() => movePlan(roots, "src/models", "src/content", { binding: p2.binding.token }), "stale-plan");
});

test("review 4: a folder holding a nested checkout is refused, as the move refuses it", () => {
  const c = corpus();
  fs.mkdirSync(c.at("ts-app/src/models/vendored/.git"), { recursive: true });
  expectRefused(() => movePlan([c.at("ts-app")], "src/models", "src/content"), "other-checkout");
});

test("review 5: a case-only rename is accepted where the volume folds case, as rename accepts it", () => {
  const c = corpus();
  const dir = c.at("php-app/app/Models");
  const folds = fs.existsSync(path.join(dir, "POST.PHP"));
  if (!folds) return;
  const p = movePlan([c.at("php-app")], "app/Models/Post.php", "app/Models/post.php");
  assert.equal(p.to.path, "app/Models/post.php");
  assert.deepEqual(p.fqcns, [{ from: "App\\Models\\Post", to: "App\\Models\\post" }]);
  // Another name that differs is still refused.
  expectRefused(() => movePlan([c.at("php-app")], "app/Models/Post.php", "app/Models/comment.php"), "exists");
});

test("review 6: no use line is inserted twice once the planned rewrites are applied", () => {
  const c = corpus();
  fs.mkdirSync(c.at("php-app/app/Content"));
  fs.writeFileSync(c.at("php-app/app/Models/Twice.php"), "<?php\n\nnamespace App\\Models;\n\nuse App\\Models\\Post as P;\n\nclass Twice\n{\n    public function a(Post $x, P $y): void\n    {\n        new namespace\\Post();\n    }\n}\n");
  fs.writeFileSync(c.at("php-app/app/Models/Stale.php"), "<?php\n\nnamespace App\\Models;\n\nuse App\\Content\\Post;\n\nclass Stale\n{\n    public function a(): void\n    {\n        new namespace\\Post();\n    }\n}\n");
  const p = movePlan([c.at("php-app")], "app/Models/Post.php", "app/Content/Post.php");
  for (const f of ["app/Models/Twice.php", "app/Models/Stale.php"]) {
    const out = applied(p, c.at("php-app"), f);
    const plain = out.match(/^use App\\Content\\Post;$/gm) ?? [];
    assert.ok(plain.length <= 1, `${f}:\n${out}`);
  }
});

test("review 7: a specifier into a dot-prefixed folder keeps its ./", () => {
  const c = corpus();
  fs.mkdirSync(c.at("ts-app/.internal"));
  fs.writeFileSync(c.at("ts-app/main.ts"), 'import { Post } from "./src/models/post";\n');
  const p = movePlan([c.at("ts-app")], "src/models/post.ts", ".internal/post.ts");
  assert.deepEqual(one(table(c.base, p), "ts-app:main.ts:1"), ["./src/models/post => ./.internal/post"]);
});

test("review 8: a stale refusal names a file that dropped out of the plan", () => {
  const c = corpus();
  fs.mkdirSync(c.at("ts-app/src/content"));
  const roots = [c.at("ts-app")];
  const p = movePlan(roots, "src/models/post.ts", "src/content/post.ts");
  fs.writeFileSync(c.at("ts-app/src/uses/mocking.ts"), 'import { vi } from "vitest";\n');
  try {
    movePlan(roots, "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token });
    assert.fail("must refuse");
  } catch (e) {
    assert.equal((e as { code?: string }).code, "stale-plan");
    assert.deepEqual((e as { detail?: { changed?: unknown } }).detail?.changed, [{ root: c.at("ts-app"), path: "src/uses/mocking.ts", what: "dropped" }]);
  }
});

test("review 9: the binding holds the manifests read (tsconfig, composer.json) and the class names", () => {
  const c = corpus();
  fs.mkdirSync(c.at("ts-app/src/content"));
  const ts = movePlan([c.at("ts-app")], "src/models/post.ts", "src/content/post.ts");
  assert.ok(ts.binding.files.some((f) => f.path === "tsconfig.json"), ts.binding.files.map((f) => f.path).join(", "));
  assert.ok(ts.binding.files.some((f) => f.path === "tsconfig.base.json"));
  fs.appendFileSync(c.at("ts-app/tsconfig.base.json"), "\n");
  expectRefused(() => movePlan([c.at("ts-app")], "src/models/post.ts", "src/content/post.ts", { binding: ts.binding.token }), "stale-plan");
  fs.mkdirSync(c.at("php-app/app/Content"));
  const php = movePlan([c.at("php-app")], "app/Models/Post.php", "app/Content/Post.php");
  assert.ok(php.binding.files.some((f) => f.path === "composer.json"));
  fs.writeFileSync(c.at("php-app/composer.json"), fs.readFileSync(c.at("php-app/composer.json"), "utf8").replace('"name"', '"description": "x", "name"'));
  expectRefused(() => movePlan([c.at("php-app")], "app/Models/Post.php", "app/Content/Post.php", { binding: php.binding.token }), "stale-plan");
});

test("review 10: a malformed binding token is refused with bad-binding", () => {
  const c = corpus();
  fs.mkdirSync(c.at("ts-app/src/content"));
  const roots = [c.at("ts-app")];
  const p = movePlan(roots, "src/models/post.ts", "src/content/post.ts");
  for (const bad of [`${p.binding.hash}.garbage.extra`, `${p.binding.token}x`, `${p.binding.token}.`, "abc", `${p.binding.hash.toUpperCase()}`]) {
    expectRefused(() => movePlan(roots, "src/models/post.ts", "src/content/post.ts", { binding: bad }), "bad-binding");
  }
  movePlan(roots, "src/models/post.ts", "src/content/post.ts", { binding: p.binding.hash });
});

test("file-name (loose): the old name becomes the new one in the same form; a move between folders that keeps the name has no edit", () => {
  const base = tmp("asw-move-plan-name-");
  const w = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    fs.writeFileSync(path.join(base, rel), text);
  };
  w("src/scripts/sync_labels.ts", "export const x = 1;\n");
  w("a.ts", 'const p = path.join(ROOT, "src", "scripts", "sync_labels.ts");\nconst q = [\'sync_labels\'];\n');
  w("gates.yml", "- id: sync_labels # the gate\n");
  fs.mkdirSync(path.join(base, "src", "other"));
  const renamed = movePlan([base], "src/scripts/sync_labels.ts", "src/scripts/sync_tags.ts");
  const names = edits(renamed).filter((e) => e.kind === "file-name");
  assert.deepEqual(names.map((e) => [e.path, e.line, e.before, e.after, e.class, e.selected]), [
    ["a.ts", 1, "sync_labels.ts", "sync_tags.ts", "loose", false],
    ["a.ts", 2, "sync_labels", "sync_tags", "loose", false],
    ["gates.yml", 1, "sync_labels", "sync_tags", "loose", false],
  ]);
  assert.ok(!renamed.unresolved.some((u) => u.kind === "file-name"), JSON.stringify(renamed.unresolved));
  const moved = movePlan([base], "src/scripts/sync_labels.ts", "src/other/sync_labels.ts");
  assert.deepEqual(edits(moved).filter((e) => e.kind === "file-name"), []);
  assert.ok(!moved.unresolved.some((u) => u.kind === "file-name"), JSON.stringify(moved.unresolved));
});

test("review 13: every occurrence of the name on a line becomes its own edit", () => {
  const base = tmp("asw-move-plan-name2-");
  fs.mkdirSync(path.join(base, "src", "scripts"), { recursive: true });
  fs.writeFileSync(path.join(base, "src", "scripts", "sync_labels.ts"), "export const x = 1;\n");
  fs.writeFileSync(path.join(base, "a.ts"), 'const both = ["sync_labels.ts", "sync_labels.ts"];\n');
  const p = movePlan([base], "src/scripts/sync_labels.ts", "src/scripts/sync_tags.ts");
  assert.deepEqual(edits(p).filter((e) => e.kind === "file-name").map((e) => [e.line, e.column, e.before, e.after]), [
    [1, 16, "sync_labels.ts", "sync_tags.ts"],
    [1, 34, "sync_labels.ts", "sync_tags.ts"],
  ]);
});

test("review 1: a new specifier that cannot be written inside its literal (holds its quote) is unresolved, never an edit", () => {
  const base = tmp("asw-move-plan-quote-");
  const w = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    fs.writeFileSync(path.join(base, rel), text);
  };
  w("src/models/post.ts", "export const post = 1;\n");
  w("src/single.ts", "import { post } from './models/post';\n");
  w("src/double.ts", 'import { post } from "./models/post";\n');
  const p = movePlan([base], "src/models/post.ts", "src/models/it's.ts");
  const e = edits(p);
  assert.deepEqual(e.filter((x) => x.path === "src/double.ts").map((x) => x.after), ["./models/it's"], "a double-quoted literal takes the quote");
  assert.deepEqual(e.filter((x) => x.path === "src/single.ts"), [], JSON.stringify(e));
  const u = p.unresolved.find((x) => x.path === "src/single.ts");
  assert.ok(u, JSON.stringify(p.unresolved));
  assert.match(u.reason ?? "", /cannot be written inside/);
});

test("review 2: a file that is not UTF-8 text past its first 8 KiB gets no edit; its ref is unresolved", () => {
  const base = tmp("asw-move-plan-latin1-");
  fs.mkdirSync(path.join(base, "src", "models"), { recursive: true });
  fs.mkdirSync(path.join(base, "src", "content"));
  fs.writeFileSync(path.join(base, "src", "models", "post.ts"), "export const post = 1;\n");
  fs.writeFileSync(path.join(base, "src", "a.ts"), Buffer.concat([Buffer.from(`import { post } from "./models/post";\n// ${"x".repeat(9000)}\n// caf`), Buffer.from([0xe9]), Buffer.from("\n")]));
  const p = movePlan([base], "src/models/post.ts", "src/content/post.ts");
  assert.deepEqual(edits(p).filter((x) => x.path === "src/a.ts"), []);
  const u = p.unresolved.find((x) => x.path === "src/a.ts");
  assert.ok(u, JSON.stringify(p.unresolved));
  assert.match(u.reason ?? "", /not UTF-8 text/);
});
