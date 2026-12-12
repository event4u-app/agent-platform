// `agent-nexus files …` through the built CLI: the JSON the GUI reads (docs/contracts/files.md),
// a real SIGKILL mid-write and its recovery, and the file service's reach (no model, no bridge).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { FILE_ACTIONS, parseFileArgs } from "../src/commands/files.js";
import { snap, tmp } from "./files-helpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const CLI = path.join(APP, "dist", "index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

function fixture() {
  const base = tmp("asw-files-cli-");
  const home = path.join(base, "home");
  const root = path.join(base, "repo");
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "dest"));
  fs.writeFileSync(path.join(root, "a.txt"), "alpha\n");
  fs.writeFileSync(path.join(root, "src", "b.ts"), "export const b = 1;\n");
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [CLI, "files", ...args], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, "xdg"), ...env } });
    return { ...r, json: () => JSON.parse(r.stdout) };
  };
  return { base, home, root, run };
}

test("files list|stat|read|search --json: the shapes the GUI reads", gate, () => {
  const f = fixture();
  const l = f.run(["list", "--root", f.root, "--json"]).json();
  assert.equal(l.schema, 1);
  assert.equal(l.path, "");
  assert.deepEqual(l.entries.map((e: { name: string; kind: string }) => `${e.kind}:${e.name}`), ["dir:dest", "dir:src", "file:a.txt"]);
  assert.deepEqual(Object.keys(l).sort(), ["entries", "git", "path", "root", "schema", "total", "truncated"]);
  const s = f.run(["stat", "--root", f.root, "--path", "src/b.ts", "--json"]).json();
  assert.equal(s.kind, "file");
  assert.equal(s.text, true);
  const r = f.run(["read", "--root", f.root, "--path", "a.txt", "--json"]).json();
  assert.deepEqual({ encoding: r.encoding, content: r.content, truncated: r.truncated, secret: r.secret }, { encoding: "utf8", content: "alpha\n", truncated: false, secret: false });
  const q = f.run(["search", "--root", f.root, "--query", "export", "--json"]).json();
  assert.deepEqual(q.hits, [{ root: f.root, path: "src/b.ts", line: 1, column: 1, preview: "export const b = 1;" }]);
  assert.equal(q.complete, true);
  assert.equal(f.run(["list", "--root", f.root]).stdout, "dest/\nsrc/\na.txt\n");
});

test("files refusals: {ok:false, error, message} and exit 2; a usage error exits 1", gate, () => {
  const f = fixture();
  const r = f.run(["read", "--root", f.root, "--path", "../x", "--json"]);
  assert.equal(r.status, 2);
  assert.deepEqual(Object.keys(r.json()).sort(), ["error", "message", "ok"]);
  assert.equal(r.json().error, "bad-path");
  const ex = f.run(["rename", "--root", f.root, "--path", "a.txt", "--name", "src", "--json"]);
  assert.equal(ex.status, 2);
  assert.equal(ex.json().error, "exists");
  assert.equal(ex.json().path, "src");
  assert.equal(f.run(["read", "--root", "relative", "--path", "a.txt", "--json"]).json().error, "bad-root");
  const plain = f.run(["read", "--root", f.root, "--path", "../x"]);
  assert.equal(plain.status, 2);
  assert.match(plain.stderr, /^error: a path has no empty/);
  assert.equal(f.run(["list", "--bogus"]).status, 1);
  assert.equal(f.run(["rename", "--root", f.root, "--path", "a.txt"]).status, 1);
});

test("files rename, undo and journal through the CLI; the person's files only", gate, () => {
  const f = fixture();
  const before = snap(f.root);
  const m = f.run(["move", "--root", f.root, "--path", "a.txt", "--path", "src/b.ts", "--to", "dest", "--json"]).json();
  assert.equal(m.ok, true);
  assert.deepEqual(m.items.map((i: { path: string; to: string }) => `${i.path}>${i.to}`), ["a.txt>dest/a.txt", "src/b.ts>dest/b.ts"]);
  const j = f.run(["journal", "--json"]).json();
  assert.equal(j.entries[0].id, m.entry);
  assert.equal(j.entries[0].state, "applied");
  const u = f.run(["undo", "--json"]).json();
  assert.equal(u.ok, true);
  assert.equal(u.state, "undone");
  assert.deepEqual(snap(f.root), before);
  assert.equal(f.run(["journal", "clear", "--json"]).json().cleared, 1);
  const d = f.run(["delete", "--root", f.root, "--path", "a.txt", "--json"]).json();
  assert.equal(d.ok, true, JSON.stringify(d));
  assert.ok(!fs.existsSync(path.join(f.root, "a.txt")));
  assert.equal(f.run(["undo", "--entry", d.entry, "--json"]).json().ok, true);
  assert.equal(fs.readFileSync(path.join(f.root, "a.txt"), "utf8"), "alpha\n");
  assert.equal(f.run(["undo", "--entry", "nope", "--json"]).json().error, "no-entry");
});

test("2.1: a real SIGKILL mid-move leaves the journal entry; recover puts the files back and takes the dead process's lock", { ...gate, skip: gate.skip || (process.platform === "win32" ? "SIGKILL of oneself is POSIX" : false) }, () => {
  // a.txt moves by hard link (no placeholder), the folder src through a recorded placeholder.
  for (const point of ["step0:acted", "step1:reserved", "step1:acted"]) {
    const f = fixture();
    const before = snap(f.root);
    const k = f.run(["move", "--root", f.root, "--path", "a.txt", "--path", "src", "--to", "dest", "--json"], { AGENT_NEXUS_FILES_KILL_AT: point });
    assert.equal(k.signal, "SIGKILL", point);
    assert.notDeepEqual(snap(f.root), before, `${point}: the kill left a half-done move`);
    const r = f.run(["recover", "--json"]).json();
    assert.equal(r.ok, true, point);
    assert.equal(r.recovered.length, 1, point);
    assert.equal(r.recovered[0].state, "rolled-back", point);
    assert.deepEqual(snap(f.root), before, point);
  }
});

test("files <session> still reaches the chat's file picker; the action words route to the file service", gate, () => {
  const f = fixture();
  const r = f.run([]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /usage: agent-nexus files <session>/);
  const index = fs.readFileSync(path.join(APP, "src", "index.ts"), "utf8");
  const listed = /const FILE_ACTIONS = new Set\(\[([^\]]*)\]\)/.exec(index)![1].match(/"([a-z-]+)"/g)!.map((x) => x.slice(1, -1));
  assert.deepEqual(listed.sort(), [...FILE_ACTIONS].sort(), "src/index.ts and src/commands/files.ts route the same words");
  const help = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_HOME: f.home, HOME: f.home } }).stdout;
  for (const a of ["files list|stat|read", "files search", "files undo", "files new-file|new-folder|duplicate|rename|move|delete"]) assert.ok(help.includes(`agent-nexus ${a}`), a);
});

test("parseFileArgs: repeated --root/--path, values that start with '-', unknown options refused", () => {
  const a = parseFileArgs(["move", "--root", "/r", "--path", "-dash.txt", "--path", "b", "--to", "d", "--json"]);
  assert.deepEqual(a.values, { root: ["/r"], path: ["-dash.txt", "b"], to: ["d"] });
  assert.ok(a.bools.has("json"));
  assert.throws(() => parseFileArgs(["list", "--wat"]), /unknown option/);
  assert.throws(() => parseFileArgs(["rename", "--name", "a", "--name", "b"]), /given once/);
  assert.throws(() => parseFileArgs(["read", "--path"]), /needs a value/);
});

test("the file service reaches no model, bridge or provider: src/files imports only node, itself, the secret guard and the confined-store helpers", () => {
  const dir = path.join(APP, "src", "files");
  for (const f of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    for (const m of text.matchAll(/^import[^"]*"([^"]+)"/gm)) {
      assert.ok(/^node:|^\.\/|^\.\.\/vendor\/secret-guard\/|^\.\.\/plain-(dir|read)\.js$/.test(m[1]), `${f} imports ${m[1]}`);
    }
    assert.doesNotMatch(text, /spawn(Sync)?\("(claude|codex|agy|antigravity)/, f);
  }
  // The journal keeps its store with these two (road-to-every-store-kept-inside-its-root 2.7); they import only node and each other.
  for (const f of ["plain-dir.ts", "plain-read.ts"]) {
    const text = fs.readFileSync(path.join(APP, "src", f), "utf8");
    for (const m of text.matchAll(/^import[^"]*"([^"]+)"/gm)) assert.ok(/^node:|^\.\/plain-(dir|read)\.js$/.test(m[1]), `${f} imports ${m[1]}`);
  }
});

test("files open --dry-run: the tree's Open in, Reveal and Terminal here plan on a checked path; a link out and .git refused", gate, () => {
  const f = fixture();
  // Linux plans Reveal with xdg-open when it is on PATH; CI runners have none, so a stand-in is put there.
  // Nothing runs it: --dry-run only plans. (macOS plans `open`, Windows `explorer.exe`, neither looked up.)
  const bin = path.join(f.base, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "xdg-open"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const PATH = `${bin}${path.delimiter}${process.env.PATH ?? ""}`;
  const run = (args: string[]) => f.run(args, { PATH });
  const reveal = run(["open", "--root", f.root, "--path", "src/b.ts", "--with", "finder", "--dry-run", "--json"]);
  assert.equal(reveal.status, 0, reveal.stderr);
  const p = reveal.json();
  assert.equal(p.ok, true);
  assert.equal(p.path, "src/b.ts");
  // macOS reveals the file (`open -R …/src/b.ts`), Windows selects it, Linux opens its folder (`xdg-open …/src`).
  assert.ok(p.args.some((a: string) => a.includes(path.join(f.root, "src"))), JSON.stringify(p.args));
  const rootOpen = run(["open", "--root", f.root, "--with", "finder", "--dry-run", "--json"]).json();
  assert.equal(rootOpen.path, "");
  if (process.platform !== "win32") {
    // Symlinks need a privilege on Windows runners.
    fs.symlinkSync(f.base, path.join(f.root, "out-link"));
    const out = run(["open", "--root", f.root, "--path", "out-link", "--with", "finder", "--dry-run", "--json"]);
    assert.equal(out.status, 2);
    assert.equal(out.json().error, "outside");
  }
  const git = run(["open", "--root", f.root, "--path", ".git/config", "--with", "finder", "--dry-run", "--json"]);
  assert.equal(git.status, 2);
  assert.equal(git.json().error, "git-dir");
  const bad = run(["open", "--root", f.root, "--with", "notepad", "--dry-run", "--json"]);
  assert.equal(bad.status, 1);
});
