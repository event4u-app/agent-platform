// `agent-nexus browser agent-seat new|show|remove|open|origins` (road-to-a-
// browser-the-agent-enters-by-its-own-door 2.2, 2.3; threats T5, T6, T7), run
// in-process against a temp state root and a temp HOME. The browser is a
// fixture path, the start is a fake spawn: no browser runs, no person's
// profile is read.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventEmitter } from "node:events";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-aseat-cmd-"));
process.env.AGENT_SWITCH_HOME = path.join(home, ".agent-switch");
process.env.HOME = home;
process.env.USERPROFILE = home;
process.on("exit", () => fs.rmSync(home, { recursive: true, force: true }));

const { cmdBrowserAgentSeat } = await import("../src/commands/browser-agent-seat.js");
const { cmdBrowser } = await import("../src/commands/browser.js");
const { cmdRemove } = await import("../src/commands/profiles.js");
const { AGENT_FOLDER, AGENT_LOCK_FILE, AGENT_SEAT_FILE, readAgentSeatAt, writeAgentSeatAt } = await import("../src/agent-seat.js");
const { writeSeatAt } = await import("../src/browser-seat.js");
const { configDir, profileDir } = await import("../src/profiles.js");

const CHROME = "/Applications/Google Chrome.app";
const AUTOMATION = /--remote-debugging-port|--remote-debugging-pipe|--enable-automation|--headless|--load-extension/;

function account(name: string): string {
  fs.mkdirSync(configDir("codex", name), { recursive: true });
  fs.writeFileSync(path.join(configDir("codex", name), "auth.json"), "{}");
  return profileDir("codex", name);
}

interface Fake {
  started: { command: string; args: string[] }[];
  asked: string[];
  answer: boolean;
  live: number[];
  spawnFails?: boolean;
}

function fake(o: Partial<Fake> = {}) {
  const f: Fake = { started: [], asked: [], answer: true, live: [], ...o };
  const deps = {
    seat: {
      platform: "darwin" as NodeJS.Platform,
      home,
      exists: (p: string) => p === CHROME || fs.existsSync(p),
      which: () => null,
      realpath: (p: string) => {
        try {
          return fs.realpathSync.native(p);
        } catch {
          return null;
        }
      },
      isSymlink: (p: string) => {
        try {
          return fs.lstatSync(p).isSymbolicLink();
        } catch {
          return false;
        }
      },
    },
    lock: { alive: (pid: number) => f.live.includes(pid) },
    spawn: (command: string, args: string[]) => {
      f.started.push({ command, args });
      const child = new EventEmitter() as EventEmitter & { unref: () => void };
      child.unref = () => {};
      process.nextTick(() => (f.spawnFails ? child.emit("error", new Error(`spawn ${command} ENOENT`)) : child.emit("spawn")));
      return child;
    },
    now: () => new Date("2026-12-08T10:00:00.000Z"),
    confirm: async (q: string, yes: boolean) => {
      f.asked.push(q);
      return yes || f.answer;
    },
  };
  return { f, deps };
}

async function run(fn: () => unknown): Promise<string> {
  const lines: string[] = [];
  const { log, error } = console;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  console.error = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    await fn();
  } finally {
    Object.assign(console, { log, error });
  }
  return lines.join("\n");
}

/** A command that dies: its output, and that it exited 1. */
async function refusedText(fn: () => unknown): Promise<string> {
  const lines: string[] = [];
  const { log, error } = console;
  const exit = process.exit;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  console.error = (...a: unknown[]) => void lines.push(a.join(" "));
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit;
  try {
    await assert.rejects(async () => fn(), /exit 1/);
  } finally {
    Object.assign(console, { log, error });
    process.exit = exit;
  }
  return lines.join("\n");
}

const json = async (fn: () => unknown) => JSON.parse(await run(fn));

test("new: the record and a 0700 folder; show --json carries the contract's shape", async () => {
  const dir = account("a1");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["a1"], { browser: "chrome" }, deps));
  assert.deepEqual(readAgentSeatAt(dir), { browser: "chrome", path: AGENT_FOLDER, createdBy: null, origins: [], evaluate: false, openedByUser: null });
  const folder = path.join(dir, AGENT_FOLDER);
  assert.ok(fs.statSync(folder).isDirectory());
  if (process.platform !== "win32") assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  const shown = await json(() => cmdBrowserAgentSeat("codex", "show", ["a1"], { json: true }, deps));
  assert.deepEqual(Object.keys(shown), ["provider", "account", "seat", "recordExists", "folder", "folderExists", "problems", "lock", "actAllowed"]);
  assert.equal(shown.provider, "codex");
  assert.equal(shown.account, "a1");
  assert.equal(shown.folder, folder);
  assert.equal(shown.folderExists, true);
  assert.deepEqual(shown.problems, []);
  assert.equal(shown.lock, null);
  assert.equal(shown.actAllowed, false);
  assert.equal(shown.seat.browser, "chrome");
  const human = await run(() => cmdBrowserAgentSeat("codex", "show", ["a1"], {}, deps));
  assert.match(human, /chrome/);
  assert.match(human, new RegExp(AGENT_FOLDER));
});

test("new: without --browser the first isolatable one; a second new is refused", async () => {
  const dir = account("a2");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["a2"], {}, deps));
  assert.equal(readAgentSeatAt(dir)?.browser, "chrome");
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "new", ["a2"], {}, deps)), /already has an agent seat/);
});

test("new: refused when the folder would be the user seat's folder; nothing is written", async () => {
  const dir = account("a3");
  writeSeatAt(dir, { kind: "own-folder", browser: "chrome", path: path.join(dir, AGENT_FOLDER), createdBy: null, witness: null });
  const { deps } = fake();
  const said = await refusedText(() => cmdBrowserAgentSeat("codex", "new", ["a3"], { browser: "chrome" }, deps));
  assert.match(said, /user seat/);
  assert.equal(fs.existsSync(path.join(dir, AGENT_SEAT_FILE)), false);
});

test("new: a browser that cannot keep its own folder is refused", async () => {
  account("a4");
  const { deps } = fake();
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "new", ["a4"], { browser: "safari" }, deps)), /cannot keep a folder of its own/);
});

test("show without a seat: seat null, with the way to make one", async () => {
  const dir = account("a5");
  const { deps } = fake();
  const shown = await json(() => cmdBrowserAgentSeat("codex", "show", ["a5"], { json: true }, deps));
  assert.deepEqual(shown, { provider: "codex", account: "a5", seat: null, recordExists: false, folder: path.join(dir, AGENT_FOLDER), folderExists: false, problems: [], lock: null, actAllowed: false });
  assert.match(await run(() => cmdBrowserAgentSeat("codex", "show", ["a5"], {}, deps)), /agent-seat new a5 --provider codex/);
});

test("origins add / rm: normalized, `*` refused, --act refused (BQ2), unknown rm is an error", async () => {
  const dir = account("o1");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["o1"], { browser: "chrome" }, deps));
  const added = await json(() => cmdBrowserAgentSeat("codex", "origins", ["add", "o1", "HTTPS://Example.com/"], { json: true }, deps));
  assert.deepEqual(added.seat.origins, [{ origin: "https://example.com", mode: "read" }]);
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "origins", ["add", "o1", "*"], {}, deps)), /every site/);
  const act = await refusedText(() => cmdBrowserAgentSeat("codex", "origins", ["add", "o1", "https://mail.example.com"], { act: true }, deps));
  assert.match(act, /owner decision BQ2 is open/);
  assert.deepEqual(readAgentSeatAt(dir)?.origins, [{ origin: "https://example.com", mode: "read" }], "a refused --act writes nothing");
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "origins", ["rm", "o1", "https://other.example"], {}, deps)), /not on/);
  const removed = await json(() => cmdBrowserAgentSeat("codex", "origins", ["rm", "o1", "https://example.com"], { json: true }, deps));
  assert.deepEqual(removed.seat.origins, []);
});

test("origins rm removes a hand-written origin the reader refused", async () => {
  const dir = account("o2");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["o2"], { browser: "chrome" }, deps));
  const raw = JSON.parse(fs.readFileSync(path.join(dir, AGENT_SEAT_FILE), "utf8"));
  raw.origins = [{ origin: "https://*", mode: "read" }, { origin: "https://ok.example", mode: "read" }];
  fs.writeFileSync(path.join(dir, AGENT_SEAT_FILE), JSON.stringify(raw));
  await run(() => cmdBrowserAgentSeat("codex", "origins", ["rm", "o2", "https://*"], {}, deps));
  const after = JSON.parse(fs.readFileSync(path.join(dir, AGENT_SEAT_FILE), "utf8"));
  assert.deepEqual(after.origins, [{ origin: "https://ok.example", mode: "read" }]);
});

test("open: a person's start without automation flags; records openedByUser and the brand", async () => {
  const dir = account("p1");
  const { f, deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["p1"], { browser: "chrome" }, deps));
  fs.rmSync(path.join(dir, AGENT_FOLDER), { recursive: true });
  await run(() => cmdBrowserAgentSeat("codex", "open", ["p1", "https://example.com"], {}, deps));
  assert.equal(f.started.length, 1);
  const args = f.started[0]!.args.join(" ");
  assert.doesNotMatch(args, AUTOMATION);
  assert.match(args, new RegExp(`--user-data-dir=${path.join(dir, AGENT_FOLDER).replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`));
  assert.ok(fs.statSync(path.join(dir, AGENT_FOLDER)).isDirectory(), "the folder is made again");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, AGENT_FOLDER)).mode & 0o777, 0o700);
  const seat = readAgentSeatAt(dir);
  assert.equal(seat?.createdBy, "chrome");
  assert.equal(seat?.openedByUser, "2026-12-08T10:00:00.000Z");
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "open", ["p1", "file:///etc/passwd"], {}, deps)), /http/);
});

test("open and remove are refused while a live driver holds the lock", async () => {
  const dir = account("l1");
  const { f, deps } = fake({ live: [4242] });
  await run(() => cmdBrowserAgentSeat("codex", "new", ["l1"], { browser: "chrome" }, deps));
  fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), JSON.stringify({ pid: 4242, session: "s-9", startedAt: "2026-12-08T09:00:00.000Z" }));
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "open", ["l1"], {}, deps)), /pid 4242/);
  assert.equal(f.started.length, 0);
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "remove", ["l1"], { yes: true }, deps)), /pid 4242/);
  assert.ok(fs.existsSync(path.join(dir, AGENT_FOLDER)));
  const shown = await json(() => cmdBrowserAgentSeat("codex", "show", ["l1"], { json: true }, deps));
  assert.deepEqual(shown.lock, { pid: 4242, session: "s-9", startedAt: "2026-12-08T09:00:00.000Z" });
});

test("remove: asks, then deletes folder, record and lock; the user seat's folder survives", async () => {
  const dir = account("r1");
  const { f, deps } = fake({ answer: false });
  await run(() => cmdBrowserAgentSeat("codex", "new", ["r1"], { browser: "chrome" }, deps));
  const userFolder = path.join(dir, "browser");
  fs.mkdirSync(userFolder);
  fs.writeFileSync(path.join(userFolder, "Cookies"), "the person's");
  fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), JSON.stringify({ pid: 99, session: "gone", startedAt: "x" }));

  const cancelled = await run(() => cmdBrowserAgentSeat("codex", "remove", ["r1"], {}, deps));
  assert.equal(f.asked.length, 1, "remove asks");
  assert.match(cancelled, /nothing changed/i);
  assert.ok(fs.existsSync(path.join(dir, AGENT_SEAT_FILE)));

  f.answer = true;
  const out = await json(() => cmdBrowserAgentSeat("codex", "remove", ["r1"], { json: true }, deps));
  assert.deepEqual(out, { provider: "codex", account: "r1", removed: { folder: true, record: true, lock: true } });
  for (const p of [AGENT_FOLDER, AGENT_SEAT_FILE, AGENT_LOCK_FILE]) assert.equal(fs.existsSync(path.join(dir, p)), false, p);
  assert.equal(fs.readFileSync(path.join(userFolder, "Cookies"), "utf8"), "the person's", "the user seat is never touched");
});

test("remove: a link in place of the folder is removed as a link; its target survives", async () => {
  const dir = account("r2");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["r2"], { browser: "chrome" }, deps));
  const elsewhere = path.join(home, "persons-profile");
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.writeFileSync(path.join(elsewhere, "Cookies"), "keep");
  fs.rmSync(path.join(dir, AGENT_FOLDER), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(dir, AGENT_FOLDER), process.platform === "win32" ? "junction" : "dir");
  await run(() => cmdBrowserAgentSeat("codex", "remove", ["r2"], { yes: true }, deps));
  assert.equal(fs.existsSync(path.join(dir, AGENT_FOLDER)), false);
  assert.equal(fs.readFileSync(path.join(elsewhere, "Cookies"), "utf8"), "keep");
});

test("remove without an agent seat changes nothing", async () => {
  account("r3");
  const { f, deps } = fake();
  assert.match(await run(() => cmdBrowserAgentSeat("codex", "remove", ["r3"], {}, deps)), /no agent seat/);
  assert.equal(f.asked.length, 0);
});

test("browser agent-seat is dispatched from `browser`", async () => {
  account("d1");
  const shown = JSON.parse(await run(() => cmdBrowser("codex", "agent-seat", ["show", "d1"], { json: true })));
  assert.equal(shown.account, "d1");
  assert.equal(shown.actAllowed, false);
});

test("account removal states the agent seat and removes it with the profile", async () => {
  const dir = account("gone");
  writeAgentSeatAt(dir, { browser: "chrome", path: AGENT_FOLDER, createdBy: null, origins: [], evaluate: false, openedByUser: null });
  fs.mkdirSync(path.join(dir, AGENT_FOLDER));
  const out = await run(() => cmdRemove("codex", "gone", false, true));
  assert.match(out, /Removed codex profile "gone"/);
  assert.match(out, /agent seat/);
  assert.equal(fs.existsSync(dir), false);
});

test("account removal is refused while a live driver holds its agent seat", async () => {
  const dir = account("busy");
  writeAgentSeatAt(dir, { browser: "chrome", path: AGENT_FOLDER, createdBy: null, origins: [], evaluate: false, openedByUser: null });
  fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), JSON.stringify({ pid: process.pid, session: "me", startedAt: "2026-12-08T09:00:00.000Z" }));
  assert.match(await refusedText(() => cmdRemove("codex", "busy", false, true)), /agent seat is in use/);
  assert.ok(fs.existsSync(dir));
});

// --- review findings ---------------------------------------------------------------

const { ACTIVITY_FILE } = await import("../src/activity.js");
const { createRequire, syncBuiltinESMExports } = await import("node:module");
const cjsFs = createRequire(import.meta.url)("node:fs") as typeof fs;

/** An agent folder that is also the user seat's folder, with the person's sign-ins in it. */
function sharedFolder(name: string): string {
  const dir = account(name);
  const folder = path.join(dir, AGENT_FOLDER);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "Cookies"), "the person's");
  writeSeatAt(dir, { kind: "own-folder", browser: "chrome", path: folder, createdBy: "chrome", witness: null });
  return dir;
}

for (const [label, record] of [
  ["missing", null],
  ["malformed JSON", "{not json"],
  ["a refused path", JSON.stringify({ browser: "chrome", path: "/abs/elsewhere", createdBy: null, origins: [], evaluate: false, openedByUser: null })],
] as const) {
  test(`remove never deletes the user seat's folder, whatever the record (${label}) (review #1)`, async () => {
    const dir = sharedFolder(`ov-${label.replace(/\W+/g, "-")}`);
    if (record !== null) fs.writeFileSync(path.join(dir, AGENT_SEAT_FILE), record);
    const { deps } = fake();
    const said = await run(() => cmdBrowserAgentSeat("codex", "remove", [path.basename(dir)], { yes: true }, deps));
    assert.equal(fs.readFileSync(path.join(dir, AGENT_FOLDER, "Cookies"), "utf8"), "the person's", said);
    assert.equal(fs.existsSync(path.join(dir, AGENT_SEAT_FILE)), false, "the record goes");
    assert.match(said, /folder is left|left/i);
  });
}

test("remove without --yes off a terminal refuses and deletes nothing (review #2)", async () => {
  const dir = account("tty1");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["tty1"], { browser: "chrome" }, deps));
  assert.equal(process.stdin.isTTY, undefined, "the test runner's stdin is not a terminal");
  // Default deps: the real confirmation, on a non-TTY stdin.
  const said = await refusedText(() => cmdBrowserAgentSeat("codex", "remove", ["tty1"], {}));
  assert.match(said, /--yes/);
  assert.ok(fs.existsSync(path.join(dir, AGENT_FOLDER)));
  assert.ok(fs.existsSync(path.join(dir, AGENT_SEAT_FILE)));
});

test("remove re-checks the lock after the question: a driver that started meanwhile keeps the seat (review #5)", async () => {
  const dir = account("rc1");
  const { deps } = fake({ live: [process.pid] });
  await run(() => cmdBrowserAgentSeat("codex", "new", ["rc1"], { browser: "chrome" }, deps));
  deps.confirm = async () => {
    fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), JSON.stringify({ pid: process.pid, session: "late", startedAt: "2026-12-08T10:00:00.000Z" }));
    return true;
  };
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "remove", ["rc1"], {}, deps)), /in use by pid/);
  assert.ok(fs.existsSync(path.join(dir, AGENT_FOLDER)));
  assert.ok(fs.existsSync(path.join(dir, AGENT_LOCK_FILE)), "the new driver's lock stays");
});

test("remove re-checks the overlap after the question (review #5)", async () => {
  const dir = account("rc2");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["rc2"], { browser: "chrome" }, deps));
  deps.confirm = async () => {
    fs.writeFileSync(path.join(dir, AGENT_FOLDER, "Cookies"), "the person's");
    writeSeatAt(dir, { kind: "own-folder", browser: "chrome", path: path.join(dir, AGENT_FOLDER), createdBy: "chrome", witness: null });
    return true;
  };
  await run(() => cmdBrowserAgentSeat("codex", "remove", ["rc2"], {}, deps));
  assert.equal(fs.readFileSync(path.join(dir, AGENT_FOLDER, "Cookies"), "utf8"), "the person's");
});

test("account removal: a malformed agent-seat lock is refused, fail closed (review #5)", async () => {
  const dir = account("mal");
  writeAgentSeatAt(dir, { browser: "chrome", path: AGENT_FOLDER, createdBy: null, origins: [], evaluate: false, openedByUser: null });
  fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), "{half");
  assert.match(await refusedText(() => cmdRemove("codex", "mal", false, true)), /cannot be read/);
  assert.ok(fs.existsSync(dir));
});

test("account removal re-checks the agent-seat lock after the question (review #5)", async () => {
  const dir = account("late");
  writeAgentSeatAt(dir, { browser: "chrome", path: AGENT_FOLDER, createdBy: null, origins: [], evaluate: false, openedByUser: null });
  const confirm = async () => {
    fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), JSON.stringify({ pid: process.pid, session: "late", startedAt: "2026-12-08T10:00:00.000Z" }));
    return true;
  };
  const remove = cmdRemove as unknown as (p: string, n: string, force: boolean, yes: boolean, d: { confirm: typeof confirm }) => Promise<void>;
  assert.match(await refusedText(() => remove("codex", "late", false, false, { confirm })), /agent seat is in use/);
  assert.ok(fs.existsSync(dir));
});

test("two interleaved origin edits both survive (review #7)", async () => {
  const dir = account("cas");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["cas"], { browser: "chrome" }, deps));
  const record = path.join(dir, AGENT_SEAT_FILE);
  const orig = cjsFs.readFileSync;
  let armed = true;
  cjsFs.readFileSync = ((...a: Parameters<typeof fs.readFileSync>) => {
    const out = orig(...a);
    if (armed && a[0] === record) {
      armed = false;
      // The second edit runs completely between the first edit's read and its write.
      void cmdBrowserAgentSeat("codex", "origins", ["add", "cas", "https://b.example.com"], {}, deps);
    }
    return out;
  }) as typeof fs.readFileSync;
  syncBuiltinESMExports();
  try {
    await run(() => cmdBrowserAgentSeat("codex", "origins", ["add", "cas", "https://a.example.com"], {}, deps));
  } finally {
    cjsFs.readFileSync = orig;
    syncBuiltinESMExports();
  }
  assert.deepEqual(readAgentSeatAt(dir)?.origins.map((o) => o.origin).sort(), ["https://a.example.com", "https://b.example.com"]);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith(`${AGENT_SEAT_FILE}.`)), [], "no temp or edit file is left");
});

test("open: a browser that fails to start records nothing (review #8)", async () => {
  const dir = account("sp1");
  const { deps } = fake({ spawnFails: true });
  await run(() => cmdBrowserAgentSeat("codex", "new", ["sp1"], { browser: "chrome" }, deps));
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "open", ["sp1"], {}, deps)), /could not start/);
  const seat = readAgentSeatAt(dir);
  assert.equal(seat?.createdBy, null, "the brand is not settled by a start that never happened");
  assert.equal(seat?.openedByUser, null);
});

test("origins rm of a refused origin logs a redacted form, never its credentials (review #10)", async () => {
  const dir = account("red");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["red"], { browser: "chrome" }, deps));
  const bad = "https://alice:s3cret@evil.example.com/path?token=abc123";
  const raw = JSON.parse(fs.readFileSync(path.join(dir, AGENT_SEAT_FILE), "utf8"));
  raw.origins = [{ origin: bad, mode: "read" }];
  fs.writeFileSync(path.join(dir, AGENT_SEAT_FILE), JSON.stringify(raw));
  const said = await run(() => cmdBrowserAgentSeat("codex", "origins", ["rm", "red", bad], {}, deps));
  const log = fs.readFileSync(ACTIVITY_FILE, "utf8");
  assert.match(log, /agent seat origin removed: https:\/\/evil\.example\.com/);
  for (const secret of ["s3cret", "alice", "token", "abc123", "/path"]) {
    assert.ok(!log.includes(secret), `activity log holds ${secret}`);
    assert.ok(!said.includes(secret), `output holds ${secret}`);
  }
});

test("show --json says a record exists even when it is invalid; remove clears it (review #13)", async () => {
  const dir = account("inv");
  const { deps } = fake();
  fs.writeFileSync(path.join(dir, AGENT_SEAT_FILE), JSON.stringify({ browser: "chrome", path: "../escape", origins: [] }));
  const shown = await json(() => cmdBrowserAgentSeat("codex", "show", ["inv"], { json: true }, deps));
  assert.equal(shown.seat, null);
  assert.equal(shown.recordExists, true);
  assert.deepEqual(shown.problems.map((p: { code: string }) => p.code), ["path-escapes"]);
  const out = await json(() => cmdBrowserAgentSeat("codex", "remove", ["inv"], { yes: true, json: true }, deps));
  assert.equal(out.removed.record, true);
  assert.equal(fs.existsSync(path.join(dir, AGENT_SEAT_FILE)), false);
  const after = await json(() => cmdBrowserAgentSeat("codex", "show", ["inv"], { json: true }, deps));
  assert.equal(after.recordExists, false);
});

// --- review round 2: another account's user seat ------------------------------------

/** A claude account whose user seat names `folder` (absolute), with the person's sign-ins in it. */
function otherAccountSeat(name: string, seat: Parameters<typeof writeSeatAt>[1]): string {
  fs.mkdirSync(configDir("claude", name), { recursive: true });
  const dir = profileDir("claude", name);
  writeSeatAt(dir, seat);
  return dir;
}

test("agent-seat remove never deletes another account's user seat folder (review round 2)", async () => {
  const dir = account("xa");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["xa"], { browser: "chrome" }, deps));
  const folder = path.join(dir, AGENT_FOLDER);
  fs.writeFileSync(path.join(folder, "Cookies"), "xb's sign-ins");
  otherAccountSeat("xb", { kind: "own-folder", browser: "chrome", path: folder, createdBy: "chrome", witness: null });
  const said = await run(() => cmdBrowserAgentSeat("codex", "remove", ["xa"], { yes: true }, deps));
  assert.equal(fs.readFileSync(path.join(folder, "Cookies"), "utf8"), "xb's sign-ins", "another account's user seat survives");
  assert.match(said, /claude\/xb/, "the output names the account whose seat overlaps");
  assert.equal(fs.existsSync(path.join(dir, AGENT_SEAT_FILE)), false, "the record still goes");
});

test("agent-seat remove never deletes another account's linked profile (review round 2)", async () => {
  const dir = account("xc");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["xc"], { browser: "chrome" }, deps));
  const folder = path.join(dir, AGENT_FOLDER);
  fs.mkdirSync(path.join(folder, "Default"), { recursive: true });
  fs.writeFileSync(path.join(folder, "Default", "Cookies"), "xd's sign-ins");
  otherAccountSeat("xd", { kind: "linked", browser: "chrome", dataDir: folder, profileDirectory: "Default", profileName: null, profileEmail: null, witness: null });
  const said = await run(() => cmdBrowserAgentSeat("codex", "remove", ["xc"], { yes: true }, deps));
  assert.equal(fs.readFileSync(path.join(folder, "Default", "Cookies"), "utf8"), "xd's sign-ins");
  assert.match(said, /claude\/xd/);
});

test("account removal is refused when another account's user seat folder lies inside it (review round 2)", async () => {
  const dir = account("pa");
  const inside = path.join(dir, "kept-for-pb");
  fs.mkdirSync(inside, { recursive: true });
  fs.writeFileSync(path.join(inside, "Cookies"), "pb's sign-ins");
  otherAccountSeat("pb", { kind: "own-folder", browser: "chrome", path: inside, createdBy: "chrome", witness: null });
  const said = await refusedText(() => cmdRemove("codex", "pa", false, true));
  assert.match(said, /claude\/pb/);
  assert.ok(fs.existsSync(dir), "the profile is not removed");
  assert.equal(fs.readFileSync(path.join(inside, "Cookies"), "utf8"), "pb's sign-ins");
});

test("remove re-checks it still holds the seat (pid and nonce) right before deleting (review round 2)", async () => {
  const dir = account("rv1");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["rv1"], { browser: "chrome" }, deps));
  const folder = path.join(dir, AGENT_FOLDER);
  const foreign = JSON.stringify({ pid: 777, session: "other", startedAt: "2026-12-08T09:00:00.000Z", nonce: "dddddddddddddddd" });
  let calls = 0;
  const isSymlink = deps.seat.isSymlink;
  deps.seat.isSymlink = (p: string) => {
    // The second look at the folder comes after remove took the seat: another process's lock replaces it.
    if (p === folder && ++calls === 2) fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), foreign);
    return isSymlink(p);
  };
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "remove", ["rv1"], { yes: true }, deps)), /changed hands.*nothing was deleted/);
  assert.ok(fs.existsSync(folder), "the folder stays");
  assert.ok(fs.existsSync(path.join(dir, AGENT_SEAT_FILE)), "the record stays");
  assert.equal(fs.readFileSync(path.join(dir, AGENT_LOCK_FILE), "utf8"), foreign, "the other process's lock is not released by remove");
});

test("remove clears lock temp files and tombstones a process left when it died", async () => {
  const dir = account("rv2");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["rv2"], { browser: "chrome" }, deps));
  const left = [path.join(dir, `${AGENT_LOCK_FILE}.4242.0123456789ab.tmp`), path.join(dir, `${AGENT_LOCK_FILE}.0123456789ab.tomb`)];
  for (const f of left) fs.writeFileSync(f, "");
  await run(() => cmdBrowserAgentSeat("codex", "remove", ["rv2"], { yes: true }, deps));
  for (const f of left) assert.equal(fs.existsSync(f), false, f);
});

test("open holds the seat while the browser starts and records only while it still holds it (review round 2)", async () => {
  const dir = account("ov1");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["ov1"], { browser: "chrome" }, deps));
  const lockFile = path.join(dir, AGENT_LOCK_FILE);
  const spawn = deps.spawn;
  let seen: { session?: string } | null = null;
  deps.spawn = (command: string, args: string[]) => {
    seen = JSON.parse(fs.readFileSync(lockFile, "utf8"));
    return spawn(command, args);
  };
  await run(() => cmdBrowserAgentSeat("codex", "open", ["ov1"], {}, deps));
  assert.equal(seen!.session, "agent-seat-open", "the seat is held while the browser starts");
  assert.equal(fs.existsSync(lockFile), false, "and released afterwards");
  assert.ok(readAgentSeatAt(dir)?.openedByUser);

  const dir2 = account("ov2");
  await run(() => cmdBrowserAgentSeat("codex", "new", ["ov2"], { browser: "chrome" }, deps));
  const foreign = JSON.stringify({ pid: 778, session: "other", startedAt: "2026-12-08T09:00:00.000Z", nonce: "eeeeeeeeeeeeeeee" });
  deps.spawn = (command: string, args: string[]) => {
    fs.writeFileSync(path.join(dir2, AGENT_LOCK_FILE), foreign);
    return spawn(command, args);
  };
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "open", ["ov2"], {}, deps)), /changed hands.*not recorded/);
  assert.equal(readAgentSeatAt(dir2)?.openedByUser, null, "nothing recorded");
  assert.equal(fs.readFileSync(path.join(dir2, AGENT_LOCK_FILE), "utf8"), foreign, "the other process's lock stays");
});

// --- review round 3 ------------------------------------------------------------------

const DEAD = JSON.stringify({ pid: 919191, session: "ended", startedAt: "2026-12-08T08:00:00.000Z", nonce: "9999999999999999" });

test("unlock: refuses a live driver's lock, refuses off a terminal without --yes, clears a dead one (review round 3)", async () => {
  const dir = account("ul1");
  const lockFile = path.join(dir, AGENT_LOCK_FILE);
  const { deps } = fake({ live: [4242] });
  const liveLock = JSON.stringify({ pid: 4242, session: "s-live", startedAt: "2026-12-08T09:00:00.000Z", nonce: "aaaaaaaaaaaaaaaa" });
  fs.writeFileSync(lockFile, liveLock);
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "unlock", ["ul1"], { yes: true }, deps)), /in use by pid 4242/);
  assert.equal(fs.readFileSync(lockFile, "utf8"), liveLock, "a live lock is never cleared");

  fs.writeFileSync(lockFile, DEAD);
  const shown = await json(() => cmdBrowserAgentSeat("codex", "show", ["ul1"], { json: true }, deps));
  const stale = shown.problems.find((p: { code: string }) => p.code === "lock-stale");
  assert.match(stale.message, /pid 919191.*agent-seat unlock ul1/);
  // Default deps: the real confirmation, on a non-TTY stdin.
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "unlock", ["ul1"], {})), /--yes/);
  assert.equal(fs.readFileSync(lockFile, "utf8"), DEAD, "nothing cleared without the answer");

  const out = await json(() => cmdBrowserAgentSeat("codex", "unlock", ["ul1"], { yes: true, json: true }, deps));
  assert.deepEqual(out, { provider: "codex", account: "ul1", cleared: true, was: { pid: 919191, session: "ended", startedAt: "2026-12-08T08:00:00.000Z" } });
  assert.equal(fs.existsSync(lockFile), false);
  assert.match(await run(() => cmdBrowserAgentSeat("codex", "unlock", ["ul1"], { yes: true }, deps)), /no lock.*nothing changed/i);
});

test("open is refused on a stale lock and names unlock; nothing takes it over on its own (review round 3, item 2)", async () => {
  const dir = account("ul2");
  const { f, deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["ul2"], { browser: "chrome" }, deps));
  fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), DEAD);
  assert.match(await refusedText(() => cmdBrowserAgentSeat("codex", "open", ["ul2"], {}, deps)), /no longer runs.*agent-seat unlock ul2/);
  assert.equal(f.started.length, 0);
  assert.equal(fs.readFileSync(path.join(dir, AGENT_LOCK_FILE), "utf8"), DEAD);
});

const { acquireAgentSeatLock } = await import("../src/agent-seat-lock.js");

test("account removal holds the agent seat itself while it deletes: a start after the last check cannot take it (review round 3, item 3)", async () => {
  const dir = account("ar3");
  writeAgentSeatAt(dir, { browser: "chrome", path: AGENT_FOLDER, createdBy: null, origins: [], evaluate: false, openedByUser: null });
  fs.mkdirSync(path.join(dir, AGENT_FOLDER));
  const live = { alive: (pid: number) => pid === 4343 || pid === process.pid };
  let start: { ok: boolean; reason?: string } | null = null;
  const rmSync = cjsFs.rmSync;
  cjsFs.rmSync = ((p: fs.PathLike, o?: fs.RmOptions) => {
    // A session start that comes after the removal's last check, right before the profile folder goes.
    if (p === dir && start === null) start = acquireAgentSeatLock(dir, { pid: 4343, session: "late-start" }, live);
    return rmSync(p, o);
  }) as typeof fs.rmSync;
  syncBuiltinESMExports();
  try {
    await run(() => cmdRemove("codex", "ar3", false, true, { lock: live }));
  } finally {
    cjsFs.rmSync = rmSync;
    syncBuiltinESMExports();
  }
  const got = start as { ok: boolean; reason?: string } | null;
  assert.ok(got, "the start ran");
  assert.equal(got.ok, false, "the start is told the seat is held");
  assert.equal(got.reason, "held");
  assert.equal(fs.existsSync(dir), false);
});

const DARWIN_CHROME = () => path.join(home, "Library", "Application Support", "Google", "Chrome");
const LINK = process.platform === "win32" ? "junction" : "dir";

test("account removal refuses when its OWN linked seat's data dir lies in its profile folder (review round 3, item 4)", async () => {
  const dir = account("ar4a");
  const data = path.join(dir, "chrome-data");
  fs.mkdirSync(path.join(data, "Default"), { recursive: true });
  fs.writeFileSync(path.join(data, "Default", "Cookies"), "the person's chrome");
  writeSeatAt(dir, { kind: "linked", browser: "chrome", dataDir: data, profileDirectory: "Default", profileName: null, profileEmail: null, witness: null });
  const { deps } = fake();
  const said = await refusedText(() => cmdRemove("codex", "ar4a", false, true, { seat: deps.seat }));
  assert.match(said, /chrome-data/);
  assert.equal(fs.readFileSync(path.join(data, "Default", "Cookies"), "utf8"), "the person's chrome");
});

test("account removal refuses when a browser's own data dir is a link into its profile folder, linked or not (review round 3, item 4)", async () => {
  const dir = account("ar4b");
  const data = path.join(dir, "chrome-data");
  fs.mkdirSync(path.join(data, "Default"), { recursive: true });
  fs.writeFileSync(path.join(data, "Default", "Cookies"), "the person's chrome");
  fs.mkdirSync(path.dirname(DARWIN_CHROME()), { recursive: true });
  fs.symlinkSync(data, DARWIN_CHROME(), LINK);
  try {
    const { deps } = fake();
    const said = await refusedText(() => cmdRemove("codex", "ar4b", false, true, { seat: deps.seat }));
    assert.match(said, /Chrome/);
    assert.equal(fs.readFileSync(path.join(data, "Default", "Cookies"), "utf8"), "the person's chrome");
  } finally {
    fs.rmSync(DARWIN_CHROME(), { force: true, recursive: false });
  }
});

test("removal refuses when an entry of a browser's own data dir is a link into the folder to delete (review round 3, items 4 and 6)", async () => {
  const dir = account("ar6");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["ar6"], { browser: "chrome" }, deps));
  const real = path.join(dir, AGENT_FOLDER, "Profile");
  fs.mkdirSync(real, { recursive: true });
  fs.writeFileSync(path.join(real, "Cookies"), "the person's chrome profile");
  fs.mkdirSync(DARWIN_CHROME(), { recursive: true });
  const entry = path.join(DARWIN_CHROME(), "Default");
  fs.symlinkSync(real, entry, LINK);
  try {
    const said = await run(() => cmdBrowserAgentSeat("codex", "remove", ["ar6"], { yes: true }, deps));
    assert.match(said, /left/);
    assert.ok(said.includes(entry), said);
    assert.equal(fs.readFileSync(path.join(real, "Cookies"), "utf8"), "the person's chrome profile");
    const refused = await refusedText(() => cmdRemove("codex", "ar6", false, true, { seat: deps.seat }));
    assert.ok(refused.includes(entry), refused);
    assert.equal(fs.readFileSync(path.join(real, "Cookies"), "utf8"), "the person's chrome profile");
  } finally {
    fs.rmSync(entry, { force: true, recursive: false });
  }
});

const { listProfiles } = await import("../src/profiles.js");

test("an account whose profile folder is a link counts for the guards, as commands accept it (review round 3, item 5)", async () => {
  const dir = account("ar5a");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["ar5a"], { browser: "chrome" }, deps));
  const folder = path.join(dir, AGENT_FOLDER);
  fs.writeFileSync(path.join(folder, "Cookies"), "ar5b's sign-ins");
  // claude/ar5b: its profile folder is a link to a folder elsewhere; its user seat is ar5a's agent folder.
  const elsewhere = path.join(home, "elsewhere-ar5b");
  fs.mkdirSync(path.join(elsewhere, "config"), { recursive: true });
  writeSeatAt(elsewhere, { kind: "own-folder", browser: "chrome", path: folder, createdBy: "chrome", witness: null });
  fs.mkdirSync(path.dirname(profileDir("claude", "ar5b")), { recursive: true });
  fs.symlinkSync(elsewhere, profileDir("claude", "ar5b"), LINK);
  assert.ok(listProfiles("claude").includes("ar5b"), "a linked profile folder is listed");
  const said = await run(() => cmdBrowserAgentSeat("codex", "remove", ["ar5a"], { yes: true }, deps));
  assert.match(said, /claude\/ar5b/);
  assert.equal(fs.readFileSync(path.join(folder, "Cookies"), "utf8"), "ar5b's sign-ins");
  assert.match(await refusedText(() => cmdRemove("codex", "ar5a", false, true, { seat: deps.seat })), /claude\/ar5b/);
  assert.equal(fs.readFileSync(path.join(folder, "Cookies"), "utf8"), "ar5b's sign-ins");
});

test("agent-seat remove keeps a link in place of the agent folder when another account's seat names it (review round 3, item 7)", async () => {
  const dir = account("ar7a");
  const { deps } = fake();
  await run(() => cmdBrowserAgentSeat("codex", "new", ["ar7a"], { browser: "chrome" }, deps));
  const link = path.join(dir, AGENT_FOLDER);
  const real = path.join(home, "real-ar7");
  fs.mkdirSync(real, { recursive: true });
  fs.rmSync(link, { recursive: true });
  fs.symlinkSync(real, link, LINK);
  otherAccountSeat("ar7b", { kind: "own-folder", browser: "chrome", path: link, createdBy: "chrome", witness: null });
  const said = await run(() => cmdBrowserAgentSeat("codex", "remove", ["ar7a"], { yes: true }, deps));
  assert.ok(fs.lstatSync(link).isSymbolicLink(), "the link ar7b's seat needs stays");
  assert.match(said, /claude\/ar7b/);
  assert.equal(fs.existsSync(path.join(dir, AGENT_SEAT_FILE)), false, "the record still goes");
});
