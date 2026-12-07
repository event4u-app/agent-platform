import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// road-to-one-session-behind-every-door Phase 2 over the BUILT CLI: session refs
// in the commands that take a session, and `run -c` / `run -r`. stdin is never a
// terminal here, so this is the script's side of S-D5; the keyboard's side is in
// tests/session-ref.test.ts.

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

function cli(home: string, cwd: string, args: string[]) {
  const r = spawnSync("node", [CLI, ...args], {
    cwd,
    env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOST_SOCKET: `as-test-${process.pid}`, NO_COLOR: "1" },
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  return { out: r.stdout, err: r.stderr, status: r.status };
}

function seed(home: string, provider: string, name: string): string {
  const dir = path.join(home, provider, name, "config");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, provider === "claude" ? ".claude.json" : "auth.json"), "{}");
  return dir;
}

/** A Claude transcript in `cwd`, with a user title, last active `ageMin` minutes ago. */
function transcript(cfg: string, id: string, cwd: string, title: string, ageMin: number): string {
  const dir = path.join(cfg, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  const at = new Date(Date.now() - ageMin * 60_000).toISOString();
  fs.writeFileSync(file, [JSON.stringify({ type: "user", cwd, timestamp: at, message: { role: "user", content: "hi" } }), JSON.stringify({ type: "custom-title", customTitle: title })].join("\n") + "\n");
  const t = new Date(Date.now() - ageMin * 60_000);
  fs.utimesSync(file, t, t);
  return file;
}

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-ref-"));
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-ref-repo-")));
  const other = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-ref-other-")));
  const work = seed(home, "claude", "work");
  const priv = seed(home, "claude", "private");
  transcript(work, "aaaa1111-1111-4111-8111-111111111111", repo, "Fix the login page", 30);
  transcript(priv, "aaaa2222-2222-4222-8222-222222222222", repo, "Login rewrite", 5);
  transcript(work, "bbbb3333-3333-4333-8333-333333333333", other, "Release notes", 1);
  const done = () => {
    for (const d of [home, repo, other]) fs.rmSync(d, { recursive: true, force: true });
  };
  return { home, repo, other, work, priv, done };
}

test("refs: a unique id prefix and a title name the session in `sessions resume`", gate, () => {
  const s = setup();
  try {
    const byPrefix = cli(s.home, s.repo, ["sessions", "resume", "bbbb", "--json"]);
    assert.equal(byPrefix.status, 0, byPrefix.err);
    assert.equal(JSON.parse(byPrefix.out).key, "claude/work/bbbb3333-3333-4333-8333-333333333333");
    const byTitle = cli(s.home, s.repo, ["sessions", "resume", "login rewrite", "--json"]);
    assert.equal(byTitle.status, 0, byTitle.err);
    assert.equal(JSON.parse(byTitle.out).key, "claude/private/aaaa2222-2222-4222-8222-222222222222", "across accounts");
  } finally {
    s.done();
  }
});

test("refs: an ambiguous ref is a numbered list and a non-zero exit, never a guess", gate, () => {
  const s = setup();
  try {
    for (const ref of ["aaaa", "login"]) {
      const r = cli(s.home, s.repo, ["sessions", "resume", ref, "--json"]);
      assert.notEqual(r.status, 0, ref);
      assert.equal(r.out, "", "nothing was resumed or printed as a result");
      assert.match(r.err, new RegExp(`"${ref}" matches 2 sessions`));
      assert.match(r.err, /^ {2}1\. claude\/private\/aaaa2222-2222-4222-8222-222222222222 {2}Login rewrite/m);
      assert.match(r.err, /^ {2}2\. claude\/work\/aaaa1111-1111-4111-8111-111111111111 {2}Fix the login page/m);
    }
  } finally {
    s.done();
  }
});

test("refs: `last` off the keyboard is refused with the reason", gate, () => {
  const s = setup();
  try {
    for (const args of [["sessions", "resume", "last"], ["sessions", "preview", "last"], ["run", "-c"], ["run", "-r", "last"]]) {
      const r = cli(s.home, s.repo, args);
      assert.notEqual(r.status, 0, args.join(" "));
      assert.match(r.err, /only at the keyboard/, args.join(" "));
    }
  } finally {
    s.done();
  }
});

test("refs: `sessions preview` and `takeover` take a prefix too", gate, () => {
  const s = setup();
  try {
    const p = cli(s.home, s.repo, ["sessions", "preview", "aaaa2"]);
    assert.equal(p.status, 0, p.err);
    const got = JSON.parse(p.out);
    assert.deepEqual([got.profile, got.sessionId], ["private", "aaaa2222-2222-4222-8222-222222222222"]);
    // A move to where it already is changes nothing and names what the ref became.
    const t = cli(s.home, s.repo, ["takeover", "aaaa2", "--to", "private", "--json"]);
    assert.equal(t.status, 0, t.err);
    const moved = JSON.parse(t.out);
    assert.deepEqual([moved.sessionId, moved.from, moved.alreadyThere], ["aaaa2222-2222-4222-8222-222222222222", "private", true]);
  } finally {
    s.done();
  }
});

test("`run -r` without a ref and without a keyboard lists this folder's sessions and exits non-zero", gate, () => {
  const s = setup();
  try {
    const r = cli(s.home, s.repo, ["run", "-r"]);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /^ {2}1\. claude\/private\/aaaa2222-2222-4222-8222-222222222222/m);
    assert.match(r.err, /^ {2}2\. claude\/work\/aaaa1111-1111-4111-8111-111111111111/m);
    assert.doesNotMatch(r.err, /bbbb3333/, "another folder's session is not offered");
    assert.match(r.err, /agent-nexus run -r <ref>/);
  } finally {
    s.done();
  }
});

test("`run -r` refuses a session the app's chat window holds, naming the holder", gate, () => {
  const s = setup();
  try {
    const key = "claude/private/aaaa2222-2222-4222-8222-222222222222";
    const dir = path.join(s.home, "host", "leases");
    fs.mkdirSync(dir, { recursive: true });
    const at = new Date().toISOString();
    const holder = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" };
    fs.writeFileSync(path.join(dir, crypto.createHash("sha256").update(key).digest("hex").slice(0, 32) + ".json"), JSON.stringify({ key, holder, acquiredAt: at, renewedAt: at }));
    const r = cli(s.home, s.repo, ["run", "-r", "aaaa2"]);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /open in the chat window of Agent Nexus/);
    assert.match(r.err, new RegExp(`bridge:${process.pid}`));
  } finally {
    s.done();
  }
});

test("`run -r` refuses a session that runs in another terminal: never a second start", gate, () => {
  const s = setup();
  try {
    fs.mkdirSync(path.join(s.priv, "sessions"), { recursive: true });
    fs.writeFileSync(path.join(s.priv, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "aaaa2222-2222-4222-8222-222222222222" }));
    const r = cli(s.home, s.repo, ["run", "-r", "aaaa2"]);
    assert.notEqual(r.status, 0);
    assert.match(r.err, new RegExp(`runs in another terminal \\(pid ${process.pid}\\)`));
    assert.match(r.err, /agent-nexus host adopt claude\/private\/aaaa2222-2222-4222-8222-222222222222/);
  } finally {
    s.done();
  }
});

test("`run -c work` is refused: the session decides the account", gate, () => {
  const s = setup();
  try {
    const r = cli(s.home, s.repo, ["run", "-c", "work"]);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /-c takes the account of the session/);
  } finally {
    s.done();
  }
});

test("`run -r` with a ref nothing matches says so", gate, () => {
  const s = setup();
  try {
    const r = cli(s.home, s.repo, ["run", "-r", "no such words"]);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /no session matches "no such words" by id or title/);
  } finally {
    s.done();
  }
});

// ---- finding 7: no global per-account window cuts a folder or a full key ----

function crowd(s: ReturnType<typeof setup>): void {
  // 101 newer sessions of work in another folder push work's repo session out of any 100-row window.
  for (let i = 0; i < 101; i++) transcript(s.work, `cccc${String(i).padStart(4, "0")}-0000-4000-8000-000000000000`, s.other, `crowd ${i}`, 0.5);
}

function chatLease(home: string, key: string): void {
  const dir = path.join(home, "host", "leases");
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const holder = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" };
  fs.writeFileSync(path.join(dir, crypto.createHash("sha256").update(key).digest("hex").slice(0, 32) + ".json"), JSON.stringify({ key, holder, acquiredAt: at, renewedAt: at }));
}

test("`run -r` lists this folder's sessions even behind 100 newer ones elsewhere", gate, () => {
  const s = setup();
  try {
    crowd(s);
    const r = cli(s.home, s.repo, ["run", "-r"]);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /claude\/work\/aaaa1111-1111-4111-8111-111111111111/);
    assert.match(r.err, /claude\/private\/aaaa2222-2222-4222-8222-222222222222/);
  } finally {
    s.done();
  }
});

test("`run -r <full key>` finds an old session directly, whatever came after it", gate, () => {
  const s = setup();
  try {
    crowd(s);
    const key = "claude/work/aaaa1111-1111-4111-8111-111111111111";
    chatLease(s.home, key);
    const r = cli(s.home, s.repo, ["run", "-r", key]);
    assert.notEqual(r.status, 0);
    assert.match(r.err, /open in the chat window of Agent Nexus/, r.err);
  } finally {
    s.done();
  }
});

// ---- finding 8: a bare full id names the door's key for send / answer ----

test("`send <full id>` reaches the chat that holds the session, by its key", gate, () => {
  const s = setup();
  try {
    chatLease(s.home, "claude/private/aaaa2222-2222-4222-8222-222222222222");
    const r = cli(s.home, s.repo, ["send", "aaaa2222-2222-4222-8222-222222222222", "hello", "--no-wait", "--json"]);
    assert.equal(r.status, 0, r.err + r.out);
    const o = JSON.parse(r.out);
    assert.equal(o.key, "claude/private/aaaa2222-2222-4222-8222-222222222222");
    assert.equal(o.status, "queued");
  } finally {
    s.done();
  }
});

test("`answer <full id>` held in two accounts lists both and exits 1, never a guess", gate, () => {
  const s = setup();
  try {
    const id = "aaaa2222-2222-4222-8222-222222222222";
    chatLease(s.home, `claude/private/${id}`);
    chatLease(s.home, `claude/work/${id}`);
    const r = cli(s.home, s.repo, ["answer", id, "a1", "deny"]);
    assert.equal(r.status, 1, r.err);
    assert.match(r.err, new RegExp(`claude/private/${id}`));
    assert.match(r.err, new RegExp(`claude/work/${id}`));
  } finally {
    s.done();
  }
});
