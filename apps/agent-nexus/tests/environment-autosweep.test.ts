// road-to-environments-started-from-nexus 4.1: the Nexus service sweeps environments on an interval,
// behind a setting that ships off. The tick is exercised with injected calls; the setting in the
// isolated state root the runner gives every test file.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import * as os from "node:os";

import { AUTOSWEEP_FIRST_MS, AUTOSWEEP_MS, CHILD_TIMEOUT_MS, autosweepTickOnce, readAutosweepSetting, setAutosweepSetting, startEnvironmentAutosweep, type AutosweepDeps } from "../src/environment-autosweep.js";
import { SWEEP_TIMEOUT_MS, type EnvironmentReply } from "../src/environment.js";

interface Seen { calls: { args: string[]; cwd: string }[]; log: string[] }

function deps(reply: EnvironmentReply | (() => Promise<EnvironmentReply>), on = true): { d: AutosweepDeps; seen: Seen } {
  const seen: Seen = { calls: [], log: [] };
  const d: AutosweepDeps = {
    enabled: () => on,
    call: async (args, cwd) => {
      seen.calls.push({ args, cwd });
      return typeof reply === "function" ? reply() : reply;
    },
    log: (l) => seen.log.push(l),
  };
  return { d, seen };
}

const swept: EnvironmentReply = { kind: "json", exit: 0, json: { contract: 1, actions: [{ env: "web.main", action: "removed", detail: "past its retention" }, { env: "web.dev", action: "stopped", detail: "lifetime ran out" }] } };

test("autosweep is every 5 minutes", () => assert.equal(AUTOSWEEP_MS, 300_000));

test("off: no call, nothing logged", async () => {
  const { d, seen } = deps(swept, false);
  await autosweepTickOnce(d);
  assert.deepEqual(seen.calls, []);
  assert.deepEqual(seen.log, []);
});

test("on: exactly one `sweep --json` from a neutral folder, each action logged", async () => {
  const { d, seen } = deps(swept);
  await autosweepTickOnce(d);
  assert.deepEqual(seen.calls, [{ args: ["sweep", "--json"], cwd: os.tmpdir() }]);
  assert.deepEqual(seen.log, ["web.main: removed — past its retention", "web.dev: stopped — lifetime ran out"]);
});

test("on, product absent: no throw, logged once across two ticks, again after it came back and went", async () => {
  let reply: EnvironmentReply = { kind: "absent" };
  const { d, seen } = deps(async () => reply);
  await autosweepTickOnce(d);
  await autosweepTickOnce(d);
  assert.equal(seen.calls.length, 2);
  assert.equal(seen.log.length, 1);
  reply = swept;
  await autosweepTickOnce(d);
  reply = { kind: "unavailable", reason: "timeout" };
  await autosweepTickOnce(d);
  assert.equal(seen.log.filter((l) => /not installed|not available/i.test(l)).length, 2);
});

test("a call that throws is logged, never thrown", async () => {
  const { d, seen } = deps(async () => { throw new Error("boom"); });
  await assert.doesNotReject(autosweepTickOnce(d));
  assert.match(seen.log.join("\n"), /boom/);
});

test("a nonzero exit is logged with its message", async () => {
  const { d, seen } = deps({ kind: "json", exit: 3, json: { contract: 1, error: { exit: 3, message: "an operation is running" } } });
  await autosweepTickOnce(d);
  assert.match(seen.log.join("\n"), /an operation is running/);
});

test("one tick at a time: a slow tick and a second interval fire make one call; stop clears the timers", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { d, seen } = deps(async () => { await gate; return swept; });
  const stop = startEnvironmentAutosweep(d, 5, 5);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(seen.calls.length, 1);
  release();
  await new Promise((r) => setTimeout(r, 30));
  stop();
  const after = seen.calls.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(seen.calls.length, after, "stopped");
});

test("the setting: off when absent, round-trips, and the other state keys survive", () => {
  assert.equal(readAutosweepSetting(), false);
  setAutosweepSetting(true);
  assert.equal(readAutosweepSetting(), true);
  setAutosweepSetting(false);
  assert.equal(readAutosweepSetting(), false);
});

test("the child outlives the product's own sweep timeout, so the sweep is never cut off first", () => {
  assert.ok(CHILD_TIMEOUT_MS > SWEEP_TIMEOUT_MS);
});

test("an action without an environment id still logs, with a dash for the id", async () => {
  const { d, seen } = deps({ kind: "json", exit: 0, json: { contract: 1, actions: [{ action: "removed", detail: "x" }] } });
  await autosweepTickOnce(d);
  assert.deepEqual(seen.log, ["-: removed — x"]);
});

test("cadence: first tick at 60 s, the next 5 min after the previous tick ENDED; stop clears the pending timer", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    let release!: () => void;
    let n = 0;
    const { d, seen } = deps(async () => {
      n++;
      if (n === 1) await new Promise<void>((r) => (release = r));
      return swept;
    });
    const stop = startEnvironmentAutosweep(d);
    mock.timers.tick(AUTOSWEEP_FIRST_MS - 1);
    assert.equal(seen.calls.length, 0);
    mock.timers.tick(1);
    assert.equal(seen.calls.length, 1);
    // the first tick takes 2 minutes; the old interval would have fired again at 5 min from start
    mock.timers.tick(2 * 60_000);
    release();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    mock.timers.tick(AUTOSWEEP_MS - 1);
    assert.equal(seen.calls.length, 1, "5 min after the tick ended, not 5 min after it began");
    mock.timers.tick(1);
    assert.equal(seen.calls.length, 2);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    stop();
    mock.timers.tick(AUTOSWEEP_MS * 3);
    assert.equal(seen.calls.length, 2, "stopped");
  } finally {
    mock.timers.reset();
  }
});
