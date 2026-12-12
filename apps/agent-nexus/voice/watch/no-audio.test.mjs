// Voice 1.6 / privacy 1.7, stand-in half: the built ear runs a fixture
// utterance while file-system watchers cover every dir of a sandbox: the
// fixture's, its --dir, home, temp and cache dirs and its working dir. Any name
// created there that is not the lease fails the test, even a file deleted again
// before the run ends; a dir the ear creates is itself such a name.
// The watcher lives here, outside the crate, so the ear keeps no dependencies
// (panel 2026-12-12). Run: node --test voice/watch/no-audio.test.mjs after
// `cargo build --release --manifest-path voice/Cargo.toml`, or point
// NEXUS_VOICE_BIN at a built ear.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const VOICE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXE = process.platform === "win32" ? "nexus-voice.exe" : "nexus-voice";
const RATE = 16000;
// The lease is the ear's only write (src/lease.rs, src/store.rs `replace`).
const LEASE = ["owner.json", "owner.json.tmp", "owner.lock"];

function earBinary() {
  const bin = process.env.NEXUS_VOICE_BIN ? path.resolve(process.env.NEXUS_VOICE_BIN) : path.join(VOICE, "target", "release", EXE);
  assert.ok(fs.existsSync(bin), `no ear at ${bin}: run cargo build --release --manifest-path voice/Cargo.toml first, or set NEXUS_VOICE_BIN`);
  return bin;
}

/** Segments of [milliseconds, loud] as a 16-bit PCM mono WAV, like voice/tests/common/mod.rs. */
function wavBytes(segments) {
  const samples = [];
  for (const [ms, loud] of segments) {
    const n = Math.floor((RATE * ms) / 1000);
    for (let i = 0; i < n; i++) samples.push(loud ? Math.trunc(Math.sin((i * 2 * Math.PI * 220) / RATE) * 8000) : 0);
  }
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(36 + samples.length * 2, 4);
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => b.writeInt16LE(s, 44 + i * 2));
  return b;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slash = (p) => p.split(path.sep).join("/");

/** Every file under `dir`, relative, with forward slashes. */
function files(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, base, out);
    else out.push(slash(path.relative(base, p)));
  }
  return out;
}

/**
 * A sandbox: the box holds the fixture (in), home with the voice dir, tmp,
 * cache and cwd. Every dir exists before the watch starts, so each one gets
 * its own watcher; a dir the ear creates is itself a reported name.
 */
function sandbox() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nexus-voice-watch-")));
  const box = path.join(root, "box");
  const dirs = {
    input: path.join(box, "in"),
    home: path.join(box, "home"),
    tmp: path.join(box, "tmp"),
    cache: path.join(box, "cache"),
    cwd: path.join(box, "cwd"),
  };
  dirs.voice = path.join(dirs.home, ".agent-switch", "voice");
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const wav = path.join(dirs.input, "x.wav");
  const txt = path.join(dirs.input, "x.txt");
  fs.writeFileSync(wav, wavBytes([[100, false], [1000, true], [2000, false]]));
  fs.writeFileSync(txt, "200 open\n500 the\n800 project\n");
  return { root, box, dirs, wav, txt };
}

/** The ear's environment: every home, temp and cache variable points into the box. */
function boxedEnv(s) {
  const keep = ["PATH", "Path", "SystemRoot", "windir", "PATHEXT", "ComSpec"];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  return {
    ...env,
    HOME: s.dirs.home,
    USERPROFILE: s.dirs.home,
    AGENT_SWITCH_HOME: path.join(s.dirs.home, ".agent-switch"),
    TMPDIR: s.dirs.tmp,
    TEMP: s.dirs.tmp,
    TMP: s.dirs.tmp,
    XDG_CACHE_HOME: s.dirs.cache,
    XDG_DATA_HOME: path.join(s.dirs.home, ".local", "share"),
    XDG_CONFIG_HOME: path.join(s.dirs.home, ".config"),
    XDG_STATE_HOME: path.join(s.dirs.home, ".local", "state"),
    LOCALAPPDATA: s.dirs.cache,
    APPDATA: path.join(s.dirs.home, "AppData", "Roaming"),
  };
}

/** Every dir under `dir`, itself included. */
function dirsUnder(dir, out = []) {
  out.push(dir);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) dirsUnder(path.join(dir, e.name), out);
  return out;
}

/**
 * Watches every dir of the box on its own, non-recursively: the OS reports the
 * name of a file created and deleted again (inotify, FSEvents,
 * ReadDirectoryChangesW), where Node's recursive wrapper on Linux may stat the
 * name first and drop it. Proves the watchers armed with a create-then-delete
 * probe in each dir, runs `body`, drains with a second marker per dir (events
 * of one dir arrive in order), and reports every name seen that is not the
 * lease, every file left that was not there before, and every file left that
 * holds audio.
 */
async function watched(s, body) {
  const seen = [];
  const errors = [];
  const watchedDirs = dirsUnder(s.box);
  const before = new Map(files(s.box).map((f) => [f, fs.readFileSync(path.join(s.box, f)).toString("base64")]));
  const rel = (p) => slash(path.relative(s.box, p));
  const watchers = watchedDirs.map((d) => {
    const w = fs.watch(d, (_ev, name) => {
      if (name == null) return seen.push(null);
      // FSEvents may name a change on the watched dir itself by its own name.
      const p = String(name) === path.basename(d) && !fs.existsSync(path.join(d, String(name))) ? d : path.join(d, String(name));
      seen.push(rel(p));
    });
    w.on("error", (e) => errors.push(String(e)));
    return w;
  });
  const markers = new Set();
  // A create-then-delete marker in every dir; resolves once each dir reported
  // one. A watcher can take a moment to start (FSEvents), so an unreported dir
  // gets a fresh marker every half second until the deadline.
  async function mark(tag) {
    const pending = new Map(watchedDirs.map((d) => [d, []]));
    let round = 0;
    const deadline = Date.now() + 15000;
    while (pending.size > 0) {
      for (const [d, names] of pending) {
        const p = path.join(d, `.nexus-watch-${tag}-${process.pid}-${round}`);
        fs.writeFileSync(p, "");
        fs.unlinkSync(p);
        markers.add(rel(p));
        names.push(rel(p));
      }
      round++;
      const until = Date.now() + 500;
      while (Date.now() < until && pending.size > 0) {
        for (const [d, names] of pending) if (names.some((n) => seen.includes(n))) pending.delete(d);
        await sleep(25);
      }
      assert.ok(pending.size === 0 || Date.now() < deadline, `no ${tag} marker reported from ${[...pending.keys()].map(rel).join(", ")}`);
    }
  }
  try {
    await mark("armed");
    // FSEvents may replay creates from just before the watch started (the
    // fixture). A dir's events arrive in order, so everything before its armed
    // marker is history; files that existed then are compared by content.
    const from = seen.length;
    const result = await body();
    await mark("drained");
    const lease = new Set(LEASE.map((n) => rel(path.join(s.dirs.voice, n))));
    const dirs = new Set(watchedDirs.map(rel));
    const created = seen.slice(from).filter((n) => n === null || !(markers.has(n) || lease.has(n) || dirs.has(n)));
    const now = files(s.box);
    const left = now.filter((f) => !before.has(f) && !lease.has(f));
    const changed = [...before.keys()].filter((f) => !now.includes(f) || fs.readFileSync(path.join(s.box, f)).toString("base64") !== before.get(f));
    const riff = now.filter((f) => !before.has(f) && !lease.has(f) && isAudio(path.join(s.box, f)));
    // The lease files carry no audio either: the lock is empty, the owner record is JSON.
    const leaseBad = now.filter((f) => lease.has(f)).filter((f) => {
      const text = fs.readFileSync(path.join(s.box, f), "utf8");
      if (f.endsWith("owner.lock")) return text.length !== 0;
      try {
        return typeof JSON.parse(text) !== "object";
      } catch {
        return true;
      }
    });
    return { result, created: [...new Set(created)], left, changed, riff, leaseBad, errors };
  } finally {
    for (const w of watchers) w.close();
  }
}

/** A RIFF/WAVE header, or bytes that are not text. */
function isAudio(p) {
  const b = fs.readFileSync(p);
  if (b.subarray(0, 4).toString("latin1") === "RIFF") return true;
  return b.includes(0);
}

/** Spawns a process with stdin/stdout lines; resolves helpers to drive it. */
function lines(child) {
  const got = [];
  let buf = "";
  const waiters = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const l = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      got.push(l);
      for (const w of [...waiters]) if (l.includes(w.needle)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(l);
      }
    }
  });
  const exited = new Promise((r) => child.on("exit", (code) => r(code)));
  return {
    got,
    exited,
    waitFor(needle) {
      const hit = got.find((l) => l.includes(needle));
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timed out waiting for ${needle}; got ${JSON.stringify(got)}`)), 30000);
        waiters.push({ needle, resolve: (l) => (clearTimeout(t), resolve(l)) });
      });
    },
    send(l) {
      child.stdin.write(`${l}\n`);
    },
  };
}

/** Ends a child that is still running and waits for it, so the sandbox can go. */
async function reap(child, exited) {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  await Promise.race([exited, sleep(10000)]);
}

test("a fixture utterance through the built ear creates no file but its lease, and leaves no audio", async () => {
  const bin = earBinary();
  const s = sandbox();
  let child;
  let ear;
  try {
    const out = await watched(s, async () => {
      child = spawn(bin, ["--dir", s.dirs.voice, "--owner-kind", "cli", "--speaker", "log", "--from-file", s.wav, "--transcript", s.txt], {
        cwd: s.dirs.cwd,
        env: boxedEnv(s),
        stdio: ["pipe", "pipe", "ignore"],
      });
      const spawnFailed = new Promise((_, reject) => child.on("error", reject));
      ear = lines(child);
      const run = (async () => {
        await ear.waitFor('"state":"off"');
        ear.send('{"cmd":"listen","lang":"en"}');
        const fin = JSON.parse(await ear.waitFor("voice.final"));
        ear.send('{"cmd":"quit"}');
        child.stdin.end();
        const code = await Promise.race([ear.exited, sleep(30000).then(() => "no exit within 30 s")]);
        return { fin, code };
      })();
      return Promise.race([run, spawnFailed]);
    });
    assert.equal(out.result.code, 0);
    assert.equal(out.result.fin.text, "open the project", "the run really heard the fixture");
    assert.deepEqual(out.errors, []);
    assert.deepEqual(out.created, [], "names created by the ear outside its lease (a null is a nameless event)");
    assert.deepEqual(out.left, [], "files left by the ear outside its lease");
    assert.deepEqual(out.changed, [], "fixture files changed or removed");
    assert.deepEqual(out.riff, [], "audio left in the box");
    assert.deepEqual(out.leaseBad, [], "lease files holding something other than an empty lock or a JSON owner");
  } finally {
    if (child) await reap(child, ear?.exited ?? Promise.resolve());
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test("the watcher catches a stand-in that writes audio, kept or deleted again, in every watched dir", async () => {
  const s = sandbox();
  try {
    const leak = [
      [s.dirs.voice, "clip.wav", false],
      [s.dirs.voice, "owner.json.tmp", true],
      [s.dirs.input, "decoded.pcm", true],
      [s.dirs.tmp, "x.wav", true],
      [s.dirs.cache, "y.pcm", true],
      [s.dirs.home, "z.raw", false],
      [s.dirs.cwd, "w.wav", true],
    ];
    const script = `const fs=require("fs"),path=require("path");for(const [d,n,del] of ${JSON.stringify(leak)}){const p=path.join(d,n);fs.writeFileSync(p,"RIFF....WAVE");if(del)fs.unlinkSync(p);}fs.writeFileSync(path.join(${JSON.stringify(s.dirs.voice)},"owner.lock"),"\\0\\0pcm");fs.writeFileSync(${JSON.stringify(s.wav)},"RIFF");`;
    const out = await watched(s, async () => {
      const child = spawn(process.execPath, ["-e", script], { cwd: s.dirs.cwd, env: boxedEnv(s), stdio: "ignore" });
      return new Promise((r) => child.on("exit", r));
    });
    assert.equal(out.result, 0);
    const rel = (d, n) => slash(path.relative(s.box, path.join(d, n)));
    for (const [d, n] of leak.filter(([, n]) => !n.startsWith("owner."))) {
      assert.ok(out.created.includes(rel(d, n)), `missed ${rel(d, n)}: ${JSON.stringify(out.created)}`);
    }
    assert.deepEqual(out.left.sort(), leak.filter((l) => !l[2]).map(([d, n]) => rel(d, n)).sort());
    assert.deepEqual(out.riff.sort(), out.left.sort());
    assert.deepEqual(out.changed, [rel(s.dirs.input, "x.wav")], "an overwritten fixture is caught");
    assert.deepEqual(out.leaseBad, [rel(s.dirs.voice, "owner.lock")], "a lease file holding bytes is caught");
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});
