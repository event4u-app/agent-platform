import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { anxCollision, anxOnPathCheck, machineProbe, type AnxProbe } from "../src/anx-collision.js";

// road-to-one-session-behind-every-door 1.1: the install-time collision check for the
// short name. npm itself refuses to link `anx` over another npm package's bin
// (EEXIST); this finds the rest — a Homebrew or hand-made `anx` earlier on PATH.

const OWN = path.join("/usr/local/lib/node_modules/@event4u/agent-nexus/dist/anx.js");

function probe(files: Record<string, { real?: string; text?: string }>, PATH: string, platform: NodeJS.Platform = "darwin"): AnxProbe {
  return {
    env: { PATH },
    platform,
    own: OWN,
    exists: (p) => p in files,
    realpath: (p) => files[p]?.real ?? p,
    head: (p) => files[p]?.text ?? "",
  };
}

test("no anx on PATH: nothing collides", () => {
  assert.equal(anxCollision(probe({}, "/usr/bin:/bin")), null);
});

test("our own link first on PATH: nothing collides", () => {
  assert.equal(anxCollision(probe({ "/usr/local/bin/anx": { real: OWN } }, "/usr/local/bin:/usr/bin")), null);
});

test("a shim script naming our package's dist/anx.js is ours (pnpm, Windows .cmd)", () => {
  const sh = { "/home/u/.local/share/pnpm/anx": { text: 'exec node "$basedir/global/5/node_modules/@event4u/agent-nexus/dist/anx.js" "$@"' } };
  assert.equal(anxCollision(probe(sh, "/home/u/.local/share/pnpm")), null);
  const cmd = { "C:\\npm\\anx.cmd": { text: '"%_prog%"  "%dp0%\\node_modules\\@event4u\\agent-nexus\\dist\\anx.js" %*' } };
  assert.equal(anxCollision(probe(cmd, "C:\\npm", "win32")), null);
});

test("another anx earlier on PATH is named", () => {
  const files = { "/opt/homebrew/bin/anx": { real: "/opt/homebrew/Cellar/anx/1.0/bin/anx" }, "/usr/local/bin/anx": { real: OWN } };
  assert.equal(anxCollision(probe(files, "/opt/homebrew/bin:/usr/local/bin")), "/opt/homebrew/bin/anx");
});

test("a different package's anx.js is not ours", () => {
  const files = { "/u/bin/anx": { text: "node /x/node_modules/anx-tool/dist/anx.js" } };
  assert.equal(anxCollision(probe(files, "/u/bin")), "/u/bin/anx");
});

test("on Windows .cmd and .exe are looked for, in PATH order, ; separated", () => {
  const files = { "C:\\tools\\anx.exe": {} };
  assert.equal(anxCollision(probe(files, "C:\\tools;C:\\npm", "win32")), "C:\\tools\\anx.exe");
});

test("on Windows a foreign anx.exe or anx.ps1 beside our anx.cmd is a collision, whatever the shell runs first", () => {
  const ours = '"%dp0%\\node_modules\\@event4u\\agent-nexus\\dist\\anx.js" %*';
  for (const other of ["C:\\npm\\anx.exe", "C:\\npm\\anx.ps1", "C:\\npm\\anx.bat"]) {
    const files = { "C:\\npm\\anx.cmd": { text: ours }, [other]: { text: "something else" } };
    assert.equal(anxCollision(probe(files, "C:\\npm", "win32")), other, other);
  }
  // npm's own three shims together are ours.
  const npm = { "C:\\npm\\anx": { text: ours }, "C:\\npm\\anx.cmd": { text: ours }, "C:\\npm\\anx.ps1": { text: ours } };
  assert.equal(anxCollision(probe(npm, "C:\\npm", "win32")), null);
});

test("a FIFO or a folder named anx is not a program: the machine probe never opens it", { skip: process.platform === "win32" ? "mkfifo is POSIX" : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "anx-fifo-"));
  try {
    const fifo = path.join(dir, "anx");
    assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
    const p = { ...machineProbe(), env: { PATH: dir } };
    assert.equal(anxCollision(p), null);
    assert.equal(anxOnPathCheck(p).status, "info");
    fs.rmSync(fifo);
    fs.mkdirSync(fifo);
    assert.equal(anxCollision(p), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor: ok when ours, warn naming the other one and the long form, info when absent", () => {
  assert.equal(anxOnPathCheck(probe({ "/usr/local/bin/anx": { real: OWN } }, "/usr/local/bin")).status, "ok");
  const warn = anxOnPathCheck(probe({ "/opt/bin/anx": {} }, "/opt/bin"));
  assert.equal(warn.status, "warn");
  assert.match(warn.detail, /\/opt\/bin\/anx/);
  assert.match(warn.fix ?? "", /agent-nexus/);
  assert.equal(anxOnPathCheck(probe({}, "/usr/bin")).status, "info");
});
