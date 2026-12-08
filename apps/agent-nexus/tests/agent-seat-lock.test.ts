// One driver per agent seat (road-to-a-browser-the-agent-enters-by-its-own-door
// 3.3, threat T6): a lock file in the profile folder, published complete by a
// hard link. Every test uses a throw-away folder; whether a pid lives is injected.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const { acquireAgentSeatLock, releaseAgentSeatLock, readAgentSeatLock, withAgentSeatLock, agentSeatLockMessage, holdsAgentSeatLock, clearStaleAgentSeatLock, agentSeatLockLeftovers } = await import("../src/agent-seat-lock.js");
const { AGENT_LOCK_FILE } = await import("../src/agent-seat.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "asw-aseat-lock-"));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const d = path.join(root, `p${++n}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const NOW = new Date("2026-12-08T10:00:00.000Z");
const alive = (live: number[]) => ({ alive: (pid: number) => live.includes(pid) });
const leftovers = (dir: string) => fs.readdirSync(dir).filter((x) => x !== AGENT_LOCK_FILE);
const STALE = { pid: 11, session: "dead", startedAt: "2026-12-08T08:00:00.000Z", nonce: "1111111111111111" };

test("two starts: the second is told who holds the seat", () => {
  const dir = fresh();
  const first = acquireAgentSeatLock(dir, { pid: 101, session: "s-one", now: NOW }, alive([101, 202]));
  assert.equal(first.ok, true);
  const second = acquireAgentSeatLock(dir, { pid: 202, session: "s-two", now: NOW }, alive([101, 202]));
  assert.equal(second.ok, false);
  assert.ok(!second.ok && second.reason === "held");
  assert.ok(first.ok && /^[0-9a-f]{16}$/.test(first.lock.nonce), "each lock carries a random nonce");
  if (!second.ok && second.reason === "held" && first.ok) {
    assert.deepEqual(second.holder, first.lock);
    assert.match(agentSeatLockMessage(second, "claude/work", "work"), /pid 101.*s-one/);
  }
  const raw = JSON.parse(fs.readFileSync(path.join(dir, AGENT_LOCK_FILE), "utf8"));
  assert.deepEqual(raw, first.ok ? first.lock : null);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, AGENT_LOCK_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(leftovers(dir), [], "no temp file is left");
});

// --- review #3, round 3: the lock is never visible half-written --------------------
const { createRequire, syncBuiltinESMExports } = await import("node:module");
const cjsFs = createRequire(import.meta.url)("node:fs") as typeof fs;
type FsName = "openSync" | "writeSync" | "closeSync" | "linkSync" | "unlinkSync" | "renameSync" | "rmSync" | "readFileSync";

function patchFs(over: Partial<Record<FsName, (orig: (...a: unknown[]) => unknown, ...a: unknown[]) => unknown>>): () => void {
  const saved: Record<string, unknown> = {};
  for (const [k, wrap] of Object.entries(over)) {
    const orig = (cjsFs as unknown as Record<string, (...a: unknown[]) => unknown>)[k]!;
    saved[k] = orig;
    (cjsFs as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => wrap!(orig, ...a);
  }
  syncBuiltinESMExports();
  return () => {
    Object.assign(cjsFs, saved);
    syncBuiltinESMExports();
  };
}

test("no reader ever sees a partial lock: before and after every fs call of a start it is absent or complete (review #3, round 3, item 1)", () => {
  const dir = fresh();
  const seen: string[] = [];
  const look = (when: string) => {
    const s = readAgentSeatLock(dir, alive([31]));
    if (s.state !== "free" && s.state !== "held") seen.push(`${when}: ${s.state}`);
  };
  const around = (name: string) => (orig: (...a: unknown[]) => unknown, ...a: unknown[]) => {
    look(`before ${name}`);
    const out = orig(...a);
    look(`after ${name}`);
    return out;
  };
  const restore = patchFs({ openSync: around("open"), writeSync: around("write"), closeSync: around("close"), linkSync: around("link"), unlinkSync: around("unlink"), rmSync: around("rm") });
  let r;
  try {
    r = acquireAgentSeatLock(dir, { pid: 31, session: "s", now: NOW }, alive([31]));
  } finally {
    restore();
  }
  assert.equal(r.ok, true);
  assert.deepEqual(seen, []);
});

test("a lock whose pid is dead is stale and NOT taken over by a start: it fails closed and names the holder and the fix (item 2)", () => {
  const dir = fresh();
  const file = path.join(dir, AGENT_LOCK_FILE);
  const raw = JSON.stringify(STALE);
  fs.writeFileSync(file, raw);
  assert.equal(readAgentSeatLock(dir, alive([])).state, "stale");
  const r = acquireAgentSeatLock(dir, { pid: 303, session: "new", now: NOW }, alive([303]));
  assert.ok(!r.ok && r.reason === "stale" && r.holder.pid === 11, JSON.stringify(r));
  assert.equal(fs.readFileSync(file, "utf8"), raw, "the stale lock is left as it is");
  assert.deepEqual(leftovers(dir), []);
  assert.match(agentSeatLockMessage(r as Exclude<typeof r, { ok: true }>, "claude/work", "work"), /pid 11.*no longer runs.*agent-nexus browser agent-seat unlock work/);
});

test("release by another pid or another nonce is refused; the holder's release frees the seat", () => {
  const dir = fresh();
  const got = acquireAgentSeatLock(dir, { pid: 101, session: "s", now: NOW }, alive([101, 202]));
  assert.ok(got.ok);
  if (!got.ok) return;
  assert.equal(releaseAgentSeatLock(dir, { ...got.lock, pid: 202 }).ok, false);
  assert.equal(releaseAgentSeatLock(dir, { ...got.lock, nonce: "0000000000000000" }).ok, false, "same pid, other acquisition");
  assert.ok(fs.existsSync(path.join(dir, AGENT_LOCK_FILE)), "a refused release leaves the lock");
  assert.equal(holdsAgentSeatLock(dir, got.lock), true);
  assert.deepEqual(releaseAgentSeatLock(dir, got.lock), { ok: true, released: true });
  assert.equal(fs.existsSync(path.join(dir, AGENT_LOCK_FILE)), false);
  assert.equal(holdsAgentSeatLock(dir, got.lock), false);
  assert.deepEqual(releaseAgentSeatLock(dir, got.lock), { ok: true, released: false });
});

test("a lock written without a nonce is held by nobody's check", () => {
  const dir = fresh();
  fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), JSON.stringify({ pid: 101, session: "s", startedAt: "x" }));
  assert.equal(readAgentSeatLock(dir, alive([101])).state, "held");
  assert.equal(holdsAgentSeatLock(dir, { pid: 101, session: "s", startedAt: "x", nonce: "" }), false);
});

test("a malformed lock is held, fail closed, with a fix line", () => {
  const dir = fresh();
  fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), "not json");
  assert.equal(readAgentSeatLock(dir, alive([])).state, "malformed");
  const r = acquireAgentSeatLock(dir, { pid: 1, session: "s", now: NOW }, alive([1]));
  assert.ok(!r.ok && r.reason === "malformed");
  assert.match(agentSeatLockMessage(r as Exclude<typeof r, { ok: true }>, "claude/work", "work"), /agent-seat unlock work/);
  assert.equal(fs.readFileSync(path.join(dir, AGENT_LOCK_FILE), "utf8"), "not json", "never overwritten");
});

test("withAgentSeatLock releases after the work, also when it throws", async () => {
  const dir = fresh();
  const out = await withAgentSeatLock(dir, { pid: 7, session: "w", now: NOW }, () => fs.existsSync(path.join(dir, AGENT_LOCK_FILE)), alive([7]));
  assert.deepEqual(out, { ok: true, value: true });
  assert.equal(fs.existsSync(path.join(dir, AGENT_LOCK_FILE)), false);
  await assert.rejects(withAgentSeatLock(dir, { pid: 7, session: "w", now: NOW }, () => { throw new Error("boom"); }, alive([7])), /boom/);
  assert.equal(fs.existsSync(path.join(dir, AGENT_LOCK_FILE)), false);
  acquireAgentSeatLock(dir, { pid: 8, session: "x", now: NOW }, alive([7, 8]));
  const held = await withAgentSeatLock(dir, { pid: 7, session: "w", now: NOW }, () => "ran", alive([7, 8]));
  assert.equal(held.ok, false, "a held seat never runs the work");
});

// --- unlock: a person clears a dead or unreadable lock, never a live one ---------------

test("unlock clears a dead holder's lock and an unreadable one; a start then takes the seat", () => {
  const dir = fresh();
  const file = path.join(dir, AGENT_LOCK_FILE);
  fs.writeFileSync(file, JSON.stringify(STALE));
  const r = clearStaleAgentSeatLock(dir, alive([]));
  assert.ok(r.ok && r.cleared && r.was?.pid === 11, JSON.stringify(r));
  assert.deepEqual(fs.readdirSync(dir), [], "no lock and no tombstone left");
  fs.writeFileSync(file, "not json");
  const m = clearStaleAgentSeatLock(dir, alive([]));
  assert.ok(m.ok && m.cleared && m.was === null, JSON.stringify(m));
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(clearStaleAgentSeatLock(dir, alive([])), { ok: true, cleared: false });
  assert.equal(acquireAgentSeatLock(dir, { pid: 5, session: "s", now: NOW }, alive([5])).ok, true);
});

test("unlock refuses a live holder's lock and leaves it", () => {
  const dir = fresh();
  const got = acquireAgentSeatLock(dir, { pid: 51, session: "s", now: NOW }, alive([51]));
  assert.ok(got.ok);
  const before = fs.readFileSync(path.join(dir, AGENT_LOCK_FILE), "utf8");
  const r = clearStaleAgentSeatLock(dir, alive([51]));
  assert.ok(!r.ok && r.reason === "held" && r.holder.pid === 51, JSON.stringify(r));
  assert.equal(fs.readFileSync(path.join(dir, AGENT_LOCK_FILE), "utf8"), before);
  assert.deepEqual(leftovers(dir), []);
});

test("unlock puts back a lock published between its look and its clear (tombstone), and reports it held", () => {
  const dir = fresh();
  const file = path.join(dir, AGENT_LOCK_FILE);
  fs.writeFileSync(file, JSON.stringify(STALE));
  const live = alive([61]);
  let newer: { pid: number } | null = null;
  // Right before unlock moves the lock aside, a second clear has already gone
  // and a start published its own lock.
  const restore = patchFs({
    renameSync: (orig, ...a) => {
      if (a[0] === file && newer === null) {
        cjsFs.unlinkSync(file);
        const got = acquireAgentSeatLock(dir, { pid: 61, session: "fresh", now: NOW }, live);
        assert.ok(got.ok);
        newer = got.lock;
      }
      return orig(...a);
    },
  });
  let r;
  try {
    r = clearStaleAgentSeatLock(dir, live);
  } finally {
    restore();
  }
  assert.ok(r && !r.ok && r.reason === "held" && r.holder.pid === 61, JSON.stringify(r));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), newer, "the newer lock is back in place");
  assert.equal(holdsAgentSeatLock(dir, newer as never), true);
  assert.deepEqual(leftovers(dir), [], "no tombstone left");
});

test("agentSeatLockLeftovers lists temp files and tombstones only", () => {
  const dir = fresh();
  fs.writeFileSync(path.join(dir, AGENT_LOCK_FILE), "{}");
  fs.writeFileSync(path.join(dir, `${AGENT_LOCK_FILE}.123.abcdef.tmp`), "");
  fs.writeFileSync(path.join(dir, `${AGENT_LOCK_FILE}.abcdef.tomb`), "");
  fs.writeFileSync(path.join(dir, "agent-seat.json"), "{}");
  assert.deepEqual(agentSeatLockLeftovers(dir).map((p) => path.basename(p)).sort(), [`${AGENT_LOCK_FILE}.123.abcdef.tmp`, `${AGENT_LOCK_FILE}.abcdef.tomb`]);
});

// --- interleavings through the real code -------------------------------------------
// Each actor runs in a worker (tests/agent-seat-lock-actor.ts) that stops before
// every fs call on the seat folder until the test lets it go on.
const { Worker } = await import("node:worker_threads");

type ActorResult = { ok: boolean; lock?: { pid: number }; reason?: string; holder?: { pid: number }; cleared?: boolean };

class Actor {
  private stopped = false;
  result: ActorResult | null = null;
  private failure: unknown = null;
  private readonly flag = new Int32Array(new SharedArrayBuffer(4));
  private readonly worker: InstanceType<typeof Worker>;
  private wake: (() => void) | null = null;

  constructor(dir: string, readonly pid: number, live: number[], mode: "acquire" | "unlock") {
    this.worker = new Worker(new URL("./agent-seat-lock-actor.js", import.meta.url), {
      workerData: { dir, pid, session: `s${pid}`, live, flag: this.flag.buffer, mode },
      execArgv: [],
    });
    this.worker.on("message", (m: { type: string; result?: ActorResult }) => {
      if (m.type === "op") this.stopped = true;
      else this.result = m.result!;
      this.signal();
    });
    this.worker.on("error", (e) => {
      this.failure = e;
      this.signal();
    });
  }

  private signal(): void {
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  private settled(): Promise<void> {
    if (this.stopped || this.result || this.failure) return Promise.resolve();
    return new Promise((r) => (this.wake = r));
  }

  /** Let it make the fs call it stopped at, and wait for its next stop (or its end). */
  async step(): Promise<void> {
    await this.settled();
    if (this.failure) throw this.failure;
    if (this.result) return;
    this.stopped = false;
    Atomics.store(this.flag, 0, 1);
    Atomics.notify(this.flag, 0);
    await this.settled();
    if (this.failure) throw this.failure;
  }

  async finish(): Promise<ActorResult> {
    while (!this.result) await this.step();
    await this.worker.terminate();
    return this.result;
  }
}

async function interleave(actors: Actor[], rand: () => number): Promise<Map<Actor, ActorResult>> {
  const out = new Map<Actor, ActorResult>();
  let open = [...actors];
  while (open.length > 0) {
    const next = open[Math.floor(rand() * open.length)]!;
    await next.step();
    if (next.result) {
      out.set(next, await next.finish());
      open = open.filter((x) => x !== next);
    }
  }
  return out;
}

const seeded = (s: number) => () => ((s = (s * 1103515245 + 12345) % 2 ** 31), s / 2 ** 31);

test("random interleavings of three starts on a free seat: exactly one holds it, nothing is left over", async () => {
  const rand = seeded(20261208);
  for (let round = 0; round < 16; round++) {
    const dir = fresh();
    const live = [21, 22, 23];
    const actors = live.map((pid) => new Actor(dir, pid, live, "acquire"));
    const results = [...(await interleave(actors, rand)).values()];
    const winners = results.filter((r) => r.ok);
    assert.equal(winners.length, 1, `round ${round}: ${JSON.stringify(results)}`);
    assert.ok(results.filter((r) => !r.ok).every((r) => r.reason === "held" && r.holder?.pid === winners[0]!.lock!.pid), `round ${round}: ${JSON.stringify(results)}`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, AGENT_LOCK_FILE), "utf8")).pid, winners[0]!.lock!.pid);
    assert.deepEqual(leftovers(dir), [], `round ${round}`);
  }
});

test("random interleavings of one unlock and two starts over a stale lock: at most one start holds the seat, and the lock names it", async () => {
  const rand = seeded(7);
  for (let round = 0; round < 16; round++) {
    const dir = fresh();
    const file = path.join(dir, AGENT_LOCK_FILE);
    fs.writeFileSync(file, JSON.stringify(STALE));
    const live = [21, 22, 23];
    const starts = [new Actor(dir, 21, live, "acquire"), new Actor(dir, 22, live, "acquire")];
    const unlock = new Actor(dir, 23, live, "unlock");
    const results = await interleave([...starts, unlock], rand);
    const winners = starts.map((a) => results.get(a)!).filter((r) => r.ok);
    assert.ok(winners.length <= 1, `round ${round}: ${JSON.stringify([...results.values()])}`);
    if (winners.length === 1) assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pid, winners[0]!.lock!.pid, `round ${round}`);
    else if (fs.existsSync(file)) assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).pid, STALE.pid, `round ${round}: no start holds it, so only the stale lock can be there`);
    assert.deepEqual(fs.readdirSync(dir).filter((x) => x !== AGENT_LOCK_FILE), [], `round ${round}: nothing left over`);
  }
});
