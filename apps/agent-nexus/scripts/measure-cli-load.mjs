#!/usr/bin/env node
// What a CLI call loads, and how long `--list --json` takes.
//
//   node scripts/measure-cli-load.mjs [--runs N] [--json]
//
// Two roles in one file:
// - Run directly, it measures the built CLI (dist/index.js) in a throwaway
//   AGENT_SWITCH_HOME: module count and bytes for `--list --json`,
//   `__hook-event` (empty stdin) and `help`, then N timed `--list --json` runs.
// - Preloaded with `node --import <this file>` while MEASURE_CLI_LOAD_OUT names
//   a file, it records every module the process loads and writes the list there
//   as JSON when the process exits. tests/cli-load.test.ts uses this role.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { registerHooks } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === SELF;

if (!isMain && process.env.MEASURE_CLI_LOAD_OUT) {
  const out = process.env.MEASURE_CLI_LOAD_OUT;
  /** @type {{ url: string, bytes: number }[]} */
  const loaded = [];
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      if (url.startsWith("file:")) {
        const src = result.source;
        const bytes = src == null ? fs.statSync(fileURLToPath(url)).size : typeof src === "string" ? Buffer.byteLength(src) : src.byteLength;
        loaded.push({ url, bytes });
      }
      return result;
    },
  });
  process.on("exit", () => fs.writeFileSync(out, JSON.stringify(loaded)));
}

/** The file: modules one CLI call loads, with their sizes. */
export function loadedModules(cli, args, { env = {}, input = "" } = {}) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cli-load-")), "loaded.json");
  try {
    const r = spawnSync(process.execPath, ["--import", pathToFileURL(SELF).href, cli, ...args], {
      env: { ...process.env, ...env, MEASURE_CLI_LOAD_OUT: out },
      input,
      encoding: "utf8",
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, modules: JSON.parse(fs.readFileSync(out, "utf8")) };
  } finally {
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
}

if (isMain) {
  const argv = process.argv.slice(2);
  const runsAt = argv.indexOf("--runs");
  const runs = runsAt >= 0 ? Number(argv[runsAt + 1]) : 25;
  const cli = path.resolve(path.dirname(SELF), "..", "dist", "index.js");
  if (!fs.existsSync(cli)) {
    console.error("run `npm run build` first (dist/index.js missing)");
    process.exit(2);
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-load-home-"));
  const env = { AGENT_SWITCH_HOME: home };
  try {
    const calls = { "--list --json": ["--list", "--json"], "__hook-event": ["__hook-event"], help: ["help"] };
    const load = {};
    for (const [name, args] of Object.entries(calls)) {
      const { modules } = loadedModules(cli, args, { env });
      load[name] = {
        modules: modules.length,
        bytes: modules.reduce((n, m) => n + m.bytes, 0),
        commandModules: modules.filter((m) => m.url.includes("/dist/commands/")).length,
      };
    }
    spawnSync(process.execPath, [cli, "--list", "--json"], { env: { ...process.env, ...env } }); // warm the file cache
    const ms = [];
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      spawnSync(process.execPath, [cli, "--list", "--json"], { env: { ...process.env, ...env } });
      ms.push(performance.now() - t0);
    }
    ms.sort((a, b) => a - b);
    const timing = { runs, minMs: +ms[0].toFixed(1), p50Ms: +ms[Math.floor((runs - 1) / 2)].toFixed(1) };
    const result = { platform: `${process.platform} ${process.arch}`, node: process.version, load, listJson: timing };
    if (argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
    else {
      for (const [name, l] of Object.entries(load)) {
        console.log(`${name.padEnd(14)} ${String(l.modules).padStart(4)} modules  ${(l.bytes / 1024).toFixed(0).padStart(5)} KiB  (${l.commandModules} from commands/)`);
      }
      console.log(`--list --json  ${runs} runs: min ${timing.minMs} ms, p50 ${timing.p50Ms} ms  (${result.platform}, node ${result.node})`);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}
