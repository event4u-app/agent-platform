#!/usr/bin/env node
/**
 * `anx`: the short front door of Agent Nexus (src/front-door.ts). A separate entry, not a
 * look at argv[1]: npm's Windows shim starts `node …/dist/<file>.js`, so the file is the
 * only name the program can rely on. Everything it runs is the long `agent-nexus` CLI,
 * in this process, with argv[1] pointing at index.js — a hosted session or a hook line
 * recorded from here is the same line `agent-nexus` would have written.
 */

import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const INDEX = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.js");

async function main(): Promise<void> {
  const { frontDoor, runFrontDoor } = await import("./front-door.js");
  const argv = process.argv.slice(2);
  // Only a start asks whether tmux is there: an alias or a refusal spends no process on it.
  let hosting: "persistent" | "ephemeral" = "persistent";
  if (frontDoor(argv, "persistent").kind === "start") {
    const { hostingMode, TmuxHost } = await import("./host/tmux-host.js");
    hosting = hostingMode(process.platform, TmuxHost.available());
  }
  await runFrontDoor(frontDoor(argv, hosting), {
    startHosted: (long) => {
      const r = spawnSync(process.execPath, [INDEX, ...long], { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" });
      return { status: r.status, stdout: r.stdout ?? "" };
    },
    runLong: async (long) => {
      process.argv = [process.argv[0], INDEX, ...long];
      await import(pathToFileURL(INDEX).href);
    },
    print: (line) => console.log(line),
    warn: (line) => console.error(line),
    exit: (code) => {
      process.exitCode = code;
    },
  });
}

main().catch((err) => {
  console.error(`anx: ${String(err?.message ?? err)}`);
  process.exitCode = 1;
});
