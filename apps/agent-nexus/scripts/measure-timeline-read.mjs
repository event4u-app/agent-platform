#!/usr/bin/env node
// What one newest-page `timeline --json` read of a Claude transcript costs, by size.
// Synthetic transcripts of 5, 20 and 50 MB are built by repeating the fixture
// transcript with fresh ids per copy. Each size is read RUNS times in this process
// along the path `cmdTimeline` takes (read and map the whole file, cut the newest
// page, mask tokens, serialise). An A/A run of the 20 MB file comes first: two
// identical series whose difference is the noise floor of the numbers after it.
// `--cli` also times the built CLI as the app runs it, a new process per read.
// Then a session that grows while it is shown (road-to-views-that-are-told 1.3):
// one turn of the fixture is appended to a 20 MB transcript and the newest page is
// read again, by the engine's incremental reader (warm, only the new bytes) and by
// a whole read, RUNS times each.
//
//   npm run build && node scripts/measure-timeline-read.mjs [--runs 30] [--cli]

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(ROOT, "tests", "fixtures", "timeline", "claude-2.1.316.jsonl");
const SESSION = "9f640d3b-0a51-47b5-944c-934d3148a098";
const MB = 1024 * 1024;

const argv = process.argv.slice(2);
const RUNS = argv.includes("--runs") ? Number(argv[argv.indexOf("--runs") + 1]) || 30 : 30;
const CLI_RUNS = 10;

const { readClaudeTranscript } = await import(pathToFileURL(path.join(ROOT, "dist", "timeline", "claude.js")).href);
const { page, redactEvents } = await import(pathToFileURL(path.join(ROOT, "dist", "commands", "bridge.js")).href);
const { TimelineCache } = await import(pathToFileURL(path.join(ROOT, "dist", "engine", "timelines.js")).href);

const ID_KEYS = new Set(["uuid", "parentUuid", "id", "tool_use_id", "promptId", "requestId"]);

/** The fixture's lines with every id suffixed by `n`, so no two copies share an id. */
function copyLines(lines, n) {
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ID_KEYS.has(k) && typeof x === "string" ? `${x}-c${n}` : walk(x)]));
    return v;
  };
  return lines.map((l) => {
    try {
      return JSON.stringify(walk(JSON.parse(l)));
    } catch {
      return l;
    }
  });
}

function build(file, bytes) {
  const lines = fs.readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);
  const fd = fs.openSync(file, "w");
  let size = 0;
  for (let n = 0; size < bytes; n++) {
    const chunk = copyLines(lines, n).join("\n") + "\n";
    fs.writeSync(fd, chunk);
    size += Buffer.byteLength(chunk);
  }
  fs.closeSync(fd);
  return size;
}

function newestPage(file) {
  const r = readClaudeTranscript(file);
  const p = page(r.events);
  p.events = redactEvents(p.events);
  return JSON.stringify({ version: r.version, newerThanFixtures: r.newerThanFixtures, ...p }).length;
}

const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];

async function series(runs, once, before = () => {}) {
  const ms = [];
  for (let i = 0; i < runs; i++) {
    before(i);
    const t = process.hrtime.bigint();
    await once();
    ms.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  ms.sort((a, b) => a - b);
  return { p50: pct(ms, 0.5), p95: pct(ms, 0.95), min: ms[0], max: ms.at(-1) };
}

const fmt = (x) => x.toFixed(1);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-timeline-measure-"));
try {
  const files = {};
  for (const mb of [5, 20, 50]) {
    const f = path.join(dir, `t${mb}.jsonl`);
    files[mb] = { file: f, bytes: build(f, mb * MB) };
  }
  newestPage(files[5].file);

  const a = await series(RUNS, () => newestPage(files[20].file));
  const b = await series(RUNS, () => newestPage(files[20].file));
  console.log(`platform ${process.platform} ${process.arch}, node ${process.version}, ${os.cpus()[0]?.model ?? "?"}, runs ${RUNS}`);
  console.log(`A/A 20 MB  A p50 ${fmt(a.p50)} p95 ${fmt(a.p95)} | A' p50 ${fmt(b.p50)} p95 ${fmt(b.p95)} | spread p50 ${fmt(Math.abs(a.p50 - b.p50))} p95 ${fmt(Math.abs(a.p95 - b.p95))} ms`);
  for (const mb of [5, 20, 50]) {
    const s = await series(RUNS, () => newestPage(files[mb].file));
    console.log(`${String(mb).padStart(2)} MB (${(files[mb].bytes / MB).toFixed(1)} MB)  p50 ${fmt(s.p50)}  p95 ${fmt(s.p95)}  min ${fmt(s.min)}  max ${fmt(s.max)} ms`);
  }

  // One turn: the fixture's lines from its first prompt up to its second.
  const fixtureLines = fs.readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);
  const prompts = fixtureLines.flatMap((l, i) => {
    try {
      const o = JSON.parse(l);
      return o.type === "user" && typeof o.message?.content === "string" ? [i] : [];
    } catch {
      return [];
    }
  });
  const turnOf = (n) => copyLines(fixtureLines.slice(prompts[0], prompts[1]), `t${n}`).join("\n") + "\n";
  const grown = { inc: path.join(dir, "grow-inc.jsonl"), full: path.join(dir, "grow-full.jsonl") };
  fs.copyFileSync(files[20].file, grown.inc);
  fs.copyFileSync(files[20].file, grown.full);
  const cache = new TimelineCache();
  await cache.read(grown.inc, { limit: 200 });
  const inc = await series(RUNS, () => cache.read(grown.inc, { limit: 200 }).then((r) => JSON.stringify(r).length), (i) => fs.appendFileSync(grown.inc, turnOf(i)));
  const whole = await series(RUNS, () => newestPage(grown.full), (i) => fs.appendFileSync(grown.full, turnOf(i)));
  const turnBytes = Buffer.byteLength(turnOf(0));
  console.log(`append one turn (${(turnBytes / 1024).toFixed(1)} KB) to 20 MB, read again  incremental p50 ${fmt(inc.p50)} p95 ${fmt(inc.p95)} | whole p50 ${fmt(whole.p50)} p95 ${fmt(whole.p95)} ms`);

  if (argv.includes("--cli")) {
    const home = path.join(dir, "home");
    const proj = path.join(home, "claude", "work", "config", "projects", "-work-fx");
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(home, "claude", "work", "config", ".claude.json"), "{}");
    fs.copyFileSync(files[20].file, path.join(proj, `${SESSION}.jsonl`));
    const cli = path.join(ROOT, "dist", "index.js");
    const s = await series(CLI_RUNS, () => {
      const r = spawnSync(process.execPath, [cli, "timeline", SESSION, "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home }, encoding: "utf8", maxBuffer: 64 * MB });
      if (r.status !== 0) throw new Error(r.stderr);
    });
    console.log(`CLI process, 20 MB, ${CLI_RUNS} runs  p50 ${fmt(s.p50)}  p95 ${fmt(s.p95)} ms`);
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
