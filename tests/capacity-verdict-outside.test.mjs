// A product that does not import Agent Nexus finds the machine verdict from the
// contract's data alone (road-to-a-spawn-the-machine-can-carry 1.5). The resolver
// below is written from `docs/contracts/machine-capacity.md` § Readers outside
// Nexus, never from Nexus's code; the drift cases pin that data to Nexus's source.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8").replace(/\r\n/g, "\n");

function contractData() {
  const doc = read("docs/contracts/machine-capacity.md");
  const at = doc.indexOf("## Readers outside Nexus");
  assert.ok(at >= 0, "the contract has a section 'Readers outside Nexus'");
  const m = /```json capacity-resolution\n([\s\S]*?)\n```/.exec(doc.slice(at));
  assert.ok(m, "the section carries a ```json capacity-resolution block");
  return JSON.parse(m[1]);
}

/** The state root, from the contract's ordered list: the first env var that is set, else home + dir. */
function resolveRoot(data, env, home) {
  for (const step of data.root) {
    if (step.env && env[step.env] !== undefined) return env[step.env];
    if (step.home) return path.join(home, ...step.home.split("/"));
  }
  return null;
}

/** What an outside product reads: the verdict when the file is whole and fresh, else `unknown`. */
function readVerdict(data, env, home, now) {
  const file = path.join(resolveRoot(data, env, home), ...data.file.split("/"));
  let rec;
  try { rec = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return { verdict: "unknown", reason: "no-reading" }; }
  if (!whole(rec)) return { verdict: "unknown", reason: "no-reading" };
  if (now - rec.sampledAt > data.staleAfterMs) return { verdict: "unknown", reason: "stale" };
  return { verdict: rec.verdict, reason: rec.reason };
}

/** The contract's Validity rule: a record counts only when every field is present and of its kind. */
const KINDS = ["go", "hold", "unknown"];
function whole(rec) {
  if (!rec || typeof rec !== "object" || rec.version !== 1) return false;
  if (!KINDS.includes(rec.verdict) || typeof rec.reason !== "string" || typeof rec.sampledAt !== "number") return false;
  if (!["interactive", "verify", "batch", "background"].includes(rec.tier)) return false;
  if (!rec.writer || typeof rec.writer.pid !== "number" || typeof rec.writer.product !== "string") return false;
  if (typeof rec.hold !== "boolean" || typeof rec.wouldHold !== "boolean") return false;
  if (!rec.sample || typeof rec.sample !== "object") return false;
  for (const k of ["host", "memory", "cgroup", "psi", "macPressure", "load", "cpu"]) if (!(k in rec.sample)) return false;
  if (!rec.candidates || !["r10", "r15", "r20"].every((c) => KINDS.includes(rec.candidates[c]))) return false;
  return ["r10", "r15", "r20"].includes(rec.active);
}

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-outside-"));
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function writeVerdict(root, rec) {
  fs.mkdirSync(path.join(root, "capacity"), { recursive: true });
  fs.writeFileSync(path.join(root, "capacity", "verdict.json"), JSON.stringify(rec));
}

const NOW = 1_800_000_000_000;
const sample = { host: "darwin", memory: null, cgroup: null, psi: null, macPressure: null, load: null, cpu: null };
/** A whole record: every field of the contract's Fields table. */
const record = (over = {}) => ({
  version: 1, verdict: "hold", reason: "memory-low", sampledAt: NOW - 1000, tier: "batch",
  writer: { pid: 1, product: "agent-nexus" }, hold: true, wouldHold: true, sample,
  candidates: { r10: "go", r15: "hold", r20: "hold" }, active: "r15", ...over,
});

test("the contract states the resolution order as data", () => {
  const data = contractData();
  assert.deepEqual(data.root, [{ env: "AGENT_SWITCH_HOME" }, { home: ".agent-switch" }]);
  assert.equal(data.file, "capacity/verdict.json");
  assert.equal(data.staleAfterMs, 10000);
  assert.equal(data.absent, "unknown");
  assert.equal(data.stale, "unknown");
});

test("the data matches what Nexus writes (drift guard)", () => {
  const data = contractData();
  const profiles = read("apps/agent-nexus/src/profiles.ts");
  assert.match(profiles, /export const ROOT = process\.env\.AGENT_SWITCH_HOME \?\? path\.join\(HOME, "\.agent-switch"\);/);
  // The readers live in packages/capacity (3.9); Nexus's verdict-file.ts only re-exports that copy.
  assert.match(read("apps/agent-nexus/src/capacity/verdict-file.ts"), /^export \* from "\.\.\/vendor\/capacity\/verdict-file\.js";$/m);
  const file = read("packages/capacity/src/verdict-file.ts");
  // The package resolves the root the way Nexus's ROOT does: the same env var, the same folder under the same home.
  assert.match(file, /export const capacityRoot = \(env: [^)]*, home: string\): string => env\.AGENT_SWITCH_HOME \?\? path\.join\(home, "\.agent-switch"\);/);
  assert.match(file, /export const CAPACITY_ROOT = capacityRoot\(process\.env, os\.homedir\(\)\);/);
  assert.match(profiles, /export const HOME = os\.homedir\(\);/);
  assert.match(file, /export const verdictFilePath = \(root: string = CAPACITY_ROOT\): string => path\.join\(root, "capacity", "verdict\.json"\);/);
  // The writer and the reader default to that path, so a moved writer cannot pass this guard.
  assert.match(file, /export function writeVerdictFile\(record: VerdictRecord, file = verdictFilePath\(\)\)/);
  assert.match(file, /export function readVerdictFile\(now = Date\.now\(\), file = verdictFilePath\(\)\)/);
  const verdict = read("packages/capacity/src/verdict.ts");
  const stale = /export const STALE_MS = ([\d_]+);/.exec(verdict);
  assert.ok(stale);
  assert.equal(Number(stale[1].replace(/_/g, "")), data.staleAfterMs);
});

test("the state root comes from AGENT_SWITCH_HOME when set", () => {
  const s = scratch();
  try {
    const data = contractData();
    const root = path.join(s.dir, "elsewhere");
    writeVerdict(root, record());
    const home = path.join(s.dir, "home");
    assert.deepEqual(readVerdict(data, { AGENT_SWITCH_HOME: root }, home, NOW), { verdict: "hold", reason: "memory-low" });
  } finally { s.done(); }
});

test("without AGENT_SWITCH_HOME the state root is ~/.agent-switch", () => {
  const s = scratch();
  try {
    const data = contractData();
    const home = path.join(s.dir, "home");
    writeVerdict(path.join(home, ".agent-switch"), record({ verdict: "go", reason: "ok" }));
    assert.deepEqual(readVerdict(data, {}, home, NOW), { verdict: "go", reason: "ok" });
  } finally { s.done(); }
});

test("an absent file is unknown, never a hold", () => {
  const s = scratch();
  try {
    assert.equal(readVerdict(contractData(), {}, s.dir, NOW).verdict, "unknown");
  } finally { s.done(); }
});

test("a stale file is unknown, never a hold", () => {
  const s = scratch();
  try {
    const data = contractData();
    writeVerdict(path.join(s.dir, ".agent-switch"), record({ sampledAt: NOW - data.staleAfterMs - 1 }));
    assert.deepEqual(readVerdict(data, {}, s.dir, NOW), { verdict: "unknown", reason: "stale" });
  } finally { s.done(); }
});

test("a malformed file is unknown, never a hold", () => {
  const s = scratch();
  try {
    const root = path.join(s.dir, ".agent-switch");
    fs.mkdirSync(path.join(root, "capacity"), { recursive: true });
    fs.writeFileSync(path.join(root, "capacity", "verdict.json"), "{\"version\":1,\"verdict\":\"hold\"");
    assert.equal(readVerdict(contractData(), {}, s.dir, NOW).verdict, "unknown");
  } finally { s.done(); }
});

test("a fresh but partial record is unknown, never a hold", () => {
  const s = scratch();
  try {
    const root = path.join(s.dir, ".agent-switch");
    writeVerdict(root, { version: 1, verdict: "hold", reason: "memory-low", sampledAt: NOW - 1000 });
    assert.equal(readVerdict(contractData(), {}, s.dir, NOW).verdict, "unknown");
    const { candidates, ...noCandidates } = record();
    writeVerdict(root, noCandidates);
    assert.equal(readVerdict(contractData(), {}, s.dir, NOW).verdict, "unknown");
  } finally { s.done(); }
});
