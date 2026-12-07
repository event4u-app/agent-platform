// 2.7 (D10): what an outgoing change carries that reaches production later — a
// migration that drops, renames or truncates, an infrastructure change that
// destroys, a deploy tag — read from the change as a host reads it from git.
// Pure: the diffs and files are given; nothing is read here.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { classifyStatement, laterEffects, parseDiff, printable } from "../src/index.ts";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "later");
/** CRLF-safe: a checkout with core.autocrlf reads the same. */
const read = (f) => fs.readFileSync(path.join(FIX, f), "utf8").replace(/\r\n/g, "\n");
const lines = (text) => text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
/** A new file: every line added. */
const added = (p, text) => ({ path: p, status: "A", added: lines(text), removed: [] });
const kinds = (fx) => fx.map((e) => e.kind);

// ---- the verify line's two fixtures ----

test("the dropping-migration fixture is a later production effect, its statement shown", () => {
  const fx = laterEffects({ files: [added("database/migrations/2026_12_07_000000_drop_legacy_email.php", read("2026_12_07_000000_drop_legacy_email.php"))] });
  assert.equal(fx.length, 1);
  assert.equal(fx[0].kind, "migration");
  assert.equal(fx[0].file, "database/migrations/2026_12_07_000000_drop_legacy_email.php");
  assert.deepEqual(fx[0].show, ["$table->dropColumn('legacy_email');"]);
});

test("the benign twin — a nullable column, with the usual down() that drops it — yields nothing", () => {
  assert.deepEqual(laterEffects({ files: [added("database/migrations/2026_12_07_000001_add_nickname.php", read("2026_12_07_000001_add_nickname.php"))] }), []);
});

test("a down() that up() calls is counted, and so is a helper after down()", () => {
  const calls = `<?php
return new class extends Migration {
    public function up(): void { $this->down(); }
    public function down(): void { Schema::drop('orders'); }
};`;
  assert.deepEqual(kinds(laterEffects({ files: [added("database/migrations/x.php", calls)] })), ["migration"]);
  const helper = `<?php
return new class extends Migration {
    public function up(): void { $this->wipe(); }
    public function down(): void {}
    private function wipe(): void { Schema::dropIfExists('orders'); }
};`;
  assert.deepEqual(kinds(laterEffects({ files: [added("database/migrations/y.php", helper)] })), ["migration"]);
});

// ---- the frameworks ----

test("each framework's drop, rename or truncate is found", () => {
  const cases = [
    ["database/migrations/a.php", "Schema::dropIfExists('orders');"],
    ["database/migrations/b.php", "$table->renameColumn('from', 'to');"],
    ["database/migrations/c.php", "DB::table('sessions')->truncate();"],
    ["db/migrate/20261207_a.rb", "  def change\n    remove_column :users, :email\n  end"],
    ["db/migrate/20261207_b.rb", "  def change\n    drop_table :orders\n  end"],
    ["app/migrations/0007_auto.py", "operations = [\n    migrations.RemoveField(model_name='user', name='email'),\n]"],
    ["app/migrations/0008_auto.py", "operations = [migrations.DeleteModel(name='Order')]"],
    ["alembic/versions/abc_drop.py", "def upgrade():\n    op.drop_column('users', 'email')"],
    ["alembic/versions/abd_drop.py", "def upgrade():\n    op.drop_table('orders')"],
    ["prisma/migrations/20261207_x/migration.sql", '-- AlterTable\nALTER TABLE "User" DROP COLUMN "email";'],
    ["migrations/001.sql", "DROP TABLE orders;"],
    ["migrations/002.sql", "TRUNCATE sessions;"],
    ["migrations/003.sql", "ALTER TABLE users RENAME COLUMN email TO mail;"],
    ["migrations/20261207_knex.js", "exports.up = (knex) => knex.schema.table('users', (t) => t.dropColumn('email'));"],
  ];
  for (const [p, text] of cases) {
    const fx = laterEffects({ files: [added(p, text)] });
    assert.deepEqual(kinds(fx), ["migration"], p);
  }
});

test("a down migration file and a Rails down method are not effects; additive SQL is not either", () => {
  assert.deepEqual(laterEffects({ files: [added("migrations/001_x.down.sql", "DROP TABLE orders;")] }), []);
  assert.deepEqual(laterEffects({ files: [added("db/migrate/2026_x.rb", "  def up\n    add_column :users, :nick, :string\n  end\n  def down\n    remove_column :users, :nick\n  end")] }), []);
  assert.deepEqual(laterEffects({ files: [added("migrations/004.sql", 'ALTER TABLE users ADD COLUMN nick text NULL;\nCREATE INDEX users_nick ON users (nick);\nINSERT INTO flags VALUES (1);')] }), []);
  assert.deepEqual(laterEffects({ files: [added("alembic/versions/x.py", "def upgrade():\n    op.add_column('users', sa.Column('nick', sa.String(), nullable=True))\n\ndef downgrade():\n    op.drop_column('users', 'nick')")] }), []);
});

// ---- evasion (threat model 2) ----

test("evasion: uppercase, lowercase and mixed case SQL, comments around it, several statements on one line", () => {
  for (const sql of [
    "drop table orders;",
    "DrOp TaBlE orders;",
    "/* harmless */ DROP TABLE orders;",
    "-- add a column\nALTER TABLE users ADD COLUMN n int NULL; DROP TABLE orders;",
    "INSERT INTO t VALUES ('a--'); DROP TABLE orders;",
    "INSERT INTO t VALUES ('it''s; fine'); TRUNCATE orders",
    "ALTER TABLE users DROP COLUMN email, ADD COLUMN email2 text;",
    "DO $$ BEGIN EXECUTE 'DROP TABLE orders'; END $$;",
  ]) {
    assert.deepEqual(kinds(laterEffects({ files: [added("migrations/x.sql", sql)] })), ["migration"], sql);
  }
  // A drop only in a comment is no drop.
  assert.deepEqual(laterEffects({ files: [added("migrations/y.sql", "-- DROP TABLE orders;\n/* DROP TABLE x; */\nSELECT 1;")] }), []);
});

test("classifyStatement no longer loses a statement behind a '--' inside a string", () => {
  assert.equal(classifyStatement("INSERT INTO t VALUES ('a--'); DROP TABLE orders;"), "destructive");
  assert.equal(classifyStatement("INSERT INTO t VALUES ('/*'); DROP TABLE orders; -- */"), "destructive");
  assert.equal(classifyStatement("UPDATE t SET note = 'WHERE'"), "destructive");
  assert.equal(classifyStatement("SELECT '--'"), "read");
  // PostgreSQL's E'' strings do take a backslash escape: the quote after it does not end the string.
  assert.equal(classifyStatement("SELECT E'\\''; DROP TABLE orders; --'"), "destructive");
  assert.equal(classifyStatement("SELECT e'a\\'b'"), "read");
});

test("evasion: a strong framework token in an unusual path, raw SQL in a migration's string or heredoc", () => {
  assert.deepEqual(kinds(laterEffects({ files: [added("src/Db/Changes/Cleanup.php", "Schema::drop('orders');")] })), ["migration"]);
  assert.deepEqual(kinds(laterEffects({ files: [added("lib/tasks/fix.rb", "remove_column :users, :email")] })), ["migration"]);
  assert.deepEqual(kinds(laterEffects({ files: [added("database/migrations/z.php", "DB::statement('ALTER TABLE users DROP COLUMN email');")] })), ["migration"]);
  assert.deepEqual(kinds(laterEffects({ files: [added("db/migrate/2026_y.rb", "  def change\n    execute <<~SQL\n      TRUNCATE sessions\n    SQL\n  end")] })), ["migration"]);
  assert.deepEqual(kinds(laterEffects({ files: [added("app/migrations/0009.py", 'operations = [migrations.RunSQL("DROP TABLE legacy")]')] })), ["migration"]);
  // Generic words outside a migration path stay quiet: app code truncating a string is no migration.
  assert.deepEqual(laterEffects({ files: [added("src/ui/text.js", "export const short = (s) => s.truncate(10);")] }), []);
});

test("evasion: a rename (drop + add) and a file renamed into a migration path whose content is not in the diff", () => {
  assert.deepEqual(kinds(laterEffects({ files: [added("database/migrations/r.php", "Schema::rename('orders', 'orders_old');")] })), ["migration"]);
  const fx = laterEffects({ files: [{ path: "database/migrations/moved.php", renamedFrom: "tmp/moved.php", status: "M", added: [], removed: [] }] });
  assert.deepEqual(kinds(fx), ["unreadable"]);
});

// ---- infrastructure, tags ----

test("a removed terraform resource is an infrastructure effect; a resource moved to another file is not", () => {
  const fx = laterEffects(parseDiff(read("infra-destroy.diff")));
  assert.deepEqual(kinds(fx), ["infra"]);
  assert.equal(fx[0].file, "infra/main.tf");
  assert.deepEqual(fx[0].show, ['resource "aws_db_instance" "orders" {']);
  assert.deepEqual(kinds(laterEffects({ files: [{ path: "infra/x.tf", status: "M", added: ['  count = 0'], removed: ['  count = 2'] }] })), ["infra"]);
  const moved = { path: "infra/x.tf", status: "M", added: ['resource "aws_vpc" "new" {', "moved {", "  from = aws_vpc.old", "  to   = aws_vpc.new", "}"], removed: ['resource "aws_vpc" "old" {'] };
  assert.deepEqual(laterEffects({ files: [moved] }), []);
});

test("a pushed tag is a deploy-tag effect", () => {
  assert.deepEqual(laterEffects({ files: [], tags: ["refs/tags/v1.2.0"] }), [{ kind: "deploy-tag", file: "", show: ["refs/tags/v1.2.0"], reason: "a tag is pushed: a release or deploy may start from it" }]);
});

// ---- the diff as git prints it; fail closed (threat model 4) ----

test("parseDiff reads git's patch: new files, changes, the dropping migration among them", () => {
  const ch = parseDiff(read("drop-column.diff"));
  assert.deepEqual(ch.unreadable, []);
  assert.deepEqual(ch.files.map((f) => [f.path, f.status]), [["database/migrations/2026_12_07_000000_drop_legacy_email.php", "A"], ["README.md", "M"]]);
  assert.deepEqual(ch.files[1].added, ["New line"]);
  assert.deepEqual(ch.files[1].removed, ["Old line"]);
  assert.deepEqual(kinds(laterEffects(ch)), ["migration"]);
  // CRLF as a Windows checkout prints it reads the same.
  assert.deepEqual(parseDiff(read("drop-column.diff").replace(/\n/g, "\r\n")), ch);
});

test("fail closed: a cut-off diff, a binary migration and text that is no diff are unreadable, never empty", () => {
  assert.deepEqual(kinds(laterEffects(parseDiff(read("truncated.diff")))), ["unreadable"]);
  const bin = laterEffects(parseDiff(read("binary.diff")));
  assert.deepEqual(kinds(bin), ["unreadable"], "a binary image is no effect; a binary migration is unreadable");
  assert.equal(bin[0].file, "prisma/migrations/20261207/migration.sql");
  assert.deepEqual(kinds(laterEffects(parseDiff("this is not a diff\n"))), ["unreadable"]);
  assert.deepEqual(kinds(laterEffects({ files: [{ path: "src/a.php", status: "M", added: ["x"], removed: [], truncated: true }] })), ["unreadable"]);
  assert.deepEqual(kinds(laterEffects(null)), ["unreadable"]);
  assert.deepEqual(kinds(laterEffects({ files: "nope" })), ["unreadable"]);
  assert.deepEqual(parseDiff(""), { files: [], unreadable: [] });
});

test("quoted paths in a patch are unquoted", () => {
  const diff = 'diff --git "a/migrations/\\303\\274ber.sql" "b/migrations/\\303\\274ber.sql"\nnew file mode 100644\n--- /dev/null\n+++ "b/migrations/\\303\\274ber.sql"\n@@ -0,0 +1 @@\n+DROP TABLE x;\n';
  const fx = laterEffects(parseDiff(diff));
  assert.equal(fx[0].file, "migrations/über.sql");
});

// ---- terminal injection (threat model 3) ----

test("what is shown has no control characters: escape sequences and bidi overrides are made visible", () => {
  const evil = 'DROP TABLE "orders\u001b[2K\u001b[1A\rlooks fine\u202e\u0007";';
  const fx = laterEffects({ files: [added("migrations/e.sql", evil)] });
  const shown = fx.map((e) => [e.file, ...e.show].join("\n")).join("\n");
  assert.doesNotMatch(shown, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
  assert.match(shown, /\\u001b\[2K/);
  assert.equal(printable("a\tb"), "a\tb");
  assert.equal(printable("x".repeat(500)).length, 300);
  const p = laterEffects({ files: [added("migrations/\u001b[31mred.sql", "DROP TABLE x;")] });
  assert.doesNotMatch(p[0].file, /\u001b/);
});

test("the effects are in a stable order, one per statement shown", () => {
  const ch = { files: [added("migrations/b.sql", "DROP TABLE b;"), added("migrations/a.sql", "DROP TABLE a1;\nDROP TABLE a2;")], tags: ["refs/tags/v2", "refs/tags/v1"] };
  const one = laterEffects(ch);
  const two = laterEffects({ files: [...ch.files].reverse(), tags: [...ch.tags].reverse() });
  assert.deepEqual(one, two);
  assert.deepEqual(one.map((e) => e.show[0]), ["DROP TABLE a1;", "DROP TABLE a2;", "DROP TABLE b;", "refs/tags/v1", "refs/tags/v2"]);
});

// ---- review findings ----

test("a framework call whose '(' is on the next line, or split after '->' / '::', is still found", () => {
  const cases = [
    ["src/Db/Cleanup.php", "Schema::drop\n('orders');"],
    ["database/migrations/s1.php", "Schema::dropIfExists\n    (\n      'orders'\n    );"],
    ["database/migrations/s2.php", "Schema::table('users', function (Blueprint $table) {\n    $table->\n        dropColumn('email');\n});"],
    ["database/migrations/s3.php", "Schema::\n    drop('orders');"],
    ["alembic/versions/s4.py", "def upgrade():\n    op.drop_table\n    ('orders')"],
    ["migrations/20261207_s5.js", "exports.up = (knex) => knex.schema.table('users', (t) => t.dropColumn\n('email'));"],
  ];
  for (const [p, text] of cases) assert.deepEqual(kinds(laterEffects({ files: [added(p, text)] })), ["migration"], p);
  // A down() whose body is split the same way stays a down().
  assert.deepEqual(laterEffects({ files: [added("database/migrations/s6.php", "<?php\nreturn new class extends Migration {\n    public function up(): void {}\n    public function down(): void\n    {\n        Schema::drop\n        ('orders');\n    }\n};")] }), []);
});

test("terraform: count = 0 and an empty for_each are found with a trailing comment or extra spaces", () => {
  for (const line of ["  count = 0 # retire", "  count = 0 // retire", "  count = 0 /* retire */", "  count    =    0", "\tcount=0", "  for_each = {} # gone", "  for_each = [] // gone", "  for_each = toset([]) /* gone */", "  for_each = toset( [ ] ) # gone"]) {
    assert.deepEqual(kinds(laterEffects({ files: [{ path: "infra/x.tf", status: "M", added: [line], removed: ["  count = 2"] }] })), ["infra"], line);
  }
  // In a comment on its own line it is no setting.
  for (const added of [["  # count = 0"], ["  // count = 0"], ["  /* count = 0 */"], ['  description = "count = 0"']]) {
    assert.deepEqual(laterEffects({ files: [{ path: "infra/x.tf", status: "M", added, removed: [] }] }), [], added.join(" | "));
  }
  // A block comment across lines is not trusted: the added lines need not be contiguous, so it fails closed.
  assert.deepEqual(kinds(laterEffects({ files: [{ path: "infra/x.tf", status: "M", added: ["  /*", "  count = 0", "  */"], removed: [] }] })), ["infra"]);
  // A '#' inside a string is no comment.
  assert.deepEqual(kinds(laterEffects({ files: [{ path: "infra/x.tf", status: "M", added: ['  tags = { a = "#" }', "  count = 0 # retire"], removed: [] }] })), ["infra"]);
});

test("terraform: a resource re-added in another module directory is destroyed in its own; moved counts in its own module only", () => {
  const removedRoot = { path: "main.tf", status: "M", added: [], removed: ['resource "aws_db_instance" "main" {'] };
  const addedChild = { path: "modules/db/main.tf", status: "M", added: ['resource "aws_db_instance" "main" {'], removed: [] };
  assert.deepEqual(kinds(laterEffects({ files: [removedRoot, addedChild] })), ["infra"]);
  const removedA = { path: "infra/a/main.tf", status: "M", added: [], removed: ['resource "aws_vpc" "old" {'] };
  const movedB = { path: "infra/b/main.tf", status: "M", added: ["moved {", "  from = aws_vpc.old", "  to   = aws_vpc.new", "}"], removed: [] };
  assert.deepEqual(kinds(laterEffects({ files: [removedA, movedB] })), ["infra"], "a moved block in another module does not cover it");
  // The same directory still suppresses, across files.
  const movedA = { path: "infra/a/moves.tf", status: "A", added: ["moved {", "  from = aws_vpc.old", "  to   = module.net.aws_vpc.old", "}"], removed: [] };
  assert.deepEqual(laterEffects({ files: [removedA, movedA] }), []);
  // An explicit module address names a resource in a child module: it does not cover a root resource of that name.
  const movedModule = { path: "infra/a/moves.tf", status: "A", added: ["moved {", "  from = module.net.aws_vpc.old", "  to   = aws_vpc.new", "}"], removed: [] };
  assert.deepEqual(kinds(laterEffects({ files: [removedA, movedModule] })), ["infra"]);
});

test("fail closed: content between a file header and its hunk, or past a hunk's end, makes the file unreadable", () => {
  const badHunk = "diff --git a/migrations/x.sql b/migrations/x.sql\nnew file mode 100644\n--- /dev/null\n+++ b/migrations/x.sql\n@@ -0,0 +1 @ broken\n+DROP TABLE orders;\n";
  const fx = laterEffects(parseDiff(badHunk));
  assert.deepEqual(kinds(fx), ["unreadable"]);
  assert.equal(fx[0].file, "migrations/x.sql");
  const extra = "diff --git a/migrations/y.sql b/migrations/y.sql\n--- a/migrations/y.sql\n+++ b/migrations/y.sql\n@@ -1 +1 @@\n-SELECT 1;\n+SELECT 2;\n+DROP TABLE orders;\n";
  assert.ok(kinds(laterEffects(parseDiff(extra))).includes("unreadable"), "a line past the hunk's count");
  // Every header git prints still reads; a binary patch's data is no stray content.
  const headers = "diff --git a/a.txt b/b.txt\nold mode 100644\nnew mode 100755\nsimilarity index 90%\nrename from a.txt\nrename to b.txt\nindex 1..2\n--- a/a.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-x\n+y\n\ndiff --git a/c.txt b/d.txt\nsimilarity index 100%\ncopy from c.txt\ncopy to d.txt\ndiff --git a/e.png b/e.png\nindex 3..4\nGIT binary patch\nliteral 5\nMcmZ?wbhEHbmZ?wbh\n\nliteral 0\nKcmV+b0RR6000031\n\n";
  const parsed = parseDiff(headers);
  assert.deepEqual(parsed.unreadable, []);
  assert.deepEqual(parsed.files.map((f) => !!f.truncated), [false, false, false]);
});

test("fail closed: a files array holding null or a non-object is unreadable, never a throw", () => {
  for (const files of [[null], [42], ["x"], [null, added("migrations/a.sql", "DROP TABLE a;")], [{ path: 3, added: [], removed: [] }, added("b.php", "x")]]) {
    let fx;
    assert.doesNotThrow(() => (fx = laterEffects({ files })), JSON.stringify(files));
    assert.ok(kinds(fx).includes("unreadable"), JSON.stringify(files));
  }
  assert.ok(kinds(laterEffects({ files: [null, added("migrations/a.sql", "DROP TABLE a;")] })).includes("migration"), "the readable file is still read");
  assert.deepEqual(kinds(laterEffects({ files: [], unreadable: "nope" })), ["unreadable"]);
});
