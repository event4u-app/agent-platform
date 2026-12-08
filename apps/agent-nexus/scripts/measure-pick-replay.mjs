#!/usr/bin/env node
// Replays the pick ledger against the current balance rule and four candidate
// rules (band80, hysteresis20, reserve, pressure30), judged in hindsight from
// each account's own usage history. Prints the report as JSON with every
// profile id replaced by `provider#n`, so nothing about an account leaves.
//
//   npm run build && node scripts/measure-pick-replay.mjs --picks <picks.jsonl> --histories <dir>
//
// <dir> holds `<provider>/<name>/usage-history.json`. Both flags are required:
// this script never looks at the person's own state on its own.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const picksFile = flag("--picks");
const historyDir = flag("--histories");
if (!picksFile || !historyDir) {
  console.error("usage: node scripts/measure-pick-replay.mjs --picks <picks.jsonl> --histories <dir>");
  process.exit(2);
}

// Errors name no path and carry no error text: the paths are the person's own.
const fail = (message, code) => {
  console.error(`measure-pick-replay: ${message}`);
  process.exit(code);
};

try {
  if (!fs.statSync(picksFile).isFile()) throw new Error("not a file");
  fs.accessSync(picksFile, fs.constants.R_OK);
} catch {
  fail("cannot read the ledger", 2);
}
let providerDirs;
try {
  providerDirs = fs.readdirSync(historyDir, { withFileTypes: true });
} catch {
  fail("cannot read the history directory", 2);
}

try {
  const { replayPicks, anonymiseReport, PROVIDERS } = await import(pathToFileURL(path.join(ROOT, "dist", "pick-replay.js")).href);
  const { readPicks } = await import(pathToFileURL(path.join(ROOT, "dist", "picks.js")).href);

  const histories = {};
  for (const provider of providerDirs) {
    if (!provider.isDirectory() || !PROVIDERS.includes(provider.name)) continue;
    for (const name of fs.readdirSync(path.join(historyDir, provider.name), { withFileTypes: true })) {
      if (!name.isDirectory()) continue;
      const file = path.join(historyDir, provider.name, name.name, "usage-history.json");
      try {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        if (Array.isArray(data?.samples)) histories[`${provider.name}/${name.name}`] = data.samples;
      } catch {
        /* no history for this profile */
      }
    }
  }

  const report = replayPicks(readPicks(undefined, picksFile), histories);
  console.log(JSON.stringify(anonymiseReport(report), null, 2));
} catch {
  fail("the replay failed", 1);
}
