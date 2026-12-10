// Roadmap 1.4: no service, no port, no write outside the Space folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { APP_DIR, FIXTURES, filesBelow, json, lf, run, snapshotFiles, tempDir, tempHome, vaultDir } from "./helpers.js";

const BLOCK = path.join(FIXTURES, "block-net.mjs");

/** A Git work tree that ignores agents/tmp/, beside the home; Git reads no global or system config. */
function ignoringRepo(dir: string): { repo: string; env: Record<string, string> } {
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  const env = { GIT_CONFIG_GLOBAL: path.join(dir, "no-such-gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  const r = spawnSync("git", ["-C", repo, "init", "-q", "--template="], { env: { ...process.env, ...env }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(repo, ".gitignore"), "agents/tmp/\n");
  return { repo, env };
}

test("every command passes with the network blocked, and none tries it", (t) => {
  const home = tempHome(t);
  const log = path.join(path.dirname(home), "net.log");
  const answers = path.join(path.dirname(home), "answers.json");
  fs.writeFileSync(answers, JSON.stringify({ who: "Sam", work: ["writing"], projects: [] }));
  const { repo, env } = ignoringRepo(path.dirname(home));
  const opts = { preload: BLOCK, env: { SPACE_NET_LOG: log, ...env } };
  const ok = (args: string[], want = 0) => {
    const r = run(home, args, opts);
    assert.equal(r.status, want, `${args.join(" ")}: ${r.stderr}`);
    return r;
  };
  ok(["init"]);
  const id = json(ok(["add", "--kind", "note", "--title", "net test", "--json"])).id;
  ok(["list"]);
  ok(["show", id]);
  ok(["edit", id, "--title", "renamed"]);
  ok(["hand", id, "--repo", repo, "--as", "note"]);
  const hid = json(ok(["hand", id, "--repo", repo, "--as", "note", "--confirm", "--json"])).handoff;
  ok(["list", "--unhanded"]);
  ok(["list", "--handed-to", repo, "--json"]);
  ok(["hand", "--undo", hid]);
  ok(["done", id]);
  ok(["drop", id]);
  ok(["vault", "add", "work"]);
  ok(["vault", "list"]);
  ok(["copy", id, "--to", "work"], 2);
  ok(["doctor"]);
  ok(["init", "--interview"]);
  ok(["init", "--interview", "--answers", answers]);
  ok(["init", "--interview", "--answers", answers, "--confirm"]);
  ok(["settings"]);
  ok(["settings", "set", "mcp.agent_write", "on"]);
  ok(["settings", "set", "mcp.agent_write", "off"]);
  ok(["help"]);
  ok(["--version"]);
  assert.equal(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "", "");
});

test("no command writes outside the Space home; hand writes exactly its one copy into the repository", (t) => {
  const dir = tempDir(t);
  const home = path.join(dir, "space");
  const { repo, env } = ignoringRepo(dir);
  const answers = path.join(dir, "answers.json");
  fs.writeFileSync(answers, JSON.stringify({ who: "Sam", work: [], projects: [] }));
  const outside = (): Map<string, string> => new Map([...snapshotFiles(dir)].filter(([f]) => !f.startsWith(home + path.sep)));
  const before = outside();
  const ok = (args: string[], want = 0) => {
    const r = run(home, args, { env });
    assert.equal(r.status, want, `${args.join(" ")}: ${r.stderr}`);
    return r;
  };
  ok(["init"]);
  const id = json(ok(["add", "--kind", "note", "--title", "confined", "--json"])).id;
  ok(["list"]);
  ok(["show", id]);
  ok(["edit", id, "--title", "renamed"]);
  ok(["done", id]);
  ok(["vault", "add", "work"]);
  ok(["vault", "list"]);
  ok(["copy", id, "--to", "work"], 2);
  ok(["doctor"]);
  ok(["init", "--interview", "--answers", answers, "--confirm"]);
  ok(["settings", "list", "--json"]);
  ok(["settings", "set", "mcp.agent_write", "on"]);
  ok(["hand", id, "--repo", repo, "--as", "todo"]);
  ok(["list", "--handed-to", repo, "--json"]);
  assert.deepEqual(outside(), before, "a command other than hand --confirm wrote outside the home");
  const hid = json(ok(["hand", id, "--repo", repo, "--as", "todo", "--confirm", "--json"])).handoff;
  const after = outside();
  const added = [...after.keys()].filter((f) => !before.has(f));
  // hand's one allowed write target: the copy file in <repo>/agents/tmp/.
  assert.deepEqual(added, [path.join(repo, "agents", "tmp", `space-${id}-todo.md`)]);
  for (const [f, h] of before) assert.equal(after.get(f), h, f);
  // hand --undo removes that copy and nothing else outside the home.
  ok(["hand", "--undo", hid]);
  assert.deepEqual(outside(), before);
});

test("the preload really blocks (positive control)", (t) => {
  const dir = tempDir(t);
  const log = path.join(dir, "net.log");
  const probe = path.join(dir, "probe.mjs");
  fs.writeFileSync(probe, 'import * as net from "node:net";\ntry { net.connect(9, "127.0.0.1"); } catch { process.exit(7); }\n');
  const r = spawnSync(process.execPath, ["--import", pathToFileURL(BLOCK).href, probe], { env: { ...process.env, SPACE_NET_LOG: log } });
  assert.equal(r.status, 7);
  assert.match(fs.readFileSync(log, "utf8"), /net\.connect/);
});

test("the CLI source imports no network module", () => {
  const src = filesBelow(path.join(APP_DIR, "src")).filter((f) => f.endsWith(".ts"));
  assert.ok(src.length > 5);
  for (const f of src) {
    const text = lf(fs.readFileSync(f, "utf8"));
    assert.doesNotMatch(text, /from\s+["'](?:node:)?(?:net|http|https|http2|dns|tls|dgram)(?:\/promises)?["']/, f);
  }
});

test("ids with .. or separators are refused", (t) => {
  const home = tempHome(t);
  run(home, ["init"]);
  for (const bad of ["../x", "..", "a/b", "a\\b", "../../etc/passwd", "UPPER", "x"]) {
    const r = run(home, ["show", bad]);
    assert.equal(r.status, 2, bad);
  }
  assert.equal(run(home, ["vault", "add", "../evil"]).status, 2);
  assert.equal(run(home, ["list", "--vault", "../evil"]).status, 2);
});

test("a zone folder that is a symlink out of the home is refused before any write", (t) => {
  const home = tempHome(t);
  run(home, ["init"]);
  const outside = tempDir(t, "space-outside-");
  const items = path.join(vaultDir(home), "items");
  fs.rmSync(items, { recursive: true });
  let linked = true;
  try {
    fs.symlinkSync(outside, items, "dir");
  } catch {
    linked = false;
  }
  if (!linked) {
    // Windows without the symlink privilege: the link could not be made, so nothing can escape.
    assert.equal(process.platform, "win32", "symlink creation failed off Windows");
    return;
  }
  const r = run(home, ["add", "--kind", "note", "--title", "escape"]);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /symlink/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("a symlinked entry file is never followed out of the home", (t) => {
  const home = tempHome(t);
  run(home, ["init"]);
  const outside = path.join(tempDir(t, "space-outside-"), "target.md");
  fs.writeFileSync(outside, "---\nschema: 1\nid: abc-target\nkind: note\nstate: open\ntitle: t\ncreated: 2026-01-01T00:00:00.000Z\nupdated: 2026-01-01T00:00:00.000Z\n---\n");
  try {
    fs.symlinkSync(outside, path.join(vaultDir(home), "items", "abc-target.md"));
  } catch {
    assert.equal(process.platform, "win32");
    return;
  }
  const before = fs.readFileSync(outside, "utf8");
  assert.equal(run(home, ["show", "abc-target"]).status, 2);
  assert.equal(run(home, ["edit", "abc-target", "--title", "changed"]).status, 2);
  assert.equal(fs.readFileSync(outside, "utf8"), before);
});

