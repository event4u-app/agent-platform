// Every Switch store writer of free text passes the store guard (privacy
// roadmap 2.3, verified as 2.2): a token from the shared corpus planted in each
// writer's input is in no file under the state folder; with the guard removed
// the write is refused (a person-facing writer) or held in quarantine (an
// automated one); and a pass-all guard lets the token through, so the guard is
// what keeps it out. Error text never carries the token (2.4).
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { appendActivity, ACTIVITY_FILE } from "../src/activity.js";
import { writeBrief } from "../src/handoff.js";
import { RequestStore, type RaiseInput } from "../src/link/requests.js";
import { appendNotification, NOTIFICATIONS_FILE } from "../src/notifications.js";
import { createPool, POOLS_FILE, readPools, renamePool } from "../src/pools.js";
import { ROOT, renameProfile } from "../src/profiles.js";
import { guardDir, rearmGuard, setGuardForTests, StoreRefused } from "../src/store-guard.js";
import { guardWrite, type WriteGuard } from "../src/vendor/secret-guard/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.resolve(HERE, "../../../../tests/fixtures/secrets/found");
const CLI = path.resolve(HERE, "../../dist/index.js");
const fixture = (name: string): string => fs.readFileSync(path.join(CORPUS, `${name}.txt`), "utf8").split("{{cut}}").join("");

/** A planted text and the credential inside it, which must reach no file. */
type Plant = { name: string; text: string; needle: string };
const plant = (name: string, needle: RegExp): Plant => {
  const text = fixture(name);
  const m = needle.exec(text);
  assert.ok(m, `${name}: no credential found in the fixture`);
  return { name, text, needle: m[0] };
};
// The AWS key survives the activity log's own redactSecrets, so the positive
// control there shows the store guard, not that older filter, keeps it out.
const AWS = plant("aws-access-key", /AKIA\w+/);
const PLANTS: Plant[] = [AWS, plant("anthropic-api-key", /sk-ant-[\w-]+/), plant("github-pat", /ghp_\w+/), plant("jwt", /eyJ[\w.-]+/)];
/** Name-shaped credentials (a-z, 0-9, -, _) for a profile name. */
const NAME_PLANTS = PLANTS.filter((p) => /^[A-Za-z0-9_-]+$/.test(p.needle));

const PASS_ALL: WriteGuard = (store) => ({ ok: true, store });
const BROKEN: WriteGuard = () => {
  throw new Error("boom");
};
const quarantine = (): string => path.join(guardDir(), "quarantine");

function files(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : [p];
  });
}

/** Files (and paths) under the state folder that hold the needle; the quarantine is skipped when asked. */
function holders(needle: string, opts: { skipQuarantine?: boolean } = {}): string[] {
  return files(ROOT).filter((f) => {
    if (opts.skipQuarantine && f.startsWith(quarantine() + path.sep)) return false;
    return path.relative(ROOT, f).includes(needle) || fs.readFileSync(f, "utf8").includes(needle);
  });
}

function assertNowhere(p: Plant, opts: { skipQuarantine?: boolean } = {}): void {
  assert.deepEqual(holders(p.needle, opts), [], `${p.name} reached a file under the state folder`);
}

function assertHeld(p: Plant): void {
  assertNowhere(p, { skipQuarantine: true });
  assert.ok(holders(p.needle).length > 0, `${p.name} is held in the quarantine`);
}

function assertRefused(e: unknown, p: Plant, store: string): true {
  assert.ok(e instanceof StoreRefused, `${p.name}: ${String(e)}`);
  assert.match(e.message, new RegExp(`write to ${store} refused`));
  assert.ok(!e.message.includes(p.needle), `${p.name}: the refusal quotes the credential`);
  return true;
}

afterEach(() => {
  setGuardForTests(guardWrite);
  fs.rmSync(guardDir(), { recursive: true, force: true });
});

function cli(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync("node", [CLI, ...args], { env: { ...process.env, AGENT_SWITCH_HOME: ROOT }, encoding: "utf8" });
}

// ---- person-facing writers: refuse ----------------------------------------

test("pools: a pool name with a credential is refused on create and rename; nothing is written", () => {
  createPool("daily");
  for (const p of PLANTS) {
    assert.throws(() => createPool(p.text), (e) => assertRefused(e, p, "pools"));
    assert.throws(() => renamePool("daily", `team ${p.text}`), (e) => assertRefused(e, p, "pools"));
    assertNowhere(p);
  }
  assert.deepEqual(readPools().map((x) => x.name), ["daily"]);

  setGuardForTests(null);
  assert.throws(() => createPool("weekly"), /guard-missing: the credential check is not working, so nothing was saved/);
  setGuardForTests(BROKEN);
  assert.throws(() => renamePool("daily", "weekly"), /guard-failed/);
  assert.deepEqual(readPools().map((x) => x.name), ["daily"], "a broken guard writes nothing");

  setGuardForTests(PASS_ALL);
  createPool(AWS.text);
  assert.ok(fs.readFileSync(POOLS_FILE, "utf8").includes(AWS.needle), "positive control: without the guard the name lands");
  fs.rmSync(POOLS_FILE, { force: true });
});

test("pools: the CLI refuses with the store and category, never the value", () => {
  for (const p of PLANTS) {
    const r = cli("pool", "create", p.text);
    assert.notEqual(r.status, 0, p.name);
    assert.match(r.stderr, /write to pools refused: secret-found/, p.name);
    assert.ok(!`${r.stdout}${r.stderr}`.includes(p.needle), `${p.name} printed`);
    assertNowhere(p);
  }
});

test("profile-dir: add, import and rename refuse a name with a credential before a folder exists", () => {
  for (const p of NAME_PLANTS) {
    for (const args of [["add", p.needle], ["import", p.needle], ["add", "--provider", "codex", p.needle]]) {
      const r = cli(...args);
      assert.notEqual(r.status, 0, `${args.join(" ")}`);
      assert.match(r.stderr, /write to profile-dir refused: secret-found/, `${args.join(" ")}`);
      assert.ok(!`${r.stdout}${r.stderr}`.includes(p.needle), `${p.name} printed by ${args[0]}`);
    }
    assertNowhere(p);
  }
  assert.ok(NAME_PLANTS.length >= 2, "name-shaped plants exist");

  const work = path.join(ROOT, "codex", "work", "config");
  fs.mkdirSync(work, { recursive: true });
  for (const p of NAME_PLANTS) {
    assert.throws(() => renameProfile("codex", "work", p.needle), (e) => assertRefused(e, p, "profile-dir"));
    assertNowhere(p);
  }
  const r = cli("rename", "--provider", "codex", "work", NAME_PLANTS[0]!.needle);
  assert.match(r.stderr, /write to profile-dir refused: secret-found/);
  assert.ok(!r.stderr.includes(NAME_PLANTS[0]!.needle));

  setGuardForTests(null);
  assert.throws(() => renameProfile("codex", "work", "home"), /guard-missing/);
  assert.ok(fs.existsSync(work), "a broken guard moves nothing");

  setGuardForTests(PASS_ALL);
  renameProfile("codex", "work", AWS.needle);
  assert.ok(fs.existsSync(path.join(ROOT, "codex", AWS.needle)), "positive control: without the guard the name becomes a folder");
  fs.rmSync(path.join(ROOT, "codex"), { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-05T12:00:00Z");
const raiseInput = (session: string): RaiseInput => ({
  account: "claude/work",
  session,
  reason: { window: "five_hour", fill: 95, resetsAt: new Date(T0 + 3_600_000).toISOString() },
  raisedBy: "as-cli",
  candidates: [{ target: "claude/home", provider: "claude", fill: 10, resetsAt: null, how: ["now"] }],
});

test("switch-requests: a decision's words with a credential are refused; the executor's output is redacted", () => {
  const dir = path.join(ROOT, "switch-requests");
  const s = new RequestStore(dir, () => T0);
  for (const [i, p] of PLANTS.entries()) {
    const { request } = s.raise(raiseInput(`claude/work/s-${i}`));
    assert.throws(() => s.decide(request.id, { kind: "decline", by: p.text }), (e) => assertRefused(e, p, "switch-requests"));
    assert.throws(() => s.decide(request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" }, `moved ${p.text}`), (e) =>
      assertRefused(e, p, "switch-requests"),
    );
    assert.throws(() => s.claimDecided(request.id, { kind: "approve", target: "claude/home", how: "now", by: p.text }), (e) => assertRefused(e, p, "switch-requests"));
    assert.equal(s.get(request.id)!.state, "open", "a refused decision writes nothing");
    s.decide(request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" });
    assert.ok(s.claim(request.id));
    const done = s.finish(request.id, { ok: false, detail: `error: ${p.text}`, resume: `retry ${p.text}` })!;
    assert.equal(done.state, "failed");
    assert.ok(!done.outcome!.detail.includes(p.needle));
    assertNowhere(p);
  }

  const { request } = s.raise(raiseInput("claude/work/broken"));
  setGuardForTests(null);
  assert.throws(() => s.decide(request.id, { kind: "decline", by: "as-gui" }), /guard-missing/);
  setGuardForTests(guardWrite);
  s.decide(request.id, { kind: "approve", target: "claude/home", how: "now", by: "as-gui" });
  s.claim(request.id);
  setGuardForTests(BROKEN);
  const finished = s.finish(request.id, { ok: false, detail: `error: ${AWS.text}` })!;
  assert.equal(finished.state, "failed", "the request still finishes");
  assert.equal(finished.outcome!.detail, "", "with no detail while the guard is broken");
  assertHeld(AWS);
  fs.rmSync(quarantine(), { recursive: true, force: true });

  setGuardForTests(PASS_ALL);
  const ctl = s.raise(raiseInput("claude/work/control")).request;
  s.decide(ctl.id, { kind: "decline", by: AWS.text });
  assert.ok(holders(AWS.needle).length > 0, "positive control: without the guard the words land");
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- automated writers: redact, or hold while the guard is broken ---------

type Automated = {
  store: string;
  /** Writes the planted text through the product's writer; false when it reported writing nothing. */
  write: (text: string) => boolean;
  cleanup: () => void;
};

const AUTOMATED: Automated[] = [
  {
    store: "notifications",
    write: (text) => appendNotification({ kind: "error", title: `limit fetch failed ${text}`, message: text }, undefined, undefined, false) !== null,
    cleanup: () => fs.rmSync(NOTIFICATIONS_FILE, { force: true }),
  },
  {
    store: "activity",
    write: (text) => appendActivity({ kind: "switch", target: null, action: "failed", reason: text, ok: false }) !== null,
    cleanup: () => fs.rmSync(ACTIVITY_FILE, { force: true }),
  },
  {
    store: "handoff-briefs",
    write: (text) => writeBrief(path.join(ROOT, "claude", "work", "config"), "sid-1", `# Handoff\n- Session summary: ${text}\n`) !== null,
    cleanup: () => fs.rmSync(path.join(ROOT, "claude"), { recursive: true, force: true }),
  },
];

for (const w of AUTOMATED) {
  test(`${w.store}: a planted credential is redacted, held while the guard is broken, and lands only without the guard`, () => {
    for (const p of PLANTS) {
      assert.equal(w.write(p.text), true, `${w.store} writes the redacted entry`);
      assertNowhere(p);
    }
    const hits = JSON.parse(fs.readFileSync(path.join(guardDir(), "hits.json"), "utf8"));
    assert.ok(hits[w.store]?.count >= 1, "the hits are counted");

    w.cleanup();
    const before = files(ROOT).filter((f) => !f.startsWith(guardDir()));
    for (const g of [null, BROKEN]) {
      setGuardForTests(g);
      assert.equal(w.write(AWS.text), false, "nothing is written while the guard is broken");
      assertHeld(AWS);
    }
    assert.deepEqual(files(ROOT).filter((f) => !f.startsWith(guardDir())), before, `${w.store}: a broken guard writes no store file`);
    fs.rmSync(quarantine(), { recursive: true, force: true });

    setGuardForTests(PASS_ALL);
    assert.equal(w.write(AWS.text), true);
    assert.ok(holders(AWS.needle).length > 0, "positive control: without the guard the credential lands");
    w.cleanup();
  });
}

test("notifications: the file is 0600, also when an older one was written with the default umask", { skip: process.platform === "win32" ? "POSIX perms" : false }, () => {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(NOTIFICATIONS_FILE, "[]", { mode: 0o644 });
  appendNotification({ kind: "info", title: "switched", message: "to work" });
  assert.equal(fs.statSync(NOTIFICATIONS_FILE).mode & 0o777, 0o600);
  fs.rmSync(NOTIFICATIONS_FILE, { force: true });
});

test("notifications: a cooldown key holding a legacy profile name with a credential is not stored, and still mutes its repeat", () => {
  for (const p of NAME_PLANTS) {
    const key = `limit:claude/${p.needle}`;
    const first = appendNotification({ kind: "warning", title: "limit reached", message: "a profile hit its limit", key }, 1000);
    assert.ok(first, `${p.name}: the first event is stored`);
    assertNowhere(p);
    assert.equal(
      appendNotification({ kind: "warning", title: "limit reached again", message: "still at its limit", key }, 2000),
      null,
      `${p.name}: the same key is still cooling down`,
    );
    assert.ok(
      appendNotification({ kind: "warning", title: "limit reached", message: "another profile", key: "limit:claude/home" }, 3000),
      "another key is not muted by it",
    );
    fs.rmSync(NOTIFICATIONS_FILE, { force: true });
  }
  setGuardForTests(PASS_ALL);
  appendNotification({ kind: "warning", title: "limit reached", message: "control", key: `limit:claude/${AWS.needle}` }, 1000);
  assert.ok(holders(AWS.needle).length > 0, "positive control: without the guard the key lands");
  fs.rmSync(NOTIFICATIONS_FILE, { force: true });
});

test("notify: the CLI path the app and hooks use stores the redacted text and prints no value", () => {
  for (const p of PLANTS) {
    const r = cli("notify", "--kind", "error", "--title", "limit fetch failed", "--message", p.text, "--json");
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!`${r.stdout}${r.stderr}`.includes(p.needle), `${p.name} printed`);
    assertNowhere(p);
  }
  fs.rmSync(NOTIFICATIONS_FILE, { force: true });
});

test("activity: an entry held while the guard was broken is appended once re-arming passes it", () => {
  setGuardForTests(BROKEN);
  assert.equal(appendActivity({ kind: "switch", target: "claude/work", action: "activated", reason: "user ran `agent-switch use`", ok: true }), null);
  assert.equal(appendActivity({ kind: "switch", target: null, action: "failed", reason: AWS.text, ok: false }), null);
  assert.ok(!fs.existsSync(ACTIVITY_FILE));
  setGuardForTests(guardWrite);
  const r = rearmGuard();
  assert.deepEqual(r, { working: true, replayed: 1, refused: 1, superseded: 0, kept: 0 });
  const lines = fs.readFileSync(ACTIVITY_FILE, "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]!).action, "activated");
  assertNowhere(AWS);
  fs.rmSync(ACTIVITY_FILE, { force: true });
});
