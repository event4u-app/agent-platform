#!/usr/bin/env node
// What one approvals-record write costs, phase by phase (roadmap
// road-to-an-approvals-record-in-budget-on-windows.md 1.1). Each phase is run
// RUNS times on its own, with the same calls the record write makes: the store
// guard over the line, the folder check, the file lock (acquire and release), the
// rotation check, the append. Then the whole write as the request path sees it
// (`appendApproval`), and, where records are written in batches, the batch flush
// per line. Prints a table; never asserts.
//
// Runs against a throw-away state folder (AGENT_SWITCH_HOME), never the person's own.
//
//   npm run build && node scripts/measure-approvals-record.mjs [--runs 300]

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const RUNS = argv.includes("--runs") ? Number(argv[argv.indexOf("--runs") + 1]) || 300 : 300;

const state = fs.mkdtempSync(path.join(os.tmpdir(), "nx-approvals-measure-"));
process.env.AGENT_SWITCH_HOME = state;

const dist = (f) => pathToFileURL(path.join(ROOT, "dist", f)).href;
const rec = await import(dist("approvals-record.js"));
const { refuseSecrets } = await import(dist("store-guard.js"));
const { withFileLockSync } = await import(dist("locks.js"));

const record = (i) => ({
  v: 2,
  kind: "requested",
  at: new Date().toISOString(),
  key: "claude/work/s1",
  agent: "claude",
  id: `r${i}`,
  tool: "Bash",
  commandHash: "0123456789abcdef",
  class: "write",
  verbs: ["delete"],
  target: { class: "project", source: "argument" },
  loss: null,
  lossState: "not-computed",
  undoable: "no",
  quote: null,
  doubt: [],
  reach: null,
  shadow: "ask",
  taint: "clean",
  classifyMs: 0.123,
});

const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];

function series(once, after) {
  const ms = [];
  for (let i = 0; i < RUNS; i++) {
    const t = process.hrtime.bigint();
    once(i);
    ms.push(Number(process.hrtime.bigint() - t) / 1e6);
    after?.(); // untimed
  }
  ms.sort((a, b) => a - b);
  return { p50: pct(ms, 0.5), p90: pct(ms, 0.9) };
}

const fmt = (x) => x.toFixed(3);
const rows = [];
const row = (name, s) => rows.push(`| ${name} | ${fmt(s.p50)} | ${fmt(s.p90)} |`);

try {
  const root = path.join(state, "phases");
  const file = rec.approvalsFile(root);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, "");
  // Warm-up: the guard's patterns, the file system's caches.
  for (let i = 0; i < 20; i++) rec.appendApproval(record(i), path.join(state, "warm"));
  rec.flushApprovals?.();

  row("store guard", series((i) => refuseSecrets(rec.APPROVALS_STORE, JSON.stringify(record(i)))));
  row("folder check (mkdir -p)", series(() => fs.mkdirSync(dir, { recursive: true, mode: 0o700 })));
  row("lock acquire + release", series(() => withFileLockSync(file, () => {})));
  row("rotation check (stat)", series(() => fs.statSync(file).size > rec.APPROVALS_MAX_BYTES));
  row("append one line", series((i) => fs.appendFileSync(file, JSON.stringify(record(i)) + "\n", { mode: 0o600 })));
  const totalRoot = path.join(state, "total");
  // Each sample's queued line is written untimed, so no sample carries a whole batch's flush.
  row("appendApproval (request path)", series((i) => rec.appendApproval(record(i), totalRoot), () => rec.flushApprovals?.()));
  if (typeof rec.flushApprovals === "function") {
    rec.flushApprovals();
    for (const batch of [1, 10]) {
      const s = series((i) => {
        for (let k = 0; k < batch; k++) rec.appendApproval(record(i * batch + k), totalRoot);
        rec.flushApprovals();
      });
      row(`appendApproval + flush, batch of ${batch}, per line`, { p50: s.p50 / batch, p90: s.p90 / batch });
    }
  }

  console.log(`### One approvals record write`);
  console.log();
  console.log(`platform ${process.platform} ${process.arch}, node ${process.version}, ${os.cpus()[0]?.model ?? "?"}, runs ${RUNS}`);
  console.log();
  console.log(`| phase | median ms | p90 ms |`);
  console.log(`|---|---|---|`);
  for (const r of rows) console.log(r);
} finally {
  rec.flushApprovals?.();
  fs.rmSync(state, { recursive: true, force: true });
}
