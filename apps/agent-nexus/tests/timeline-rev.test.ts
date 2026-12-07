import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { cmdTimeline } from "../src/commands/bridge.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.resolve(HERE, "../../tests/fixtures/timeline");
const mod = new URL("../src/commands/bridge.js", import.meta.url).href;
const ID = "9f640d3b-0a51-47b5-944c-934d3148a098";

/** A home with one Claude account holding the fixture transcript. */
function claudeHome(): { home: string; transcript: string } {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-rev-")));
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-work-fx"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  const transcript = path.join(cfg, "projects", "-work-fx", `${ID}.jsonl`);
  fs.copyFileSync(path.join(FIX, "claude-2.1.316.jsonl"), transcript);
  return { home, transcript };
}

/**
 * Runs `timeline --json` once per step in one fresh process and counts how often
 * each step opens the transcript. `ifRev` passes the newest rev printed so far;
 * `appendBefore` is added to the transcript before the step.
 */
function runSteps(home: string, transcript: string, steps: { ifRev: boolean; appendBefore?: string }[]) {
  const code = `
    import { createRequire, syncBuiltinESMExports } from "node:module";
    const fs = createRequire(import.meta.url)("node:fs");
    const file = ${JSON.stringify(transcript)};
    let opens = 0;
    const same = (p) => typeof p === "string" && (p === file || fs.realpathSync.native(p) === file);
    for (const name of ["readFileSync", "openSync", "createReadStream"]) {
      const real = fs[name];
      fs[name] = function (p, ...rest) { try { if (same(p)) opens++; } catch {} return real.call(this, p, ...rest); };
    }
    syncBuiltinESMExports();
    const { cmdTimeline } = await import(${JSON.stringify(mod)});
    const out = [];
    const log = console.log;
    let rev = null;
    for (const step of ${JSON.stringify(steps)}) {
      if (step.appendBefore) fs.appendFileSync(file, step.appendBefore);
      opens = 0;
      let printed = "";
      console.log = (s) => void (printed += s);
      await cmdTimeline(${JSON.stringify(ID)}, step.ifRev ? { json: true, "if-rev": rev } : { json: true });
      console.log = log;
      const o = JSON.parse(printed);
      if (o.rev) rev = o.rev;
      out.push({ opens, unchanged: o.unchanged === true, rev: o.rev ?? null, events: Array.isArray(o.events) ? o.events.length : null });
    }
    process.stdout.write(JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout) as { opens: number; unchanged: boolean; rev: string | null; events: number | null }[];
}

test("timeline --json --if-rev: an untouched transcript is answered unchanged without opening it; a one-byte append reads it", () => {
  const { home, transcript } = claudeHome();
  const [first, again, grown] = runSteps(home, transcript, [{ ifRev: false }, { ifRev: true }, { ifRev: true, appendBefore: "\n" }]);
  assert.ok(first.rev && first.opens > 0 && first.events! > 0, "the first read reads the file and names its rev");
  assert.deepEqual([again.unchanged, again.opens, again.events], [true, 0, null], "the second read of the untouched file opens it zero times");
  assert.equal(again.rev, first.rev);
  assert.ok(!grown.unchanged && grown.opens > 0 && grown.events! > 0, "a one-byte append is read");
  assert.notEqual(grown.rev, first.rev, "and moves the rev");
});

test("timeline --if-rev: a rev that does not match reads as before", () => {
  const { home, transcript } = claudeHome();
  const code = `const { cmdTimeline } = await import(${JSON.stringify(mod)}); await cmdTimeline(${JSON.stringify(ID)}, { json: true, "if-rev": "1-1" });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.ok(!o.unchanged && o.events.length > 0 && typeof o.rev === "string" && o.rev !== "1-1");
  assert.ok(fs.existsSync(transcript));
});

/** A scripted `codex app-server` per spawn, counting the processes started and the thread/read calls. */
function codexServers() {
  const thread = JSON.parse(fs.readFileSync(path.join(FIX, "codex-thread-0.166.0.json"), "utf8"));
  const n = { spawned: 0, threadReads: 0 };
  const spawn = (() => {
    n.spawned++;
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    Object.assign(child, { stdin, stdout, stderr: new PassThrough() });
    let buf = "";
    stdin.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (m.method === "thread/read") n.threadReads++;
        if (m.id !== undefined) stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.method === "thread/read" ? thread : {} }) + "\n");
      }
    });
    stdin.on("finish", () => child.emit("exit", 0));
    return child;
  }) as unknown as NonNullable<Parameters<typeof cmdTimeline>[2]>["spawn"];
  return { n, spawn };
}

/** One Codex session in this test process's own state folder (tests/isolate-state.ts). */
function codexSession(): { id: string; rollout: string } {
  const id = "019a77aa-0000-4000-8000-00000000c0de";
  const cfg = path.join(process.env.AGENT_SWITCH_HOME!, "codex", "work", "config");
  const dir = path.join(cfg, "sessions", "2026", "12", "07");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(cfg, "auth.json"), "{}");
  const rollout = path.join(dir, `rollout-2026-12-07T00-00-00-${id}.jsonl`);
  fs.writeFileSync(rollout, JSON.stringify({ type: "session_meta", cwd: "/work" }) + "\n");
  return { id, rollout };
}

/** The window's timeline poll (gui useTimeline: every 4 s) over one minute. */
const POLLS_PER_MINUTE = 60_000 / 4_000;

async function quiet<T>(f: () => Promise<T>): Promise<string> {
  const log = console.log;
  let printed = "";
  console.log = (s: string) => void (printed += s);
  try {
    await f();
  } finally {
    console.log = log;
  }
  return printed;
}

test("codex: one idle minute of a session view, read without a rev, starts a process and asks thread/read on every poll", async () => {
  const { id } = codexSession();
  const s = codexServers();
  await quiet(() => cmdTimeline(id, { json: true }, { spawn: s.spawn }));
  s.n.spawned = s.n.threadReads = 0;
  for (let i = 0; i < POLLS_PER_MINUTE; i++) await quiet(() => cmdTimeline(id, { json: true }, { spawn: s.spawn }));
  assert.deepEqual(s.n, { spawned: 15, threadReads: 15 });
});

test("codex --if-rev: the rev comes from the rollout file; an idle minute starts zero processes, a change starts one", async () => {
  const { id, rollout } = codexSession();
  const s = codexServers();
  const first = JSON.parse(await quiet(() => cmdTimeline(id, { json: true }, { spawn: s.spawn })));
  assert.equal(typeof first.rev, "string");
  assert.ok(first.events.length > 0);
  s.n.spawned = s.n.threadReads = 0;
  for (let i = 0; i < POLLS_PER_MINUTE; i++) {
    const o = JSON.parse(await quiet(() => cmdTimeline(id, { json: true, "if-rev": first.rev }, { spawn: s.spawn })));
    assert.equal(o.unchanged, true);
  }
  assert.deepEqual(s.n, { spawned: 0, threadReads: 0 });
  fs.appendFileSync(rollout, JSON.stringify({ type: "event_msg" }) + "\n");
  const grown = JSON.parse(await quiet(() => cmdTimeline(id, { json: true, "if-rev": first.rev }, { spawn: s.spawn })));
  assert.ok(!grown.unchanged && grown.rev !== first.rev);
  assert.deepEqual(s.n, { spawned: 1, threadReads: 1 });
});
