#!/usr/bin/env node
// Spike 0.3 of road-to-one-bar-for-launch-copy-drop-and-shot: what reading the newest
// 50 clips costs when the store holds 50,000. A store in a temporary folder (never the
// person's) is filled with 50,000 text clips through the normal guarded add, then the
// newest page is read RUNS times in this process (`ClipStore.list`, warm) and CLI_RUNS
// times as the app would run it, a new `clip list --json --limit 50` process per read.
// Searches for a word one clip in eight holds and for a word every clip holds are timed the same way.
// Budgets (tests/clips-read-bench.test.ts): list 2 ms, search 16 ms. Prints numbers only.
//
//   npm run build && node scripts/measure-clips-read.mjs [--runs 30] [--clips 50000]

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const opt = (name, dflt) => (argv.includes(name) ? Number(argv[argv.indexOf(name) + 1]) || dflt : dflt);
const RUNS = opt("--runs", 30);
const CLIPS = opt("--clips", 50_000);
const CLI_RUNS = 10;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-clips-read-"));
process.env.AGENT_SWITCH_HOME = home;
const { openClips } = await import(pathToFileURL(path.join(ROOT, "dist", "clips-host.js")).href);

const stats = (ms) => {
  const s = [...ms].sort((a, b) => a - b);
  const at = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return `median ${at(0.5).toFixed(2)} ms · p90 ${at(0.9).toFixed(2)} ms · max ${s[s.length - 1].toFixed(2)} ms (n=${s.length})`;
};
const time = (fn) => {
  const t = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - t) / 1e6;
};

try {
  const store = openClips({ create: true });
  store.settings.set({ on: true });
  const words = ["build", "deploy", "review", "branch", "session", "token-free", "picture", "folder"];
  const t0 = Date.now();
  for (let i = 0; i < CLIPS; i++) {
    const r = store.add({ kind: "text", text: `clip ${i} ${words[i % words.length]} common ${"x".repeat(i % 200)}`, sourceApp: "com.example.measure" });
    if (!r.ok) throw new Error(`add ${i} refused: ${r.reason}`);
  }
  const fill = Date.now() - t0;
  const dbBytes = fs.statSync(path.join(home, "clips", "clips.db")).size;
  console.log(`## Clip store read (spike 0.3)\n`);
  console.log(`${process.platform} · node ${process.versions.node} · ${CLIPS} text clips filled in ${(fill / 1000).toFixed(1)} s · clips.db ${(dbBytes / 1024 / 1024).toFixed(1)} MB · search mode ${store.searchMode}\n`);

  const list = Array.from({ length: RUNS }, () => time(() => store.list({ limit: 50 })));
  const search = Array.from({ length: RUNS }, () => time(() => store.search("deploy", { limit: 50 })));
  const broad = Array.from({ length: RUNS }, () => time(() => store.search("common", { limit: 50 })));
  store.close();

  const cli = path.join(ROOT, "dist", "index.js");
  const proc = (args) =>
    Array.from({ length: CLI_RUNS }, () =>
      time(() => {
        const r = spawnSync(process.execPath, [cli, "clip", ...args], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_HOME: home } });
        if (r.status !== 0) throw new Error(`clip ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
      }),
    );
  const cliList = proc(["list", "--json", "--limit", "50"]);
  const cliSearch = proc(["search", "deploy", "--json"]);

  console.log("| Read | Cost |\n|---|---|");
  console.log(`| newest 50, in process (warm) | ${stats(list)} |`);
  console.log(`| search "deploy", in process (warm) | ${stats(search)} |`);
  console.log(`| search "common" (every clip hits), in process (warm) | ${stats(broad)} |`);
  console.log(`| \`clip list --json --limit 50\`, new process | ${stats(cliList)} |`);
  console.log(`| \`clip search deploy --json\`, new process | ${stats(cliSearch)} |`);
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
