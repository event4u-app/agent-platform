// One acquirer (or one unlock) of an agent seat lock, run in a worker thread by
// agent-seat-lock.test.ts. node:fs is wrapped (createRequire +
// syncBuiltinESMExports, as in the test file) so that before every fs call on
// the seat folder the worker reports the call and waits until the test lets it
// go on. That lets a test drive any interleaving of several acquirers through
// the real lock code. Not a test file itself.
import { parentPort, workerData } from "node:worker_threads";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";

interface ActorData {
  dir: string;
  pid: number;
  session: string;
  live: number[];
  flag: SharedArrayBuffer;
  mode?: "acquire" | "unlock";
}

const data = workerData as ActorData;
const ctrl = new Int32Array(data.flag);
const cjsFs = createRequire(import.meta.url)("node:fs") as Record<string, (...a: unknown[]) => unknown>;
const inDir = (p: unknown): p is string => typeof p === "string" && path.dirname(p) === data.dir;

for (const op of ["openSync", "readFileSync", "renameSync", "rmSync", "unlinkSync", "linkSync"]) {
  const orig = cjsFs[op]!;
  cjsFs[op] = (...a: unknown[]) => {
    if (inDir(a[0])) {
      parentPort!.postMessage({ type: "op", op, path: path.basename(a[0]), to: inDir(a[1]) ? path.basename(a[1]) : undefined });
      while (Atomics.load(ctrl, 0) === 0) Atomics.wait(ctrl, 0, 0);
      Atomics.store(ctrl, 0, 0);
    }
    return orig(...a);
  };
}
syncBuiltinESMExports();

const { acquireAgentSeatLock, clearStaleAgentSeatLock } = await import("../src/agent-seat-lock.js");
const deps = { alive: (pid: number) => data.live.includes(pid) };
const result =
  data.mode === "unlock"
    ? clearStaleAgentSeatLock(data.dir, deps)
    : acquireAgentSeatLock(data.dir, { pid: data.pid, session: data.session, now: new Date("2026-12-08T10:00:00.000Z") }, deps);
parentPort!.postMessage({ type: "done", result });
