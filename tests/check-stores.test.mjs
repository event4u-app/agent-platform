// Every product declares its stores and the platform checks the declarations
// (privacy roadmap 1.1, 1.3): one fixture per refusal, agent-config's registry
// parsing unchanged, and the real tree passing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkManifest, parseManifest, storeWrites } from "../scripts/check-stores.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "check-stores.mjs");

const ROW = {
  name: "notes",
  path: "notes.json",
  root: "home",
  format: "json",
  writer: ["src/notes.ts"],
  readers: ["src/notes.ts"],
  privacy: "personal",
  owner: "user",
  delete_path: "delete the file",
  hosts: "all",
  status: "active",
  guard: { reason: "names only, never values" },
};

/** A product folder in a fresh Git repository; returns [root, home]. */
function product(files, stores, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stores-"));
  spawnSync("git", ["init", "-q"], { cwd: root });
  const home = path.join(root, "apps", "p");
  const all = { "src/notes.ts": 'import * as fs from "node:fs";\nexport const save = (t: string) => fs.writeFileSync("notes.json", t);\n', ...files };
  for (const [file, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    fs.writeFileSync(path.join(home, file), text);
  }
  const manifest = { product: "p", scan_dirs: ["src"], stores, ...extra };
  fs.writeFileSync(path.join(home, "store-manifest.json"), JSON.stringify(manifest));
  return [root, home, parseManifest(JSON.stringify(manifest))];
}
const kinds = (files, stores, extra) => {
  const [root, home, m] = product(files, stores, extra);
  return checkManifest(root, home, m).map((f) => f.kind);
};

test("agent-config's registry parses as a manifest unchanged", () => {
  const text = fs.readFileSync(path.join(ROOT, "apps/agent-config/src/config/source-registry.json"), "utf8");
  const m = parseManifest(text);
  const raw = JSON.parse(text).stores;
  assert.equal(m.stores.length, raw.length);
  assert.ok(m.stores.length >= 19, String(m.stores.length));
  for (const [i, s] of m.stores.entries()) {
    for (const [k, v] of Object.entries(raw[i])) assert.deepEqual(s[k], v, `${s.name}.${k}`);
    assert.equal(s.root, "repo");
  }
});

test("a declared, guarded store passes", () => {
  assert.deepEqual(kinds({}, [ROW]), []);
});

test("a user-owned store on a path Git would track is refused", () => {
  assert.deepEqual(kinds({}, [{ ...ROW, root: "repo" }]), ["tracked-private"]);
});

test("the same store under an ignored path passes", () => {
  const [root, home, m] = product({ ".gitignore": "notes.json\n" }, [{ ...ROW, root: "repo" }]);
  assert.deepEqual(checkManifest(root, home, m), []);
});

test("a personal or secret store on a tracked path is refused whatever its owner", () => {
  for (const privacy of ["personal", "secret"]) assert.deepEqual(kinds({}, [{ ...ROW, root: "repo", owner: "project", privacy }]), ["tracked-private"], privacy);
  assert.deepEqual(kinds({}, [{ ...ROW, root: "repo", owner: "project", privacy: "project" }]), []);
});

test("a written store without a guard or a reason is refused", () => {
  const { guard: _drop, ...bare } = ROW;
  assert.deepEqual(kinds({}, [bare]), ["no-guard"]);
  assert.deepEqual(kinds({}, [{ ...ROW, guard: { reason: " " } }]), ["no-guard"]);
  assert.deepEqual(kinds({}, [{ ...ROW, read_only: true, guard: undefined }]), []);
});

test("a named guard the writer never calls is refused; calling it, directly or through one local module, passes", () => {
  assert.deepEqual(kinds({}, [{ ...ROW, guard: "secret-guard" }]), ["guard-not-wired"]);
  const direct = { "src/notes.ts": 'import { guardWrite } from "@event4u/secret-guard";\nimport * as fs from "node:fs";\nexport const save = (t: string) => guardWrite("notes", t) && fs.writeFileSync("notes.json", t);\n' };
  assert.deepEqual(kinds(direct, [{ ...ROW, guard: "secret-guard" }]), []);
  const hop = {
    "src/guard.ts": 'export { guardWrite } from "@event4u/secret-guard";\n',
    "src/notes.ts": 'import { guardWrite } from "./guard.js";\nimport * as fs from "node:fs";\nexport const save = (t: string) => guardWrite("notes", t) && fs.writeFileSync("notes.json", t);\n',
  };
  assert.deepEqual(kinds(hop, [{ ...ROW, guard: "secret-guard" }]), []);
  const vendored = { "src/notes.ts": 'import { guardWrite } from "./vendor/secret-guard/index.js";\nimport * as fs from "node:fs";\nexport const save = (t: string) => guardWrite("notes", t) && fs.writeFileSync("notes.json", t);\n' };
  assert.deepEqual(kinds(vendored, [{ ...ROW, guard: "secret-guard" }]), []);
  assert.deepEqual(kinds({}, [{ ...ROW, guard: "home-made" }]), ["bad-row"]);
});

test("a guard named only in a comment or imported but never called does not count as wired", () => {
  const comment = { "src/notes.ts": '// uses "@event4u/secret-guard" some day\nimport * as fs from "node:fs";\nexport const save = (t: string) => fs.writeFileSync("notes.json", t);\n' };
  assert.deepEqual(kinds(comment, [{ ...ROW, guard: "secret-guard" }]), ["guard-not-wired"]);
  const unused = { "src/notes.ts": 'import { guardWrite } from "@event4u/secret-guard";\nimport * as fs from "node:fs";\nexport const save = (t: string) => fs.writeFileSync("notes.json", t);\n' };
  assert.deepEqual(kinds(unused, [{ ...ROW, guard: "secret-guard" }]), ["guard-not-wired"]);
});

test("a private store Git already tracks is refused even when an ignore rule now names it", () => {
  const [root, home, m] = product({ ".gitignore": "notes.json\n", "notes.json": "{}\n" }, [{ ...ROW, root: "repo" }]);
  spawnSync("git", ["add", "-f", "apps/p/notes.json"], { cwd: root });
  assert.deepEqual(checkManifest(root, home, m).map((f) => f.kind), ["tracked-private"]);
});

test("a Git failure on the tracked-path question is a finding, never a pass", () => {
  const [, home, m] = product({}, [{ ...ROW, root: "repo" }]);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "stores-nogit-"));
  assert.deepEqual(checkManifest(outside, home, m).map((f) => f.kind), ["git-failed"]);
});

test("a planted unnamed writer is refused; a reviewed one with a reason passes", () => {
  const planted = { "src/sneak.ts": 'import * as fs from "node:fs";\nconst FILE = "notes.json";\nexport const s = (t: string) => fs.appendFileSync(FILE, t);\n' };
  assert.deepEqual(kinds(planted, [ROW]), ["writer-without-row"]);
  assert.deepEqual(kinds(planted, [ROW], { reviewed_not_writers: [{ file: "src/sneak.ts", root: "notes.json", reason: "test double" }] }), []);
  assert.deepEqual(kinds(planted, [ROW], { reviewed_not_writers: [{ file: "src/sneak.ts", root: "notes.json", reason: "" }] }), ["bad-row", "writer-without-row"]);
});

test("a malformed row is refused: missing field, unknown class, dead writer, duplicate name", () => {
  const { delete_path: _d, ...noDelete } = ROW;
  assert.deepEqual(kinds({}, [noDelete]), ["bad-row"]);
  assert.deepEqual(kinds({}, [{ ...ROW, privacy: "private" }]), ["bad-row"]);
  assert.deepEqual(kinds({}, [{ ...ROW, root: "cloud" }]), ["bad-row"]);
  assert.deepEqual(kinds({}, [{ ...ROW, writer: ["src/gone.ts"] }]), ["dead-file", "writer-without-row"]);
  assert.deepEqual(kinds({}, [ROW, ROW]), ["bad-row"]);
});

test("the writer scan follows a constant one step and ignores comments", () => {
  assert.deepEqual(storeWrites('const F = "a/notes.json";\nconst G = join(F);\nfs.writeFileSync(G, x);\n', ["notes.json"]), ["notes.json"]);
  assert.deepEqual(storeWrites('// fs.writeFileSync("notes.json", x)\n', ["notes.json"]), []);
  assert.deepEqual(storeWrites('fs.readFileSync("notes.json")\n', ["notes.json"]), []);
});

test("the real tree passes, and agent-config is named as outside", () => {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /skipped agent-config: outside until its writer freeze/);
});

test("an unknown product is a usage error", () => {
  assert.equal(spawnSync(process.execPath, [SCRIPT, "agent-nope"], { encoding: "utf8" }).status, 2);
});

// road-to-stores-that-leave-with-their-owner, acceptance: every store has a way out.
test("every store of the real manifests names a delete path, none says none today", () => {
  for (const p of ["agent-nexus", "agent-switch"]) {
    const m = parseManifest(fs.readFileSync(path.join(ROOT, "apps", p, "store-manifest.json"), "utf8"));
    assert.deepEqual(m.stores.filter((s) => !s.delete_path || /none today/i.test(s.delete_path)).map((s) => s.name), [], p);
  }
});

test("a workspace store lives in the person's repository, so the tracked-path check is not run against this one", () => {
  assert.deepEqual(kinds({}, [{ ...ROW, root: "workspace" }]), []);
  assert.deepEqual(kinds({}, [{ ...ROW, root: "repo" }]), ["tracked-private"]);
});

// privacy-carried 1.6: the real clip-store rows of Nexus (personal, user-owned)
// planted under a path Git would track are refused; ignored, they pass.
test("a planted clip-store path under a tracked folder fails the check", () => {
  const m = parseManifest(fs.readFileSync(path.join(ROOT, "apps", "agent-nexus", "store-manifest.json"), "utf8"));
  const clips = m.stores.filter((s) => /^clips(-|$)/.test(s.name));
  assert.deepEqual(clips.map((s) => s.name).sort(), ["clips", "clips-blobs", "clips-db", "clips-settings"]);
  for (const s of clips) {
    assert.equal(s.privacy, "personal", s.name);
    assert.equal(s.owner, "user", s.name);
    assert.equal(s.root, "home", s.name);
    assert.ok(s.delete_path, s.name);
    assert.ok(s.guard, s.name);
    const planted = { ...s, root: "repo", writer: ROW.writer, readers: ROW.readers, guard: ROW.guard };
    assert.deepEqual(kinds({}, [planted]), ["tracked-private"], s.name);
    const [root, home, pm] = product({ ".gitignore": ".agent-switch/\n" }, [planted]);
    assert.deepEqual(checkManifest(root, home, pm), [], `${s.name} ignored`);
  }
});

// road-to-privacy-that-holds-in-every-product-carried 1.7: the stores that
// arrive with Nexus Voice and the MCP tiers are registered, each with its way
// out; raw audio is a declared non-store (no row may hold audio).
test("privacy 1.7: the voice model directory, the MCP call log and the start-receipt ledger are registered", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "apps/agent-nexus/store-manifest.json"), "utf8").replace(/^﻿/, ""));
  const rows = new Map(manifest.stores.map((s) => [s.name, s]));
  const want = { "voice-models": ".agent-switch/voice/models/", "mcp-audit": ".agent-switch/mcp/audit.jsonl", "mcp-starts": ".agent-switch/mcp/act-starts.json" };
  for (const [name, at] of Object.entries(want)) {
    const row = rows.get(name);
    assert.ok(row, `${name} is registered`);
    assert.equal(row.path, at, name);
    assert.ok(typeof row.delete_path === "string" && row.delete_path.length > 0, `${name} names its way out`);
  }
  for (const row of manifest.stores) assert.doesNotMatch(`${row.path} ${row.format ?? ""}`, /\.(wav|flac|ogg|mp3|m4a|pcm)\b|recording/i, `${row.name} holds no audio`);
});
