// Find usages and safe delete (road-to-a-project-tree-that-keeps-its-references 3.1, 3.2): the built-in
// engine against the seeded golden corpus in tests/fixtures/refs/ (0.1's seeded half), read-only,
// bounded, and the `files usages` CLI the GUI calls. Every case runs on a copy in a temp folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createProject } from "../src/projects.js";
import { usages } from "../src/files/refs.js";
import type { Ref, UsagesResult } from "../src/files/refs-types.js";
import { gitRepo, snap, tmp } from "./files-helpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const FIX = path.join(APP, "tests", "fixtures", "refs");
const CLI = path.join(APP, "dist", "index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

interface Case {
  name: string;
  roots: string[];
  target: string;
  fqcns: string[];
  exact: string[];
  persisted: string[];
  loose: string[];
  unresolved: string[];
  notExact: string[];
  none: string[];
}
const GOLDEN = JSON.parse(fs.readFileSync(path.join(FIX, "golden.json"), "utf8")) as { cases: Case[] };

/** A copy of the corpus with the credentials file only a test writes; `at(name)` is that root's real path. */
function corpus() {
  const base = tmp("asw-refs-");
  fs.cpSync(FIX, base, { recursive: true });
  fs.rmSync(path.join(base, "golden.json"));
  fs.writeFileSync(path.join(base, "php-app", ".env"), "POST_MODEL=App\\Models\\Post\n");
  const at = (name: string) => path.join(base, name);
  return { base, at };
}

const nameOf = (base: string, root: string) => path.relative(base, root).split(path.sep).join("/");
const key = (base: string, r: Ref) => `${nameOf(base, r.root)}:${r.path}:${r.line ?? ""}:${r.kind}`;
const at = (base: string, r: Ref) => `${nameOf(base, r.root)}:${r.path}`;

test("golden corpus: zero missed mandatory, zero wrongly exact (the R9 gate shape), each class where it belongs", () => {
  const c = corpus();
  for (const k of GOLDEN.cases) {
    const r = usages(k.roots.map(c.at), k.target);
    const all = [...r.refs, ...r.unresolved];
    const exact = new Set(r.refs.filter((x) => x.class === "exact").map((x) => key(c.base, x)));
    const wanted = new Set(k.exact);
    const missed = [...wanted].filter((w) => !exact.has(w));
    const wrong = [...exact].filter((e) => !wanted.has(e));
    assert.deepEqual({ missed, wrong }, { missed: [], wrong: [] }, k.name);
    for (const cls of ["persisted", "loose", "unresolved"] as const) {
      const got = new Set(all.filter((x) => x.class === cls).map((x) => key(c.base, x)));
      for (const w of k[cls]) assert.ok(got.has(w), `${k.name}: ${cls} ${w} missing; got ${[...got].join(", ")}`);
    }
    for (const n of k.notExact) assert.ok(!r.refs.some((x) => x.class === "exact" && `${at(c.base, x)}:${x.line}`.startsWith(n)), `${k.name}: exact in ${n}`);
    for (const n of k.none) {
      const hit = all.find((x) => x.path && (`${at(c.base, x)}:${x.line}` === n || at(c.base, x) === n));
      assert.equal(hit, undefined, `${k.name}: nothing expected at ${n}, got ${hit && key(c.base, hit)}`);
    }
    assert.deepEqual(r.target.fqcns, k.fqcns, k.name);
    assert.equal(r.complete, true, k.name);
    assert.equal(r.timedOut, false, k.name);
    assert.deepEqual(r.counts, {
      exact: r.refs.filter((x) => x.class === "exact").length,
      loose: r.refs.filter((x) => x.class === "loose").length,
      persisted: r.refs.filter((x) => x.class === "persisted").length,
      unresolved: r.unresolved.length,
    }, k.name);
  }
});

test("3.2: a deleted class with a morph-map string shows it as persisted, the stored alias named", () => {
  const c = corpus();
  const r = usages([c.at("php-app")], "app/Models/Post.php");
  const p = r.refs.filter((x) => x.class === "persisted");
  assert.equal(p.length, 1);
  assert.equal(p[0].kind, "php-morph-map");
  assert.equal(p[0].path, "app/Providers/AppServiceProvider.php");
  assert.match(p[0].reason ?? "", /"post"/);
  assert.equal(p[0].preview, "            'post' => \\App\\Models\\Post::class,");
  assert.equal(r.target.kind, "file");
  assert.equal(r.target.files, 1);
});

test("refs carry the fields the GUI reads: preview, text, target, needsEdit; sorted exact, persisted, loose", () => {
  const c = corpus();
  const r = usages([c.at("ts-app")], "src/models/post.ts");
  const rel = r.refs.find((x) => x.path === "src/uses/relative.ts")!;
  assert.deepEqual(rel, { class: "exact", kind: "ts-import", root: c.at("ts-app"), path: "src/uses/relative.ts", line: 1, column: 23, preview: 'import { Post } from "../models/post";', text: "../models/post", target: "src/models/post.ts", needsEdit: true });
  const barrel = r.refs.find((x) => x.kind === "ts-barrel")!;
  assert.equal(barrel.via, "src/models/index.ts");
  assert.equal(barrel.needsEdit, false);
  const order = { exact: 0, persisted: 1, loose: 2, unresolved: 3 };
  for (let i = 1; i < r.refs.length; i++) assert.ok(order[r.refs[i - 1].class] <= order[r.refs[i].class], "sorted by class");
  const dyn = r.unresolved.find((x) => x.kind === "ts-unresolved-import")!;
  assert.match(dyn.reason ?? "", /run time/);
});

test("read-only: the corpus is byte-identical after every case; a .gitignored file is not looked at", () => {
  const c = corpus();
  const g = gitRepo(c.at("php-app"));
  fs.writeFileSync(path.join(c.at("php-app"), ".gitignore"), "ignored/\n");
  fs.mkdirSync(path.join(c.at("php-app"), "ignored"));
  fs.writeFileSync(path.join(c.at("php-app"), "ignored", "Gen.php"), "<?php\nuse App\\Models\\Post;\n");
  g("add", "-A");
  g("commit", "-qm", "corpus");
  const before = snap(c.base);
  for (const k of GOLDEN.cases) usages(k.roots.map(c.at), k.target);
  const r = usages([c.at("php-app")], "app/Models/Post.php");
  assert.equal(r.refs.some((x) => x.path.startsWith("ignored/")), false);
  assert.deepEqual(snap(c.base), before);
  assert.equal(g("status", "--porcelain"), "");
});

test("a credentials file naming the class is never read: one file-skipped entry, no preview, no text", () => {
  const c = corpus();
  const env = path.join(c.at("php-app"), ".env");
  if (process.platform !== "win32") fs.chmodSync(env, 0o000);
  const r = usages([c.at("php-app")], "app/Models/Post.php");
  const hits = [...r.refs, ...r.unresolved].filter((x) => x.path === ".env");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, "file-skipped");
  assert.equal(hits[0].preview, undefined);
  assert.equal(hits[0].text, undefined);
  assert.match(hits[0].reason ?? "", /credentials/);
});

test("a mention past the 4096-character cut of a long line is named as unresolved, not dropped", () => {
  const root = tmp("asw-refs-longline-");
  fs.mkdirSync(path.join(root, "src", "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "scripts", "audit_code.ts"), "export const x = 1;\n");
  fs.writeFileSync(path.join(root, "manifest.json"), `{"pad":"${"a".repeat(5000)}","script":"src/scripts/audit_code.ts"}\n`);
  fs.writeFileSync(path.join(root, "short.json"), `{"pad":"${"a".repeat(5000)}","other":"nothing here"}\n`);
  const r = usages([root], "src/scripts/audit_code.ts");
  const hits = [...r.refs, ...r.unresolved].filter((x) => x.path === "manifest.json");
  assert.equal(hits.length, 1, JSON.stringify(hits));
  assert.equal(hits[0].class, "unresolved");
  assert.equal(hits[0].kind, "file-skipped");
  assert.equal(hits[0].line, 1);
  assert.match(hits[0].reason ?? "", /4096/);
  assert.equal([...r.refs, ...r.unresolved].filter((x) => x.path === "short.json").length, 0, "a cut tail without a mention stays quiet");
});

test("the 4096-character cut: a name straddling the cut is named; a found import is not doubled; a bare substring is not a mention", () => {
  const root = tmp("asw-refs-longline2-");
  fs.mkdirSync(path.join(root, "src", "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "scripts", "audit_code.ts"), "export const x = 1;\n");
  fs.writeFileSync(path.join(root, "src", "id.ts"), "export const id = 1;\n");
  // "src/scripts/audit_" ends exactly at column 4096: the kept prefix cannot match, the tail starts with "code.ts".
  const lead = '{"pad":"';
  const pre = "a".repeat(4096 - lead.length - "src/scripts/audit_".length);
  fs.writeFileSync(path.join(root, "straddle.json"), `${lead}${pre}src/scripts/audit_code.ts"}\n`);
  fs.writeFileSync(path.join(root, "src", "uses.ts"), `const pad = "${"b".repeat(5000)}"; import { x } from "./scripts/audit_code.js";\n`);
  fs.writeFileSync(path.join(root, "width.json"), `{"pad":"${"c".repeat(5000)}","width":3}\n`);
  const a = usages([root], "src/scripts/audit_code.ts");
  const straddle = a.unresolved.filter((x) => x.path === "straddle.json");
  assert.equal(straddle.length, 1, JSON.stringify(a.unresolved));
  assert.equal(straddle[0].kind, "file-skipped");
  const uses = [...a.refs, ...a.unresolved].filter((x) => x.path === "src/uses.ts");
  assert.deepEqual(uses.map((x) => x.class), ["exact"], JSON.stringify(uses));
  const b = usages([root], "src/id.ts");
  assert.equal([...b.refs, ...b.unresolved].filter((x) => x.path === "width.json").length, 0);
});

test("a link out of a root is not followed, and nothing outside the roots is read", { skip: process.platform === "win32" ? "symlinks need a privilege on Windows runners" : false }, () => {
  const c = corpus();
  const out = path.join(c.base, "outside");
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, "leak.ts"), 'import { Post } from "../ts-app/src/models/post";\n');
  fs.symlinkSync(out, path.join(c.at("ts-app"), "src", "outside"));
  fs.symlinkSync(path.join(out, "leak.ts"), path.join(c.at("ts-app"), "src", "leak.ts"));
  const r = usages([c.at("ts-app")], "src/models/post.ts");
  assert.equal([...r.refs, ...r.unresolved].some((x) => /outside|leak/.test(x.path)), false);
});

test("the deadline and the limit are counted, never silent", () => {
  const c = corpus();
  let t = 0;
  const slow = usages([c.at("php-app"), c.at("php-lib")], "app/Models/Post.php", { deadlineMs: 50, now: () => (t += 10) });
  assert.equal(slow.timedOut, true);
  assert.equal(slow.complete, false);
  assert.ok(slow.unresolved.some((x) => x.kind === "deadline" && x.root === "" && x.path === ""));
  assert.ok(slow.roots.some((x) => x.state === "partial"));
  const few = usages([c.at("php-app")], "app/Models/Post.php", { limit: 2 });
  assert.equal(few.refs.length, 2);
  assert.ok(few.refs.every((x) => x.class === "exact"), "the limit keeps exact first");
  assert.ok(few.truncated > 0);
  assert.ok(few.counts.exact > 2, "counts include what the limit left out");
  assert.ok(few.unresolved.some((x) => x.kind === "limit"));
  const big = usages([c.at("ts-app")], "src", { maxTargetFiles: 2 });
  assert.equal(big.target.files, 2);
  assert.ok(big.unresolved.some((x) => x.kind === "limit" && /folder/.test(x.reason ?? "")));
});

test("an unreadable member is reported in roots and unresolved, never an error for the whole call", () => {
  const c = corpus();
  const r = usages([c.at("php-app")], "app/Models/Post.php", { unreadable: [{ root: path.join(c.base, "gone"), reason: "no such folder" }] });
  assert.deepEqual(r.roots.map((x) => x.state), ["searched", "unreadable"]);
  assert.ok(r.unresolved.some((x) => x.kind === "root-unreadable" && x.root === path.join(c.base, "gone")));
  assert.equal(r.complete, false);
});

function cli(home: string, args: string[]) {
  const r = spawnSync(process.execPath, [CLI, "files", "usages", ...args], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, "xdg") } });
  return { ...r, json: () => JSON.parse(r.stdout) as UsagesResult & { ok?: boolean; error?: string } };
}

test("files usages --json: the schema the GUI reads; --members adds the stored project's members, an unreadable one is named", gate, () => {
  const c = corpus();
  const home = path.join(c.base, "home");
  fs.mkdirSync(home);
  const gone = path.join(c.base, "gone");
  fs.mkdirSync(gone);
  createProject("corpus", [c.at("php-app"), c.at("php-lib"), gone], { file: path.join(home, "projects.json") });
  fs.rmSync(gone, { recursive: true });
  const alone = cli(home, ["--root", c.at("php-app"), "--path", "app/Models/Post.php", "--json"]);
  assert.equal(alone.status, 0, alone.stderr);
  const a = alone.json();
  assert.deepEqual(Object.keys(a).sort(), ["complete", "counts", "refs", "roots", "scannedFiles", "schema", "target", "timedOut", "truncated", "unresolved"]);
  assert.deepEqual(Object.keys(a.target).sort(), ["files", "fqcns", "kind", "path", "root"]);
  assert.equal(a.schema, 1);
  assert.deepEqual(a.roots.map((x) => x.root), [c.at("php-app")]);
  assert.equal(a.refs.some((x) => x.root === c.at("php-lib")), false);
  const m = cli(home, ["--root", c.at("php-app"), "--path", "app/Models/Post.php", "--members", "--json"]).json();
  assert.deepEqual(m.roots.map((x) => `${x.state}:${nameOf(c.base, x.root)}`), ["searched:php-app", "searched:php-lib", "unreadable:gone"]);
  assert.ok(m.refs.some((x) => x.root === c.at("php-lib") && x.kind === "php-use"));
  const text = cli(home, ["--root", c.at("php-app"), "--path", "app/Models/Post.php"]);
  assert.equal(text.status, 0);
  assert.match(text.stdout.trimEnd().split("\n").pop()!, /^\d+ unresolved/);
  assert.match(text.stdout, /no model/);
});

test("files usages refusals: the root itself, a missing path, a path out of the root; usage errors exit 1", gate, () => {
  const c = corpus();
  const home = path.join(c.base, "home");
  fs.mkdirSync(home);
  for (const [p, code] of [["", "root"], ["app/Nope.php", "missing"], ["../php-lib/src/Uses.php", "bad-path"], [".git/config", "git-dir"]] as const) {
    const r = cli(home, ["--root", c.at("php-app"), "--path", p, "--json"]);
    assert.equal(r.status, 2, `${p}: ${r.stdout}${r.stderr}`);
    assert.equal(r.json().ok, false);
    assert.equal(r.json().error, code, p);
  }
  assert.equal(cli(home, ["--root", c.at("php-app"), "--json"]).status, 1);
  assert.equal(cli(home, ["--root", c.at("php-app"), "--path", "a", "--limit", "x"]).status, 1);
});

// ---- review findings (each seen red before its fix) ----

const noLinks = { skip: process.platform === "win32" ? "symlinks need a privilege on Windows runners" : false };

/** A plain folder (no git) holding `files` (`/`-paths → text). */
function tree(files: Record<string, string>): string {
  const base = tmp("asw-refs-x-");
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(base, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return base;
}
const kinds = (r: UsagesResult) => [...r.refs, ...r.unresolved].map((x) => `${x.class}:${x.path}:${x.line ?? ""}:${x.kind}`);
const exactAt = (r: UsagesResult) => r.refs.filter((x) => x.class === "exact").map((x) => `${x.path}:${x.line}`);

test("finding 1: a tsconfig `extends` naming a credentials file is never read; `extends` stays inside the importing root", () => {
  for (const secret of ["credentials.json", ".env"]) {
    const root = tree({
      "tsconfig.json": JSON.stringify({ extends: `./${secret}` }),
      [secret]: JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@x/*": ["src/*"] } } }),
      "src/post.ts": "export const p = 1;\n",
      "src/use.ts": 'import { p } from "@x/post";\n',
    });
    const r = usages([root], "src/post.ts");
    assert.deepEqual(exactAt(r), [], `${secret}: a mapping only the credentials file holds was applied`);
  }
  const base = tmp("asw-refs-x-");
  const a = path.join(base, "a");
  const b = path.join(base, "b");
  for (const [p, t] of [
    [path.join(b, "tsconfig.base.json"), JSON.stringify({ compilerOptions: { baseUrl: "../a", paths: { "@x/*": ["src/*"] } } })],
    [path.join(a, "tsconfig.json"), JSON.stringify({ extends: "../b/tsconfig.base.json" })],
    [path.join(a, "src", "post.ts"), "export const p = 1;\n"],
    [path.join(a, "src", "use.ts"), 'import { p } from "@x/post";\n'],
  ] as const) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, t);
  }
  const r = usages([a, b], "src/post.ts");
  assert.deepEqual(exactAt(r), [], "an `extends` into another root was followed");
});

test("finding 2: a morph-map key holding a credential never reaches `reason`, `text` or `preview`", () => {
  const token = `ghp_${"Zq7Lm2Xv9Rt4Wn8Ks3Hd6Fy1Bp5Jc0Ge2Ua"}`;
  const root = tree({
    "composer.json": JSON.stringify({ autoload: { "psr-4": { "App\\": "app/" } } }),
    "app/Models/Post.php": "<?php\nnamespace App\\Models;\nclass Post {}\n",
    "app/Providers/P.php": `<?php\nnamespace App\\Providers;\nuse Illuminate\\Database\\Eloquent\\Relations\\Relation;\nclass P {\n  function boot() {\n    Relation::morphMap([\n      '${token}'\n        => \\App\\Models\\Post::class,\n    ]);\n  }\n}\n`,
  });
  const r = usages([root], "app/Models/Post.php");
  assert.equal(r.refs.filter((x) => x.class === "persisted").length, 1);
  assert.equal(JSON.stringify(r).includes(token), false, "the credential is in the result");
});

test("finding 3: a folder swapped for a link between listing and reading is not read through", noLinks, () => {
  const base = tmp("asw-refs-x-");
  const root = path.join(base, "root");
  const out = path.join(base, "outside");
  fs.mkdirSync(path.join(root, "src", "a"), { recursive: true });
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(root, "src", "post.ts"), "export const p = 1;\n");
  fs.writeFileSync(path.join(root, "src", "a", "x.ts"), "export const nothing = 0;\n");
  fs.writeFileSync(path.join(out, "x.ts"), 'import { p } from "../post";\n// src/post.ts\n');
  let swapped = false;
  const r = usages([root], "src/post.ts", {
    beforeRead: (abs) => {
      if (swapped || abs !== path.join(root, "src", "a", "x.ts")) return;
      swapped = true;
      fs.renameSync(path.join(root, "src", "a"), path.join(base, "a-moved"));
      fs.symlinkSync(out, path.join(root, "src", "a"));
    },
  });
  assert.equal(swapped, true, "the seam ran");
  assert.equal(r.refs.some((x) => x.path === "src/a/x.ts"), false, `read through the swapped link: ${kinds(r).join(", ")}`);
  assert.ok(r.unresolved.some((x) => x.path === "src/a/x.ts" && x.kind === "file-skipped"), "the skipped file is named");
});

test("finding 4: a target that is a link to the checkout root is refused with `root`", noLinks, () => {
  const root = tree({ "a.ts": "export const a = 1;\n" });
  fs.symlinkSync(".", path.join(root, "self"));
  assert.throws(() => usages([root], "self"), (e: Error & { code?: string }) => e.code === "root");
});

test("finding 5: a target that is a link: what refers to the link's own path (what deleting it breaks)", noLinks, () => {
  const root = tree({
    "src/real.ts": "export const r = 1;\n",
    "src/by-alias.ts": 'import { r } from "./alias";\n',
    "src/by-real.ts": 'import { r } from "./real";\n',
  });
  fs.symlinkSync("real.ts", path.join(root, "src", "alias.ts"));
  const r = usages([root], "src/alias.ts");
  assert.equal(r.target.path, "src/alias.ts");
  assert.deepEqual(exactAt(r), ["src/by-alias.ts:1"]);
  const php = tree({
    "composer.json": JSON.stringify({ autoload: { "psr-4": { "App\\": "app/" } } }),
    "app/Real.php": "<?php\nnamespace App;\nclass Real {}\n",
    "app/Use.php": "<?php\nnamespace App\\X;\nuse App\\Real;\n",
  });
  fs.symlinkSync("Real.php", path.join(php, "app", "Alias.php"));
  const p = usages([php], "app/Alias.php");
  assert.deepEqual(p.target.fqcns, ["App\\Real"], "the class identity is read through the link");
});

test("finding 6: a class name put together from any namespace prefix of the target (`'App\\\\' . $name`) is unresolved", () => {
  const root = tree({
    "composer.json": JSON.stringify({ autoload: { "psr-4": { "App\\": "app/" } } }),
    "app/Models/Post.php": "<?php\nnamespace App\\Models;\nclass Post {}\n",
    "app/Make.php": "<?php\nnamespace App;\nclass Make {\n  function m($name) {\n    $c = 'App\\\\' . $name;\n    return new $c();\n  }\n}\n",
  });
  const r = usages([root], "app/Models/Post.php");
  assert.ok(r.unresolved.some((x) => x.path === "app/Make.php" && x.line === 5 && x.kind === "php-dynamic-class"), kinds(r).join(", "));
});

test("finding 7: a DNF return type `(Post&Tag)|null` is a reference", () => {
  const root = tree({
    "composer.json": JSON.stringify({ autoload: { "psr-4": { "App\\": "app/" } } }),
    "app/Models/Post.php": "<?php\nnamespace App\\Models;\nclass Post {}\n",
    "app/S.php": "<?php\nnamespace App;\nuse App\\Models\\Post;\nclass S {\n  function f(): (Post&Tag)|null { return null; }\n}\n",
  });
  const r = usages([root], "app/Models/Post.php");
  assert.ok(r.refs.some((x) => x.path === "app/S.php" && x.line === 5 && x.kind === "php-name"), kinds(r).join(", "));
});

test("finding 8: the morph-map receiver resolves through the file's imports; persisted refs never need an edit", () => {
  const root = tree({
    "composer.json": JSON.stringify({ autoload: { "psr-4": { "App\\": "app/" } } }),
    "app/Models/Post.php": "<?php\nnamespace App\\Models;\nclass Post {}\n",
    "app/Aliased.php": "<?php\nnamespace App;\nuse Illuminate\\Database\\Eloquent\\Relations\\Relation as R;\nR::morphMap([\n  'post' => \\App\\Models\\Post::class,\n]);\n",
    "app/Other.php": "<?php\nnamespace App;\nuse Other\\Relation;\nRelation::morphMap([\n  'post' => \\App\\Models\\Post::class,\n]);\n",
  });
  const r = usages([root], "app/Models/Post.php");
  const p = r.refs.filter((x) => x.class === "persisted");
  assert.deepEqual(p.map((x) => `${x.path}:${x.line}`), ["app/Aliased.php:5"], kinds(r).join(", "));
  assert.equal(p[0].needsEdit, false);
  assert.ok(r.refs.some((x) => x.path === "app/Other.php" && x.class === "exact"));
});

test("finding 9: TS resolution order: .ts before .js for a TS importer; an exact `paths` key beats a wildcard; the longest prefix wins", () => {
  const root = tree({
    "src/post.ts": "export const p = 1;\n",
    "src/post.js": "exports.p = 1;\n",
    "src/use.ts": 'import { p } from "./post.js";\n',
    "src/use.mjs": 'import { p } from "./post.js";\n',
  });
  assert.deepEqual(exactAt(usages([root], "src/post.ts")), ["src/use.ts:1"]);
  assert.deepEqual(exactAt(usages([root], "src/post.js")), ["src/use.mjs:1"]);
  const cfg = tree({
    "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"], "@/post": ["lib/other.ts"], "@/models/*": ["lib/models/*"] } } }),
    "src/post.ts": "export const p = 1;\n",
    "lib/other.ts": "export const o = 1;\n",
    "src/models/m.ts": "export const m = 1;\n",
    "lib/models/m.ts": "export const m = 2;\n",
    "src/use.ts": 'import { p } from "@/post";\nimport { m } from "@/models/m";\n',
  });
  assert.deepEqual(exactAt(usages([cfg], "lib/other.ts")), ["src/use.ts:1"]);
  assert.deepEqual(exactAt(usages([cfg], "src/post.ts")), []);
  assert.deepEqual(exactAt(usages([cfg], "lib/models/m.ts")), ["src/use.ts:2"]);
});

test("finding 10: `import('./post' + suffix)` is unresolved, not an exact literal import", () => {
  const root = tree({
    "src/post.ts": "export const p = 1;\n",
    "src/use.ts": "export async function f(s: string) {\n  return import('./post' + s);\n}\nexport const g = () => import(`./po${'st'}`);\nexport const h = () => import('./post', { with: {} });\n",
  });
  const r = usages([root], "src/post.ts");
  assert.deepEqual(exactAt(r), ["src/use.ts:5"]);
  assert.ok(r.unresolved.some((x) => x.path === "src/use.ts" && x.line === 2 && x.kind === "ts-unresolved-import"), kinds(r).join(", "));
  assert.ok(r.unresolved.some((x) => x.path === "src/use.ts" && x.line === 4 && x.kind === "ts-unresolved-import"), kinds(r).join(", "));
});

test("finding 11: a deadline crossed during the last file is reported; refs past the limit are counted, not held", () => {
  // The walk lists a folder in reverse name order: the file read is the last one, so no later file's turn notices the deadline.
  const root = tree({ "src/post.ts": "export const p = 1;\n", "src/a-use.ts": 'import { p } from "./post";\n' });
  let t = 0;
  const r = usages([root], "src/post.ts", { deadlineMs: 1000, now: () => t, beforeRead: () => void (t = 5000) });
  assert.equal(r.timedOut, true);
  assert.equal(r.complete, false);
  assert.ok(r.unresolved.some((x) => x.kind === "deadline"));
  const n = 5000;
  const big = tree({
    "composer.json": JSON.stringify({ autoload: { "psr-4": { "App\\": "app/" } } }),
    "app/Models/Post.php": "<?php\nnamespace App\\Models;\nclass Post {}\n",
    "app/Many.php": `<?php\nnamespace App;\n${"$x = new \\App\\Models\\Post();\n".repeat(n)}`,
  });
  const stats = { held: 0 };
  const m = usages([big], "app/Models/Post.php", { limit: 1, stats });
  assert.equal(m.counts.exact, n);
  assert.equal(m.refs.length, 1);
  assert.equal(m.refs[0].line, 3, "the first one by order is kept");
  assert.equal(m.truncated, n - 1);
  assert.ok(stats.held > 0 && stats.held <= 64, `held ${stats.held} refs for a limit of 1`);
});

test("finding 12: `files usages` refuses what does not belong to it with a usage error", gate, () => {
  const c = corpus();
  const home = path.join(c.base, "home");
  fs.mkdirSync(home);
  const base = ["--root", c.at("php-app"), "--path", "app/Models/Post.php", "--json"];
  for (const extra of [["--path", "app/Models/Comment.php"], ["stray"], ["--include-ignored"], ["--to", "x"], ["--anyway"], ["--git"], ["--query", "q"]]) {
    const r = cli(home, [...base, ...extra]);
    assert.equal(r.status, 1, `${extra.join(" ")}: exit ${r.status}`);
    assert.match(r.stderr, /usage/, extra.join(" "));
  }
  assert.equal(cli(home, [...base, "--members", "--limit", "5", "--deadline-ms", "9000"]).status, 0);
});

test("file-name: a distinctive name as a whole string or config value is loose; a longer word, prose, an identifier and a common name are not", () => {
  const root = tree({
    "src/scripts/sync_labels.ts": "export const x = 1;\n",
    "src/post.ts": "export const p = 1;\n",
    "a.ts": 'const p = path.join(ROOT, "src", "scripts", "sync_labels.ts");\nconst q = [\'sync_labels\'];\n',
    "gates.yml": "- id: sync_labels # the gate\n- id: sync_labels_v2\nname = sync_labels\n",
    "near.ts": 'const a = "sync_labels.tsx";\nconst b = "x-sync_labels";\nconst fn = sync_labels;\nsync_labels();\n',
    "notes.md": "sync_labels\nThe sync_labels job runs daily.\n",
    ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`kinds/k${i}.yml`, 'kind: post\nlabel: "post"\n'])),
  });
  const r = usages([root], "src/scripts/sync_labels.ts");
  assert.deepEqual(kinds(r).sort(), ["loose:a.ts:1:file-name", "loose:a.ts:2:file-name", "loose:gates.yml:1:file-name", "loose:gates.yml:3:file-name"]);
  const a = r.refs.find((x) => x.path === "a.ts" && x.line === 1)!;
  assert.deepEqual([a.column, a.text, a.target, a.needsEdit], [46, "sync_labels.ts", "src/scripts/sync_labels.ts", false]);
  const common = usages([root], "src/post.ts");
  assert.deepEqual(kinds(common), [], "a common name is never searched as a bare word");
});

test("review 13: file-name reports every occurrence on a line, not only the first", () => {
  const root = tree({
    "src/scripts/sync_labels.ts": "export const x = 1;\n",
    "a.ts": 'const both = ["sync_labels.ts", "sync_labels.ts"];\n',
  });
  const r = usages([root], "src/scripts/sync_labels.ts");
  const hits = r.refs.filter((x) => x.kind === "file-name").map((x) => [x.path, x.line, x.column]);
  assert.deepEqual(hits, [["a.ts", 1, 16], ["a.ts", 1, 34]]);
});
