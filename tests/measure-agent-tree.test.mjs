import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "measure-agent-tree.mjs");
const m = await import(pathToFileURL(script).href);

const MAC = [
  "  100     1  50000   1.5 Thu Dec 10 12:00:00 2026 /Applications/claude --print",
  "  101   100  20000   0.5 Thu Dec 10 12:00:01 2026 /bin/zsh -c git status",
  "  102   100  30000   2.0 Thu Dec 10 12:00:02 2026 npx -y @modelcontextprotocol/server-fs",
  "  103   102  10000   0.0 Thu Dec 10 12:00:03 2026 node /x/server.js",
  "  104   100  40000   1.0 Thu Dec 10 12:00:04 2026 /Applications/claude --subagent",
  "  200     1  99999  50.0 Thu Dec 10 11:00:00 2026 /usr/bin/other",
].join("\r\n");
const LINUX = "    7     1  1024  0,5 Thu Dec  3 12:00:00 2026 /usr/bin/claude\n    8     7  2048  1.0 Thu Dec  3 12:00:05 2026 python tool.py\n";

test("parses mac (CRLF) and linux shapes", () => {
  const rows = m.parsePs(MAC);
  assert.equal(rows.length, 6);
  assert.equal(rows[0].start, "Thu Dec 10 12:00:00 2026");
  assert.equal(rows[0].command, "/Applications/claude --print");
  const l = m.parsePs(LINUX);
  assert.equal(l.length, 2);
  assert.equal(l[0].cpu, 0.5);
  assert.equal(l[1].start, "Thu Dec  3 12:00:05 2026");
});

test("tree to shares", () => {
  const tree = m.buildTree(m.parsePs(MAC), 100);
  assert.deepEqual(tree.map((r) => r.pid), [100, 101, 102, 104, 103]);
  const line = m.aggregate(m.classify(tree), { at: "t", rootPid: 100, platform: "darwin" });
  assert.deepEqual(line.shares.agent, { rss: (50000 + 40000) * 1024, cpu: 2.5, count: 2 });
  assert.deepEqual(line.shares.tool, { rss: 20000 * 1024, cpu: 0.5, count: 1 });
  assert.deepEqual(line.shares.mcp, { rss: 40000 * 1024, cpu: 2, count: 2 });
  assert.equal(line.totalRssBytes, 150000 * 1024);
  assert.equal(line.totalCpuPct, 5);
});

test("mcp classification table", () => {
  for (const [cmd, want] of [
    ["npx -y @modelcontextprotocol/server-git", true],
    ["node /a/mcp-server.js", true],
    ["uvx foo-mcp", true],
    ["node /opt/mcp/index.js", true],
    ["/bin/zsh -c ls", false],
    ["node build.js --mcpish", false],
    ["git status", false],
  ]) assert.equal(m.looksLikeMcp(cmd), want, cmd);
});

test("evidence line holds no command text", () => {
  const rows = m.parsePs(MAC);
  const line = m.sampleOnce(100, "Thu Dec 10 12:00:00 2026", rows);
  const s = JSON.stringify(line);
  for (const r of rows) assert.ok(!s.includes(r.command), r.command);
  assert.deepEqual(Object.keys(line), ["at", "rootPid", "platform", "totalRssBytes", "totalCpuPct", "shares"]);
});

test("a vanished or reused root yields no sample", () => {
  const rows = m.parsePs(MAC);
  assert.equal(m.sampleOnce(999, undefined, rows), null);
  assert.equal(m.sampleOnce(100, "Thu Dec 10 13:00:00 2026", rows), null);
});

test("live walk finds own descendants, and a gone root ends cleanly", { skip: process.platform === "win32" }, async (t) => {
  const kids = [0, 1].map(() => spawn(process.execPath, ["-e", "setTimeout(()=>{},5000)"], { stdio: "ignore" }));
  t.after(() => kids.forEach((k) => k.kill()));
  await new Promise((r) => setTimeout(r, 300));
  const rows = m.readProcesses();
  const tree = m.buildTree(rows, process.pid).map((r) => r.pid);
  for (const k of kids) assert.ok(tree.includes(k.pid));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mat-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, "e.jsonl");
  assert.equal(await m.main(["--pid", String(kids[0].pid), "--samples", "1", "--out", out]), 0);
  assert.equal(fs.readFileSync(out, "utf8").trim().split("\n").length, 1);
  const gone = kids[1];
  gone.kill();
  await new Promise((r) => gone.once("exit", r));
  assert.equal(await m.main(["--pid", String(gone.pid), "--out", out]), 1);
});
