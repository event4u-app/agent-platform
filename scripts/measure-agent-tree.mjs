#!/usr/bin/env node
// Measures the weight of one agent session's whole process tree: RSS and CPU
// of the agent process, its tool children and its MCP servers, sampled over
// time. Read-only: it only runs `ps`. The evidence file carries classes,
// counts and numbers, never a command line.
//
//   node scripts/measure-agent-tree.mjs --pid <root pid> [--samples N] [--interval-ms M] [--out FILE]
//
// Exit codes: 0 sampled · 1 root pid not found or gone before the first sample · 2 usage / unsupported platform.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MCP_WORD = /(?:^|[\s/\\@:=._-])mcp(?:$|[\s/\\@:=._-])|@modelcontextprotocol|mcp-server/i;

/**
 * Parses `ps -A -o pid=,ppid=,rss=,pcpu=,lstart=,command=` (macOS and Linux;
 * lstart is five tokens). CRLF-safe. Returns rows with identity `start`.
 */
export function parsePs(text) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s+(.*?)\s*$/.exec(line);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), rssKiB: Number(m[3]), cpu: Number(m[4].replace(",", ".")), start: m[5], command: m[6] });
  }
  return rows;
}

/** The root and all its descendants (cycle-safe), each row once, root first. */
export function buildTree(rows, rootPid) {
  const byParent = new Map();
  let root;
  for (const r of rows) {
    if (r.pid === rootPid) root = r;
    if (!byParent.has(r.ppid)) byParent.set(r.ppid, []);
    byParent.get(r.ppid).push(r);
  }
  if (!root) return [];
  const out = [root];
  const seen = new Set([root.pid]);
  for (let i = 0; i < out.length; i++) {
    for (const c of byParent.get(out[i].pid) ?? []) {
      if (seen.has(c.pid)) continue;
      seen.add(c.pid);
      out.push(c);
    }
  }
  return out;
}

function binaryOf(command) {
  const toks = command.split(/\s+/);
  const base = (t) => (t ?? "").split(/[\\/]/).pop().replace(/\.(exe|js|mjs)$/i, "");
  const first = base(toks[0]);
  return first === "node" || first === "bun" ? base(toks[1]) : first;
}

/**
 * Heuristic, kept in this one place: a command line is an MCP server when it
 * holds "mcp" as a word (mcp, mcp-server, foo-mcp, mcp_x, /mcp/), or names
 * @modelcontextprotocol. A word match, not a substring: "mcpserver-less" tools
 * like "gcmcp" do not match, "npx -y some-mcp" does.
 */
export function looksLikeMcp(command) {
  return MCP_WORD.test(command);
}

/**
 * Classes for a walked tree (root first): `agent` = the root and descendants
 * running the same binary (subagents); `mcp` = an MCP-looking command, and
 * everything below one (an npx wrapper's node child is still that server);
 * `tool` = the rest. Returns [{...row, cls}].
 */
export function classify(tree) {
  if (!tree.length) return [];
  const rootBin = binaryOf(tree[0].command);
  const cls = new Map();
  return tree.map((r, i) => {
    let c;
    if (i === 0) c = "agent";
    else if (looksLikeMcp(r.command) || cls.get(r.ppid) === "mcp") c = "mcp";
    else if (rootBin && binaryOf(r.command) === rootBin) c = "agent";
    else c = "tool";
    cls.set(r.pid, c);
    return { ...r, cls: c };
  });
}

/** One evidence line from a classified tree. No command text. */
export function aggregate(classified, { at, rootPid, platform }) {
  const shares = { agent: { rss: 0, cpu: 0, count: 0 }, tool: { rss: 0, cpu: 0, count: 0 }, mcp: { rss: 0, cpu: 0, count: 0 } };
  for (const r of classified) {
    const s = shares[r.cls];
    s.rss += r.rssKiB * 1024;
    s.cpu += r.cpu;
    s.count += 1;
  }
  for (const s of Object.values(shares)) s.cpu = Math.round(s.cpu * 10) / 10;
  const totalRssBytes = shares.agent.rss + shares.tool.rss + shares.mcp.rss;
  const totalCpuPct = Math.round((shares.agent.cpu + shares.tool.cpu + shares.mcp.cpu) * 10) / 10;
  return { at, rootPid, platform, totalRssBytes, totalCpuPct, shares };
}

/** All processes now, or null when they cannot be read (unsupported platform, no ps). */
export function readProcesses() {
  if (process.platform === "win32") return null;
  const r = spawnSync("ps", ["-A", "-o", "pid=,ppid=,rss=,pcpu=,lstart=,command="], { encoding: "utf8", timeout: 10000, maxBuffer: 1 << 26, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  if (r.status !== 0 || !r.stdout) return null;
  return parsePs(r.stdout);
}

/** One sample of a root: the line, or null when the root is gone or is no longer the process it was. */
export function sampleOnce(rootPid, rootStart, rows, now = new Date()) {
  const tree = buildTree(rows, rootPid);
  if (!tree.length || (rootStart && tree[0].start !== rootStart)) return null;
  return aggregate(classify(tree), { at: now.toISOString(), rootPid, platform: process.platform });
}

function parseArgs(argv) {
  const o = { pid: undefined, samples: 5, intervalMs: 2000, out: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    if (a === "--pid") o.pid = Number(v());
    else if (a === "--samples") o.samples = Number(v());
    else if (a === "--interval-ms") o.intervalMs = Number(v());
    else if (a === "--out") o.out = v();
    else return { error: `unknown argument ${a}` };
  }
  if (!Number.isInteger(o.pid) || o.pid <= 1) return { error: "--pid <root pid> is required" };
  if (!Number.isInteger(o.samples) || o.samples < 1) return { error: "--samples must be a positive integer" };
  if (!Number.isFinite(o.intervalMs) || o.intervalMs < 0) return { error: "--interval-ms must be >= 0" };
  return o;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function main(argv) {
  const o = parseArgs(argv);
  if (o.error) {
    console.error(`measure-agent-tree: ${o.error}`);
    return 2;
  }
  const first = readProcesses();
  if (!first) {
    console.error("measure-agent-tree: process tree reading is unsupported on this platform");
    return 2;
  }
  const root = first.find((r) => r.pid === o.pid);
  if (!root) {
    console.error(`measure-agent-tree: pid ${o.pid} is not running`);
    return 1;
  }
  const out = path.resolve(o.out ?? path.join(here, "..", "docs", "evidence", `agent-tree-weight-${new Date().toISOString().slice(0, 10)}.jsonl`));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  let written = 0;
  for (let n = 0; n < o.samples; n++) {
    if (n > 0) await sleep(o.intervalMs);
    const rows = n === 0 ? first : readProcesses();
    const line = rows && sampleOnce(o.pid, root.start, rows);
    if (!line) break; // the root ended: stop cleanly with what was taken
    fs.appendFileSync(out, JSON.stringify(line) + "\n");
    written++;
  }
  console.log(`measure-agent-tree: ${written} sample(s) -> ${out}${written < o.samples ? " (root ended early)" : ""}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
