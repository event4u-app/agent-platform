#!/usr/bin/env node
// A stand-in for `agent-nexus` in the spawn runner's test: `sessions --json`
// prints two rows; `bridge <key>` plays claude-chat.jsonl's first line, echoes
// every command it reads as a `{bridge:"error"}` line naming it, and exits on
// `close` or when stdin ends. Anything else exits 1 with a sentence.
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";

const [cmd, arg] = process.argv.slice(2);
const HERE = path.dirname(fileURLToPath(import.meta.url));
if (cmd === "sessions") {
  console.log(JSON.stringify([{ provider: "claude", profile: "work", sessionId: "s1", cwd: "/work", live: false }]));
} else if (cmd === "bridge" && arg) {
  const first = fs.readFileSync(path.join(HERE, "claude-chat.jsonl"), "utf8").split("\n")[0];
  process.stdout.write(first + "\r\n");
  const rl = readline.createInterface({ input: process.stdin });
  const done = () => {
    process.stdout.write(JSON.stringify({ bridge: "exit", code: 0 }));
    process.exit(0);
  };
  rl.on("line", (l) => {
    const c = JSON.parse(l);
    process.stdout.write(JSON.stringify({ bridge: "error", message: `got ${c.cmd}` }) + "\n");
    if (c.cmd === "close") done();
  });
  rl.on("close", done);
} else {
  process.stderr.write(`no such command ${cmd}\n`);
  process.exit(1);
}
