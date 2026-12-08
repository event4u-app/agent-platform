// `agent-nexus clip …` through the built CLI, against a throw-away AGENT_SWITCH_HOME:
// the JSON the GUI reads (docs/contracts/clips.md § CLI). No tmux, no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { openClipStore } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asw-clips-cli-"));
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  const run = (args: string[], input?: string) => {
    const r = spawnSync(process.execPath, [CLI, "clip", ...args], {
      encoding: "utf8",
      input,
      env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1" },
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: () => JSON.parse(r.stdout) };
  };
  return { base, home, clips: path.join(home, "clips"), run };
}

test("settings read: exact shape, and it does not create the folder", gate, () => {
  const f = fixture();
  const r = f.run(["settings", "--json"]);
  assert.equal(r.status, 0);
  const s = r.json();
  assert.deepEqual(Object.keys(s).sort(), ["ignoreApps", "limits", "on", "retentionDays", "v"]);
  assert.equal(s.v, 1);
  assert.equal(s.on, false);
  assert.equal(s.retentionDays, 30);
  assert.ok(Array.isArray(s.ignoreApps) && s.ignoreApps.length > 0);
  assert.deepEqual(s.limits, { textBytes: 1_048_576, fileBytes: 20_971_520 });
  assert.equal(fs.existsSync(f.clips), false);
  assert.deepEqual(f.run(["list", "--json"]).json(), { v: 1, ok: true, clips: [] });
  assert.equal(fs.existsSync(f.clips), false);
});

test("add is refused while off and writes nothing", gate, () => {
  const f = fixture();
  const r = f.run(["add", "hello", "--json"]);
  assert.equal(r.status, 2);
  const j = r.json();
  assert.equal(j.ok, false);
  assert.equal(j.reason, "off");
  assert.equal(j.v, 1);
  assert.equal(fs.existsSync(f.clips), false);
});

test("settings set: validation and keys", gate, () => {
  const f = fixture();
  const bad = f.run(["settings", "set", "retentionDays", "0", "--json"]);
  assert.equal(bad.status, 2);
  assert.equal(bad.json().ok, false);
  assert.equal(typeof bad.json().error, "string");
  assert.equal(f.run(["settings", "set", "nope", "1", "--json"]).status, 2);
  assert.equal(f.run(["settings", "set", "retentionDays", "abc", "--json"]).status, 2);
  const ok = f.run(["settings", "set", "retentionDays", "7", "--json"]);
  assert.equal(ok.status, 0);
  assert.equal(ok.json().retentionDays, 7);
  assert.equal(f.run(["settings", "set", "ignoreApps", "com.a.b,com.c.d", "--json"]).json().ignoreApps.join(), "com.a.b,com.c.d");
  assert.equal(f.run(["settings", "set", "limits.textBytes", "100", "--json"]).json().limits.textBytes, 100);
  assert.equal(f.run(["settings", "--json"]).json().retentionDays, 7);
});

test("on → add → list → get → search → star → alias → collection → stack → transform → rm → purge", gate, () => {
  const f = fixture();
  assert.equal(f.run(["on", "--json"]).json().on, true);
  const a = f.run(["add", "Hello World", "--json"]);
  assert.equal(a.status, 0);
  const one = a.json();
  assert.equal(one.ok, true);
  assert.equal(one.clip.text, "Hello World");
  const two = f.run(["add", "--stdin", "--json"], "second clip\n").json().clip;
  assert.equal(two.text, "second clip\n");
  const src = path.join(f.base, "note.txt");
  fs.writeFileSync(src, "from a file");
  const file = f.run(["add", "--file", src, "--name", "note", "--json"]).json().clip;
  assert.equal(file.kind, "file");
  assert.equal(file.name, "note");

  const list = f.run(["list", "--json"]).json();
  assert.deepEqual(list.clips.map((c: { id: number }) => c.id), [file.id, two.id, one.clip.id]);
  assert.equal(f.run(["list", "--limit", "1", "--json"]).json().clips.length, 1);

  assert.equal(f.run(["get", String(one.clip.id)]).stdout, "Hello World");
  assert.equal(f.run(["get", "999", "--json"]).status, 1);

  const found = f.run(["search", "hello", "--json"]).json();
  assert.ok(found.mode === "fts" || found.mode === "like");
  assert.deepEqual(found.clips.map((c: { id: number }) => c.id), [one.clip.id]);

  assert.equal(f.run(["star", String(one.clip.id), "--json"]).json().ok, true);
  assert.deepEqual(f.run(["list", "--starred", "--json"]).json().clips.map((c: { id: number }) => c.id), [one.clip.id]);
  assert.equal(f.run(["star", String(one.clip.id), "--off", "--json"]).json().ok, true);
  assert.equal(f.run(["list", "--starred", "--json"]).json().clips.length, 0);

  assert.equal(f.run(["alias", "set", "hi", String(one.clip.id), "--json"]).json().ok, true);
  assert.equal(f.run(["get", "hi"]).stdout, "Hello World");
  assert.deepEqual(f.run(["alias", "list", "--json"]).json().aliases, [{ name: "hi", clipId: one.clip.id }]);

  assert.equal(f.run(["collection", "create", "work", "--json"]).json().ok, true);
  assert.equal(f.run(["collection", "create", "work", "--json"]).status, 2);
  assert.equal(f.run(["collection", "add", "work", String(two.id), "--json"]).json().ok, true);
  assert.deepEqual(f.run(["list", "--collection", "work", "--json"]).json().clips.map((c: { id: number }) => c.id), [two.id]);
  assert.equal(f.run(["collection", "list", "--json"]).json().collections[0].count, 1);
  assert.equal(f.run(["collection", "rename", "work", "job", "--json"]).json().ok, true);
  assert.equal(f.run(["collection", "remove", "job", String(two.id), "--json"]).json().ok, true);
  assert.equal(f.run(["collection", "delete", "job", "--json"]).json().ok, true);
  assert.equal(f.run(["collection", "delete", "job", "--json"]).status, 1);

  assert.equal(f.run(["stack", "push", String(two.id), "hi", "--json"]).json().ok, true);
  assert.equal(f.run(["stack", "list", "--json"]).json().clips.length, 2);
  assert.equal(f.run(["stack", "next"]).stdout, "second clip\n");
  assert.equal(f.run(["stack", "next", "--json"]).json().clip.id, one.clip.id);
  assert.equal(f.run(["stack", "next", "--json"]).status, 1);
  f.run(["stack", "push", String(file.id)]);
  assert.equal(f.run(["stack", "next"]).stdout.trim(), path.join(f.clips, "blobs", file.sha));
  f.run(["stack", "push", String(two.id)]);
  assert.equal(f.run(["stack", "clear", "--json"]).json().ok, true);
  assert.equal(f.run(["stack", "list", "--json"]).json().clips.length, 0);

  const ids = f.run(["transforms", "--json"]).json().transforms.map((t: { id: string }) => t.id);
  assert.ok(ids.includes("upper"));
  const t = f.run(["transform", "hi", "upper", "--json"]).json();
  assert.equal(t.text, "HELLO WORLD");
  assert.equal(f.run(["get", "hi"]).stdout, "Hello World");
  assert.equal(f.run(["transform", "hi", "nope", "--json"]).status, 2);
  assert.equal(f.run(["transform", String(file.id), "upper", "--json"]).json().reason, "not-text");

  const out = path.join(f.base, "out.txt");
  assert.equal(f.run(["get", String(file.id), "--out", out, "--json"]).status, 0);
  assert.equal(fs.readFileSync(out, "utf8"), "from a file");
  const again = f.run(["get", String(file.id), "--out", out, "--json"]);
  assert.equal(again.status, 2);
  assert.equal(again.json().reason, "exists");
  assert.equal(f.run(["get", String(file.id), "--out", out, "--force", "--json"]).status, 0);

  assert.equal(f.run(["rm", String(one.clip.id), "--json"]).json().ok, true);
  assert.equal(f.run(["rm", String(one.clip.id), "--json"]).status, 1);
  assert.equal(f.run(["prune", "--json"]).json().ok, true);

  const refused = f.run(["purge", "--json"]);
  assert.equal(refused.status, 2);
  assert.equal(fs.existsSync(f.clips), true);
  assert.equal(f.run(["purge", "--yes", "--json"]).json().ok, true);
  assertPurged(f);
});

test("a secret is refused and nothing reaches the disk", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const before = fs.readdirSync(path.join(f.clips, "blobs")).length;
  const r = f.run(["add", "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----", "--json"]);
  assert.equal(r.status, 2);
  const j = r.json();
  assert.equal(j.ok, false);
  assert.equal(j.reason, "secret");
  assert.ok(!r.stdout.includes("MIIEow"));
  assert.equal(f.run(["list", "--json"]).json().clips.length, 0);
  assert.equal(fs.readdirSync(path.join(f.clips, "blobs")).length, before);
  const m = f.run(["add", "harmless", "--marker", "org.nspasteboard.ConcealedType", "--json"]);
  assert.equal(m.json().reason, "marker");
  const app = f.run(["add", "harmless", "--from-app", "com.1password.1password", "--json"]);
  assert.equal(app.json().reason, "ignored-app");
});

test("paste into a non-hosted session is refused; a file clip too, by its route before its kind", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const id = f.run(["add", "paste me", "--json"]).json().clip.id;
  const r = f.run(["paste", String(id), "--into", "claude/work/00000000-0000-4000-8000-000000000000", "--json"]);
  assert.equal(r.status, 2);
  const j = r.json();
  assert.equal(j.ok, false);
  assert.equal(j.reason, "not-hosted");
  assert.match(j.message, /chat/i);
  const src = path.join(f.base, "a.txt");
  fs.writeFileSync(src, "x");
  const fid = f.run(["add", "--file", src, "--json"]).json().clip.id;
  // `not-text` is only for a hosted terminal: the route is decided first (clips contract § paste).
  assert.equal(f.run(["paste", String(fid), "--into", "claude/work/00000000-0000-4000-8000-000000000000", "--json"]).json().reason, "not-hosted");
  assert.equal(f.run(["paste", String(id), "--json"]).status, 2);
});

test("unknown subcommand prints usage and exits 2", gate, () => {
  const f = fixture();
  const r = f.run(["bogus"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: agent-nexus clip/);
  assert.equal(f.run([]).status, 2);
});

const posix = process.platform === "win32" ? { skip: "POSIX file modes and FIFOs" } : gate;

/** After `purge --yes`: no clip, no blob file, no settings.json; reads stay empty, an add refuses "off", and turning it back on finds no old clip. */
function assertPurged(f: ReturnType<typeof fixture>): void {
  assert.equal(fs.existsSync(path.join(f.clips, "settings.json")), false);
  const blobs = path.join(f.clips, "blobs");
  assert.deepEqual(fs.existsSync(blobs) ? fs.readdirSync(blobs) : [], []);
  assert.deepEqual(f.run(["list", "--json"]).json(), { v: 1, ok: true, clips: [] });
  assert.equal(fs.existsSync(path.join(f.clips, "settings.json")), false);
  const add = f.run(["add", "after purge", "--json"]);
  assert.equal(add.status, 2);
  assert.equal(add.json().reason, "off");
  assert.equal(f.run(["on", "--json"]).status, 0);
  assert.deepEqual(f.run(["list", "--json"]).json().clips, []);
  assert.deepEqual(f.run(["collection", "list", "--json"]).json().collections ?? [], []);
}

test("purge: an absent folder is ok and stays absent; a present one is emptied", gate, () => {
  const f = fixture();
  assert.equal(f.run(["purge", "--yes", "--json"]).json().ok, true);
  assert.equal(fs.existsSync(f.clips), false);
  f.run(["on"]);
  f.run(["add", "x"]);
  const src = path.join(f.base, "b.txt");
  fs.writeFileSync(src, "blob bytes");
  assert.equal(f.run(["add", "--file", src, "--json"]).status, 0);
  const human = f.run(["purge", "--yes"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /uninstall --force/);
  assertPurged(f);
});

test("purge: a folder without settings.json is still emptied", gate, () => {
  const f = fixture();
  f.run(["on"]);
  f.run(["add", "kept?"]);
  fs.rmSync(path.join(f.clips, "settings.json"));
  assert.equal(f.run(["purge", "--yes", "--json"]).json().ok, true);
  assertPurged(f);
});

test("get --out: a dangling symlink at the destination is refused and its target is not created", posix, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "payload", "--json"]).json().clip.id);
  const target = path.join(f.base, "target.txt");
  const link = path.join(f.base, "link.txt");
  fs.symlinkSync(target, link);
  const r = f.run(["get", id, "--out", link, "--json"]);
  assert.equal(r.status, 2);
  assert.equal(fs.existsSync(target), false);
  const forced = f.run(["get", id, "--out", link, "--force", "--json"]);
  assert.equal(forced.status, 2);
  assert.equal(fs.existsSync(target), false);
  const live = path.join(f.base, "live.txt");
  fs.writeFileSync(live, "keep");
  fs.symlinkSync(live, path.join(f.base, "live-link.txt"));
  assert.equal(f.run(["get", id, "--out", path.join(f.base, "live-link.txt"), "--force", "--json"]).status, 2);
  assert.equal(fs.readFileSync(live, "utf8"), "keep");
});

test("get --out --force: a hard link (to clips.db or to an outside file) is refused as linked and nothing is written", posix, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "payload", "--json"]).json().clip.id);
  const db = path.join(f.clips, "clips.db");
  const before = fs.readFileSync(db);
  const toDb = path.join(f.base, "db-link");
  fs.linkSync(db, toDb);
  const r = f.run(["get", id, "--out", toDb, "--force", "--json"]);
  assert.equal(r.status, 2);
  assert.equal(r.json().reason, "linked");
  assert.deepEqual(fs.readFileSync(db), before, "the store is untouched");
  assert.equal(f.run(["list", "--json"]).json().clips.length, 1);
  const outside = path.join(f.base, "outside.txt");
  fs.writeFileSync(outside, "keep");
  fs.chmodSync(outside, 0o644);
  const twin = path.join(f.base, "twin.txt");
  fs.linkSync(outside, twin);
  const t = f.run(["get", id, "--out", twin, "--force", "--json"]);
  assert.equal(t.status, 2);
  assert.equal(t.json().reason, "linked");
  assert.equal(fs.readFileSync(outside, "utf8"), "keep");
  assert.equal(fs.statSync(outside).mode & 0o777, 0o644, "its mode is untouched too");
});

test("get --out: a path ending in a separator is refused as bad-path and the file it would name is untouched", posix, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "payload", "--json"]).json().clip.id);
  const file = path.join(f.base, "file");
  fs.writeFileSync(file, "keep");
  for (const force of [[], ["--force"]]) {
    const r = f.run(["get", id, "--out", `${file}/`, ...force, "--json"]);
    assert.equal(r.status, 2, force.join(""));
    assert.equal(r.json().reason, "bad-path", force.join(""));
  }
  assert.equal(fs.readFileSync(file, "utf8"), "keep");
  const fresh = f.run(["get", id, "--out", `${path.join(f.base, "new")}/`, "--force", "--json"]);
  assert.equal(fresh.json().reason, "bad-path");
  assert.equal(fs.existsSync(path.join(f.base, "new")), false);
});

test("get --out writes mode 0600, also over an existing file with --force", posix, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "payload", "--json"]).json().clip.id);
  const out = path.join(f.base, "out.txt");
  assert.equal(f.run(["get", id, "--out", out, "--json"]).status, 0);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  fs.chmodSync(out, 0o644);
  assert.equal(f.run(["get", id, "--out", out, "--force", "--json"]).status, 0);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(out, "utf8"), "payload");
});

test("an error never echoes the --file value or the positional text", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const missing = path.join(f.base, "SECRETNAME-nope.txt");
  const r = f.run(["add", "--file", missing, "--json"]);
  assert.equal(r.status, 2);
  assert.ok(!r.stdout.includes("SECRETNAME") && !r.stderr.includes("SECRETNAME"));
  assert.match(r.json().message, /--file/);
  const human = f.run(["add", "--file", missing]);
  assert.ok(!human.stderr.includes("SECRETNAME"));
  const both = f.run(["add", "TEXTSECRET", "--stdin", "--json"], "x");
  assert.ok(!both.stdout.includes("TEXTSECRET") && !both.stderr.includes("TEXTSECRET"));
});

test("--file refuses a directory and a FIFO without blocking, and a file over the cap", posix, () => {
  const f = fixture();
  f.run(["on"]);
  const dir = path.join(f.base, "adir");
  fs.mkdirSync(dir);
  assert.equal(f.run(["add", "--file", dir, "--json"]).status, 2);
  const fifo = path.join(f.base, "fifo");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  const r = spawnSync(process.execPath, [CLI, "clip", "add", "--file", fifo, "--json"], {
    encoding: "utf8",
    timeout: 5000,
    env: { ...process.env, AGENT_SWITCH_HOME: f.home, HOME: f.home, NO_COLOR: "1" },
  });
  assert.equal(r.status, 2, r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, false);
  f.run(["settings", "set", "limits.fileBytes", "10"]);
  const big = path.join(f.base, "big.bin");
  fs.writeFileSync(big, "0123456789A");
  const j = f.run(["add", "--file", big, "--json"]).json();
  assert.equal(j.reason, "too-large");
  assert.equal(f.run(["list", "--json"]).json().clips.length, 0);
});

test("--stdin over the text cap is refused without reading to EOF", gate, async () => {
  const f = fixture();
  f.run(["on"]);
  f.run(["settings", "set", "limits.textBytes", "100"]);
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [CLI, "clip", "add", "--stdin", "--json"], {
    env: { ...process.env, AGENT_SWITCH_HOME: f.home, HOME: f.home, NO_COLOR: "1" },
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.on("error", () => {});
  child.stdin.write("a".repeat(5000)); // stdin stays open: only an early stop can finish
  const code = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve(-1);
    }, 5000);
    child.on("close", (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  child.stdin.destroy();
  assert.equal(code, 2);
  assert.equal(JSON.parse(out).reason, "too-large");
  assert.equal(f.run(["list", "--json"]).json().clips.length, 0);
});

test("an all-digit alias is refused", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "x", "--json"]).json().clip.id);
  const r = f.run(["alias", "set", "123", id, "--json"]);
  assert.equal(r.status, 2);
  assert.match(r.json().message, /digit/i);
  assert.equal(f.run(["alias", "list", "--json"]).json().aliases.length, 0);
});

test("get --out: a symlink is refused as a symlink also without --force", posix, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "payload", "--json"]).json().clip.id);
  const link = path.join(f.base, "dangling.txt");
  fs.symlinkSync(path.join(f.base, "nowhere.txt"), link);
  const r = f.run(["get", id, "--out", link, "--json"]);
  assert.equal(r.status, 2);
  assert.equal(r.json().reason, "symlink");
});

test("get --out --force: a FIFO at the destination is refused without blocking", posix, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "payload", "--json"]).json().clip.id);
  const fifo = path.join(f.base, "out.fifo");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  const r = spawnSync(process.execPath, [CLI, "clip", "get", id, "--out", fifo, "--force", "--json"], {
    encoding: "utf8",
    timeout: 5000,
    env: { ...process.env, AGENT_SWITCH_HOME: f.home, HOME: f.home, NO_COLOR: "1" },
  });
  assert.equal(r.status, 2, r.stderr);
  assert.equal(JSON.parse(r.stdout).reason, "not-a-file");
  assert.ok(fs.lstatSync(fifo).isFIFO());
});

test("get --out: a destination inside the clips folder is refused, also through a linked parent", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "payload", "--json"]).json().clip.id);
  const db = path.join(f.clips, "clips.db");
  const before = fs.readFileSync(db);
  const forced = f.run(["get", id, "--out", db, "--force", "--json"]);
  assert.equal(forced.status, 2);
  assert.equal(forced.json().reason, "inside-store");
  assert.deepEqual(fs.readFileSync(db), before);
  const fresh = f.run(["get", id, "--out", path.join(f.clips, "new.txt"), "--json"]);
  assert.equal(fresh.json().reason, "inside-store");
  assert.equal(fs.existsSync(path.join(f.clips, "new.txt")), false);
  if (process.platform !== "win32") {
    const alias = path.join(f.base, "alias");
    fs.symlinkSync(f.clips, alias);
    const via = f.run(["get", id, "--out", path.join(alias, "clips.db"), "--force", "--json"]);
    assert.equal(via.json().reason, "inside-store");
    assert.deepEqual(fs.readFileSync(db), before);
  }
  assert.equal(f.run(["list", "--json"]).json().clips.length, 1);
});

test("get --out: any `..` segment is refused as bad-path, with either separator, and nothing is written", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "payload", "--json"]).json().clip.id);
  const db = path.join(f.clips, "clips.db");
  const before = fs.readFileSync(db);
  const sub = path.join(f.base, "sub");
  fs.mkdirSync(sub);
  const tries = [
    `${sub}/../escaped.txt`,
    `${sub}\\..\\escaped.txt`,
    `${f.base}/..`,
    `${f.base}\\..`,
    `${path.join(f.clips, "blobs")}/../clips.db`,
  ];
  if (process.platform !== "win32") {
    // alias -> <root>/clips/blobs, so alias/.. is <root>/clips to the OS and <base> to a lexical join.
    const alias = path.join(f.base, "alias");
    fs.symlinkSync(path.join(f.clips, "blobs"), alias);
    tries.push(`${alias}/../clips.db`);
  }
  for (const out of tries) {
    for (const force of [[], ["--force"]]) {
      const r = f.run(["get", id, "--out", out, ...force, "--json"]);
      assert.equal(r.status, 2, `${out} ${force.join("")}`);
      assert.equal(r.json().reason, "bad-path", `${out} ${force.join("")}`);
    }
  }
  assert.equal(fs.existsSync(path.join(f.base, "escaped.txt")), false);
  assert.equal(fs.existsSync(path.join(f.base, "clips.db")), false);
  assert.deepEqual(fs.readFileSync(db), before);
  // A name that only starts with ".." is a name, not a step out: inside the folder it is inside-store, outside it is written.
  const dotted = path.join(f.clips, "..backup");
  assert.equal(f.run(["get", id, "--out", dotted, "--json"]).json().reason, "inside-store");
  assert.equal(fs.existsSync(dotted), false);
  const fine = path.join(f.base, "..fine.txt");
  assert.equal(f.run(["get", id, "--out", fine, "--json"]).status, 0);
  assert.equal(fs.readFileSync(fine, "utf8"), "payload");
  assert.equal(f.run(["list", "--json"]).json().clips.length, 1);
});

test("get --out: an existing FIFO or directory is not-a-file with or without --force, never `exists`", posix, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "payload", "--json"]).json().clip.id);
  const fifo = path.join(f.base, "out.fifo");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  const dir = path.join(f.base, "a-dir");
  fs.mkdirSync(dir);
  for (const out of [fifo, dir]) {
    for (const force of [[], ["--force"]]) {
      const r = spawnSync(process.execPath, [CLI, "clip", "get", id, "--out", out, ...force, "--json"], {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, AGENT_SWITCH_HOME: f.home, HOME: f.home, NO_COLOR: "1" },
      });
      assert.equal(r.status, 2, `${out} ${force.join("")} ${r.stderr}`);
      assert.equal(JSON.parse(r.stdout).reason, "not-a-file", `${out} ${force.join("")}`);
    }
  }
  assert.ok(fs.lstatSync(fifo).isFIFO());
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("reads never create what a store needs: with blobs/ gone every read answers empty and writes nothing", gate, () => {
  const f = fixture();
  f.run(["on"]);
  f.run(["add", "kept", "--json"]);
  const blobs = path.join(f.clips, "blobs");
  fs.rmSync(blobs, { recursive: true });
  const reads = [
    ["list"], ["get", "1"], ["search", "kept"], ["stack", "list"], ["alias", "list"], ["collection", "list"],
    ["transform", "1", "upper"], ["settings"], ["prune"], ["off"],
  ];
  for (const args of reads) {
    const r = f.run([...args, "--json"]);
    assert.ok(r.status === 0 || r.status === 1, `${args.join(" ")}: ${r.status} ${r.stderr}`);
    assert.equal(fs.existsSync(blobs), false, `${args.join(" ")} recreated blobs/`);
  }
  assert.deepEqual(f.run(["list", "--json"]).json(), { v: 1, ok: true, clips: [] });
  assert.equal(f.run(["get", "1", "--json"]).status, 1);
});

test("get of a file clip: --json is metadata only, the human form points at --out", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const src = path.join(f.base, "a.txt");
  fs.writeFileSync(src, "FILEBYTES");
  const id = String(f.run(["add", "--file", src, "--json"]).json().clip.id);
  const j = f.run(["get", id, "--json"]);
  assert.equal(j.status, 0);
  assert.equal(j.json().clip.kind, "file");
  assert.ok(!j.stdout.includes("FILEBYTES"));
  const human = f.run(["get", id]);
  assert.match(human.stderr, /--out/);
  assert.ok(!human.stdout.includes("FILEBYTES"));
});

/** The corpus's GitHub token, put together CRLF-safe as clips-guard.test reads it. */
const CORPUS_PAT = (() => {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets/found/github-pat.txt");
  return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("{{cut}}").join("").match(/[A-Za-z0-9_]{30,}/)![0];
})();

test("paste: a kept clip the guard refuses now (kept before a pattern update) is not sent, and the value is not echoed", gate, () => {
  const f = fixture();
  f.run(["on"]);
  // A store whose guard did not know the pattern yet: the clip is in the database as an older guard let it in.
  const older = openClipStore({ dir: f.clips, open: openDriverSync, guard: (store) => ({ ok: true, store }) });
  const kept = older.add({ kind: "text", text: `token ${CORPUS_PAT}` });
  older.close();
  assert.ok(kept.ok);
  const r = f.run(["paste", String(kept.ok ? kept.clip.id : 0), "--into", "claude/work/00000000-0000-4000-8000-000000000000", "--json"]);
  assert.equal(r.status, 2);
  const j = r.json();
  assert.equal(j.ok, false);
  assert.equal(j.reason, "secret");
  assert.ok(Array.isArray(j.categories) && j.categories.length > 0);
  assert.ok(!r.stdout.includes(CORPUS_PAT) && !r.stderr.includes(CORPUS_PAT));
});

test("paste: a credential split by ESC is checked as the terminal would get it (ESC stripped), and nothing is sent", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const older = openClipStore({ dir: f.clips, open: openDriverSync, guard: (store) => ({ ok: true, store }) });
  const kept = older.add({ kind: "text", text: `token ${CORPUS_PAT.slice(0, 2)}\x1b${CORPUS_PAT.slice(2)}` });
  older.close();
  assert.ok(kept.ok);
  const r = f.run(["paste", String(kept.ok ? kept.clip.id : 0), "--into", "claude/work/00000000-0000-4000-8000-000000000000", "--json"]);
  assert.equal(r.status, 2);
  const j = r.json();
  assert.equal(j.reason, "secret");
  assert.ok(Array.isArray(j.categories) && j.categories.length > 0);
  assert.ok(!r.stdout.includes(CORPUS_PAT.slice(2)) && !r.stderr.includes(CORPUS_PAT.slice(2)));
});

test("alias set: a credential as the alias is refused with secret and alias list stays empty", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const id = String(f.run(["add", "--stdin", "--json"], "harmless words").json().clip.id);
  const aws = fs
    .readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets/found/aws-access-key.txt"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("{{cut}}")
    .join("")
    .match(/AKIA[A-Z0-9]{16}/)![0];
  const r = f.run(["alias", "set", aws, id, "--json"]);
  assert.equal(r.status, 2);
  assert.equal(r.json().reason, "secret");
  assert.ok(!r.stdout.includes(aws) && !r.stderr.includes(aws));
  assert.equal(f.run(["alias", "list", "--json"]).json().aliases.length, 0);
});
