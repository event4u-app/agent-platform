// road-to-an-approvals-record-in-budget-on-windows 1.1: where the time of one
// approval line goes, part by part, printed on every runner (Windows included)
// as a test diagnostic. It prints and never asserts: the bound stays in
// approvals-record.test.ts "latency: …".
import { test } from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { appendApproval, APPROVALS_STORE, approvalsFile, flushApprovals } from "../src/approvals-record.js";
import { withFileLockSync } from "../src/locks.js";
import { refuseSecrets } from "../src/store-guard.js";

const N = 200;

function perCall(fn: (i: number) => void): number {
  for (let i = 0; i < 20; i++) fn(i); // warm up
  const start = performance.now();
  for (let i = 0; i < N; i++) fn(i);
  return (performance.now() - start) / N;
}

test("timing split of one approval line (prints only, never asserts)", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approvals-timing-"));
  try {
    const file = path.join(dir, "approvals", "approvals.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = JSON.stringify({ v: 2, kind: "requested", at: new Date().toISOString(), key: "k", agent: "claude", id: "r", classifyMs: 0.1 }) + "\n";
    const parts = {
      guard: perCall(() => refuseSecrets(APPROVALS_STORE, line)),
      lock: perCall(() => withFileLockSync(file, () => {})),
      stat: perCall(() => {
        try {
          fs.statSync(file);
        } catch {
          // no file yet
        }
      }),
      append: perCall(() => fs.appendFileSync(file, line, { mode: 0o600 })),
      lockedLine: perCall(() =>
        withFileLockSync(file, () => {
          fs.statSync(file);
          fs.appendFileSync(file, line, { mode: 0o600 });
        }),
      ),
      // What a request pays today: the guard and a queued line; the write runs after the tick.
      requestPath: perCall((i) => appendApproval({ v: 2, kind: "requested", at: "2026-12-07T00:00:00.000Z", key: "k", agent: "claude", id: `r${i}` } as never, dir)),
    };
    const fmt = (ms: number) => `${ms.toFixed(3)} ms`;
    t.diagnostic(`approvals timing on ${process.platform} (node ${process.version}), per call over ${N}: ` + Object.entries(parts).map(([k, v]) => `${k} ${fmt(v)}`).join(", "));
    flushApprovals();
    t.diagnostic(`record file ${path.basename(approvalsFile(dir))}: ${fs.existsSync(approvalsFile(dir)) ? fs.statSync(approvalsFile(dir)).size : 0} bytes`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
