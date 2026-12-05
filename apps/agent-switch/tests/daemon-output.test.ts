// The daemon's stdout and stderr are daemon.log (launchd's redirect, the
// detached start's descriptor). What the product does not print itself, a
// crash trace or another module's print, passes the guard there too: a
// credential planted in it is in no file under the root afterwards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DAEMON = pathToFileURL(path.resolve(HERE, "../src/daemon.js")).href;
const GUARD = pathToFileURL(path.resolve(HERE, "../src/store-guard.js")).href;
const CORPUS = path.resolve(HERE, "../../../../tests/fixtures/secrets");
const GOOGLE = /AIza\w+/.exec(fs.readFileSync(path.join(CORPUS, "found", "google-api-key.txt"), "utf8").split("{{cut}}").join(""))![0];
const NEEDLE = "fakefixturenotareal";

/** Every file under `dir` whose bytes hold the needle (case-insensitive). */
function holding(dir: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    const st = fs.lstatSync(p);
    if (st.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
    else if (st.isFile() && fs.readFileSync(p).toString("latin1").toLowerCase().includes(NEEDLE)) out.push(p);
  };
  walk(dir);
  return out;
}

/** Runs `body` in a fresh process whose stdout and stderr are root/daemon.log, as the service manager sets them up. */
function daemonProcess(body: string): { root: string; log: string; status: number | null } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "as-dout-"));
  const logFile = path.join(root, "daemon.log");
  const fd = fs.openSync(logFile, "a");
  try {
    const script = `import { guardProcessOutput } from ${JSON.stringify(DAEMON)};\nguardProcessOutput();\nconst T = ${JSON.stringify(GOOGLE)};\n${body}`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, AGENT_SWITCH_HOME: root },
      stdio: ["ignore", fd, fd],
      timeout: 20_000,
    });
    return { root, log: fs.readFileSync(logFile, "utf8"), status: r.status };
  } finally {
    fs.closeSync(fd);
  }
}

test("daemon output: a thrown error's credential reaches no file under the root", () => {
  const r = daemonProcess(`setTimeout(() => { throw new Error("poll failed with " + T); }, 0);`);
  try {
    assert.equal(r.status, 1, "a crash still ends the process with a failure");
    assert.match(r.log, /poll failed with \[redacted\]/, "the trace is kept, the value replaced");
    assert.deepEqual(holding(r.root), []);
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test("daemon output: an unhandled rejection's credential reaches no file under the root", () => {
  const r = daemonProcess(`Promise.reject(new Error("refresh failed with " + T));`);
  try {
    assert.equal(r.status, 1);
    assert.match(r.log, /refresh failed with \[redacted\]/);
    assert.deepEqual(holding(r.root), []);
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test("daemon output: a stray print on stdout or stderr reaches no file under the root", () => {
  const r = daemonProcess(`console.log("stray " + T);\nconsole.error("warn " + T);\nprocess.stdout.write("raw " + T + "\\n");\nconsole.log("plain line");`);
  try {
    assert.equal(r.status, 0);
    assert.match(r.log, /stray \[redacted\]/);
    assert.match(r.log, /warn \[redacted\]/);
    assert.match(r.log, /raw \[redacted\]/);
    assert.match(r.log, /^plain line$/m, "a clean line is written unchanged");
    assert.deepEqual(holding(r.root), []);
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test("daemon output: a credential split across two writes is redacted as one line; a last line without a newline still arrives", () => {
  const r = daemonProcess(`process.stdout.write("split " + T.slice(0, 12));\nprocess.stdout.write(T.slice(12) + " end\\n");\nprocess.stderr.write("err " + T.slice(0, 9));\nprocess.stderr.write(T.slice(9) + "\\n");\nprocess.stdout.write("last words");`);
  try {
    assert.equal(r.status, 0);
    assert.match(r.log, /split \[redacted\] end/);
    assert.match(r.log, /err \[redacted\]/);
    assert.match(r.log, /last words/, "a buffered line is flushed when the process exits");
    assert.deepEqual(holding(r.root), []);
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test("daemon output: while the credential check is broken, a line is withheld, not held in quarantine", () => {
  const r = daemonProcess(`const { setGuardForTests } = await import(${JSON.stringify(GUARD)});\nsetGuardForTests(() => { throw new Error("broken"); });\nconsole.log("stray " + T);\nconsole.error("warn " + T);`);
  try {
    assert.equal(r.status, 0);
    assert.match(r.log, /\[daemon\] output withheld: the credential check is not working/);
    assert.ok(!r.log.includes("stray"), "the text itself is not written");
    assert.deepEqual(holding(r.root), [], "the credential is in no file, quarantine included");
    assert.ok(!fs.existsSync(path.join(r.root, "guard", "quarantine")), "nothing is held: daemon output has no replay");
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test("the daemon's own log lines are withheld, not held in quarantine, while the credential check is broken", async () => {
  const { guardDaemonLine, DAEMON_OUTPUT_WITHHELD } = await import("../src/daemon.js");
  const sg = await import("../src/store-guard.js");
  const { guardWrite } = await import("../src/vendor/secret-guard/index.js");
  sg.setGuardForTests(() => {
    throw new Error("boom");
  });
  try {
    assert.equal(guardDaemonLine("switched to work"), DAEMON_OUTPUT_WITHHELD);
    assert.equal(sg.quarantineState().total, 0);
  } finally {
    sg.setGuardForTests(guardWrite);
  }
  assert.equal(guardDaemonLine("switched to work"), "switched to work");
  const pat = ["gh", "p_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
  assert.ok(!guardDaemonLine(`poll ${pat}`).includes(pat));
});
