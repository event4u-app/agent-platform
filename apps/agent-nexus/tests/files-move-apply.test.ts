// Reference-aware move apply (road-to-a-project-tree-that-keeps-its-references 4.2, 4.4): the gate per
// language (R9), the settings that switch it on, and the apply itself through one journal entry (R7),
// bound to the preview (R12, AC4). Every case runs in a temp folder; no session, no person's state.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { GATE_TABLE, gateFor, languagesOf, readFileSettings, setApply } from "../src/files/apply-gate.js";
import { treeHash } from "../src/files/hash.js";
import { movePlan } from "../src/files/move-plan.js";
import { Journal } from "../src/files/journal.js";
import { checkSpecifiers, chooseEdits, expectedSpecifiers, moveApply, resolveSpecifier, rewriteFile } from "../src/files/move-apply.js";
import { approveCheck, type Runner } from "../src/files/checks.js";
import type { MoveEdit } from "../src/files/move-plan-types.js";
import { moveWith, type OpsDeps, undo } from "../src/files/ops.js";
import { folderTrash } from "../src/files/trash.js";
import type { MovePlan } from "../src/files/move-plan-types.js";
import { expectRefused, gitRepo, snap, tmp, world } from "./files-helpers.js";

const ON = { apply: { typescript: true } };

/** A small TypeScript repository: a moved file with two importers and an import of its own. */
function tsRepo(base = tmp("asw-move-apply-")) {
  const root = path.join(base, "repo");
  const w = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  w("src/models/post.ts", 'import { util } from "./util";\nexport const post = util + 1;\n');
  w("src/models/util.ts", "export const util = 1;\n");
  w("src/a.ts", 'import { post } from "./models/post";\nexport const a = post;\n');
  w("src/b.ts", 'import { post } from "./models/post";\nexport const b = post;\n');
  fs.mkdirSync(path.join(root, "src", "content"));
  return { base, root, w, abs: (rel: string) => path.join(root, ...rel.split("/")) };
}

// ---- the gate (R9, 4.4) ----

test("gate table: TypeScript passed with its evidence cited, PHP not passed and says what is open", () => {
  assert.equal(GATE_TABLE.typescript.passed, true);
  assert.match(GATE_TABLE.typescript.evidence, /tests\/fixtures\/refs\/golden\.json/);
  assert.match(GATE_TABLE.typescript.evidence, /files-refs\.test\.ts/);
  assert.match(GATE_TABLE.typescript.evidence, /16\/16/);
  assert.match(GATE_TABLE.typescript.open, /AC2/);
  assert.equal(GATE_TABLE.php.passed, false);
  assert.match(GATE_TABLE.php.open, /Phpactor/);
});

test("files settings: absent or unparsable is all off; TypeScript on and off; PHP on refused; unknown keys kept; 0600", () => {
  const dir = tmp("asw-files-settings-");
  const file = path.join(dir, "files-settings.json");
  assert.deepEqual(readFileSettings(file), { apply: { typescript: false } });
  fs.writeFileSync(file, "{not json");
  assert.deepEqual(readFileSettings(file), { apply: { typescript: false } });
  fs.writeFileSync(file, JSON.stringify({ other: { keep: 1 }, apply: { typescript: "yes", later: true } }));
  assert.deepEqual(readFileSettings(file), { apply: { typescript: false } }, "only a real true switches it on");
  assert.deepEqual(setApply(file, "typescript", true), { apply: { typescript: true } });
  assert.deepEqual(readFileSettings(file), { apply: { typescript: true } });
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(raw.other, { keep: 1 });
  assert.equal(raw.apply.later, true);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  expectRefused(() => setApply(file, "php", true), "gate");
  assert.deepEqual(setApply(file, "php", false), { apply: { typescript: true } }, "off is always allowed");
  assert.deepEqual(setApply(file, "typescript", false), { apply: { typescript: false } });
  assert.deepEqual(fs.readdirSync(dir), ["files-settings.json"], "no temporary file stays");
});

test("gate: all off by default; TypeScript on opens a TS file move; a folder, PHP, plain text or an incomplete plan stays closed", () => {
  const r = tsRepo();
  const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
  assert.deepEqual(languagesOf(p), ["typescript"]);
  assert.equal(p.gate.apply, false, "no settings: all off");
  assert.match(p.gate.reason, /apply-typescript on/);
  assert.deepEqual(p.gate.languages, ["typescript"]);
  assert.equal(p.gate.table, GATE_TABLE);
  const on = movePlan([r.root], "src/models/post.ts", "src/content/post.ts", { settings: ON });
  assert.equal(on.gate.apply, true, on.gate.reason);
  assert.deepEqual(gateFor(on, { apply: { typescript: false } }).apply, false);

  const folder = movePlan([r.root], "src/models", "src/content/models", { settings: ON });
  assert.equal(folder.gate.apply, false);
  assert.match(folder.gate.reason, /folder/);

  const incomplete: MovePlan = { ...on, complete: false };
  assert.equal(gateFor(incomplete, ON).apply, false);
  assert.match(gateFor(incomplete, ON).reason, /incomplete/);
  assert.equal(gateFor({ ...on, truncated: 3 }, ON).apply, false);
  assert.equal(gateFor({ ...on, timedOut: true }, ON).apply, false);

  r.w("src/Thing.php", "<?php\nnamespace App;\nclass Thing {}\n");
  const php = movePlan([r.root], "src/Thing.php", "src/content/Thing.php", { settings: ON });
  assert.ok(languagesOf(php).includes("php"));
  assert.equal(php.gate.apply, false);
  assert.match(php.gate.reason, /PHP/);

  r.w("notes.md", "see src/models/post.ts\n");
  r.w("plain.txt", "x\n");
  const text = movePlan([r.root], "plain.txt", "src/content/plain.txt", { settings: ON });
  assert.deepEqual(languagesOf(text), ["text"]);
  assert.equal(text.gate.apply, false);
});

test("move plan: every edit has an id, 0-based in the order of groups[].edits flattened", () => {
  const r = tsRepo();
  const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
  const ids = p.groups.flatMap((g) => g.edits.map((e) => e.id));
  assert.ok(ids.length >= 3, JSON.stringify(p.groups));
  assert.deepEqual(ids, ids.map((_, i) => i));
});

// ---- ops.moveWith: one journal entry, the move then the writes ----

test("moveWith: one entry — the move, then a write per file, the moved file's own edit at its new place; undo per item", () => {
  const w = world();
  const at = (rel: string) => treeHash(path.join(w.root, ...rel.split("/")))!;
  const before = snap(w.root);
  const r = moveWith(w.deps, {
    fromRoot: w.root,
    from: "src/b.ts",
    toRoot: w.root,
    to: "dest/b.ts",
    expect: at("src/b.ts"),
    writes: [
      { root: w.root, path: "src/b.ts", content: Buffer.from("export const b = 2;\n"), expect: at("src/b.ts") },
      { root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: at("a.txt") },
      { root: w.root, path: "src/lib/c.ts", content: Buffer.from("export const c = 3;\n"), expect: at("src/lib/c.ts") },
    ],
  });
  const e = w.deps.journal.load(r.entry);
  assert.deepEqual(e.steps.map((s) => `${s.op}:${s.item}`), ["rename:0", "write:0", "write:1", "write:2"]);
  assert.equal(e.items.length, 3);
  assert.equal(e.steps[1].fromParentId, undefined, "the moved file's write step: no parent identity planned");
  assert.equal(fs.readFileSync(path.join(w.root, "dest", "b.ts"), "utf8"), "export const b = 2;\n");
  assert.ok(!fs.existsSync(path.join(w.root, "src", "b.ts")));
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "beta\n");
  // A later edit to one touched file: that item a conflict, the others restored.
  fs.writeFileSync(path.join(w.root, "a.txt"), "gamma\n");
  const u = undo(w.deps);
  assert.equal(u.ok, false);
  assert.deepEqual(u.conflicts.map((c) => c.path), ["a.txt"]);
  assert.deepEqual(u.restored.map((x) => x.path).sort(), ["src/b.ts", "src/lib/c.ts"]);
  assert.equal(fs.readFileSync(path.join(w.root, "src", "b.ts"), "utf8"), "export const b = 1;\n");
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "gamma\n");
  fs.writeFileSync(path.join(w.root, "a.txt"), "beta\n");
  assert.equal(undo(w.deps, r.entry).ok, true);
  assert.deepEqual(snap(w.root), before);
});

test("moveWith: a moved file edited after the move is a conflict on undo and stays where it is", () => {
  const w = world();
  const at = (rel: string) => treeHash(path.join(w.root, ...rel.split("/")))!;
  moveWith(w.deps, { fromRoot: w.root, from: "src/b.ts", toRoot: w.root, to: "dest/b.ts", writes: [{ root: w.root, path: "src/b.ts", content: Buffer.from("x\n"), expect: at("src/b.ts") }, { root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: at("a.txt") }] });
  fs.appendFileSync(path.join(w.root, "dest", "b.ts"), "y\n");
  const u = undo(w.deps);
  assert.deepEqual(u.conflicts.map((c) => c.path), ["dest/b.ts"]);
  assert.equal(fs.readFileSync(path.join(w.root, "dest", "b.ts"), "utf8"), "x\ny\n");
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "alpha\n");
});

test("moveWith: refuses a folder, a stale file, the same file twice, and an existing destination — nothing written", () => {
  const w = world();
  const at = (rel: string) => treeHash(path.join(w.root, ...rel.split("/")))!;
  const before = snap(w.root);
  expectRefused(() => moveWith(w.deps, { fromRoot: w.root, from: "src/lib", toRoot: w.root, to: "dest/lib", writes: [] }), "not-dir");
  expectRefused(() => moveWith(w.deps, { fromRoot: w.root, from: "src/b.ts", toRoot: w.root, to: "dest/b.ts", writes: [{ root: w.root, path: "a.txt", content: Buffer.from("x"), expect: "f:00" }] }), "stale");
  expectRefused(() => moveWith(w.deps, { fromRoot: w.root, from: "src/b.ts", toRoot: w.root, to: "dest/b.ts", expect: "f:00", writes: [] }), "stale");
  expectRefused(() => moveWith(w.deps, { fromRoot: w.root, from: "src/b.ts", toRoot: w.root, to: "dest/b.ts", writes: [1, 2].map(() => ({ root: w.root, path: "a.txt", content: Buffer.from("x"), expect: at("a.txt") })) }), "bad-path");
  expectRefused(() => moveWith(w.deps, { fromRoot: w.root, from: "src/b.ts", toRoot: w.root, to: "src/lib/c.ts", writes: [] }), "exists");
  assert.deepEqual(snap(w.root), before);
});

// ---- moveApply (4.2): the plan again, the gate, the chosen edits, one journal entry ----

const depsOf = (base: string): OpsDeps => ({ journal: new Journal(path.join(base, "journal")), trash: folderTrash(path.join(base, "trash")), writers: () => [] });
const flat = (p: MovePlan) => p.groups.flatMap((g) => g.edits);
const read = (abs: string) => fs.readFileSync(abs, "utf8");

test("moveApply: refused `gate` while TypeScript apply is off; applied once it is on (the moved file's own import and both importers)", () => {
  const r = tsRepo();
  const d = depsOf(r.base);
  const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
  const before = snap(r.root);
  expectRefused(() => moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: { apply: { typescript: false } }, editableRoots: [r.root] }), "gate");
  assert.deepEqual(snap(r.root), before);
  const res = moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: ON, editableRoots: [r.root] });
  assert.equal(res.ok, true);
  assert.deepEqual(res.moved, { root: r.root, path: "src/models/post.ts", toRoot: r.root, to: "src/content/post.ts" });
  assert.deepEqual(res.applied, flat(p).filter((e) => e.selected).map((e) => e.id));
  assert.deepEqual(res.notApplied, []);
  assert.deepEqual(res.builtinCheck, { ok: true, failures: [] });
  assert.equal(read(r.abs("src/a.ts")), 'import { post } from "./content/post";\nexport const a = post;\n');
  assert.equal(read(r.abs("src/b.ts")), 'import { post } from "./content/post";\nexport const b = post;\n');
  assert.equal(read(r.abs("src/content/post.ts")), 'import { util } from "../models/util";\nexport const post = util + 1;\n');
  assert.ok(!fs.existsSync(r.abs("src/models/post.ts")));
  assert.equal(d.journal.list().length, 1, "one journal entry");
  assert.equal(undo(d).ok, true);
  assert.deepEqual(snap(r.root), before);
});

test("moveApply: a PHP move is refused with TypeScript on; a folder move is refused; an incomplete plan is refused", () => {
  const r = tsRepo();
  const d = depsOf(r.base);
  r.w("src/Thing.php", "<?php\nnamespace App;\nclass Thing {}\n");
  const php = movePlan([r.root], "src/Thing.php", "src/content/Thing.php");
  expectRefused(() => moveApply(d, [r.root], "src/Thing.php", "src/content/Thing.php", { binding: php.binding.token, settings: ON, editableRoots: [r.root] }), "gate");
  const dir = movePlan([r.root], "src/models", "src/content/models");
  expectRefused(() => moveApply(d, [r.root], "src/models", "src/content/models", { binding: dir.binding.token, settings: ON, editableRoots: [r.root] }), "gate");
  const cut = movePlan([r.root], "src/models/post.ts", "src/content/post.ts", { limit: 1 });
  assert.equal(cut.complete, false);
  try {
    moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: cut.binding.token, settings: ON, editableRoots: [r.root], limit: 1 });
    assert.fail("applied");
  } catch (e) {
    assert.equal((e as { code: string }).code, "gate");
    assert.match((e as Error).message, /incomplete/);
  }
  assert.equal(d.journal.list().length, 0);
  assert.ok(fs.existsSync(r.abs("src/models/post.ts")));
});

test("4.2 verify, AC3 with references: edit one importer after the apply; undo restores the move and the other importer, the edited one a conflict; Git's index untouched", () => {
  const r = tsRepo();
  const g = gitRepo(r.root);
  r.w("unrelated.txt", "one\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  r.w("unrelated.txt", "two\n");
  g("add", "unrelated.txt");
  r.w("unrelated.txt", "three\n");
  const index = () => fs.readFileSync(path.join(r.root, ".git", "index"));
  // Taken before the index bytes: `git diff` may refresh the index's stat data.
  const split = () => [g("diff", "--cached", "--", "unrelated.txt"), g("diff", "--", "unrelated.txt")];
  const split0 = split();
  const idx0 = index();
  const d = depsOf(r.base);
  const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
  moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: ON, editableRoots: [r.root] });
  assert.deepEqual(index(), idx0, "apply leaves .git/index byte-identical");
  fs.appendFileSync(r.abs("src/a.ts"), "// later\n");
  const u = undo(d);
  assert.equal(u.ok, false);
  assert.deepEqual(u.conflicts.map((c) => c.path), ["src/a.ts"]);
  assert.equal(read(r.abs("src/a.ts")), 'import { post } from "./content/post";\nexport const a = post;\n// later\n', "the edited one is left as it is");
  assert.equal(read(r.abs("src/b.ts")), 'import { post } from "./models/post";\nexport const b = post;\n');
  assert.equal(read(r.abs("src/models/post.ts")), 'import { util } from "./util";\nexport const post = util + 1;\n');
  assert.ok(!fs.existsSync(r.abs("src/content/post.ts")));
  assert.deepEqual(index(), idx0, "undo leaves .git/index byte-identical");
  assert.deepEqual(split(), split0, "the staged/unstaged split of an unrelated file is unchanged");
});

test("AC4: a touched file changed after the preview, or a commit that moved HEAD → stale-plan, nothing written", () => {
  for (const change of ["edit", "commit"] as const) {
    const r = tsRepo();
    const g = gitRepo(r.root);
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    const d = depsOf(r.base);
    const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
    if (change === "edit") fs.appendFileSync(r.abs("src/b.ts"), "// meanwhile\n");
    else g("commit", "-q", "--allow-empty", "-m", "later");
    const before = snap(r.root);
    expectRefused(() => moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: ON, editableRoots: [r.root] }), "stale-plan");
    assert.deepEqual(snap(r.root), before, change);
    assert.equal(d.journal.list().length, 0, `${change}: no journal entry`);
  }
});

test("moveApply: a CRLF file keeps CRLF, a BOM is kept, a lone CR line ending too", () => {
  const r = tsRepo();
  r.w("src/a.ts", '﻿import { post } from "./models/post";\r\nexport const a = post;\r\n');
  r.w("src/b.ts", 'import { post } from "./models/post";\rexport const b = post;\n');
  const d = depsOf(r.base);
  const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
  moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: ON, editableRoots: [r.root] });
  assert.equal(read(r.abs("src/a.ts")), '﻿import { post } from "./content/post";\r\nexport const a = post;\r\n');
  assert.deepEqual([...fs.readFileSync(r.abs("src/a.ts")).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(read(r.abs("src/b.ts")), 'import { post } from "./content/post";\rexport const b = post;\n');
});

test("moveApply: select a loose edit applies it; unselect an exact one leaves it; an edit with no after, a locked or an unknown id is refused `bad-select`", () => {
  const r = tsRepo();
  r.w("notes.md", "The post lives in src/models/post.ts.\n");
  r.w("src/models/index.ts", 'export * from "./post";\n');
  r.w("src/c.ts", 'import { post } from "./models";\nexport const c = post;\n');
  const d = depsOf(r.base);
  const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
  const loose = flat(p).find((e) => e.path === "notes.md");
  assert.ok(loose && !loose.selected && loose.after !== null, JSON.stringify(flat(p)));
  const barrel = flat(p).find((e) => e.kind === "ts-barrel");
  assert.ok(barrel && barrel.after === null);
  const b = flat(p).find((e) => e.path === "src/b.ts")!;
  const opts = (o: { select?: number[]; unselect?: number[] }) => ({ binding: p.binding.token, settings: ON, editableRoots: [r.root], ...o });
  const before = snap(r.root);
  expectRefused(() => moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", opts({ select: [barrel.id] })), "bad-select");
  expectRefused(() => moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", opts({ select: [999] })), "bad-select");
  expectRefused(() => moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", opts({ unselect: [999] })), "bad-select");
  assert.deepEqual(snap(r.root), before);
  const res = moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", opts({ select: [loose.id], unselect: [b.id] }));
  assert.ok(res.applied.includes(loose.id) && !res.applied.includes(b.id));
  assert.equal(read(r.abs("notes.md")), "The post lives in src/content/post.ts.\n");
  assert.equal(read(r.abs("src/b.ts")), 'import { post } from "./models/post";\nexport const b = post;\n', "unselected: left as it is");
  const locked = { ...b, locked: true, class: "persisted" as const, after: null };
  assert.throws(() => chooseEdits([locked], [locked.id], []), (e: { code?: string }) => e.code === "bad-select");
});

test("moveApply: an edit in a root that is not editable (added by --members) is not applied, listed as 'attach to edit'", () => {
  const r = tsRepo();
  const other = path.join(r.base, "other");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "README.md"), "See src/models/post.ts\n");
  const d = depsOf(r.base);
  const p = movePlan([r.root, other], "src/models/post.ts", "src/content/post.ts");
  const e = flat(p).find((x) => x.root === other);
  assert.ok(e, JSON.stringify(flat(p)));
  const res = moveApply(d, [r.root, other], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: ON, editableRoots: [r.root], select: [e.id] });
  assert.deepEqual(res.notApplied, [{ id: e.id, root: other, path: "README.md", reason: "attach to edit" }]);
  assert.equal(fs.readFileSync(path.join(other, "README.md"), "utf8"), "See src/models/post.ts\n");
});

test("builtin check (R10, runs no project code): a specifier that does not resolve to its expected file is reported, never thrown", () => {
  const r = tsRepo();
  r.w("src/x.ts", 'import { a } from "./nowhere";\nimport { u } from "./models/util";\n');
  const res = checkSpecifiers([r.root], [
    { root: r.root, path: "src/x.ts", line: 1, specifier: "./nowhere", expect: r.abs("src/models/util.ts") },
    { root: r.root, path: "src/x.ts", line: 2, specifier: "./models/util", expect: r.abs("src/models/util.ts") },
    { root: r.root, path: "src/x.ts", line: 5, specifier: "./models/util", expect: r.abs("src/models/util.ts") },
  ]);
  assert.equal(res.ok, false);
  assert.deepEqual(res.failures.map((f) => [f.path, f.line, f.specifier]), [["src/x.ts", 1, "./nowhere"], ["src/x.ts", 5, "./models/util"]]);
  assert.match(res.failures[0].reason, /resolves to no file/);
  assert.match(res.failures[1].reason, /not found/);
});

// ---- the CLI: the JSON the GUI reads ----

const CLI = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), "dist", "index.js");
const built = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

test("files settings, move-apply and checks through the built CLI: shapes, PHP refused, bad-select, usage errors", built, () => {
  const r = tsRepo();
  const home = path.join(r.base, "home");
  fs.mkdirSync(home);
  const run = (args: string[]) => {
    const x = spawnSync(process.execPath, [CLI, "files", ...args], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, "xdg") } });
    return { ...x, json: () => JSON.parse(x.stdout) };
  };
  const st = run(["settings", "--json"]);
  assert.equal(st.status, 0, st.stderr);
  assert.deepEqual(st.json().apply, { typescript: false, php: false });
  assert.equal(st.json().gate.typescript.passed, true);
  const php = run(["settings", "set", "apply-php", "on", "--json"]);
  assert.equal(php.status, 2);
  assert.equal(php.json().error, "gate");
  assert.equal(run(["settings", "set", "apply-php", "off", "--json"]).status, 0);
  assert.equal(run(["settings", "set", "apply-rust", "on", "--json"]).status, 1);
  const on = run(["settings", "set", "apply-typescript", "on", "--json"]);
  assert.equal(on.status, 0, on.stderr);
  assert.deepEqual(on.json(), { ok: true, apply: { typescript: true, php: false } });
  assert.ok(fs.existsSync(path.join(home, "files-settings.json")));

  const plan = run(["move-plan", "--root", r.root, "src/models/post.ts", "src/content/post.ts", "--json"]).json();
  assert.equal(plan.gate.apply, true);
  const args = ["move-apply", "--root", r.root, "src/models/post.ts", "src/content/post.ts", "--binding", plan.binding.token];
  const bad = run([...args, "--select", "--json"]);
  assert.equal(bad.status, 2);
  assert.equal(bad.json().error, "bad-select");
  assert.equal(run([...args, "stray", "--json"]).status, 1);
  assert.equal(run([...args, "--path", "x", "--json"]).status, 1);
  assert.ok(fs.existsSync(r.abs("src/models/post.ts")), "nothing moved by a refusal");

  const ok = run(["checks", "approve", "--root", r.root, "--command", "node --version", "--json"]);
  assert.equal(ok.status, 0, ok.stderr);
  const res = run([...args, "--check", "--json"]);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const j = res.json();
  assert.deepEqual(Object.keys(j).sort(), ["applied", "builtinCheck", "checks", "entry", "moved", "notApplied", "ok", "unresolved"]);
  assert.equal(j.ok, true);
  assert.deepEqual(j.builtinCheck, { ok: true, failures: [] });
  assert.deepEqual(j.checks.map((c: { command: string; outcome: string }) => [c.command, c.outcome]), [["node --version", "ok"]]);
  assert.ok(fs.existsSync(r.abs("src/content/post.ts")));
  const u = run(["undo", "--entry", j.entry, "--json"]);
  assert.equal(u.status, 0, u.stdout);
  assert.ok(fs.existsSync(r.abs("src/models/post.ts")));
  const text = run(["move-plan", "--root", r.root, "src/models/post.ts", "src/content/post.ts"]);
  assert.match(text.stdout, /apply is open/);
  assert.equal(run(["settings", "set", "apply-typescript", "off", "--json"]).json().apply.typescript, false);
});

// ---- review findings (codex-review-1, 2026-12-11) ----

const edit = (o: Partial<MoveEdit>): MoveEdit => ({ id: 0, class: "exact", kind: "ts-import", root: "/", path: "a.ts", line: 1, column: 1, before: "", after: "", selected: true, locked: false, preview: "", ...o });

test("review 2: apply refuses to rewrite a file whose bytes are not UTF-8 text (defence in depth)", () => {
  const buf = Buffer.concat([Buffer.from('import { post } from "./models/post";\n// caf'), Buffer.from([0xe9]), Buffer.from("\n")]);
  const e = edit({ line: 1, column: 23, before: "./models/post", after: "./content/post" });
  expectRefused(() => rewriteFile(buf, [e], "src/a.ts"), "conflict");
  assert.equal(rewriteFile(Buffer.from('import { post } from "./models/post";\n'), [e], "src/a.ts").toString("utf8"), 'import { post } from "./content/post";\n');
});

test("review 3, 11: a busy checkout is refused before any check runs; what a before-check changes (HEAD, a touched file) is stale-plan", () => {
  {
    const r = tsRepo();
    const file = path.join(r.base, "state", "files-checks.json");
    approveCheck(file, r.root, "check");
    let calls = 0;
    const runner: Runner = () => (calls++, { status: 0, signal: null, stdout: "", stderr: "" });
    const d: OpsDeps = { ...depsOf(r.base), writers: () => ["claude 4242"] };
    const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
    expectRefused(() => moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: ON, editableRoots: [r.root], checks: { file, runner } }), "busy");
    assert.equal(calls, 0, "no check ran for a busy checkout");
  }
  for (const change of ["commit", "edit"] as const) {
    const r = tsRepo();
    const g = gitRepo(r.root);
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    const file = path.join(r.base, "state", "files-checks.json");
    approveCheck(file, r.root, "check");
    const runner: Runner = () => {
      if (change === "commit") g("commit", "-q", "--allow-empty", "-m", "by the check");
      else fs.appendFileSync(r.abs("src/b.ts"), "// by the check\n");
      return { status: 0, signal: null, stdout: "", stderr: "" };
    };
    const d = depsOf(r.base);
    const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
    expectRefused(() => moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: ON, editableRoots: [r.root], checks: { file, runner } }), "stale-plan");
    assert.ok(fs.existsSync(r.abs("src/models/post.ts")), `${change}: not moved`);
    assert.equal(d.journal.list().length, 0, `${change}: no journal entry`);
  }
});

test("review 7: a file find usages could not read (too large) closes the gate; a credentials file it never reads does not", () => {
  const r = tsRepo();
  r.w(".npmrc", "registry=https://example.invalid/\n");
  const open = movePlan([r.root], "src/models/post.ts", "src/content/post.ts", { settings: ON });
  assert.ok(open.unresolved.some((u) => u.kind === "file-skipped" && u.path === ".npmrc"), JSON.stringify(open.unresolved));
  assert.equal(open.gate.apply, true, open.gate.reason);
  r.w("src/big.ts", `import { post } from "./models/post";\n// ${"x".repeat(2 * 1024 * 1024 + 10)}\n`);
  const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts", { settings: ON });
  assert.ok(p.unresolved.some((u) => u.kind === "file-skipped" && u.path === "src/big.ts"), JSON.stringify(p.unresolved));
  assert.equal(p.gate.apply, false);
  assert.match(p.gate.reason, /src\/big\.ts/);
  const d = depsOf(r.base);
  expectRefused(() => moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: ON, editableRoots: [r.root] }), "gate");
  assert.ok(fs.existsSync(r.abs("src/models/post.ts")));
  for (const kind of ["root-unreadable", "deadline", "limit"] as const) {
    const g = gateFor({ ...open, unresolved: [...open.unresolved, { class: "unresolved", kind, root: "", path: "", needsEdit: false, reason: "not looked at" }] }, ON);
    assert.equal(g.apply, false, kind);
  }
});

test("review 8: the built-in resolver never reads a tsconfig `extends` that lies outside the root through a linked folder; the check says it did not run", (t) => {
  const r = tsRepo();
  const outside = path.join(r.base, "outside");
  fs.mkdirSync(path.join(outside, "lib"), { recursive: true });
  fs.writeFileSync(path.join(outside, "base.json"), JSON.stringify({ compilerOptions: { paths: { "@x/*": ["./lib/*"] } } }));
  fs.writeFileSync(path.join(outside, "lib", "foo.ts"), "export const foo = 1;\n");
  try {
    fs.symlinkSync(outside, path.join(r.root, "shared"), "junction");
  } catch {
    return t.skip("no folder links here");
  }
  r.w("tsconfig.json", JSON.stringify({ extends: "./shared/base.json" }));
  r.w("src/x.ts", 'import { foo } from "@x/foo";\n');
  assert.equal(resolveSpecifier([r.root], r.abs("src/x.ts"), "@x/foo"), null);
  const res = checkSpecifiers([r.root], [{ root: r.root, path: "src/x.ts", line: 1, specifier: "@x/foo", expect: r.abs("shared/lib/foo.ts") }]);
  assert.equal(res.ok, false);
  assert.match(res.failures[0].reason, /not checked/);
});

test("review 9: an applied import whose old resolution cannot be reproduced is a failure ('could not check'), never silence", () => {
  const r = tsRepo();
  const e = edit({ root: r.root, path: "src/a.ts", line: 1, column: 23, before: "./nowhere", after: "./content/nowhere" });
  const x = expectedSpecifiers([r.root], [e], r.abs("src/models/post.ts"), r.root, r.abs("src/content/post.ts"));
  assert.deepEqual(x.items, []);
  assert.equal(x.unchecked.length, 1);
  assert.match(x.unchecked[0].reason, /could not check/);
});

test("review 10: an error in the after-check phase keeps the applied result with its entry and names the error", () => {
  const r = tsRepo();
  const file = path.join(r.base, "state", "files-checks.json");
  approveCheck(file, r.root, "check");
  const runner: Runner = () => {
    fs.writeFileSync(file, "{not json");
    return { status: 0, signal: null, stdout: "", stderr: "" };
  };
  const d = depsOf(r.base);
  const p = movePlan([r.root], "src/models/post.ts", "src/content/post.ts");
  const res = moveApply(d, [r.root], "src/models/post.ts", "src/content/post.ts", { binding: p.binding.token, settings: ON, editableRoots: [r.root], checks: { file, runner } });
  assert.equal(res.ok, true);
  assert.ok(res.entry);
  assert.match(res.checksError ?? "", /not readable JSON/);
  assert.ok(fs.existsSync(r.abs("src/content/post.ts")));
  assert.equal(undo(d, res.entry).ok, true);
});

test("review 14: --unselect takes any known id (a locked or text-less one is harmless); only an unknown id is bad-select", () => {
  const ok = edit({ id: 0, before: "a", after: "b" });
  const locked = edit({ id: 1, class: "persisted", locked: true, selected: false, after: null });
  const textless = edit({ id: 2, class: "loose", selected: false, after: null });
  assert.deepEqual(chooseEdits([ok, locked, textless], [], [1, 2]).map((e) => e.id), [0]);
  assert.deepEqual(chooseEdits([ok, locked, textless], [], [0, 1]).map((e) => e.id), []);
  expectRefused(() => chooseEdits([ok, locked, textless], [], [7]), "bad-select");
  expectRefused(() => chooseEdits([ok, locked, textless], [1], []), "bad-select");
});
