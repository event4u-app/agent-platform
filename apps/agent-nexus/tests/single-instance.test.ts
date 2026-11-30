// The single-instance lock holds when many services try for it at once: both
// products share one state folder, so two winners would mean two writers.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const DAEMON = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "daemon.js")).href;

/** Each contender waits for the go file, tries once, reports, then stays alive
 *  until told to leave, so its pid keeps counting as a live owner. */
const CONTENDER = `
const [daemon, dir] = process.argv.slice(1);
const fs = await import("node:fs");
const { acquireSingleInstance } = await import(daemon);
process.stdout.write("ready\\n");
while (!fs.existsSync(dir + "/go")) {}
process.stdout.write("won=" + acquireSingleInstance(process.pid, dir + "/daemon.pid") + "\\n");
setInterval(() => fs.existsSync(dir + "/stop") && process.exit(0), 20);
`;

async function race(contenders: number, stale: boolean): Promise<number> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "race-"));
  // A pidfile left by a process that is gone must be taken over by exactly one.
  if (stale) fs.writeFileSync(path.join(dir, "daemon.pid"), "999999999\n");
  const state = { ready: 0, answers: [] as string[] };
  const children = Array.from({ length: contenders }, () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", CONTENDER, DAEMON, dir], {
      env: { ...process.env, AGENT_SWITCH_HOME: dir },
      stdio: ["ignore", "pipe", "inherit"],
    });
    child.stdout.on("data", (d) => {
      for (const line of String(d).split("\n")) {
        if (line === "ready") state.ready++;
        if (line.startsWith("won=")) state.answers.push(line.slice(4));
      }
    });
    return child;
  });
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 1500 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(done(), `contenders stalled: ${state.ready} ready, ${state.answers.length} answered`);
  };
  try {
    await until(() => state.ready === contenders);
    fs.writeFileSync(path.join(dir, "go"), "");
    await until(() => state.answers.length === contenders);
    return state.answers.filter((a) => a === "true").length;
  } finally {
    fs.writeFileSync(path.join(dir, "stop"), "");
    children.forEach((c) => c.kill("SIGKILL"));
  }
}

for (const stale of [false, true]) {
  test(`one winner among simultaneous contenders${stale ? " over a stale pidfile" : ""}`, { timeout: 120_000 }, async () => {
    for (let round = 0; round < 10; round++) {
      assert.equal(await race(8, stale), 1, `round ${round}`);
    }
  });
}
